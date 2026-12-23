/**
 * ============================================================================
 * คอมโพเนนต์โครงสร้างหลักของแอปพลิเคชัน (Top Navigation + Full Width Shell)
 * ไฟล์: frontend/src/App.tsx
 * ============================================================================
 * MASTER UX/UI & WORKFLOW SIMPLIFICATION V1.3 + ADDENDUM:
 * - เมนูหลักบน Desktop เหลือ 5 กลุ่มตามสิทธิ์ 4 ระดับ (ADMIN, HR, Dept-Submit User, Standard User)
 * - ศูนย์ปฏิบัติงาน HR ครบวงจร 7 แท็บ (HrWorkspaceView)
 * - ศูนย์จัดการระบบเฉพาะ ADMIN (SystemManagementWorkspaceView)
 * - พอร์ทัลส่งข้อมูลตารางเวรหน่วยงานเฉพาะทาง (/shift-submit และ /Sam_Att/shift-submit)
 * - ทางเข้า Preview Sandbox ใน Non-Production เท่านั้น (ไม่เชื่อมต่อ Production DB)
 */

import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Briefcase,
  Clock,
  CalendarDays,
  Grid,
  FlaskConical,
  ArrowLeft,
  Database,
} from 'lucide-react';
import {
  apiRequest,
  getStoredToken,
  setStoredToken,
  type AuthUser,
} from './services/api.ts';
import {
  enterPreviewSandbox,
  exitPreviewSandbox,
  getActivePreviewRoleKey,
  setPreviewEnvironmentContext,
  switchPreviewRole,
  type PreviewModeKind,
  type PreviewRoleKey,
} from './services/previewSandbox.ts';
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
import { DepartmentShiftPortalPage } from './components/portal/DepartmentShiftPortalPage.tsx';
import { ToastProvider } from './components/common/ToastContext.tsx';
import { ThemeProvider, useTheme } from './components/common/ThemeContext.tsx';
import { ConfirmDialog, SkeletonLoader, type NavViewFilter } from './components/common/SharedComponents.tsx';
import {
  resolveHrTabFromFilterOrView,
  resolveAttendanceSubTabFromView,
} from './pages/HrWorkspaceView.tsx';
import { resolveSystemTabFromView } from './pages/SystemManagementWorkspaceView.tsx';

// Keep explicit symbol reference for NotificationCenterPopover contract verification
void NotificationCenterPopover;

const DashboardView = lazy(() =>
  import('./pages/DashboardView.tsx').then((m) => ({ default: m.DashboardView }))
);
const MyAttendanceView = lazy(() =>
  import('./pages/MyAttendanceView.tsx').then((m) => ({ default: m.MyAttendanceView }))
);
const ShiftsView = lazy(() =>
  import('./pages/ShiftsView.tsx').then((m) => ({ default: m.ShiftsView }))
);
const HrWorkspaceView = lazy(() =>
  import('./pages/HrWorkspaceView.tsx').then((m) => ({ default: m.HrWorkspaceView }))
);
const SystemManagementWorkspaceView = lazy(() =>
  import('./pages/SystemManagementWorkspaceView.tsx').then((m) => ({
    default: m.SystemManagementWorkspaceView,
  }))
);
const WorkflowGuideView = lazy(() =>
  import('./pages/WorkflowGuideView.tsx').then((m) => ({ default: m.WorkflowGuideView }))
);
const UserManualView = lazy(() =>
  import('./pages/UserManualView.tsx').then((m) => ({ default: m.UserManualView }))
);
const DevMockDataCenterModal = lazy(() =>
  import('./components/dev/DevMockDataCenterModal.tsx').then((m) => ({
    default: m.DevMockDataCenterModal,
  }))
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

function readRequestedDeepLinkTab(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const t = params.get('tab');
    return t ? t.trim() : null;
  } catch {
    return null;
  }
}

function syncUrlQueryForView(view: NavViewKey, filter?: NavViewFilter) {
  try {
    if (typeof window === 'undefined') return;
    if (isShiftSubmitPortalPath()) return;
    const url = new URL(window.location.href);
    url.searchParams.set('view', view);
    if (filter?.tab) {
      url.searchParams.set('tab', filter.tab);
    } else {
      url.searchParams.delete('tab');
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // ignore URL history error
  }
}

function isShiftSubmitPortalPath(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const p = window.location.pathname || '';
    return /^(?:\/Sam_Att)?\/shift-submit(?:\/|$)/i.test(p);
  } catch {
    return false;
  }
}

function resolveRelativePortalPath(): string {
  try {
    if (typeof window === 'undefined') return '/shift-submit';
    const p = window.location.pathname || '';
    return p.startsWith('/Sam_Att') ? '/Sam_Att/shift-submit' : '/shift-submit';
  } catch {
    return '/shift-submit';
  }
}

function resolveRelativeAppRootPath(): string {
  try {
    if (typeof window === 'undefined') return '/Sam_Att/';
    const p = window.location.pathname || '';
    return p.startsWith('/Sam_Att') ? '/Sam_Att/' : '/';
  } catch {
    return '/Sam_Att/';
  }
}

function readRequestedPreviewParam(): PreviewModeKind | null {
  try {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('preview');
    if (mode === 'dept-shift') return 'DEPT_SHIFT';
    if (mode === 'hr-workspace') return 'HR_WORKSPACE';
  } catch {
    // ignore
  }
  return null;
}

function getCanSubmitDepartmentShift(u: AuthUser | null): boolean {
  return Boolean(u?.canSubmitDepartmentShift && u?.departmentSubmitEligibility?.allowed);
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
  const [isProductionRuntime, setIsProductionRuntime] = useState<boolean>(true);
  const [previewModeAvailable, setPreviewModeAvailable] = useState<boolean>(false);
  const [activePreviewMode, setActivePreviewMode] = useState<PreviewModeKind | null>(null);
  const [isPortalRoute, setIsPortalRoute] = useState<boolean>(isShiftSubmitPortalPath);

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
  const [activePreviewRoleKey, setActivePreviewRoleKey] = useState<PreviewRoleKey>('RESPONSIBLE_STAFF');
  const [mockCenterOpen, setMockCenterOpen] = useState(false);
  const [mockVersion, setMockVersion] = useState(0);
  const userRoleRef = useRef<AuthUser['role'] | null>(null);
  const notificationAbortRef = useRef<AbortController | null>(null);
  const inFlightNotificationRef = useRef<Promise<void> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const handlePopState = () => {
      setIsPortalRoute(isShiftSubmitPortalPath());
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      mountedRef.current = false;
      window.removeEventListener('popstate', handlePopState);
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
    if (!user || isPortalRoute || activePreviewMode === 'DEPT_SHIFT') return;
    function onKeyDown(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setGlobalSearchOpen((open) => !open);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [user, isPortalRoute, activePreviewMode]);

  // ปิดการเข้าถึงเส้นทางหน้าตั้งค่าระบบหรือตรวจสอบสถานะการเชื่อมต่อเดิมหากผู้ใช้พิมพ์ URL/Hash โดยตรง
  useEffect(() => {
    const rawPath = window.location.pathname || '';
    const rawHash = window.location.hash || '';
    const isBlockedSettingsUrl =
      /(?:^|\/)(settings|connection-status|connections)(?:\/|$)/i.test(rawPath) ||
      /^#\/?(settings|connection-status|connections)(?:\/|$)/i.test(rawHash);
    if (isBlockedSettingsUrl) {
      window.history.replaceState(null, '', resolveRelativeAppRootPath());
    }
  }, []);

  useEffect(() => {
    async function restoreSession() {
      let resolvedProd = true;
      let resolvedPreviewAllowed = false;
      try {
        const health = await apiRequest<{
          status?: string;
          dataMode?: 'REAL' | 'DEMO';
          isProduction?: boolean;
          previewModeAvailable?: boolean;
          hospitalName?: string;
          hospitalProvince?: string;
        }>('/health');
        if (health.dataMode === 'DEMO' || health.dataMode === 'REAL') {
          setDataMode(health.dataMode);
        }
        resolvedProd = health.isProduction !== false;
        resolvedPreviewAllowed = Boolean(health.previewModeAvailable && !resolvedProd);
        setIsProductionRuntime(resolvedProd);
        setPreviewModeAvailable(resolvedPreviewAllowed);
        setPreviewEnvironmentContext({
          isProduction: resolvedProd,
          previewModeAvailable: resolvedPreviewAllowed,
          source: 'API_HEALTH',
        });

        if (health.hospitalName?.trim()) {
          setHospitalName(health.hospitalName.trim());
        }
        if (health.hospitalProvince?.trim()) {
          setHospitalProvince(health.hospitalProvince.trim());
        }
        setSystemHealthState(health.status === 'OK' ? 'OK' : 'DEGRADED');
      } catch {
        setPreviewEnvironmentContext({
          isProduction: true,
          previewModeAvailable: false,
          source: 'HEALTH_FAILED_FAIL_CLOSED',
        });
        setSystemHealthState('DEGRADED');
      }

      // Preview query auto-launch ONLY in Non-Production when explicitly allowed
      const requestedPreview = readRequestedPreviewParam();
      if (requestedPreview && resolvedPreviewAllowed && !resolvedProd) {
        const previewUser = enterPreviewSandbox(requestedPreview);
        setActivePreviewMode(requestedPreview);
        setActivePreviewRoleKey(getActivePreviewRoleKey());
        setUser(previewUser);
        if (requestedPreview === 'DEPT_SHIFT') {
          setIsPortalRoute(true);
        } else {
          setIsPortalRoute(false);
          const deepView = readRequestedDeepLinkView();
          const deepTab = readRequestedDeepLinkTab();
          const safeView = resolveSafeNavView(deepView || 'hrWorkCenter', previewUser.role, {
            canSubmitDepartmentShift: getCanSubmitDepartmentShift(previewUser),
          });
          setActiveView(safeView);
          if (deepTab) {
            setNavFilterState({ view: safeView, filter: { tab: deepTab, nonce: Date.now() } });
          }
          if (deepView) {
            syncUrlQueryForView(safeView, deepTab ? { tab: deepTab } : undefined);
          }
        }
        setInitializing(false);
        return;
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
        const deepTab = readRequestedDeepLinkTab();
        const safeView = resolveSafeNavView(deepView || 'dashboard', res.user.role, {
          canSubmitDepartmentShift: getCanSubmitDepartmentShift(res.user),
        });
        setActiveView(safeView);
        if (deepTab) {
          setNavFilterState({ view: safeView, filter: { tab: deepTab, nonce: Date.now() } });
        }
        if (deepView) {
          syncUrlQueryForView(safeView, deepTab ? { tab: deepTab } : undefined);
        }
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
    if (!user || activePreviewMode) {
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
        // Silent
      }
    }
    void loadRealSidebarCounts();
    return () => {
      cancelled = true;
    };
  }, [user, activePreviewMode]);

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
      if (role !== 'ADMIN' || activePreviewMode) {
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
    [applyUpdateBadge, activePreviewMode]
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
    if (userId && userRole === 'ADMIN' && !activePreviewMode) {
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
  }, [userId, userRole, activePreviewMode, applyUpdateBadge, refreshAdminUpdateNotification]);

  async function handleLogout() {
    setLoggingOut(true);
    try {
      if (!activePreviewMode) {
        await apiRequest('/auth/logout', { method: 'POST' });
      }
    } catch {
      // ignore if already expired
    } finally {
      exitPreviewSandbox();
      setActivePreviewMode(null);
      setLoggingOut(false);
      setLogoutConfirmOpen(false);
      setStoredToken(null);
      setUpdateBadge(null);
      setSidebarCounts({});
      setUser(null);
    }
  }

  function handleEnterPreview(kindOrRole: PreviewModeKind | PreviewRoleKey) {
    // Hard guard: never enter preview in production runtime
    if (isProductionRuntime || !previewModeAvailable) {
      return;
    }
    const previewUser = enterPreviewSandbox(kindOrRole);
    const resolvedMode: PreviewModeKind =
      kindOrRole === 'DEPT_SHIFT' || kindOrRole === 'DEPT_SUBMITTER'
        ? 'DEPT_SHIFT'
        : 'HR_WORKSPACE';
    setActivePreviewMode(resolvedMode);
    setActivePreviewRoleKey(getActivePreviewRoleKey());
    setUser(previewUser);
    if (resolvedMode === 'DEPT_SHIFT') {
      const targetUrl = `${resolveRelativePortalPath()}?preview=dept-shift`;
      window.history.pushState(null, '', targetUrl);
      setIsPortalRoute(true);
    } else {
      const targetUrl = `${resolveRelativeAppRootPath()}?preview=hr-workspace`;
      window.history.pushState(null, '', targetUrl);
      setIsPortalRoute(false);
      if (kindOrRole === 'GENERAL_USER') {
        setNavFilterState(null);
        setActiveView('dashboard');
      } else if (kindOrRole === 'ADMIN') {
        setNavFilterState(null);
        setActiveView('dashboard');
      } else {
        setNavFilterState({
          view: 'hrWorkCenter',
          filter: { tab: '01_personnel', nonce: Date.now() },
        });
        setActiveView('hrWorkCenter');
      }
    }
  }

  function handleSwitchPreviewRole(nextRole: PreviewRoleKey) {
    if (isProductionRuntime || !previewModeAvailable || !activePreviewMode) {
      return;
    }
    const nextUser = switchPreviewRole(nextRole);
    setActivePreviewRoleKey(nextRole);
    setUser(nextUser);
    if (nextRole === 'DEPT_SUBMITTER') {
      setActivePreviewMode('DEPT_SHIFT');
      setIsPortalRoute(true);
      window.history.pushState(null, '', `${resolveRelativePortalPath()}?preview=dept-shift`);
    } else {
      setActivePreviewMode('HR_WORKSPACE');
      setIsPortalRoute(false);
      window.history.pushState(null, '', `${resolveRelativeAppRootPath()}?preview=hr-workspace`);
      if (nextRole === 'RESPONSIBLE_STAFF') {
        setNavFilterState({
          view: 'hrWorkCenter',
          filter: { tab: '01_personnel', nonce: Date.now() },
        });
        setActiveView('hrWorkCenter');
      } else {
        setNavFilterState(null);
        setActiveView('dashboard');
      }
    }
    setMockVersion((v) => v + 1);
  }

  function handleExitPreview() {
    exitPreviewSandbox();
    setMockCenterOpen(false);
    setActivePreviewMode(null);
    setUser(null);
    setNavFilterState(null);
    setUpdateBadge(null);
    setSidebarCounts({});
    window.history.pushState(null, '', resolveRelativeAppRootPath());
    setIsPortalRoute(false);
  }

  function handleLoginSuccess(loggedInUser: AuthUser, resolvedMode?: 'REAL' | 'DEMO') {
    exitPreviewSandbox();
    setActivePreviewMode(null);
    if (resolvedMode === 'DEMO' || resolvedMode === 'REAL') {
      setDataMode(resolvedMode);
    }
    setUser(loggedInUser);
    const deepView = readRequestedDeepLinkView();
    const deepTab = readRequestedDeepLinkTab();
    const safeView = resolveSafeNavView(deepView || 'dashboard', loggedInUser.role, {
      canSubmitDepartmentShift: getCanSubmitDepartmentShift(loggedInUser),
    });
    setActiveView(safeView);
    if (deepTab) {
      setNavFilterState({ view: safeView, filter: { tab: deepTab, nonce: Date.now() } });
    }
    if (deepView) {
      syncUrlQueryForView(safeView, deepTab ? { tab: deepTab } : undefined);
    }
  }

  const handleSelectView = useCallback(
    (v: NavViewKey, filter?: NavViewFilter) => {
      if (!user) return;
      const safeView = resolveSafeNavView(v, user.role, {
        canSubmitDepartmentShift: getCanSubmitDepartmentShift(user),
      });
      if (filter) {
        setNavFilterState({
          view: safeView,
          filter: { ...filter, nonce: Date.now() },
        });
      } else {
        setNavFilterState(null);
      }
      setActiveView(safeView);
      syncUrlQueryForView(safeView, filter);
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
        isProduction={isProductionRuntime}
        previewModeAvailable={previewModeAvailable}
        portalMode={isPortalRoute ? 'SHIFT_SUBMIT' : 'MAIN'}
        hospitalName={hospitalName}
        hospitalProvince={hospitalProvince}
        onLoginSuccess={handleLoginSuccess}
        onEnterPreview={handleEnterPreview}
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

  // Dedicated Department Shift Portal Route (/shift-submit or PREVIEW_DEPT_SHIFT)
  if (isPortalRoute || activePreviewMode === 'DEPT_SHIFT') {
    return (
      <ToastProvider>
        <DepartmentShiftPortalPage
          key={`portal-${mockVersion}-${activePreviewRoleKey}`}
          user={user}
          hospitalName={hospitalName}
          hospitalProvince={hospitalProvince}
          theme={theme}
          onToggleTheme={toggleTheme}
          isPreviewMode={activePreviewMode === 'DEPT_SHIFT'}
          activePreviewRoleKey={activePreviewRoleKey}
          onSwitchPreviewRole={!isProductionRuntime && previewModeAvailable ? handleSwitchPreviewRole : undefined}
          onOpenMockCenter={!isProductionRuntime && previewModeAvailable ? () => setMockCenterOpen(true) : undefined}
          onExitPreview={handleExitPreview}
          onRequestLogout={() => setLogoutConfirmOpen(true)}
          onSwitchToMainApp={() => {
            window.history.pushState(null, '', resolveRelativeAppRootPath());
            setIsPortalRoute(false);
          }}
        />
        {!isProductionRuntime && previewModeAvailable && activePreviewMode && (
          <Suspense fallback={null}>
            <DevMockDataCenterModal
              open={mockCenterOpen}
              onClose={() => setMockCenterOpen(false)}
              activeRoleKey={activePreviewRoleKey}
              onSwitchRole={handleSwitchPreviewRole}
              onDatasetMutated={() => setMockVersion((v) => v + 1)}
            />
          </Suspense>
        )}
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
      </ToastProvider>
    );
  }

  const canSubmitDeptShift = getCanSubmitDepartmentShift(user);
  const activeFilterTab =
    navFilterState?.view === activeView ? navFilterState.filter.tab : undefined;
  const breadcrumb = getNavBreadcrumb(activeView, activeFilterTab, user.role);
  const isStaffOrAdmin = user.role === 'ADMIN' || user.role === 'RESPONSIBLE_STAFF';

  const isHrRoute =
    activeView === 'hrWorkCenter' ||
    activeView === 'personnel' ||
    activeView === 'hrAttendance' ||
    activeView === 'completeness' ||
    activeView === 'rawScans' ||
    activeView === 'attendanceReview' ||
    activeView === 'hosofficePush' ||
    activeView === 'monthlyClosing' ||
    activeView === 'reports' ||
    (activeView === 'scanners' && user.role === 'RESPONSIBLE_STAFF');

  const isSystemAdminRoute =
    user.role === 'ADMIN' &&
    (activeView === 'systemHealth' ||
      activeView === 'adminUsers' ||
      activeView === 'automation' ||
      activeView === 'systemLogs' ||
      activeView === 'deployment' ||
      activeView === 'scanners');

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[var(--iw-bg)] flex flex-col overflow-x-hidden">
        {activePreviewMode === 'HR_WORKSPACE' && !isProductionRuntime && previewModeAvailable && (
          <div
            role="status"
            data-testid="preview-mode-banner"
            className="bg-[var(--iw-primary-soft)] border-b border-[var(--iw-primary)]/25 px-4 py-2 text-[12.5px] font-medium text-[var(--iw-primary-deep)] flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
              <span>
                <strong>โหมดทดลองใช้งาน (Preview Sandbox)</strong> · ข้อมูลจำลองเชื่อมโยงทุกโมดูล (ไม่เชื่อมต่อ Production)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="สลับบทบาททดลองใช้งาน"
                data-testid="preview-role-switcher"
                value={activePreviewRoleKey}
                onChange={(e) => handleSwitchPreviewRole(e.target.value as PreviewRoleKey)}
                className="ent-input h-8 !py-0 px-2.5 text-[12px] font-semibold bg-[var(--iw-surface)]"
              >
                <option value="ADMIN">บทบาท: ADMIN (ผู้ดูแลระบบ)</option>
                <option value="RESPONSIBLE_STAFF">บทบาท: HR (RESPONSIBLE_STAFF)</option>
                <option value="DEPT_SUBMITTER">บทบาท: ผู้ส่งเวรหน่วยงาน (Portal)</option>
                <option value="GENERAL_USER">บทบาท: ผู้ใช้ทั่วไป (GENERAL_USER)</option>
              </select>
              <button
                type="button"
                onClick={() => setMockCenterOpen(true)}
                data-testid="open-dev-mock-center-btn"
                className="ent-btn-secondary h-8 px-3 text-[12px]"
              >
                <Database className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>Dev Mock Data Center</span>
              </button>
              <button
                type="button"
                onClick={handleExitPreview}
                data-testid="exit-preview-btn"
                className="ent-btn-secondary h-8 px-3 text-[12px]"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>กลับหน้าเข้าสู่ระบบ</span>
              </button>
            </div>
          </div>
        )}

        {!activePreviewMode && dataMode === 'DEMO' && (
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

        {/* Two-Row Sticky Top Navigation Header (Row 1 Brand/Utilities + Row 2 5-Group Nav) */}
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

        {/* Fluid Full-Width Main Content Viewport */}
        <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 py-4 sm:py-5 pb-20 lg:pb-8 min-w-0">
          <div
            key={`${isSystemAdminRoute ? 'system-workspace' : isHrRoute ? 'hr-workspace' : activeView}-${mockVersion}-${activePreviewRoleKey}`}
            className="iw-fade-in w-full min-w-0"
          >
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
              {activeView === 'shifts' && (
                <ShiftsView
                  user={user}
                  userRole={user.role}
                  initialTab={user.role === 'GENERAL_USER' ? undefined : 'SUBMISSIONS_HR'}
                  onNavigate={handleSelectView}
                />
              )}
              {isHrRoute && (
                <HrWorkspaceView
                  user={user}
                  initialTab={resolveHrTabFromFilterOrView(activeView, activeFilterTab)}
                  initialAttendanceSubTab={resolveAttendanceSubTabFromView(
                    activeView,
                    activeFilterTab
                  )}
                  filter={navFilterState?.view === activeView ? navFilterState.filter : undefined}
                  onNavigate={handleSelectView}
                />
              )}
              {isSystemAdminRoute && (
                <SystemManagementWorkspaceView
                  user={user}
                  initialTab={resolveSystemTabFromView(activeView)}
                  initialSystemSection={
                    navFilterState?.view === 'systemHealth' &&
                    (navFilterState.filter.tab === 'console' ||
                      navFilterState.filter.tab === 'configuration' ||
                      navFilterState.filter.tab === 'topology')
                      ? navFilterState.filter.tab
                      : undefined
                  }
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
            </Suspense>
          </div>
        </main>

        {/* Mobile & Tablet Compact Bottom Quick-Access Bar (< lg only) */}
        <nav
          aria-label="แถบเมนูลัดสำหรับมือถือ"
          className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-[var(--iw-surface)]/95 backdrop-blur-md border-t border-[var(--iw-border)] px-2 py-1.5"
        >
          <div className="grid grid-cols-5 gap-1 max-w-md mx-auto">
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
              <span className="truncate w-full text-center">หน้าหลัก</span>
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
              <span className="truncate w-full text-center">ลงเวลา</span>
            </button>

            {isStaffOrAdmin || canSubmitDeptShift ? (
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
            ) : (
              <div />
            )}

            {isStaffOrAdmin ? (
              <button
                type="button"
                onClick={() => handleSelectView('hrWorkCenter', { tab: '01_personnel' })}
                className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg text-[11.5px] font-semibold transition-colors ${
                  isHrRoute
                    ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)]'
                    : 'text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)]'
                }`}
              >
                <Briefcase className="w-4.5 h-4.5 mb-0.5" />
                <span className="truncate w-full text-center">งาน HR</span>
              </button>
            ) : (
              <div />
            )}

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
          </div>
        </nav>

        {/* Global Search Modal (Ctrl+K) */}
        <GlobalSearchModal
          open={globalSearchOpen}
          userRole={user.role}
          canSubmitDepartmentShift={canSubmitDeptShift}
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
          canSubmitDepartmentShift={canSubmitDeptShift}
          onNavigate={handleSelectView}
        />

        {!isProductionRuntime && previewModeAvailable && activePreviewMode && (
          <Suspense fallback={null}>
            <DevMockDataCenterModal
              open={mockCenterOpen}
              onClose={() => setMockCenterOpen(false)}
              activeRoleKey={activePreviewRoleKey}
              onSwitchRole={handleSwitchPreviewRole}
              onDatasetMutated={() => setMockVersion((v) => v + 1)}
            />
          </Suspense>
        )}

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
