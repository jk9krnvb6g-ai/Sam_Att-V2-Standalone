/**
 * ============================================================================
 * คอมโพเนนต์โครงสร้างหลักของแอปพลิเคชัน (Modern HIS Application Shell & Router)
 * ไฟล์: frontend/src/App.tsx
 * ============================================================================
 */

import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  LogOut,
  Menu,
  ChevronRight,
  HeartHandshake,
  LayoutDashboard,
  UserCheck,
  Clock,
  CalendarDays,
  Grid,
  Search,
  Cpu,
  Sun,
  Moon,
  Activity,
  ChevronDown,
  Compass,
  User as UserIcon,
} from 'lucide-react';
import {
  apiRequest,
  getStoredToken,
  setStoredToken,
  type AuthUser,
} from './services/api.ts';
import { RoleLabel } from './components/StatusText.tsx';
import {
  Sidebar,
  getNavBreadcrumb,
  resolveSafeNavView,
  type NavViewKey,
  type SidebarUpdateBadge,
} from './components/layout/Sidebar.tsx';
import { GlobalSearchModal } from './components/layout/GlobalSearchModal.tsx';
import { NotificationCenterPopover } from './components/layout/NotificationCenterPopover.tsx';
import { LoginView } from './pages/LoginView.tsx';
import { ForcePasswordChangeView } from './components/auth/ForcePasswordChangeView.tsx';
import { ToastProvider } from './components/common/ToastContext.tsx';
import { ThemeProvider, useTheme } from './components/common/ThemeContext.tsx';
import { ConfirmDialog } from './components/common/SharedComponents.tsx';

const DashboardView = lazy(() =>
  import('./pages/DashboardView.tsx').then((m) => ({ default: m.DashboardView }))
);
const MyAttendanceView = lazy(() =>
  import('./pages/MyAttendanceView.tsx').then((m) => ({ default: m.MyAttendanceView }))
);
const PersonnelView = lazy(() =>
  import('./pages/PersonnelView.tsx').then((m) => ({ default: m.PersonnelView }))
);
const ShiftsView = lazy(() =>
  import('./pages/ShiftsView.tsx').then((m) => ({ default: m.ShiftsView }))
);
const HrAttendanceView = lazy(() =>
  import('./pages/HrAttendanceView.tsx').then((m) => ({ default: m.HrAttendanceView }))
);
const RawScansView = lazy(() =>
  import('./pages/RawScansView.tsx').then((m) => ({ default: m.RawScansView }))
);
const ReportsView = lazy(() =>
  import('./pages/ReportsView.tsx').then((m) => ({ default: m.ReportsView }))
);
const AdminViews = lazy(() =>
  import('./pages/AdminViews.tsx').then((m) => ({ default: m.AdminViews }))
);
const WorkflowGuideView = lazy(() =>
  import('./pages/WorkflowGuideView.tsx').then((m) => ({ default: m.WorkflowGuideView }))
);
const UserManualView = lazy(() =>
  import('./pages/UserManualView.tsx').then((m) => ({ default: m.UserManualView }))
);
const HrWorkCenterView = lazy(() =>
  import('./pages/HrWorkCenterView.tsx').then((m) => ({ default: m.HrWorkCenterView }))
);
const CompletenessView = lazy(() =>
  import('./pages/CompletenessView.tsx').then((m) => ({ default: m.CompletenessView }))
);
const MonthlyClosingView = lazy(() =>
  import('./pages/MonthlyClosingView.tsx').then((m) => ({ default: m.MonthlyClosingView }))
);
const SystemHealthView = lazy(() =>
  import('./pages/SystemHealthView.tsx').then((m) => ({ default: m.SystemHealthView }))
);
const AutomationCenterView = lazy(() =>
  import('./pages/AutomationCenterView.tsx').then((m) => ({ default: m.AutomationCenterView }))
);

function WorkspaceLoadingFallback() {
  return (
    <div className="his-surface p-8 text-center text-[14px] text-[var(--his-text-muted)]">
      กำลังโหลดหน้าจอ...
    </div>
  );
}

export const UPDATE_NOTIFICATION_POLL_INTERVAL_MS = 30 * 60 * 1000;

function AppShell() {
  const { theme, toggleTheme } = useTheme();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [dataMode, setDataMode] = useState<'REAL' | 'DEMO'>('REAL');
  const [systemHealthState, setSystemHealthState] = useState<'OK' | 'DEGRADED' | 'UNKNOWN'>('UNKNOWN');
  const [activeView, setActiveView] = useState<NavViewKey>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [updateBadge, setUpdateBadge] = useState<SidebarUpdateBadge | null>(null);
  const userRoleRef = useRef<AuthUser['role'] | null>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);
  const notificationAbortRef = useRef<AbortController | null>(null);
  const inFlightNotificationRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      notificationAbortRef.current?.abort();
      notificationAbortRef.current = null;
      inFlightNotificationRef.current = null;
    };
  }, []);

  useEffect(() => {
    userRoleRef.current = user?.role ?? null;
  }, [user?.role]);

  // Keyboard shortcut Ctrl+K / Cmd+K for Global Search
  useEffect(() => {
    if (!user) return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen((open) => !open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user]);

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

  // ปิดการเข้าถึงเส้นทางหน้าตั้งค่าระบบหรือตรวจสอบสถานะการเชื่อมต่อเดิมหากผู้ใช้พิมพ์ URL/Hash โดยตรง
  useEffect(() => {
    const rawPath = window.location.pathname || '';
    const rawHash = window.location.hash || '';
    const isBlockedSettingsUrl =
      /(?:^|\/)(settings|connection-status|connections)(?:\/|$)/i.test(rawPath) ||
      /^#\/?(settings|connection-status|connections)(?:\/|$)/i.test(rawHash);
    if (isBlockedSettingsUrl) {
      const basePath = rawPath.startsWith('/Sam_Att') ? '/Sam_Att/' : '/';
      window.history.replaceState(null, '', basePath);
    }
  }, []);

  useEffect(() => {
    async function restoreSession() {
      try {
        const health = await apiRequest<{ status?: string; dataMode?: 'REAL' | 'DEMO' }>('/health');
        if (health.dataMode === 'DEMO' || health.dataMode === 'REAL') {
          setDataMode(health.dataMode);
        }
        setSystemHealthState(health.status === 'OK' ? 'OK' : 'DEGRADED');
      } catch {
        setSystemHealthState('DEGRADED');
      }

      const token = getStoredToken();
      if (!token) {
        setInitializing(false);
        return;
      }
      try {
        const res = await apiRequest<{ user: AuthUser; dataMode?: 'REAL' | 'DEMO' }>('/auth/me');
        if (res.dataMode === 'DEMO' || res.dataMode === 'REAL') {
          setDataMode(res.dataMode);
        }
        setUser(res.user);
        setActiveView(
          resolveSafeNavView(
            res.user.role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard',
            res.user.role
          )
        );
      } catch {
        setStoredToken(null);
      } finally {
        setInitializing(false);
      }
    }
    restoreSession();
  }, []);

  const applyUpdateBadge = useCallback((next: SidebarUpdateBadge | null) => {
    setUpdateBadge((prev) => {
      if (next === null) {
        return prev === null ? prev : null;
      }
      if (
        prev &&
        prev.hasUpdate === next.hasUpdate &&
        prev.label === next.label &&
        prev.githubReachable === next.githubReachable
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const refreshAdminUpdateNotification = useCallback(
    async (role: AuthUser['role']) => {
      if (role !== 'ADMIN') {
        applyUpdateBadge(null);
        return;
      }
      if (inFlightNotificationRef.current) {
        return inFlightNotificationRef.current;
      }

      const controller = new AbortController();
      notificationAbortRef.current = controller;

      let task!: Promise<void>;
      task = (async () => {
        try {
          const res = await apiRequest<{
            hasUpdate?: boolean;
            statusLabelThai?: string;
            githubReachable?: boolean;
          }>('/deployment/update-notification', { signal: controller.signal });

          if (controller.signal.aborted || !mountedRef.current) return;

          applyUpdateBadge({
            hasUpdate: Boolean(res.hasUpdate),
            label: res.statusLabelThai,
            githubReachable: res.githubReachable,
          });
        } catch (err) {
          if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          if (mountedRef.current) {
            applyUpdateBadge(null);
          }
        } finally {
          if (notificationAbortRef.current === controller) {
            notificationAbortRef.current = null;
          }
          if (inFlightNotificationRef.current === task) {
            inFlightNotificationRef.current = null;
          }
        }
      })();

      inFlightNotificationRef.current = task;
      return task;
    },
    [applyUpdateBadge]
  );

  const handleNotificationChange = useCallback(
    (badgeOverride?: SidebarUpdateBadge | null) => {
      if (badgeOverride !== undefined) {
        applyUpdateBadge(badgeOverride);
        return;
      }
      const currentRole = userRoleRef.current;
      if (currentRole === 'ADMIN') {
        void refreshAdminUpdateNotification(currentRole);
      } else {
        applyUpdateBadge(null);
      }
    },
    [applyUpdateBadge, refreshAdminUpdateNotification]
  );

  const userId = user?.id ?? null;
  const userRole = user?.role ?? null;

  useEffect(() => {
    if (userId && userRole === 'ADMIN') {
      void refreshAdminUpdateNotification('ADMIN');
      const timerId = window.setInterval(() => {
        void refreshAdminUpdateNotification('ADMIN');
      }, UPDATE_NOTIFICATION_POLL_INTERVAL_MS);

      return () => {
        window.clearInterval(timerId);
        notificationAbortRef.current?.abort();
        notificationAbortRef.current = null;
        inFlightNotificationRef.current = null;
      };
    }

    applyUpdateBadge(null);
    return undefined;
  }, [userId, userRole, applyUpdateBadge, refreshAdminUpdateNotification]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // ignore if already expired
    } finally {
      setLoggingOut(false);
      setLogoutConfirmOpen(false);
      setProfileMenuOpen(false);
      setStoredToken(null);
      setUpdateBadge(null);
      setUser(null);
    }
  }

  function handleLoginSuccess(loggedInUser: AuthUser, resolvedMode?: 'REAL' | 'DEMO') {
    if (resolvedMode === 'DEMO' || resolvedMode === 'REAL') {
      setDataMode(resolvedMode);
    }
    setUser(loggedInUser);
    setActiveView(loggedInUser.role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard');
  }

  const handleSelectView = useCallback(
    (v: NavViewKey) => {
      if (!user) return;
      setActiveView(resolveSafeNavView(v, user.role));
    },
    [user]
  );

  if (initializing) {
    return (
      <div className="min-h-screen bg-[var(--his-bg)] flex items-center justify-center p-4 text-center text-[15px] text-[var(--his-text-muted)]">
        กำลังเตรียมพื้นที่ทำงานระบบบริหารเวลาปฏิบัติงาน โรงพยาบาลสามชุก...
      </div>
    );
  }

  if (!user) {
    return <LoginView dataMode={dataMode} onLoginSuccess={handleLoginSuccess} />;
  }

  if (user.mustChangePassword) {
    return (
      <ToastProvider>
        <ForcePasswordChangeView
          user={user}
          onPasswordChanged={() => setUser({ ...user, mustChangePassword: false })}
          onLogout={handleLogout}
        />
      </ToastProvider>
    );
  }

  const breadcrumb = getNavBreadcrumb(activeView);
  const isStaffOrAdmin = user.role === 'ADMIN' || user.role === 'RESPONSIBLE_STAFF';

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--his-bg)] flex flex-col lg:flex-row overflow-x-hidden">
        {/* Full-Height Left Navigation Rail (Desktop) & Drawer (Mobile/Tablet) */}
        <Sidebar
          user={user}
          activeView={activeView}
          onSelectView={handleSelectView}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
          updateBadge={user.role === 'ADMIN' ? updateBadge : null}
        />

        {/* Right Main Column: Optional DEMO Banner + Sticky Top Bar + Workspace Content */}
        <div className="flex-1 flex flex-col min-w-0 min-h-screen">
          {dataMode === 'DEMO' && (
            <div
              role="status"
              aria-label="แถบแจ้งเตือนโหมดข้อมูลตัวอย่าง"
              className="bg-[var(--his-warning-soft)] border-b border-[var(--his-warning)]/25 px-4 py-1.5 text-center text-[12.5px] font-medium text-[var(--his-warning)] flex flex-wrap items-center justify-center gap-2"
            >
              <span className="font-bold">โหมดข้อมูลตัวอย่าง (DEMO)</span>
              <span aria-hidden="true">·</span>
              <span>ฐานข้อมูลจำลองเพื่อการทดสอบ ไม่ปะปนกับข้อมูลจริงและปิดการส่งข้อมูล HOSOffice จริง</span>
            </div>
          )}

          {/* Modern Intelligent Workspace Sticky Top Bar */}
          <header className="bg-[var(--his-surface)] border-b border-[var(--his-border)] px-4 sm:px-6 h-[60px] flex items-center justify-between gap-3 sticky top-0 z-30 shrink-0">
            {/* Left: Mobile Trigger + Brand (Mobile) / Breadcrumb (Desktop) */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden p-2 text-[var(--his-text)] hover:bg-[var(--his-primary-soft)] rounded-lg shrink-0 cursor-pointer"
                aria-label="เปิดเมนูนำทาง"
              >
                <Menu className="w-5 h-5" />
              </button>

              <a href="/Sam_Att/" className="lg:hidden flex items-center gap-2 shrink-0">
                <div className="w-7 h-7 rounded-lg bg-[var(--his-primary)] text-white flex items-center justify-center shrink-0">
                  <HeartHandshake className="w-4 h-4" />
                </div>
                <span className="text-[14.5px] font-bold tracking-tight text-[var(--his-text)] whitespace-nowrap">
                  โรงพยาบาลสามชุก
                </span>
              </a>

              <nav
                aria-label="ตำแหน่งหน้าจอปัจจุบัน"
                className="hidden lg:flex items-center gap-1.5 text-[13.5px] text-[var(--his-text-muted)] min-w-0 truncate"
              >
                <span className="truncate">{breadcrumb.groupTitle}</span>
                <ChevronRight
                  className="w-3.5 h-3.5 text-[var(--his-text-muted)]/60 shrink-0"
                  aria-hidden="true"
                />
                <span className="font-semibold text-[var(--his-primary-deep)] truncate">
                  {breadcrumb.itemLabel}
                </span>
              </nav>
            </div>

            {/* Right: Search Trigger + Real Health Status + Automation Quick Launch + Notifications + Theme/Profile */}
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setGlobalSearchOpen(true)}
                className="h-9 px-2.5 sm:px-3 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface-2)] text-[var(--his-text-muted)] hover:text-[var(--his-text)] hover:border-[var(--his-primary)]/50 inline-flex items-center gap-2 text-[12.5px] transition-colors cursor-pointer"
                title="ค้นหาเมนูและเครื่องมือ (Ctrl+K)"
                aria-label="ค้นหาเมนูและเครื่องมือ"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden xl:inline">ค้นหาเมนู...</span>
                <kbd className="hidden xl:inline px-1.5 py-0.5 text-[10.5px] font-mono rounded bg-[var(--his-surface)] border border-[var(--his-border)]">
                  Ctrl+K
                </kbd>
              </button>

              {/* Real System Health Status Indicator (text + icon, zero pulsing dot) */}
              {user.role === 'ADMIN' ? (
                <button
                  type="button"
                  onClick={() => handleSelectView('systemHealth')}
                  className={`hidden md:inline-flex items-center gap-1.5 h-9 px-2.5 rounded-lg border text-[12px] font-semibold transition-colors cursor-pointer ${
                    systemHealthState === 'OK'
                      ? 'bg-[var(--his-success-soft)] text-[var(--his-success)] border-[var(--his-success)]/25'
                      : systemHealthState === 'DEGRADED'
                        ? 'bg-[var(--his-danger-soft)] text-[var(--his-danger)] border-[var(--his-danger)]/25'
                        : 'bg-[var(--his-surface-2)] text-[var(--his-text-muted)] border-[var(--his-border)]'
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
              ) : null}

              {/* Automation Center Quick Access (ADMIN & RESPONSIBLE_STAFF) */}
              {isStaffOrAdmin && (
                <button
                  type="button"
                  onClick={() => handleSelectView('automation')}
                  className={`h-9 px-2.5 rounded-lg border text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    activeView === 'automation'
                      ? 'bg-[var(--his-primary)] text-white border-[var(--his-primary)]'
                      : 'bg-[var(--his-surface)] text-[var(--his-text)] border-[var(--his-border)] hover:bg-[var(--his-primary-soft)] hover:text-[var(--his-primary-deep)]'
                  }`}
                  title="ศูนย์ควบคุมระบบอัตโนมัติ (Automation Center)"
                >
                  <Cpu className="w-4 h-4 shrink-0" />
                  <span className="hidden xl:inline">ระบบอัตโนมัติ</span>
                </button>
              )}

              {/* Intelligent Notification Center */}
              <NotificationCenterPopover onNavigate={handleSelectView} />

              {/* Theme Toggle Quick Button */}
              <button
                type="button"
                onClick={toggleTheme}
                className="h-9 w-9 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] text-[var(--his-text-muted)] hover:text-[var(--his-primary-deep)] hover:bg-[var(--his-primary-soft)] inline-flex items-center justify-center transition-colors cursor-pointer"
                aria-label={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
                title={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง (Light Mode)' : 'เปลี่ยนเป็นโหมดมืด (Dark Mode)'}
              >
                {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              {/* User Profile Dropdown */}
              <div className="relative" ref={profileMenuRef}>
                <button
                  type="button"
                  onClick={() => setProfileMenuOpen((o) => !o)}
                  className="h-9 pl-2.5 pr-2 rounded-lg border border-[var(--his-border)] bg-[var(--his-surface)] hover:bg-[var(--his-surface-2)] inline-flex items-center gap-2 transition-colors cursor-pointer"
                  aria-expanded={profileMenuOpen}
                  aria-label="เมนูบัญชีผู้ใช้"
                >
                  <div className="w-6 h-6 rounded-md bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)] flex items-center justify-center shrink-0">
                    <UserIcon className="w-3.5 h-3.5" />
                  </div>
                  <div className="hidden md:flex items-center gap-2 text-[13px] whitespace-nowrap">
                    <span className="font-semibold text-[var(--his-text)] max-w-[160px] truncate">
                      {user.displayName}
                    </span>
                    <span aria-hidden="true" className="text-[var(--his-border)]">
                      ·
                    </span>
                    <RoleLabel role={user.role} />
                  </div>
                  <ChevronDown className="w-3.5 h-3.5 text-[var(--his-text-muted)] shrink-0" />
                </button>

                {profileMenuOpen && (
                  <div className="absolute right-0 mt-2 w-64 rounded-xl bg-[var(--his-surface)] border border-[var(--his-border)] shadow-xl z-50 overflow-hidden iw-slide-up">
                    <div className="px-4 py-3 border-b border-[var(--his-border)] bg-[var(--his-surface-2)]">
                      <div className="text-[13.5px] font-bold text-[var(--his-text)] truncate">
                        {user.displayName}
                      </div>
                      <div className="text-[12px] text-[var(--his-text-muted)] mt-0.5 flex items-center justify-between gap-2">
                        <span className="font-mono">{user.username}</span>
                        <RoleLabel role={user.role} />
                      </div>
                      {user.approvedPersonId && (
                        <div className="text-[11.5px] text-[var(--his-text-muted)] mt-1 font-mono">
                          รหัสบุคลากร: {user.approvedPersonId}
                        </div>
                      )}
                    </div>
                    <div className="p-1.5 space-y-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          toggleTheme();
                          setProfileMenuOpen(false);
                        }}
                        className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--his-text)] hover:bg-[var(--his-surface-2)] flex items-center gap-2.5 cursor-pointer"
                      >
                        {theme === 'dark' ? (
                          <Sun className="w-4 h-4 text-[var(--his-warning)]" />
                        ) : (
                          <Moon className="w-4 h-4 text-[var(--his-primary)]" />
                        )}
                        <span>{theme === 'dark' ? 'สลับเป็นโหมดสว่าง (Light)' : 'สลับเป็นโหมดมืด (Dark)'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          handleSelectView('workflowGuide');
                          setProfileMenuOpen(false);
                        }}
                        className="w-full px-3 py-2 rounded-lg text-left text-[13px] text-[var(--his-text)] hover:bg-[var(--his-surface-2)] flex items-center gap-2.5 cursor-pointer"
                      >
                        <Compass className="w-4 h-4 text-[var(--his-primary)]" />
                        <span>ขั้นตอนการทำงานและคู่มือ</span>
                      </button>
                      <div className="my-1 border-t border-[var(--his-border)]" />
                      <button
                        type="button"
                        onClick={() => {
                          setProfileMenuOpen(false);
                          setLogoutConfirmOpen(true);
                        }}
                        className="w-full px-3 py-2 rounded-lg text-left text-[13px] font-semibold text-[var(--his-danger)] hover:bg-[var(--his-danger-soft)] flex items-center gap-2.5 cursor-pointer"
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

          {/* Main Content Viewport */}
          <main className="flex-1 px-4 sm:px-6 lg:px-8 py-5 sm:py-6 pb-24 lg:pb-10 max-w-[1440px] w-full mx-auto min-w-0">
            <Suspense fallback={<WorkspaceLoadingFallback />}>
              {activeView === 'dashboard' && (
                <DashboardView user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'myAttendance' && (
                <MyAttendanceView user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'personnel' && (
                <PersonnelView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'shifts' && (
                <ShiftsView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'hrAttendance' && (
                <HrAttendanceView mode="management" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'attendanceReview' && (
                <HrAttendanceView mode="review" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'rawScans' && (
                <RawScansView mode="rawScans" user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'scanners' && (
                <RawScansView mode="scanners" user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'reports' && (
                <ReportsView mode="reports" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'hosofficePush' && (
                <ReportsView mode="hosofficePush" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'adminUsers' && (
                <AdminViews mode="users" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'systemLogs' && (
                <AdminViews mode="auditLogs" userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'deployment' && (
                <AdminViews
                  mode="deployment"
                  userRole={user.role}
                  onNavigate={handleSelectView}
                  onNotificationChange={handleNotificationChange}
                />
              )}
              {activeView === 'workflowGuide' && (
                <WorkflowGuideView user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'userManual' && (
                <UserManualView user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'hrWorkCenter' && (
                <HrWorkCenterView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'completeness' && (
                <CompletenessView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'monthlyClosing' && (
                <MonthlyClosingView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'systemHealth' && (
                <SystemHealthView userRole={user.role} onNavigate={handleSelectView} />
              )}
              {activeView === 'automation' && (
                <AutomationCenterView user={user} onNavigate={handleSelectView} />
              )}
            </Suspense>
          </main>
        </div>

        {/* Mobile & Tablet Compact Bottom Quick-Access Bar */}
        <nav
          aria-label="แถบเมนูลัดสำหรับมือถือ"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[var(--his-surface)]/95 backdrop-blur-md border-t border-[var(--his-border)] px-2 py-1.5"
        >
          <div className="grid grid-cols-5 gap-1 max-w-md mx-auto">
            {isStaffOrAdmin ? (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectView('dashboard')}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    activeView === 'dashboard'
                      ? 'bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)]'
                      : 'text-[var(--his-text-muted)] hover:text-[var(--his-text)]'
                  }`}
                >
                  <LayoutDashboard className="w-4.5 h-4.5 mb-0.5" />
                  <span className="truncate w-full text-center">ภาพรวม</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('attendanceReview')}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    activeView === 'attendanceReview' || activeView === 'hrAttendance'
                      ? 'bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)]'
                      : 'text-[var(--his-text-muted)] hover:text-[var(--his-text)]'
                  }`}
                >
                  <UserCheck className="w-4.5 h-4.5 mb-0.5" />
                  <span className="truncate w-full text-center">ตรวจเวลา</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('myAttendance')}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    activeView === 'myAttendance'
                      ? 'bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)]'
                      : 'text-[var(--his-text-muted)] hover:text-[var(--his-text)]'
                  }`}
                >
                  <Clock className="w-4.5 h-4.5 mb-0.5" />
                  <span className="truncate w-full text-center">เวลาของฉัน</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectView('shifts')}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    activeView === 'shifts'
                      ? 'bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)]'
                      : 'text-[var(--his-text-muted)] hover:text-[var(--his-text)]'
                  }`}
                >
                  <CalendarDays className="w-4.5 h-4.5 mb-0.5" />
                  <span className="truncate w-full text-center">ตารางเวร</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    mobileMenuOpen
                      ? 'bg-[var(--his-primary)] text-white'
                      : 'text-[var(--his-primary-deep)] bg-[var(--his-primary-soft)]'
                  }`}
                >
                  <Grid className="w-4.5 h-4.5 mb-0.5" />
                  <span className="truncate w-full text-center">เมนูทั้งหมด</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectView('myAttendance')}
                  className={`col-span-3 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-[13px] font-semibold transition-colors ${
                    activeView === 'myAttendance'
                      ? 'bg-[var(--his-primary-soft)] text-[var(--his-primary-deep)]'
                      : 'text-[var(--his-text-muted)] hover:text-[var(--his-text)]'
                  }`}
                >
                  <Clock className="w-4.5 h-4.5" />
                  <span>เวลาปฏิบัติงานของฉัน</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  className="col-span-2 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-[13px] font-semibold text-[var(--his-primary-deep)] bg-[var(--his-primary-soft)]"
                >
                  <Grid className="w-4.5 h-4.5" />
                  <span>เมนู / คู่มือ</span>
                </button>
              </>
            )}
          </div>
        </nav>

        {/* Global Search Modal (Ctrl+K) */}
        <GlobalSearchModal
          open={globalSearchOpen}
          userRole={user.role}
          onClose={() => setGlobalSearchOpen(false)}
          onNavigate={handleSelectView}
        />

        <ConfirmDialog
          open={logoutConfirmOpen}
          onCancel={() => !loggingOut && setLogoutConfirmOpen(false)}
          onConfirm={handleLogout}
          title="ยืนยันการออกจากระบบ"
          description={`ต้องการออกจากระบบในชื่อบัญชี "${user.displayName}" ใช่หรือไม่?`}
          confirmLabel={loggingOut ? 'กำลังออกจากระบบ...' : 'ออกจากระบบ'}
          cancelLabel="ใช้งานต่อ"
          variant="primary"
          loading={loggingOut}
        />
      </div>
    </ToastProvider>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AppShell />
    </ThemeProvider>
  );
}
