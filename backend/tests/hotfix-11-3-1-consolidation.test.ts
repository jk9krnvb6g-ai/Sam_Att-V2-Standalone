/**
 * ============================================================================
 * MASTER HOTFIX #11.3.1 — GLOBAL UX CONSOLIDATION & FINAL STABILIZATION TEST SUITE
 * ไฟล์: backend/tests/hotfix-11-3-1-consolidation.test.ts
 * ============================================================================
 * ครอบคลุมครบทุกรายการตามขอบเขตอนุมัติ (Risk-Based Testing — Level 2):
 *  - FIX-01: Strict boolean impactAcknowledged === true on PUT /attendance/system-effective-date
 *  - FIX-02: Atomic dbTransaction rollback on multi-key attendance_settings update (zero partial write/audit)
 *  - FIX-03: Fail-closed DB_UNAVAILABLE (503) & frontend stale preview clearing
 *  - FIX-04: Mobile incremental loading in HrAttendanceView (no silent .slice(0, 100) cap)
 *  - FIX-05: Mutually exclusive status partition & secondary overlap semantics (lateOccurrences vs lateOnly)
 *  - FIX-06: Production config & custom weekday/schedule/historical attendance preservation on bootstrap
 *  - REQ-03: Interactive KPI & Data Cards across Dashboard, HrAttendance, RawScans, MyAttendance, Admin, Completeness, Reports
 *  - REQ-05: PeriodFilterBar UI limited to 4 modes (DAILY, MONTHLY, FISCAL_YEAR, CUSTOM) while preserving YEARLY resolver compatibility
 *  - REQ-07: Global Modal Standard (CenteredModal size/stack/focus/isDirty; DetailDrawer & ContextualHelpDrawer; zero direct SlideOverDrawer calls)
 *  - REQ-08: Consolidated 6-group Sidebar (CONSOLIDATED_SIDEBAR_GROUPS) while preserving SIDEBAR_GROUPS (6/19), WORKSPACE_SIDEBAR_GROUPS (10/20), and RBAC
 */
import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_DB_FILE = path.join(
  os.tmpdir(),
  `sam_att_hf11_3_1_${process.pid}_${Date.now()}.sqlite`
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_FILE;
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.JWT_SECRET = 'hf1131-consolidation-test-secret-key-2026';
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
  setSimulatedDatabaseDown,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import {
  SIDEBAR_GROUPS,
  WORKSPACE_SIDEBAR_GROUPS,
  CONSOLIDATED_SIDEBAR_GROUPS,
  TOP_NAV_GROUPS,
  getVisibleTopNavGroups,
  resolveActiveTopNavGroupId,
  resolveSafeNavView,
  getNavBreadcrumb,
} from '../../frontend/src/components/layout/Sidebar.tsx';
import { resolvePeriodRange } from '../../frontend/src/utils/thaiFormat.ts';

let testServer: IsolatedHttpTestServer | null = null;
let adminToken = '';
let staffToken = '';
let userToken = '';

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

function readFrontendSource(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('MASTER HOTFIX #11.3.1 — Global UX Consolidation & Final Stabilization', () => {
  before(async () => {
    resetSqliteInstanceForTests(TEST_DB_FILE);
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
  });

  after(async () => {
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${TEST_DB_FILE}${suffix}`);
      } catch {
        // ignore cleanup failure
      }
    }
  });

  test('HF1131-01 (FIX-01): PUT /attendance/system-effective-date enforces strict boolean impactAcknowledged === true', async () => {
    for (const badAck of ['true', '1', 1, false, null, undefined]) {
      const res = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
        method: 'PUT',
        token: adminToken,
        body: {
          systemEffectiveDate: '2026-10-15',
          hidePreEffectiveData: true,
          excludePreEffectiveProcessing: true,
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: badAck,
        },
      });
      assert.equal(res.status, 400, `Expected 400 when impactAcknowledged=${JSON.stringify(badAck)}`);
    }

    const okRes = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: {
        systemEffectiveDate: '2026-10-01',
        hidePreEffectiveData: true,
        excludePreEffectiveProcessing: true,
        confirmPassword: 'Admin@SamAtt2026',
        impactAcknowledged: true,
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.data.policy.effectiveDate, '2026-10-01');
  });

  test('HF1131-02 (FIX-02): PUT /attendance/system-effective-date rolls back all 3 settings atomically on mid-transaction failure', async () => {
    // Seed initial baseline values
    await apiCall('/api/Sam_Att/attendance/system-effective-date', {
      method: 'PUT',
      token: adminToken,
      body: {
        systemEffectiveDate: '2026-10-01',
        hidePreEffectiveData: true,
        excludePreEffectiveProcessing: true,
        confirmPassword: 'Admin@SamAtt2026',
        impactAcknowledged: true,
      },
    });

    const beforeAuditRows = await dbQuery<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'SYSTEM_EFFECTIVE_DATE_UPDATED'"
    );
    const beforeAuditCount = Number(beforeAuditRows[0]?.cnt || 0);

    // Inject temporary trigger causing failure on the 3rd key write inside dbTransaction
    await dbExecute(`
      CREATE TRIGGER IF NOT EXISTS hf1131_abort_third_key
      BEFORE UPDATE ON attendance_settings
      WHEN NEW.setting_key = 'exclude_pre_effective_attendance_processing'
      BEGIN
        SELECT RAISE(ABORT, 'SIMULATED_TX_FAILURE');
      END;
    `);

    try {
      const failRes = await apiCall('/api/Sam_Att/attendance/system-effective-date', {
        method: 'PUT',
        token: adminToken,
        body: {
          systemEffectiveDate: '2026-11-01',
          hidePreEffectiveData: false,
          excludePreEffectiveProcessing: false,
          confirmPassword: 'Admin@SamAtt2026',
          impactAcknowledged: true,
        },
      });
      assert.ok(failRes.status >= 500, 'Mid-transaction failure must fail loudly');

      // Verify zero partial commits: all 3 settings remain untouched!
      const settingsAfter = await dbQuery<{ setting_key: string; setting_value: string }>(
        `SELECT setting_key, setting_value FROM attendance_settings
         WHERE setting_key IN (
           'system_effective_date',
           'hide_pre_effective_attendance_data',
           'exclude_pre_effective_attendance_processing'
         )`
      );
      const map = new Map(settingsAfter.map((r) => [r.setting_key, r.setting_value]));
      assert.equal(map.get('system_effective_date'), '2026-10-01', 'First key must be rolled back');
      assert.equal(map.get('hide_pre_effective_attendance_data'), '1', 'Second key must be rolled back');
      assert.equal(
        map.get('exclude_pre_effective_attendance_processing'),
        '1',
        'Third key must remain unchanged'
      );

      const afterAuditRows = await dbQuery<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'SYSTEM_EFFECTIVE_DATE_UPDATED'"
      );
      assert.equal(
        Number(afterAuditRows[0]?.cnt || 0),
        beforeAuditCount,
        'Audit log must NOT be recorded when transaction rolls back'
      );
    } finally {
      await dbExecute('DROP TRIGGER IF EXISTS hf1131_abort_third_key');
    }
  });

  test('HF1131-03 (FIX-03): Effective date endpoints fail closed on DB unavailability and UI clears stale preview state', async () => {
    const effectiveSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'backend/src/modules/settings/effectiveDate.ts'),
      'utf8'
    );
    assert.ok(
      effectiveSrc.includes('DatabaseUnavailableError'),
      'effectiveDate module must explicitly propagate DatabaseUnavailableError'
    );
    assert.doesNotMatch(
      effectiveSrc,
      /\.catch\(\(\)\s*=>\s*\[\{\s*cnt:\s*0\s*\}\]\)/,
      'computeEffectiveDateImpactCounts must not swallow DB errors into fake zero counts'
    );

    const sysMgmtSrc = readFrontendSource('frontend/src/components/management/SystemManagementConsole.tsx');
    assert.match(sysMgmtSrc, /setEffectivePolicyData\(null\)/);
    assert.match(sysMgmtSrc, /setEffPreviewData\(null\)/);

    // Simulate DB outage briefly and confirm fail-closed 503 response instead of fake fallback
    setSimulatedDatabaseDown(true);
    try {
      const res = await apiCall('/api/Sam_Att/attendance/effective-date-policy', {
        token: adminToken,
      });
      assert.equal(res.status, 503);
      assert.equal(res.data.error, 'DB_UNAVAILABLE');
    } finally {
      setSimulatedDatabaseDown(false);
    }
    const recoveredRes = await apiCall('/api/Sam_Att/attendance/effective-date-policy', {
      token: userToken,
    });
    assert.equal(recoveredRes.status, 200);
    assert.ok(staffToken.length > 0);
  });

  test('HF1131-04 (FIX-04): HrAttendanceView eliminates .slice(0, 100) mobile truncation and renders incremental load-more', async () => {
    const hrSrc = readFrontendSource('frontend/src/pages/HrAttendanceView.tsx');
    assert.doesNotMatch(
      hrSrc,
      /pagedItems\.slice\(0,\s*100\)/,
      'HrAttendanceView must not hard-truncate mobile cards at 100 rows'
    );
    assert.match(hrSrc, /mobileVisibleLimit/);
    assert.match(hrSrc, /แสดงเพิ่มอีก 50 รายการ/);
    assert.match(hrSrc, /แสดงทั้งหมด/);
  });

  test('HF1131-05 (FIX-05): Primary status partition is mutually exclusive and dashboard clarifies overlap semantics', async () => {
    const attRes = await apiCall(
      '/api/Sam_Att/attendance?dateFrom=2026-10-01&dateTo=2026-12-31&page=1&pageSize=25',
      { token: adminToken }
    );
    assert.equal(attRes.status, 200);
    const s = attRes.data.summary;
    assert.equal(
      Number(s.normal || 0) +
        Number(s.late || 0) +
        Number(s.missingOrNoScan || 0) +
        Number(s.inProgressOrPending || 0),
      Number(s.total || 0),
      'Mutually exclusive primary partition sum must equal total'
    );

    const dashSrc = readFrontendSource('frontend/src/pages/DashboardView.tsx');
    assert.match(dashSrc, /สถานะสาย \$\{statusLateOnlyCount\}/);
    assert.match(dashSrc, /ออกสายร่วม \$\{statusMissingOutAndLateCount\}/);
  });

  test('HF1131-06 (FIX-06): Bootstrap weekday migration preserves custom rules with history, explicit schedules, and historical attendance', async () => {
    // 1. Insert custom personnel_type_rule + history + explicit shift assignment + historical attendance
    await dbExecute(
      `INSERT OR IGNORE INTO personnel_type_rules (personnel_type_code, personnel_type_name, default_workdays, is_active)
       VALUES ('TEST_CUSTOM_7D', 'สายทดสอบกำหนดเอง 7 วัน', '1,2,3,4,5,6,0', 1)`
    );
    const createdRules = await dbQuery<{ id: number }>(
      "SELECT id FROM personnel_type_rules WHERE personnel_type_code = 'TEST_CUSTOM_7D' LIMIT 1"
    );
    await dbExecute(
      `INSERT INTO personnel_type_rule_history (
        rule_id, personnel_type_code, personnel_type_name, default_start_time, default_end_time,
        default_grace_minutes, default_cutoff_time, effective_from, is_active, action_type, changed_by,
        default_workdays
      ) VALUES (?, 'TEST_CUSTOM_7D', 'สายทดสอบกำหนดเอง 7 วัน', '08:00', '16:00', 15, '23:59', '2026-10-01', 1, 'DEFAULT_WORKDAYS_UPDATED', 'admin', '1,2,3,4,5,6,0')`,
      [createdRules[0].id]
    );

    const empRows = await dbQuery<{ person_id: string }>('SELECT person_id FROM personnel LIMIT 1');
    const personId = empRows[0].person_id;
    const shiftRows = await dbQuery<{ id: number; shift_code: string; shift_name: string }>(
      'SELECT id, shift_code, shift_name FROM shifts LIMIT 1'
    );
    const shift = shiftRows[0];

    await dbExecute(
      `INSERT OR IGNORE INTO shift_assignments (
        person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
        snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
        snapshot_is_cross_midnight, status, assigned_by
      ) VALUES (?, ?, '2026-10-18', ?, ?, '08:00', '16:00', 15, '23:59', 0, 'ACTIVE', 'hrstaff')`,
      [personId, shift.id, shift.shift_code, shift.shift_name]
    );

    const attCountBefore = await dbQuery<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM attendance'
    );

    // Clear req01_weekday_default_v1 flag and rerun seedBaselineAndSyntheticData()
    await dbExecute("DELETE FROM attendance_settings WHERE setting_key = 'req01_weekday_default_v1'");
    await seedBaselineAndSyntheticData();

    const ruleAfter = await dbQuery<{ default_workdays: string }>(
      "SELECT default_workdays FROM personnel_type_rules WHERE personnel_type_code = 'TEST_CUSTOM_7D' LIMIT 1"
    );
    assert.equal(
      ruleAfter[0]?.default_workdays,
      '1,2,3,4,5,6,0',
      'Custom 7-day rule with rule_history must NOT be overwritten on bootstrap'
    );

    const explicitAfter = await dbQuery<{ assigned_by: string; status: string }>(
      "SELECT assigned_by, status FROM shift_assignments WHERE person_id = ? AND work_date = '2026-10-18' LIMIT 1",
      [personId]
    );
    assert.equal(explicitAfter[0]?.assigned_by, 'hrstaff');
    assert.equal(explicitAfter[0]?.status, 'ACTIVE');

    const attCountAfter = await dbQuery<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM attendance'
    );
    assert.equal(
      Number(attCountAfter[0]?.cnt || 0),
      Number(attCountBefore[0]?.cnt || 0),
      'Historical attendance row count must not be wiped or mutated during weekday bootstrap'
    );
  });

  test('HF1131-07 (REQ-05): PeriodFilterBar displays 4 exact modes (DAILY, MONTHLY, FISCAL_YEAR, CUSTOM) while keeping YEARLY helper compatibility', () => {
    const sharedSrc = readFrontendSource('frontend/src/components/common/SharedComponents.tsx');
    const periodBlockMatch = sharedSrc.match(
      /const modes:\s*\{\s*key:\s*PeriodMode;\s*label:\s*string\s*\}\[\]\s*=\s*\[([\s\S]*?)\];/
    );
    assert.ok(periodBlockMatch, 'PeriodFilterBar modes array must exist');
    const modesBlock = periodBlockMatch[1];
    assert.match(modesBlock, /key:\s*'DAILY'/);
    assert.match(modesBlock, /key:\s*'MONTHLY'/);
    assert.match(modesBlock, /key:\s*'FISCAL_YEAR'/);
    assert.match(modesBlock, /key:\s*'CUSTOM'/);
    assert.doesNotMatch(modesBlock, /key:\s*'YEARLY'/, 'YEARLY mode button must be removed from UI');

    // Utility backward compatibility for YEARLY still works cleanly
    const yearlyResolved = resolvePeriodRange({
      mode: 'YEARLY',
      dailyDate: '2026-10-15',
      monthValue: '2026-10',
      yearValue: '2026',
      customFrom: '2026-10-01',
      customTo: '2026-10-31',
    });
    assert.equal(yearlyResolved.dateFrom, '2026-01-01');
    assert.equal(yearlyResolved.dateTo, '2026-12-31');
  });

  test('HF1131-08 (REQ-07): Global Modal Standard replaces operational SlideOverDrawers with CenteredModal + stack + isDirty', () => {
    const sharedSrc = readFrontendSource('frontend/src/components/common/SharedComponents.tsx');
    assert.match(sharedSrc, /export type ModalSize = 'sm' \| 'md' \| 'lg' \| 'xl'/);
    assert.match(sharedSrc, /activeModalStack/);
    assert.match(sharedSrc, /modalBodyScrollLockCount/);
    assert.match(sharedSrc, /isDirty\?: boolean/);
    assert.match(sharedSrc, /max-sm:h-\[100dvh\]/);

    // Verify DetailDrawer and ContextualHelpDrawer render CenteredModal
    const kitSrc = readFrontendSource('frontend/src/components/workspace/IntelligentWorkspaceKit.tsx');
    assert.match(kitSrc, /<CenteredModal[\s\S]*testId=\{testId \|\| 'detail-centered-modal'\}/);

    const helpSrc = readFrontendSource('frontend/src/components/common/ContextualHelp.tsx');
    assert.match(helpSrc, /<CenteredModal[\s\S]*testId="contextual-help-drawer"/);

    // Zero direct <SlideOverDrawer JSX usages in views/components outside SharedComponents
    for (const file of [
      'frontend/src/pages/PersonnelView.tsx',
      'frontend/src/pages/RawScansView.tsx',
      'frontend/src/pages/MyAttendanceView.tsx',
      'frontend/src/pages/AdminViews.tsx',
      'frontend/src/components/deployment/DeploymentUpdateCenter.tsx',
      'frontend/src/components/deployment/GitHubUpdateCenter.tsx',
    ]) {
      const src = readFrontendSource(file);
      assert.doesNotMatch(src, /<SlideOverDrawer/, `${file} must not render <SlideOverDrawer>`);
    }

    // Unsaved changes guard wired on operational forms
    for (const file of [
      'frontend/src/pages/MonthlyClosingView.tsx',
      'frontend/src/pages/PersonnelView.tsx',
      'frontend/src/pages/AdminViews.tsx',
      'frontend/src/components/shifts/HospitalHolidaysTab.tsx',
    ]) {
      const src = readFrontendSource(file);
      assert.match(src, /isDirty=/, `${file} must wire isDirty unsaved-changes guard`);
    }
  });

  test('HF1131-09 (REQ-08): CONSOLIDATED_SIDEBAR_GROUPS streamlines menu to 6 groups while preserving SIDEBAR_GROUPS, WORKSPACE_SIDEBAR_GROUPS & RBAC', () => {
    assert.equal(SIDEBAR_GROUPS.length, 6, 'Legacy SIDEBAR_GROUPS must remain 6 groups');
    assert.equal(
      SIDEBAR_GROUPS.reduce((acc, g) => acc + g.items.length, 0),
      19,
      'Legacy SIDEBAR_GROUPS must remain 19 items'
    );
    assert.equal(WORKSPACE_SIDEBAR_GROUPS.length, 10, 'WORKSPACE_SIDEBAR_GROUPS must remain 10 groups');
    assert.equal(CONSOLIDATED_SIDEBAR_GROUPS.length, 6, 'CONSOLIDATED_SIDEBAR_GROUPS must use 6 groups');

    const consolidatedKeys = CONSOLIDATED_SIDEBAR_GROUPS.flatMap((g) => g.items.map((i) => i.key));
    assert.equal(consolidatedKeys.length, 19, 'Consolidated menu trims duplicate workflowGuide top-level clutter');
    assert.ok(!consolidatedKeys.includes('workflowGuide'), 'workflowGuide is consolidated under userManual');
    assert.ok(consolidatedKeys.includes('userManual'));

    // All 20 routes remain resolvable & RBAC-enforced via resolveSafeNavView
    assert.equal(resolveSafeNavView('workflowGuide', 'GENERAL_USER'), 'workflowGuide');
    assert.equal(resolveSafeNavView('adminUsers', 'GENERAL_USER'), 'myAttendance');
    assert.equal(resolveSafeNavView('adminUsers', 'RESPONSIBLE_STAFF'), 'dashboard');
    assert.equal(resolveSafeNavView('adminUsers', 'ADMIN'), 'adminUsers');
    assert.ok(getNavBreadcrumb('workflowGuide').itemLabel.length > 0);
  });

  test('HF1131-10 (REQ-03): Interactive clickable KPI and mobile data cards are wired cleanly across views', () => {
    const dashSrc = readFrontendSource('frontend/src/pages/DashboardView.tsx');
    assert.match(dashSrc, /onClick=\{\(\) =>\s*setDepartment\(/);
    assert.match(dashSrc, /onNavigate\('scanners'\)/);
    assert.match(dashSrc, /onNavigate\('systemHealth'\)/);

    const rawSrc = readFrontendSource('frontend/src/pages/RawScansView.tsx');
    assert.match(rawSrc, /onInspect=\{\(\) => setSelectedDeviceDetail\(d\)\}/);
    assert.match(rawSrc, /testId="scanner-device-detail-modal"/);

    const mySrc = readFrontendSource('frontend/src/pages/MyAttendanceView.tsx');
    assert.match(mySrc, /testId="my-shift-detail-modal"/);
    assert.match(mySrc, /testId="my-raw-scan-detail-modal"/);

    const compSrc = readFrontendSource('frontend/src/pages/CompletenessView.tsx');
    assert.match(compSrc, /id: 'expected'[\s\S]*onClick:/);
    assert.match(compSrc, /id: 'existing'[\s\S]*onClick:/);

    const closingSrc = readFrontendSource('frontend/src/pages/MonthlyClosingView.tsx');
    assert.match(closingSrc, /id: 'blocking'[\s\S]*onClick:/);

    const repSrc = readFrontendSource('frontend/src/pages/ReportsView.tsx');
    assert.match(repSrc, /resolveTargetReportType/);
  });

  test('HF1131-11 (ADDENDUM + V1.3): Top Navigation uses 5 role-filtered groups across 4 tiers, Topbar Row1+Row2, Full Width AppShell, and SystemHelpModal', () => {
    assert.equal(TOP_NAV_GROUPS.length, 5, 'TOP_NAV_GROUPS must define 5 streamlined V1.3 top navigation groups');
    assert.equal(getVisibleTopNavGroups('GENERAL_USER').length, 2, 'Standard GENERAL_USER sees 2 visible top nav groups (หน้าหลัก & ลงเวลา)');
    assert.equal(getVisibleTopNavGroups('GENERAL_USER', { canSubmitDepartmentShift: true }).length, 3, 'Dept-submit GENERAL_USER sees 3 visible top nav groups (หน้าหลัก, ลงเวลา, ตารางเวร)');
    assert.equal(getVisibleTopNavGroups('RESPONSIBLE_STAFF').length, 4, 'RESPONSIBLE_STAFF sees 4 visible top nav groups (excludes จัดการระบบ)');
    assert.equal(getVisibleTopNavGroups('ADMIN').length, 5, 'ADMIN sees all 5 top nav groups');
    assert.equal(resolveActiveTopNavGroupId('deployment'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('myAttendance'), 'top_attendance');
    assert.equal(resolveActiveTopNavGroupId('systemHealth', 'configuration'), 'top_system');
    assert.equal(resolveActiveTopNavGroupId('systemHealth', 'topology'), 'top_system');

    const appSrc = readFrontendSource('frontend/src/App.tsx');
    assert.doesNotMatch(appSrc, /max-w-\[1440px\]/);
    assert.match(appSrc, /SystemHelpModal/);
    assert.match(appSrc, /onOpenSystemHelp/);

    const helpSrc = readFrontendSource('frontend/src/components/common/ContextualHelp.tsx');
    assert.match(helpSrc, /export function SystemHelpModal/);
    assert.match(helpSrc, /system-help-modal/);
  });

  test('HF1131-12 (PURPLE EDITION): Global Purple Enterprise tokens, gradient header, and zero primary blue/indigo classes', () => {
    const cssSrc = readFrontendSource('frontend/src/index.css');
    for (const token of ['#6D28D9', '#5B21B6', '#4C1D95', '#8B5CF6', '#EDE9FE', '#F5F3FF', '.iw-purple-gradient-header']) {
      assert.ok(cssSrc.includes(token), `index.css must include Purple Enterprise token/class ${token}`);
    }
    assert.ok(cssSrc.includes('[data-density='), 'index.css must define table density padding rules');

    const topbarSrc = readFrontendSource('frontend/src/components/layout/Topbar.tsx');
    assert.match(topbarSrc, /iw-purple-gradient-header/);
    assert.match(topbarSrc, /DensityControl/);

    const loginSrc = readFrontendSource('frontend/src/pages/LoginView.tsx');
    assert.match(loginSrc, /iw-purple-gradient-header/);

    // Verify no leftover primary blue or indigo utility classes exist in frontend/src
    const frontendSrcDir = path.resolve(process.cwd(), 'frontend/src');
    const stack = [frontendSrcDir];
    const violations: string[] = [];
    const forbiddenRegex = /#2563EB|#1D4ED8|text-blue-|bg-blue-|text-indigo-|bg-indigo-|border-blue-|border-indigo-/i;
    while (stack.length > 0) {
      const dir = stack.pop()!;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
          const content = fs.readFileSync(full, 'utf8');
          if (forbiddenRegex.test(content)) {
            violations.push(path.relative(process.cwd(), full));
          }
        }
      }
    }
    assert.deepEqual(violations, [], `Found forbidden blue/indigo tokens in: ${violations.join(', ')}`);
  });

  test('HF1131-13 (WORKSPACES A/C/E/F/G): Consolidated 5 operational workspaces expose unified mode tabs', () => {
    assert.match(readFrontendSource('frontend/src/pages/HrAttendanceView.tsx'), /workspace-a-tabs/);
    assert.match(readFrontendSource('frontend/src/pages/RawScansView.tsx'), /workspace-c-tabs/);
    assert.match(readFrontendSource('frontend/src/pages/HrWorkCenterView.tsx'), /workspace-e-tabs/);
    assert.match(readFrontendSource('frontend/src/pages/ReportsView.tsx'), /workspace-f-tabs/);
    assert.match(readFrontendSource('frontend/src/components/deployment/DeploymentUpdateCenter.tsx'), /workspace-g-tabs/);
  });

  test('HF1131-14 (UX-01..UX-18 PRIMITIVES): DensityControl (compact default), ActiveFilterChips, SmartEmptyState, StickyActionBar, BeforeAfterDiff, QuickPreviewPopover, Heatmap', () => {
    const themeCtxSrc = readFrontendSource('frontend/src/components/common/ThemeContext.tsx');
    assert.match(themeCtxSrc, /sam_att_table_density/);
    assert.match(themeCtxSrc, /return 'compact'/);

    const sharedSrc = readFrontendSource('frontend/src/components/common/SharedComponents.tsx');
    for (const sym of [
      'export function DensityControl',
      'export function ActiveFilterChips',
      'export function SmartEmptyState',
      'export function StickyActionBar',
      'export function BeforeAfterDiff',
      'export function QuickPreviewPopover',
      'export function AttendanceAnalyticsHeatmap',
    ]) {
      assert.ok(sharedSrc.includes(sym), `SharedComponents.tsx must export ${sym}`);
    }

    assert.match(readFrontendSource('frontend/src/pages/PersonnelView.tsx'), /ActiveFilterChips/);
    assert.match(readFrontendSource('frontend/src/pages/PersonnelView.tsx'), /QuickPreviewPopover/);
    assert.match(readFrontendSource('frontend/src/pages/PersonnelView.tsx'), /SmartEmptyState/);
    assert.match(readFrontendSource('frontend/src/pages/PersonnelView.tsx'), /BeforeAfterDiff/);
    assert.match(readFrontendSource('frontend/src/pages/HrAttendanceView.tsx'), /ActiveFilterChips/);
    assert.match(readFrontendSource('frontend/src/pages/HrAttendanceView.tsx'), /BeforeAfterDiff/);
    assert.match(readFrontendSource('frontend/src/pages/RawScansView.tsx'), /ActiveFilterChips/);
    assert.match(readFrontendSource('frontend/src/pages/RawScansView.tsx'), /QuickPreviewPopover/);
    assert.match(readFrontendSource('frontend/src/pages/ShiftsView.tsx'), /StickyActionBar/);
    assert.match(readFrontendSource('frontend/src/components/management/SystemManagementConsole.tsx'), /StickyActionBar/);
    assert.match(readFrontendSource('frontend/src/components/management/SystemManagementConsole.tsx'), /BeforeAfterDiff/);
  });

  test('HF1131-15 (DASHBOARD & CALENDAR): 5-column KPI grid, symmetric stretch rows, Heatmap, and MyAttendance calendar heatmap + modal', () => {
    const dashSrc = readFrontendSource('frontend/src/pages/DashboardView.tsx');
    assert.match(dashSrc, /lg:grid-cols-5/);
    assert.match(dashSrc, /items-stretch/);
    assert.match(dashSrc, /AttendanceAnalyticsHeatmap/);

    const mySrc = readFrontendSource('frontend/src/pages/MyAttendanceView.tsx');
    assert.match(mySrc, /my-attendance-heatmap-calendar/);
    assert.match(mySrc, /my-calendar-day-modal/);
    assert.match(mySrc, /#FEE2E2/);
    assert.match(mySrc, /resolveWorkDateHolidayMeta/);
  });
});
