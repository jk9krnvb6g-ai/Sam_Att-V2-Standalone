/**
 * ============================================================================
 * MASTER UX/UI & WORKFLOW SIMPLIFICATION V1.3 + ADDENDUM — ACCEPTANCE TEST SUITE
 * ไฟล์: backend/tests/v13-final-navigation-hr-workspace.test.ts
 * ============================================================================
 * ตรวจสอบครบถ้วนตามข้อกำหนด V1.3 & Addendum:
 * 1. เมนูหลัก 5 กลุ่ม (TOP_NAV_GROUPS) + ระบบสิทธิ์ 4 ระดับ (5 / 4 / 3 / 2 กลุ่ม)
 * 2. Unified 7-Tab HR Workspace (01 — บุคลากร ถึง 07 — รายงาน)
 * 3. การแยก Operational Scanner Sync (HR) ออกจาก Scanner Config (ADMIN) ทั้ง UI & API
 * 4. ศูนย์จัดการระบบเฉพาะ ADMIN (SystemManagementWorkspaceView + Automation ADMIN-only)
 * 5. Department Shift Portal (/shift-submit) ไม่มีเมนูหลัก + ตรวจสิทธิ์จาก Backend
 * 6. Preview Sandbox บน Login เฉพาะ Non-Production (!isProduction && previewModeAvailable)
 *    และไม่มีการ Hardcode Production IP (10.2.0.23) ใน Frontend
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DB_FILE = path.join(
  os.tmpdir(),
  `sam_att_v13_nav_hr_${process.pid}_${Date.now()}.sqlite`
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_FILE;
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.JWT_SECRET = 'v13-final-navigation-hr-workspace-secret-2026';
process.env.SCANNER_SYNC_ENABLED = 'false';
process.env.SCANNER_AUTO_SCHEDULER_ENABLED = 'false';
process.env.HOSOFFICE_DB_HOST = 'CHANGE_ME';
process.env.HOSOFFICE_DB_PASSWORD = 'CHANGE_ME';

import { createExpressApp } from '../src/app.ts';
import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  seedBaselineAndSyntheticData,
} from '../src/database/adapter.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import {
  TOP_NAV_GROUPS,
  getNavBreadcrumb,
  getVisibleTopNavGroups,
  resolveActiveTopNavGroupId,
  resolveSafeNavView,
} from '../../frontend/src/components/layout/Sidebar.tsx';
import {
  HR_WORKSPACE_TABS,
  resolveHrTabFromFilterOrView,
  resolveAttendanceSubTabFromView,
} from '../../frontend/src/pages/HrWorkspaceView.tsx';
import {
  resolveSystemTabFromView,
  resolveViewFromSystemTab,
} from '../../frontend/src/pages/SystemManagementWorkspaceView.tsx';
import { HELP_GUIDES } from '../../frontend/src/data/helpGuides.ts';

const REPO_ROOT = path.resolve(process.cwd());

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function collectFilesRecursive(dirPath: string, exts: string[]): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

let testServer: IsolatedHttpTestServer | null = null;
let adminToken = '';
let staffToken = '';
let userToken = '';
let deptSubmitToken = '';

async function apiCall(
  routePath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
) {
  if (!testServer) throw new Error('Isolated HTTP test server is not initialized');
  return await testServer.request(routePath, {
    method: options.method || 'GET',
    token: options.token,
    body: options.body,
  });
}

describe('MASTER UX/UI V1.3 & Department Shift Portal Addendum Suite', () => {
  before(async () => {
    resetSqliteInstanceForTests();
    await runMigrations();
    await seedBaselineAndSyntheticData();

    const app = createExpressApp();
    testServer = await startIsolatedTestServer(app);

    const [adminLogin, staffLogin, userLogin] = await Promise.all([
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'Admin@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
      }),
      apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'user1003', password: 'User@SamAtt2026' },
      }),
    ]);

    assert.equal(adminLogin.status, 200);
    assert.equal(staffLogin.status, 200);
    assert.equal(userLogin.status, 200);

    adminToken = adminLogin.data.token;
    staffToken = staffLogin.data.token;
    userToken = userLogin.data.token;

    const createDeptUser = await apiCall('/api/Sam_Att/users', {
      method: 'POST',
      token: adminToken,
      body: {
        username: 'v13_opd_submitter',
        password: 'Submit@SamAtt2026',
        displayName: 'ผู้รับผิดชอบเวร OPD V1.3',
        role: 'GENERAL_USER',
        approvedPersonId: 'SAM-P001',
        canSubmitDepartmentShift: true,
      },
    });
    assert.equal(createDeptUser.status, 201);

    const deptLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'v13_opd_submitter', password: 'Submit@SamAtt2026' },
    });
    assert.equal(deptLogin.status, 200);
    deptSubmitToken = deptLogin.data.token;
  });

  after(async () => {
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        if (fs.existsSync(`${TEST_DB_FILE}${suffix}`)) {
          fs.unlinkSync(`${TEST_DB_FILE}${suffix}`);
        }
      } catch {
        // ignore cleanup error
      }
    }
  });

  test('V1.3-01: Top Navigation defines exactly 5 groups and enforces 4-tier RBAC visibility & safe route resolution', () => {
    assert.equal(TOP_NAV_GROUPS.length, 5);
    assert.deepEqual(
      TOP_NAV_GROUPS.map((g) => g.title),
      ['หน้าหลัก', 'ลงเวลา', 'ตารางเวร', 'งาน HR', 'จัดการระบบ']
    );

    const adminGroups = getVisibleTopNavGroups('ADMIN');
    const hrGroups = getVisibleTopNavGroups('RESPONSIBLE_STAFF');
    const deptGroups = getVisibleTopNavGroups('GENERAL_USER', { canSubmitDepartmentShift: true });
    const stdGroups = getVisibleTopNavGroups('GENERAL_USER', { canSubmitDepartmentShift: false });

    assert.equal(adminGroups.length, 5);
    assert.equal(hrGroups.length, 4);
    assert.ok(!hrGroups.some((g) => g.id === 'top_system'), 'HR must never see จัดการระบบ');
    assert.equal(deptGroups.length, 3);
    assert.deepEqual(
      deptGroups.map((g) => g.id),
      ['top_home', 'top_attendance', 'top_shifts']
    );
    assert.equal(stdGroups.length, 2);
    assert.deepEqual(
      stdGroups.map((g) => g.id),
      ['top_home', 'top_attendance']
    );

    // 4-Tier route guard
    assert.equal(resolveSafeNavView('dashboard', 'GENERAL_USER'), 'dashboard');
    assert.equal(resolveSafeNavView('myAttendance', 'GENERAL_USER'), 'myAttendance');
    assert.equal(resolveSafeNavView('shifts', 'GENERAL_USER', { canSubmitDepartmentShift: false }), 'myAttendance');
    assert.equal(resolveSafeNavView('shifts', 'GENERAL_USER', { canSubmitDepartmentShift: true }), 'shifts');
    assert.equal(resolveSafeNavView('hrWorkCenter', 'GENERAL_USER', { canSubmitDepartmentShift: true }), 'myAttendance');
    assert.equal(resolveSafeNavView('automation', 'RESPONSIBLE_STAFF'), 'dashboard');
    assert.equal(resolveSafeNavView('adminUsers', 'RESPONSIBLE_STAFF'), 'dashboard');
    assert.equal(resolveSafeNavView('deployment', 'RESPONSIBLE_STAFF'), 'dashboard');
    assert.equal(resolveSafeNavView('systemHealth', 'RESPONSIBLE_STAFF'), 'dashboard');
    assert.equal(resolveSafeNavView('scanners', 'RESPONSIBLE_STAFF'), 'scanners');
    assert.equal(resolveSafeNavView('automation', 'ADMIN'), 'automation');

    // Role-aware active top nav resolution
    assert.equal(resolveActiveTopNavGroupId('scanners', undefined, 'RESPONSIBLE_STAFF'), 'top_hr');
    assert.equal(resolveActiveTopNavGroupId('scanners', undefined, 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('systemHealth', 'settings', 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('adminUsers', 'users', 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('automation', 'automation', 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('systemLogs', 'auditLogs', 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('deployment', 'deployment', 'ADMIN'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('hrWorkCenter', '05_hosoffice', 'RESPONSIBLE_STAFF'), 'top_hr');
  });

  test('V1.3-02: Unified 7-Tab HR Workspace & Simplified System Management (Default เครื่องสแกน) + Search/Help/DeepLink + Purple Enterprise compliance', () => {
    assert.equal(HR_WORKSPACE_TABS.length, 7);
    assert.deepEqual(
      HR_WORKSPACE_TABS.map((t) => t.key),
      [
        '01_personnel',
        '02_shifts',
        '03_attendance',
        '04_review',
        '05_hosoffice',
        '06_closing',
        '07_reports',
      ]
    );

    assert.equal(resolveHrTabFromFilterOrView('personnel'), '01_personnel');
    assert.equal(resolveHrTabFromFilterOrView('scanners'), '03_attendance');
    assert.equal(resolveHrTabFromFilterOrView('hosofficePush'), '05_hosoffice');
    assert.equal(resolveAttendanceSubTabFromView('scanners'), 'SCANS');
    assert.equal(resolveAttendanceSubTabFromView('rawScans'), 'RAW_SCANS');
    assert.equal(resolveAttendanceSubTabFromView('completeness'), 'COMPLETENESS');

    // System Management Navigation Simplification: top_system has 1 direct item (no dropdown, no ChevronDown)
    const topSystemGroup = TOP_NAV_GROUPS.find((g) => g.id === 'top_system');
    assert.ok(topSystemGroup, 'top_system must exist');
    assert.equal(topSystemGroup.items.length, 1, 'จัดการระบบ must have 1 direct workspace item (no dropdown)');
    assert.equal(topSystemGroup.items[0].key, 'scanners');
    assert.equal(topSystemGroup.items[0].filterTab, 'scanners');
    assert.deepEqual(topSystemGroup.items[0].roles, ['ADMIN']);
    assert.deepEqual(topSystemGroup.items[0].matchViews, [
      'scanners',
      'systemHealth',
      'adminUsers',
      'automation',
      'systemLogs',
      'deployment',
    ]);

    // Default tab is เครื่องสแกน (scanners), all 6 tabs + deep links + breadcrumbs preserved
    assert.equal(resolveSystemTabFromView('scanners'), 'scanners');
    assert.equal(resolveSystemTabFromView('dashboard'), 'scanners');
    assert.equal(resolveSystemTabFromView('systemHealth'), 'settings');
    assert.equal(resolveSystemTabFromView('adminUsers'), 'users');
    assert.equal(resolveSystemTabFromView('automation'), 'automation');
    assert.equal(resolveSystemTabFromView('systemLogs'), 'auditLogs');
    assert.equal(resolveSystemTabFromView('deployment'), 'deployment');

    assert.equal(resolveViewFromSystemTab('scanners'), 'scanners');
    assert.equal(resolveViewFromSystemTab('settings'), 'systemHealth');
    assert.equal(resolveViewFromSystemTab('users'), 'adminUsers');
    assert.equal(resolveViewFromSystemTab('automation'), 'automation');
    assert.equal(resolveViewFromSystemTab('auditLogs'), 'systemLogs');
    assert.equal(resolveViewFromSystemTab('deployment'), 'deployment');

    assert.equal(getNavBreadcrumb('scanners', 'scanners', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.match(getNavBreadcrumb('scanners', 'scanners', 'ADMIN').itemLabel, /เครื่องสแกน/);
    assert.equal(getNavBreadcrumb('systemHealth', 'settings', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.equal(getNavBreadcrumb('adminUsers', 'users', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.equal(getNavBreadcrumb('automation', 'automation', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.equal(getNavBreadcrumb('systemLogs', 'auditLogs', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.equal(getNavBreadcrumb('deployment', 'deployment', 'ADMIN').groupTitle, 'จัดการระบบ');
    assert.equal(getNavBreadcrumb('scanners', undefined, 'RESPONSIBLE_STAFF').groupTitle, 'งาน HR');

    const topbarSrc = readRepoFile('frontend/src/components/layout/Topbar.tsx');
    assert.match(topbarSrc, /const isMulti = group\.items\.length > 1/);
    assert.match(topbarSrc, /user\.role === 'ADMIN'[\s\S]{0,400}topbar-automation-btn|topbar-automation-btn[\s\S]{0,400}ADMIN/);
    assert.match(topbarSrc, /matchViews\?\.includes\('deployment'\)/);

    const hrWsSrc = readRepoFile('frontend/src/pages/HrWorkspaceView.tsx');
    assert.match(hrWsSrc, /accessScope="operational"/);
    assert.doesNotMatch(hrWsSrc, /\.scrollIntoView\s*\(/);

    const sysWsSrc = readRepoFile('frontend/src/pages/SystemManagementWorkspaceView.tsx');
    assert.match(sysWsSrc, /initialTab = 'scanners'/);
    assert.match(sysWsSrc, /accessScope="admin_config"/);
    assert.match(sysWsSrc, /user\.role !== 'ADMIN'/);
    assert.match(sysWsSrc, /onNavigate\(resolveViewFromSystemTab\(tab\.key\)/);
    for (const tabKey of ['scanners', 'settings', 'users', 'automation', 'auditLogs', 'deployment']) {
      assert.ok(sysWsSrc.includes(`key: '${tabKey}'`), `Missing System tab ${tabKey}`);
    }
    assert.doesNotMatch(sysWsSrc, /\.scrollIntoView\s*\(/);

    // Global Search & Contextual Help preserve all 6 System Management tabs for ADMIN only
    const searchSrc = readRepoFile('frontend/src/components/layout/GlobalSearchModal.tsx');
    assert.match(searchSrc, /if \(userRole === 'ADMIN'\)/);
    for (const tabId of ['scanners', 'settings', 'users', 'automation', 'auditLogs', 'deployment']) {
      assert.ok(searchSrc.includes(`tab: '${tabId}'`), `Global Search missing ADMIN system tab ${tabId}`);
    }
    for (const guideKey of ['scanners', 'systemHealth', 'adminUsers', 'automation', 'systemLogs', 'deployment'] as const) {
      assert.ok(HELP_GUIDES[guideKey], `HELP_GUIDES missing ${guideKey}`);
    }

    // App.tsx syncs ?view= & ?tab= deep links & keeps system-workspace mounted on tab switches
    const appSrc = readRepoFile('frontend/src/App.tsx');
    assert.match(appSrc, /readRequestedDeepLinkView/);
    assert.match(appSrc, /readRequestedDeepLinkTab/);
    assert.match(appSrc, /syncUrlQueryForView/);
    assert.match(appSrc, /isSystemAdminRoute \? 'system-workspace'/);

    const kitSrc = readRepoFile('frontend/src/components/workspace/IntelligentWorkspaceKit.tsx');
    assert.match(kitSrc, /hideNetworkAddress\?: boolean/);

    // Ensure zero blue/indigo Tailwind classes & zero hardcoded 10.2.0.23 in frontend/src
    const frontendFiles = collectFilesRecursive(path.join(REPO_ROOT, 'frontend/src'), ['.ts', '.tsx', '.css']);
    for (const file of frontendFiles) {
      const content = fs.readFileSync(file, 'utf8');
      assert.doesNotMatch(
        content,
        /\b(bg|text|border|ring|from|to|via)-(blue|indigo)-\d{2,3}\b/,
        `Forbidden blue/indigo Tailwind class found in ${path.relative(REPO_ROOT, file)}`
      );
      assert.ok(
        !content.includes('10.2.0.23'),
        `Forbidden hardcoded production IP 10.2.0.23 found in ${path.relative(REPO_ROOT, file)}`
      );
    }
  });

  test('V1.3-03 (ADDENDUM): Shift Portal (/shift-submit) isolation & Non-Production Login Preview strict gating', () => {
    const appBackendSrc = readRepoFile('backend/src/app.ts');
    assert.match(appBackendSrc, /\/shift-submit/);
    assert.match(appBackendSrc, /isProduction:\s*cfg\.nodeEnv === 'production'/);
    assert.match(appBackendSrc, /previewModeAvailable:\s*cfg\.nodeEnv !== 'production'/);

    const portalSrc = readRepoFile('frontend/src/components/portal/DepartmentShiftPortalPage.tsx');
    assert.match(portalSrc, /DepartmentShiftSubmitWorkspace/);
    assert.match(portalSrc, /FontSizeControl/);
    assert.match(portalSrc, /user\.canSubmitDepartmentShift && user\.departmentSubmitEligibility\?\.allowed/);
    assert.doesNotMatch(portalSrc, /TOP_NAV_GROUPS|<Topbar|<Sidebar/);
    assert.doesNotMatch(portalSrc, /\.scrollIntoView\s*\(/);

    const loginSrc = readRepoFile('frontend/src/pages/LoginView.tsx');
    assert.match(loginSrc, /isProduction = true/);
    assert.match(loginSrc, /previewModeAvailable = false/);
    assert.match(loginSrc, /!isProduction && previewModeAvailable/);
    assert.match(loginSrc, /ทดลองหน้าส่งตารางเวรหน่วยงาน/);
    assert.match(loginSrc, /ทดลองหน้า HR Workspace/);

    const appFrontendSrc = readRepoFile('frontend/src/App.tsx');
    assert.match(appFrontendSrc, /useState<boolean>\(true\)/); // isProductionRuntime defaults true (fail-closed)
    assert.match(appFrontendSrc, /resolvePreviewKindSafe|isProductionRuntime|\!resolvedProd && resolvedPreviewAllowed/);
  });

  test('V1.3-04 (LIVE API RBAC): Health metadata, Dashboard RBAC, Scanner field redaction for HR, ADMIN lockouts, and Dept Portal auth', async () => {
    // 1. Health endpoint reports non-production preview flags in test env
    const healthRes = await apiCall('/api/Sam_Att/health');
    assert.equal(healthRes.status, 200);
    assert.equal(healthRes.data.nodeEnv, 'test');
    assert.equal(healthRes.data.isProduction, false);
    assert.equal(healthRes.data.previewModeAvailable, true);

    // 2. Dashboard summary: GENERAL_USER 403, HR 200, ADMIN 200
    const [dashUser, dashHr, dashAdmin] = await Promise.all([
      apiCall('/api/Sam_Att/dashboard/summary', { token: userToken }),
      apiCall('/api/Sam_Att/dashboard/summary', { token: staffToken }),
      apiCall('/api/Sam_Att/dashboard/summary', { token: adminToken }),
    ]);
    assert.equal(dashUser.status, 403);
    assert.equal(dashHr.status, 200);
    assert.equal(dashAdmin.status, 200);

    // 3. Scanners operational vs config separation: HR gets 200 but IP/port/schedules/exePath redacted; ADMIN gets full config
    const [scanHr, scanAdmin, timeHr, timeAdmin] = await Promise.all([
      apiCall('/api/Sam_Att/scanners', { token: staffToken }),
      apiCall('/api/Sam_Att/scanners', { token: adminToken }),
      apiCall('/api/Sam_Att/scanners/time/status', { token: staffToken }),
      apiCall('/api/Sam_Att/scanners/time/status', { token: adminToken }),
    ]);
    assert.equal(scanHr.status, 200);
    assert.equal(scanAdmin.status, 200);
    assert.ok(Array.isArray(scanHr.data.devices) && scanHr.data.devices.length > 0);
    assert.equal(scanHr.data.devices[0].ip_address, undefined);
    assert.equal(scanHr.data.devices[0].device_port, undefined);
    assert.deepEqual(scanHr.data.schedules, []);
    assert.equal(scanHr.data.exeContractStatus?.readerExePath, undefined);
    assert.ok(scanAdmin.data.devices[0].ip_address, 'ADMIN receives scanner IP address');
    assert.ok(scanAdmin.data.exeContractStatus?.readerExePath, 'ADMIN receives scanner EXE path');

    assert.equal(timeHr.status, 200);
    assert.equal(timeAdmin.status, 200);
    assert.equal(timeHr.data.cliExecutablePath, undefined);
    if (Array.isArray(timeHr.data.devices) && timeHr.data.devices.length > 0) {
      assert.equal(timeHr.data.devices[0].ipAddress, undefined);
      assert.equal(timeHr.data.devices[0].devicePort, undefined);
    }

    // 4. HR and GENERAL_USER blocked from ADMIN System Management endpoints (403 across all 6 categories)
    const adminOnlyRequests = [
      { path: '/api/Sam_Att/scanners', method: 'POST', body: { machineNo: 99, deviceName: 'Test', ipAddress: '127.0.0.1', devicePort: 4370 } },
      { path: '/api/Sam_Att/scanners/1', method: 'PUT', body: { deviceName: 'Hacked' } },
      { path: '/api/Sam_Att/scanners/1/enabled', method: 'PATCH', body: { isEnabled: false } },
      { path: '/api/Sam_Att/scanners/scheduler/config', method: 'PUT', body: { autoSyncEnabled: false } },
      { path: '/api/Sam_Att/scanners/time/sync-all', method: 'POST', body: {} },
      { path: '/api/Sam_Att/scanners/1/time/sync', method: 'POST', body: {} },
      { path: '/api/Sam_Att/system/health-center', method: 'GET' },
      { path: '/api/Sam_Att/management/overview', method: 'GET' },
      { path: '/api/Sam_Att/settings/connections', method: 'GET' },
      { path: '/api/Sam_Att/attendance/system-effective-date', method: 'PUT', body: { systemEffectiveDate: '2026-01-01' } },
      { path: '/api/Sam_Att/users', method: 'GET' },
      { path: '/api/Sam_Att/automation/control/pause', method: 'POST', body: { reason: 'unauthorized' } },
      { path: '/api/Sam_Att/automation/rules/SCANNER_AUTO_SYNC', method: 'PUT', body: { enabled: false } },
      { path: '/api/Sam_Att/system-logs', method: 'GET' },
      { path: '/api/Sam_Att/deployment/status', method: 'GET' },
      { path: '/api/Sam_Att/deployment/update-notification', method: 'GET' },
    ];
    for (const reqSpec of adminOnlyRequests) {
      const [hrRes, stdRes] = await Promise.all([
        apiCall(reqSpec.path, { method: reqSpec.method, token: staffToken, body: reqSpec.body }),
        apiCall(reqSpec.path, { method: reqSpec.method, token: userToken, body: reqSpec.body }),
      ]);
      assert.equal(hrRes.status, 403, `Expected 403 for HR on ADMIN endpoint ${reqSpec.method} ${reqSpec.path}, got ${hrRes.status}`);
      assert.equal(stdRes.status, 403, `Expected 403 for GENERAL_USER on ADMIN endpoint ${reqSpec.method} ${reqSpec.path}, got ${stdRes.status}`);
    }

    // 4b. Preserve HR operational endpoints inside HrWorkspaceView (scanner pull, personnel sync, HOSOffice preview/push)
    const [hrSyncRuns, hrPersonnelSync, hrHosPreview, userScannersRes] = await Promise.all([
      apiCall('/api/Sam_Att/sync-runs', { token: staffToken }),
      apiCall('/api/Sam_Att/personnel/sync', { method: 'POST', token: staffToken, body: {} }),
      apiCall('/api/Sam_Att/hosoffice/push/preview', { method: 'POST', token: staffToken, body: { periodYm: '2026-08' } }),
      apiCall('/api/Sam_Att/scanners', { token: userToken }),
    ]);
    assert.equal(hrSyncRuns.status, 200, 'HR must retain scanner sync-runs operational read');
    assert.notEqual(hrPersonnelSync.status, 403, 'HR must retain HOSOffice personnel sync trigger');
    assert.notEqual(hrHosPreview.status, 403, 'HR must retain HOSOffice push preview access');
    assert.equal(userScannersRes.status, 403, 'GENERAL_USER must still be blocked from /scanners');

    // 5. Shift Portal backend eligibility enforcement
    const [ineligibleStatus, eligibleStatus] = await Promise.all([
      apiCall('/api/Sam_Att/shift-submissions/my-department/status?periodYm=2026-08', {
        token: userToken,
      }),
      apiCall('/api/Sam_Att/shift-submissions/my-department/status?periodYm=2026-08', {
        token: deptSubmitToken,
      }),
    ]);
    assert.equal(ineligibleStatus.status, 403);
    assert.equal(eligibleStatus.status, 200);
  });
});
