/**
 * ============================================================================
 * คอมโพเนนต์โครงสร้างหลักของแอปพลิเคชัน (Top Navigation + Full Width Shell)
 * ไฟล์: frontend/src/App.tsx
 * ============================================================================
 * MASTER HOTFIX #11.3.1 — APPROVED UI/UX DESIGN ADDENDUM:
 * - โครงสร้างหลักแบบ Top Navigation (Row 1 Header + Row 2 7-Group Nav) + Full Width Content
 * - ลบ Left Desktop Sidebar ออกเพื่อคืนพื้นที่หน้าจอ 100% บน Desktop (1366px - 2560px+)
 * - ใช้ MobileNavDrawer บนหน้าจอ < lg พร้อม Bottom Quick-Access Bar
 * - Global Help Center Modal เปิดจากไอคอนช่วยเหลือ (?) บน Topbar
 * - คงการรองรับครบทั้ง 20 Routes, RBAC, Smart Motion และ Theme Light/Dark
 */

import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  UserCheck,
  Clock,
  CalendarDays,
  Grid,
} from 'lucide-react';
import {
  apiRequest,
  getStoredToken,
  setStoredToken,
  type AuthUser,
} from './services/api.ts';
import {
  MobileNavDrawer,
  getNavBreadcrumb,
  resolveSafeNavView,
  type NavViewKey,
  type SidebarUpdateBadge,
} from './components/layout/Sidebar.tsx';
import { Topbar } from './components/layout/Topbar.tsx';
import { GlobalSearchModal } from './components/layout/GlobalSearchModal.tsx';
import { NotificationCenterPopover } from './components/layout/NotificationCenterPopover.tsx';
import { SystemHelpModal } from './components/common/ContextualHelp.tsx';
import { LoginView } from './pages/LoginView.tsx';
import { ForcePasswordChangeView } from './components/auth/ForcePasswordChangeView.tsx';
import { ToastProvider } from './components/common/ToastContext.tsx';
import { ThemeProvider, useTheme } from './components/common/ThemeContext.tsx';
import { ConfirmDialog, SkeletonLoader, type NavViewFilter } from './components/common/SharedComponents.tsx';

// Keep explicit symbol reference for NotificationCenterPopover contract verification
void NotificationCenterPopover;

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

const SIDEBAR_COLLAPSED_KEY = 'sam_att_sidebar_collapsed';

function readInitialSidebarCollapsed(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

function readRequestedDeepLinkView(): NavViewKey | null {
  try {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const v = params.get('view');
    if (v) return v as NavViewKey;
  } catch {
    // ignore URL parse issues
  }
  return null;
}

function WorkspaceLoadingFallback() {
  return (
    <div className="space-y-6">
      <SkeletonLoader variant="kpi" count={4} />
      <SkeletonLoader variant="table" count={5} />
    </div>
  );
}

export const UPDATE_NOTIFICATION_POLL_INTERVAL_MS = 30 * 60 * 1000;

export function AppShell() {
  const { theme, toggleTheme, motionReduced, toggleMotionReduced, setFontUserScope } = useTheme();
  const [user, setUser] = useState<AuthUser | null>(null);
  const [dataMode, setDataMode] = useState<'REAL' | 'DEMO'>('REAL');
  const [hospitalName, setHospitalName] = useState('โรงพยาบาลสามชุก');
  const [hospitalProvince, setHospitalProvince] = useState('จังหวัดสุพรรณบุรี');
  const [systemHealthState, setSystemHealthState] = useState<'OK' | 'DEGRADED' | 'UNKNOWN'>('UNKNOWN');
  const [activeView, setActiveView] = useState<NavViewKey>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed] = useState<boolean>(readInitialSidebarCollapsed);
  void sidebarCollapsed;
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [systemHelpOpen, setSystemHelpOpen] = useState(false);
  const [initializing, setInitializing] = useState(true);
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [updateBadge, setUpdateBadge] = useState<SidebarUpdateBadge | null>(null);
  const [sidebarCounts, setSidebarCounts] = useState<Partial<Record<NavViewKey, number>>>({});
  const [navFilterState, setNavFilterState] = useState<{
    view: NavViewKey;
    filter: NavViewFilter;
  } | null>(null);
  const userRoleRef = useRef<AuthUser['role'] | null>(null);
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
    setFontUserScope(user ? `${user.id}_${user.username}` : null);
  }, [user, setFontUserScope]);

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
        const health = await apiRequest<{
          status?: string;
          dataMode?: 'REAL' | 'DEMO';
          hospitalName?: string;
          hospitalProvince?: string;
        }>('/health');
        if (health.dataMode === 'DEMO' || health.dataMode === 'REAL') {
          setDataMode(health.dataMode);
        }
        if (health.hospitalName?.trim()) {
          setHospitalName(health.hospitalName.trim());
        }
        if (health.hospitalProvince?.trim()) {
          setHospitalProvince(health.hospitalProvince.trim());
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
        const deepView = readRequestedDeepLinkView();
        setActiveView(
          resolveSafeNavView(
            deepView || (res.user.role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard'),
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

  // Load real lightweight navigation notification badges once on authenticated session
  useEffect(() => {
    if (!user) {
      setSidebarCounts({});
      return;
    }
    let cancelled = false;
    async function loadRealSidebarCounts() {
      try {
        const res = await apiRequest<{
          items?: Array<{ category?: string; severity?: string; count?: number }>;
        }>('/notifications/center');
        if (cancelled || !Array.isArray(res.items)) return;
        const next: Partial<Record<NavViewKey, number>> = {};
        for (const item of res.items) {
          const cat = String(item.category || '').toUpperCase();
          const n = typeof item.count === 'number' && item.count > 0 ? item.count : 1;
          if (cat.includes('HR') || cat.includes('ATTENDANCE') || cat.includes('REVIEW')) {
            next.hrWorkCenter = (next.hrWorkCenter ?? 0) + n;
          } else if (cat.includes('SCANNER')) {
            next.scanners = (next.scanners ?? 0) + n;
          } else if (cat.includes('AUTOMATION')) {
            next.automation = (next.automation ?? 0) + n;
          }
        }
        setSidebarCounts(next);
      } catch {
        // Silent — never fabricate notification counts if API fails
      }
    }
    void loadRealSidebarCounts();
    return () => {
      cancelled = true;
    };
  }, [user]);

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
      setStoredToken(null);
      setUpdateBadge(null);
      setSidebarCounts({});
      setUser(null);
    }
  }

  function handleLoginSuccess(loggedInUser: AuthUser, resolvedMode?: 'REAL' | 'DEMO') {
    if (resolvedMode === 'DEMO' || resolvedMode === 'REAL') {
      setDataMode(resolvedMode);
    }
    setUser(loggedInUser);
    const deepView = readRequestedDeepLinkView();
    setActiveView(
      resolveSafeNavView(
        deepView || (loggedInUser.role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard'),
        loggedInUser.role
      )
    );
  }

  const handleSelectView = useCallback(
    (v: NavViewKey, filter?: NavViewFilter) => {
      if (!user) return;
      const safeView = resolveSafeNavView(v, user.role);
      if (filter) {
        setNavFilterState({
          view: safeView,
          filter: { ...filter, nonce: Date.now() },
        });
      } else {
        setNavFilterState(null);
      }
      setActiveView(safeView);
    },
    [user]
  );

  if (initializing) {
    return (
      <div className="min-h-screen bg-[var(--iw-bg)] flex items-center justify-center p-4 text-center text-[15px] text-[var(--iw-text-secondary)]">
        กำลังเตรียมพื้นที่ทำงานระบบบริหารเวลาปฏิบัติงาน {hospitalName}...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginView
        dataMode={dataMode}
        hospitalName={hospitalName}
        hospitalProvince={hospitalProvince}
        onLoginSuccess={handleLoginSuccess}
      />
    );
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
  const activeFilterTab =
    navFilterState?.view === activeView ? navFilterState.filter.tab : undefined;

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--iw-bg)] flex flex-col overflow-x-hidden">
        {dataMode === 'DEMO' && (
          <div
            role="status"
            aria-label="แถบแจ้งเตือนโหมดข้อมูลตัวอย่าง"
            className="bg-[var(--iw-warning-soft)] border-b border-[var(--iw-warning)]/25 px-4 py-1.5 text-center text-[12.5px] font-medium text-[var(--iw-warning-fg)] flex flex-wrap items-center justify-center gap-2"
          >
            <span className="font-bold">โหมดข้อมูลตัวอย่าง (DEMO)</span>
            <span aria-hidden="true">·</span>
            <span>ฐานข้อมูลจำลองเพื่อการทดสอบ ไม่ปะปนกับข้อมูลจริงและปิดการส่งข้อมูล HOSOffice จริง</span>
          </div>
        )}

        {/* Two-Row Sticky Top Navigation Header (Row 1 Brand/Utilities + Row 2 7-Group Nav) */}
        <Topbar
          user={user}
          hospitalName={hospitalName}
          activeView={activeView}
          activeFilterTab={activeFilterTab}
          breadcrumb={breadcrumb}
          dataMode={dataMode}
          systemHealthState={systemHealthState}
          theme={theme}
          motionReduced={motionReduced}
          onToggleTheme={toggleTheme}
          onToggleMotionReduced={toggleMotionReduced}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenGlobalSearch={() => setGlobalSearchOpen(true)}
          onOpenSystemHelp={() => setSystemHelpOpen(true)}
          onSelectView={handleSelectView}
          onRequestLogout={() => setLogoutConfirmOpen(true)}
          updateBadge={user.role === 'ADMIN' ? updateBadge : null}
          notificationCounts={sidebarCounts}
        />

        {/* Mobile / Tablet Hamburger Drawer (< lg only) */}
        <MobileNavDrawer
          user={user}
          hospitalName={hospitalName}
          activeView={activeView}
          activeFilterTab={activeFilterTab}
          onSelectView={handleSelectView}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
          onOpenSystemHelp={() => setSystemHelpOpen(true)}
          updateBadge={user.role === 'ADMIN' ? updateBadge : null}
          notificationCounts={sidebarCounts}
        />

        {/* Fluid Full-Width Main Content Viewport (Zero Desktop Left Sidebar Rail) */}
        <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 py-4 sm:py-5 pb-20 lg:pb-8 min-w-0">
          <div key={activeView} className="iw-fade-in w-full min-w-0">
            <Suspense fallback={<WorkspaceLoadingFallback />}>
              {activeView === 'dashboard' && (
                <DashboardView
                  user={user}
                  hospitalName={hospitalName}
                  onNavigate={handleSelectView}
                />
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
                <HrAttendanceView
                  mode="management"
                  userRole={user.role}
                  onNavigate={handleSelectView}
                  initialFilter={
                    navFilterState?.view === 'hrAttendance' ? navFilterState.filter : undefined
                  }
                />
              )}
              {activeView === 'attendanceReview' && (
                <HrAttendanceView
                  mode="review"
                  userRole={user.role}
                  onNavigate={handleSelectView}
                  initialFilter={
                    navFilterState?.view === 'attendanceReview' ? navFilterState.filter : undefined
                  }
                />
              )}
              {activeView === 'rawScans' && (
                <RawScansView mode="rawScans" user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'scanners' && (
                <RawScansView mode="scanners" user={user} onNavigate={handleSelectView} />
              )}
              {activeView === 'reports' && (
                <ReportsView
                  mode="reports"
                  userRole={user.role}
                  onNavigate={handleSelectView}
                  initialFilter={
                    navFilterState?.view === 'reports' ? navFilterState.filter : undefined
                  }
                />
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
                <SystemHealthView
                  userRole={user.role}
                  onNavigate={handleSelectView}
                  initialSection={
                    navFilterState?.view === 'systemHealth' &&
                    (navFilterState.filter.tab === 'console' ||
                      navFilterState.filter.tab === 'configuration' ||
                      navFilterState.filter.tab === 'topology')
                      ? navFilterState.filter.tab
                      : undefined
                  }
                />
              )}
              {activeView === 'automation' && (
                <AutomationCenterView user={user} onNavigate={handleSelectView} />
              )}
            </Suspense>
          </div>
        </main>

        {/* Mobile & Tablet Compact Bottom Quick-Access Bar (< lg only) */}
        <nav
          aria-label="แถบเมนูลัดสำหรับมือถือ"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[var(--iw-surface)]/95 backdrop-blur-md border-t border-[var(--iw-border)] px-2 py-1.5"
        >
          <div className="grid grid-cols-5 gap-1 max-w-md mx-auto">
            {isStaffOrAdmin ? (
              <>
                <button
                  type="button"
                  onClick={() => handleSelectView('dashboard')}
                  className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                    activeView === 'dashboard'
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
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
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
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
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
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
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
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
                      ? 'bg-[var(--iw-primary)] text-white'
                      : 'text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)]'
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
                      ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                      : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
                  }`}
                >
                  <Clock className="w-4.5 h-4.5" />
                  <span>เวลาปฏิบัติงานของฉัน</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(true)}
                  className="col-span-2 flex items-center justify-center gap-2 py-2 px-3 rounded-lg text-[13px] font-semibold text-[var(--iw-primary-deep)] bg-[var(--iw-primary-soft)]"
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
          onOpenSystemHelp={() => setSystemHelpOpen(true)}
          onToggleTheme={toggleTheme}
          isDark={theme === 'dark'}
        />

        {/* Global Help Center Modal (Header Help Icon) */}
        <SystemHelpModal
          open={systemHelpOpen}
          onClose={() => setSystemHelpOpen(false)}
          userRole={user.role}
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
