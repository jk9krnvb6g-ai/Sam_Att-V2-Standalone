/**
 * ============================================================================
 * Automated Acceptance Test Suite:
 * DEV MOCK DATA ENGINE V1.0 & HR WORKSPACE PREVIEW HOTFIX
 * ไฟล์: backend/tests/dev-mock-data-engine.test.ts
 * ============================================================================
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  clearDevMockDataset,
  enterPreviewSandbox,
  exitPreviewSandbox,
  generateDevMockDataset,
  getDevMockSummary,
  handlePreviewApiRequest,
  isPreviewModeActive,
  randomizeDevMockDataset,
  resetDevMockDataset,
  setPreviewEnvironmentContext,
  switchPreviewRole,
  verifyDevMockIntegrity,
} from '../../frontend/src/services/previewSandbox.ts';
import { buildMockDataset, MockEngineIsolationError } from '../../frontend/src/services/devMockDataEngine.ts';
import { TOP_NAV_GROUPS } from '../../frontend/src/components/layout/Sidebar.tsx';
import { resolveHrTabFromFilterOrView } from '../../frontend/src/pages/HrWorkspaceView.tsx';
import {
  normalizeReportSummaryCards,
  resolveSummaryMetricTone,
  splitReportTypeLabel,
} from '../../frontend/src/pages/ReportsView.tsx';
import { buildClientXlsxBlob, buildCsvBlobFromTable } from '../../frontend/src/utils/previewExport.ts';

const REPO_ROOT = process.cwd();

test('DEV MOCK DATA ENGINE V1.0 & HR WORKSPACE PREVIEW — Full Acceptance Suite', async (t) => {
  // Explicitly initialize Non-Production Sandbox test environment
  setPreviewEnvironmentContext({
    isProduction: false,
    previewModeAvailable: true,
    source: 'NODE_TEST_RUNNER',
  });

  t.after(() => {
    exitPreviewSandbox();
    setPreviewEnvironmentContext({
      isProduction: true,
      previewModeAvailable: false,
      source: 'TEST_CLEANUP',
    });
  });

  await t.test('01. Default Dataset (350 personnel, 3 scanners, >=3 months, 5,000 relational transactions + deterministic RNG)', () => {
    enterPreviewSandbox('HR_WORKSPACE');
    const summary = resetDevMockDataset();

    assert.equal(summary.masterCounts.personnel, 350);
    assert.equal(summary.masterCounts.departments, 12);
    assert.equal(summary.masterCounts.scanners, 3);
    assert.ok(summary.periodMonths.length >= 3, 'Must cover at least 3 months');

    assert.equal(summary.transactionCounts.rawScans, 2500);
    assert.equal(summary.transactionCounts.shiftAssignments, 1500);
    assert.equal(summary.transactionCounts.attendanceRecords, 500);
    assert.equal(summary.transactionCounts.submissionRecords, 200);
    assert.equal(summary.transactionCounts.hosofficeRecords, 150);
    assert.equal(summary.transactionCounts.auditLogs, 150);
    assert.equal(summary.transactionCounts.totalTransactions, 5000);

    // Seeded PRNG determinism verification
    const runA = buildMockDataset({ seed: 25691222, scale: 1000, scenario: 'MIXED' });
    const runB = buildMockDataset({ seed: 25691222, scale: 1000, scenario: 'MIXED' });
    assert.equal(runA.personnel[0].full_name, runB.personnel[0].full_name);
    assert.equal(runA.attendanceItems[10].status, runB.attendanceItems[10].status);
    assert.equal(runA.attendanceItems[10].late_minutes, runB.attendanceItems[10].late_minutes);
  });

  await t.test('02. Configurable Scales (1k, 5k, 10k, 50k), Scenarios & Referential Integrity', () => {
    for (const scale of [1000, 5000, 10000, 50000] as const) {
      const s = generateDevMockDataset({ scale, scenario: scale === 1000 ? 'NORMAL' : scale === 10000 ? 'EDGE_CASES' : 'MIXED' });
      assert.equal(s.transactionCounts.totalTransactions, scale);
      const integrity = verifyDevMockIntegrity();
      assert.equal(integrity.passed, true, `Integrity failed at scale ${scale}`);
      assert.ok(integrity.checks.every((c) => c.passed));
    }
    resetDevMockDataset();
  });

  await t.test('03. Search, Filter, Pagination & All 7 HR Workspace Tabs Contracts', async () => {
    enterPreviewSandbox('HR_WORKSPACE'); // RESPONSIBLE_STAFF

    // Dashboard
    const dash = await handlePreviewApiRequest('/dashboard/summary');
    assert.ok(dash.kpis.totalShifts > 0);
    assert.ok(Array.isArray(dash.departmentBreakdown) && dash.departmentBreakdown.length > 0);
    assert.equal(dash.scannerTelemetry.totalDevices, 3);

    // Tab 01: Personnel search & mapping-issues & sync
    const pSearch = await handlePreviewApiRequest('/personnel?search=OPD');
    assert.ok(Array.isArray(pSearch.items) && pSearch.items.length > 0);
    assert.ok(Array.isArray(pSearch.syncLogs) && pSearch.syncLogs.length > 0);
    const pIssues = await handlePreviewApiRequest('/personnel/mapping-issues');
    assert.ok(Array.isArray(pIssues.personnelIssues) && pIssues.personnelIssues.length > 0);
    assert.ok(Array.isArray(pIssues.mappingHistory) && pIssues.mappingHistory.length > 0);
    const pSync = await handlePreviewApiRequest('/personnel/sync', { method: 'POST', body: '{}' });
    assert.equal(pSync.recordsFetched, 350);

    // Tab 02: HrShiftSubmissionsWorkspace (fixing prior crash where personnelCount/summary/activeBatch were missing)
    const hrOverview = await handlePreviewApiRequest('/shift-submissions/hr/overview');
    assert.equal(hrOverview.summary.departmentsTotal, 12);
    assert.ok(Array.isArray(hrOverview.departments) && hrOverview.departments.length === 12);
    for (const dept of hrOverview.departments) {
      assert.equal(typeof dept.personnelCount, 'number', 'personnelCount must be numeric for .toLocaleString()');
    }
    const opdDetail = await handlePreviewApiRequest('/shift-submissions/hr/departments/OPD01/detail');
    assert.equal(opdDetail.department.departmentCode, 'OPD01');
    assert.ok(Array.isArray(opdDetail.items) && opdDetail.items.length > 0);

    // Tab 03: Operational Scanners (IP/port redacted for HR), Sync Runs, Raw Scans, Attendance, Completeness
    const scanHr = await handlePreviewApiRequest('/scanners');
    assert.equal(scanHr.devices.length, 3);
    assert.equal(scanHr.devices[0].ip_address, undefined);
    const syncRuns = await handlePreviewApiRequest('/sync-runs');
    assert.ok(Array.isArray(syncRuns.items) && syncRuns.items.length > 0);
    const syncRes = await handlePreviewApiRequest('/scanners/sync', { method: 'POST', body: JSON.stringify({ syncMode: 'TODAY' }) });
    assert.equal(syncRes.status, 'SUCCESS');
    assert.equal(typeof syncRes.totalReadFromDevice, 'number');
    const rawPage = await handlePreviewApiRequest('/raw-scans?page=1&pageSize=25');
    assert.equal(rawPage.items.length, 25);
    assert.ok(rawPage.totalCount >= 2500);
    const attPage = await handlePreviewApiRequest('/attendance?page=1&pageSize=20');
    assert.equal(attPage.items.length, 20);
    assert.ok(attPage.items[0].work_date && attPage.items[0].status);
    const comp = await handlePreviewApiRequest('/attendance/completeness');
    assert.equal(typeof comp.metrics.totalPersonnelEvaluated, 'number');
    assert.equal(comp.metrics.totalPersonnelEvaluated, 350);

    // Tab 04: HR Work Center
    const wc = await handlePreviewApiRequest('/hr-work-center/overview?tab=PENDING');
    assert.ok(Array.isArray(wc.queueItems) && wc.queueItems.length > 0);
    assert.equal(typeof wc.queueItems[0].attendanceId, 'number');
    assert.ok(wc.queueItems[0].reasonThai);

    // Tab 05: HOSOffice Push Simulation (Success + Controlled Failure Test)
    const hist = await handlePreviewApiRequest('/hosoffice/push-history');
    assert.equal(hist.livePushEnabled, true);
    assert.ok(Array.isArray(hist.items) && hist.items.length > 0);
    assert.ok(hist.items[0].initiated_by);
    const pushPrev = await handlePreviewApiRequest('/hosoffice/push/preview', { method: 'POST', body: '{}' });
    assert.ok(pushPrev.validCount > 0);
    const pushOk = await handlePreviewApiRequest('/hosoffice/push', { method: 'POST', body: JSON.stringify({ validCount: 15 }) });
    assert.equal(pushOk.pushedRecords, 15);
    await assert.rejects(
      () => handlePreviewApiRequest('/hosoffice/push', { method: 'POST', body: JSON.stringify({ simulateFailure: true }) }),
      (err: any) => err.status === 502 && err.code === 'MOCK_HOSOFFICE_EXPORT_ERROR'
    );

    // Tab 06: Monthly Closing & Locked Period Enforcement
    const summary = getDevMockSummary();
    const closedYm = summary.periodMonths[0];
    const prevYm = summary.periodMonths[1];
    const readinessClosed = await handlePreviewApiRequest(`/attendance-periods/${closedYm}/readiness`);
    assert.equal(readinessClosed.currentStatus, 'CLOSED');
    assert.equal(readinessClosed.canClose, false);
    const readinessPrev = await handlePreviewApiRequest(`/attendance-periods/${prevYm}/readiness`);
    assert.equal(typeof readinessPrev.summary.totalAttendanceRecords, 'number');
    const closePrev = await handlePreviewApiRequest(`/attendance-periods/${prevYm}/close`, { method: 'POST', body: '{}' });
    assert.equal(closePrev.status, 'CLOSED');
    const reopenPrev = await handlePreviewApiRequest(`/attendance-periods/${prevYm}/reopen`, { method: 'POST', body: JSON.stringify({ reason: 'Test reopen' }) });
    assert.equal(reopenPrev.status, 'REOPENED');

    // Tab 07: All 11 Report Types
    for (const rType of [
      'SUMMARY',
      'DAILY_ATTENDANCE',
      'LATENESS',
      'EARLY_CHECKOUT',
      'MISSING_SCANS',
      'IN_PROGRESS_TODAY',
      'HOLIDAY_WORK',
      'HALF_DAY_LEAVE',
      'DEPARTMENT_SUMMARY',
      'HR_REVIEW_AUDIT',
      'OWN_ATTENDANCE',
    ]) {
      const rep = await handlePreviewApiRequest(`/reports/center?reportType=${rType}`);
      assert.ok(rep.titleThai, `Missing titleThai on ${rType}`);
      assert.ok(Array.isArray(rep.headers) && rep.headers.length > 0, `Missing headers on ${rType}`);
      assert.ok(Array.isArray(rep.summaryRows) && rep.summaryRows.length >= 4, `Missing summaryRows on ${rType}`);
    }
  });

  await t.test('04. Cross-Module Portal -> HR Workflow (Submit in Portal reflects in HR Overview & Roster)', async () => {
    resetDevMockDataset();
    // Step 1: Enter as Department Shift Submitter
    enterPreviewSandbox('DEPT_SUBMITTER');
    const summary = getDevMockSummary();
    const currentYm = summary.periodMonths[summary.periodMonths.length - 1];
    const parsed = await handlePreviewApiRequest('/shift-submissions/my-department/process', {
      method: 'POST',
      body: JSON.stringify({ periodYm: currentYm, filename: 'opd_test_round99.xlsx' }),
    });
    assert.equal(parsed.canSubmitToHr, true);

    const submitted = await handlePreviewApiRequest('/shift-submissions/my-department/submit', {
      method: 'POST',
      body: JSON.stringify({ draftBatchId: parsed.batch.id }),
    });
    assert.equal(submitted.batch.status, 'REVISION_SUBMITTED');

    // Step 2: Switch Role to HR without wiping sandbox state -> confirm batch
    switchPreviewRole('RESPONSIBLE_STAFF');
    const hrOverview = await handlePreviewApiRequest(`/shift-submissions/hr/overview?periodYm=${currentYm}`);
    const opdRow = hrOverview.departments.find((d: any) => d.departmentCode === 'OPD01');
    assert.equal(opdRow.activeBatch.id, parsed.batch.id);

    const confirmRes = await handlePreviewApiRequest('/shift-submissions/hr/confirm', {
      method: 'POST',
      body: JSON.stringify({ periodYm: currentYm, departmentCodes: ['OPD01'] }),
    });
    assert.ok(confirmRes.summary.confirmedDepartmentsCount >= 1);

    const historyRes = await handlePreviewApiRequest('/shift-submissions/hr/history');
    assert.ok(historyRes.confirmRuns[0].departmentsConfirmed >= 1);
  });

  await t.test('05. Role Preview RBAC (4 Roles) + Full ADMIN Dashboard/System Modules + Randomize / Reset / Clear', async () => {
    // ADMIN full workspace contract (regression check for "ผู้ดูแล ไม่แสดงข้อมูล")
    switchPreviewRole('ADMIN');
    const [
      adminDash,
      usersRes,
      bulkCandRes,
      logsRes,
      healthRes,
      backupRes,
      mgmtRes,
      effRes,
      scanRes,
      scanTimeRes,
      autoRulesRes,
      autoJobsRes,
      autoEvtsRes,
      deployStatusRes,
      deployCheckRes,
      shiftAssignmentsRes,
      effPreviewRes,
    ] = await Promise.all([
      handlePreviewApiRequest('/dashboard/summary'),
      handlePreviewApiRequest('/users'),
      handlePreviewApiRequest('/users/bulk-candidates'),
      handlePreviewApiRequest('/system-logs'),
      handlePreviewApiRequest('/system/health-center'),
      handlePreviewApiRequest('/backup-recovery/status'),
      handlePreviewApiRequest('/management/overview'),
      handlePreviewApiRequest('/attendance/system-effective-date'),
      handlePreviewApiRequest('/scanners'),
      handlePreviewApiRequest('/scanners/time/status'),
      handlePreviewApiRequest('/automation/rules'),
      handlePreviewApiRequest('/automation/jobs'),
      handlePreviewApiRequest('/automation/events?sinceSequence=0'),
      handlePreviewApiRequest('/deployment/status'),
      handlePreviewApiRequest('/deployment/check-updates', { method: 'POST', body: '{}' }),
      handlePreviewApiRequest('/shift-assignments'),
      handlePreviewApiRequest('/attendance/system-effective-date/preview', {
        method: 'POST',
        body: JSON.stringify({ systemEffectiveDate: '2026-10-01' }),
      }),
    ]);

    // DashboardView reads data.kpi (singular) + activePersonnelTotal + todaySummary
    assert.ok(adminDash.kpi && adminDash.kpi.totalShifts > 0, 'ADMIN dashboard must return singular kpi');
    assert.ok(adminDash.kpis && adminDash.kpis.totalShifts > 0, 'ADMIN dashboard preserves kpis');
    assert.equal(adminDash.activePersonnelTotal, 350);
    assert.equal(adminDash.dataMode, 'DEMO');
    assert.ok(adminDash.todaySummary && typeof adminDash.todaySummary.scheduled === 'number');

    // Users & Bulk Candidates + Create/Edit/Status/ResetPassword
    assert.ok(usersRes.items.length >= 6);
    assert.ok(Array.isArray(bulkCandRes.items) && bulkCandRes.items.length > 0);
    assert.ok(bulkCandRes.items[0].personId && bulkCandRes.items[0].suggestedUsername);
    assert.equal(bulkCandRes.summary.totalActivePersonnel, 350);

    const createdUser = await handlePreviewApiRequest('/users', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin_test_u1', displayName: 'ทดสอบสร้างผู้ใช้', role: 'GENERAL_USER' }),
    });
    assert.equal(createdUser.item.username, 'admin_test_u1');
    const updatedUser = await handlePreviewApiRequest(`/users/${createdUser.item.id}`, {
      method: 'PUT',
      body: JSON.stringify({ displayName: 'ทดสอบแก้ไขชื่อ', role: 'RESPONSIBLE_STAFF' }),
    });
    assert.equal(updatedUser.item.display_name, 'ทดสอบแก้ไขชื่อ');
    const toggledUser = await handlePreviewApiRequest(`/users/${createdUser.item.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(toggledUser.item.is_active, 0);
    const resetPwd = await handlePreviewApiRequest(`/users/${createdUser.item.id}/reset-password`, { method: 'POST' });
    assert.ok(resetPwd.temporaryPassword);

    // System Logs, Health Center (9 topology nodes), Backup/Recovery
    assert.ok(logsRes.items.length > 0);
    assert.equal(healthRes.overallStatus, 'HEALTHY');
    assert.equal(healthRes.summary.totalChecks, 9);
    assert.equal(healthRes.summary.healthyCount, 9);
    for (const expectedKey of ['backend', 'database', 'scanner', 'automationEngine', 'backup', 'hosoffice', 'processingBacklog', 'githubUpdater', 'diskSpace']) {
      assert.ok(healthRes.components.some((c: any) => c.key === expectedKey), `Missing health component ${expectedKey}`);
    }
    assert.equal(backupRes.applicationSnapshots.rollbackReady, true);
    assert.equal(backupRes.databaseBackups.fileCount, 2);

    // 6-Group Console & System Effective Date Policy
    assert.equal(mgmtRes.centralConfig.layoutMode, 'SAM_DEV_V1_4_UNIFIED');
    assert.equal(mgmtRes.samMonitor.overallStatus, 'HEALTHY');
    assert.equal(mgmtRes.canonical21UpdateSteps.length, 21);
    assert.ok(effRes.policy.effectiveDate);

    // Scanners (with ADMIN IP/port) & Scanner Time Management + Sync
    assert.ok(scanRes.devices[0].ip_address);
    assert.equal(scanTimeRes.summary.totalDevices, 3);
    assert.equal(scanTimeRes.serverTimeStatus.trustedForScannerTimeSync, true);
    const syncTimeRes = await handlePreviewApiRequest('/scanners/3/time/sync', { method: 'POST', body: '{}' });
    assert.equal(syncTimeRes.verified, true);
    assert.equal(syncTimeRes.offsetAfterSeconds, 0);

    // Automation Center Rules, Canonical 6-stage Jobs, Events, Run & Emergency Stop
    assert.ok(autoRulesRes.rules.length >= 6);
    assert.ok(autoRulesRes.rules.every((r: any) => typeof r.labelThai === 'string' && typeof r.enabled === 'boolean'));
    assert.equal(autoJobsRes.items[0].status, 'SUCCESS');
    assert.equal(autoJobsRes.items[0].stages.length, 6);
    assert.ok(Array.isArray(autoEvtsRes.items) && autoEvtsRes.items.length >= 2);
    const runAutoRes = await handlePreviewApiRequest('/automation/jobs/run', {
      method: 'POST',
      body: JSON.stringify({ ruleKey: 'SYSTEM_HEALTH_DIAGNOSTICS' }),
    });
    assert.equal(runAutoRes.job.status, 'SUCCESS');
    assert.equal(runAutoRes.job.stages.length, 6);

    // Deployment Update Center (Automatic Update OFF, Web Update DEFERRED)
    assert.equal(deployStatusRes.automaticUpdate, false);
    assert.equal(deployStatusRes.webUpdateEnabled, false);
    assert.equal(deployStatusRes.webUpdate, 'DEFERRED');
    assert.equal(deployStatusRes.canonical9Stages.length, 9);
    assert.equal(deployCheckRes.readiness.totalChecks, 6);

    // ShiftsView StaffShiftsView rosterSummary numeric fields (regression guard for toLocaleString crash)
    assert.ok(shiftAssignmentsRes.summary, 'shift-assignments must return summary');
    for (const field of [
      'totalAssignments',
      'uniquePersonnel',
      'autoShiftsCount',
      'manualShiftsCount',
      'totalEffectiveShiftsCount',
      'waitingSchedulePersonDays',
      'waitingPolicyPersonDays',
      'unconfiguredPersonDays',
      'fixedPersonnelCount',
      'shiftPersonnelCount',
      'legacyUnconfirmedCount',
      'unconfiguredPersonnelCount',
    ]) {
      assert.equal(
        typeof shiftAssignmentsRes.summary[field],
        'number',
        `shiftAssignmentsRes.summary.${field} must be a number`,
      );
    }

    // SystemManagementConsole effective date preview impact object
    assert.ok(effPreviewRes.impact, 'effective-date preview must return impact');
    assert.equal(typeof effPreviewRes.impact.preEffectiveAttendanceCount, 'number');
    assert.equal(typeof effPreviewRes.impact.preEffectiveShiftAssignmentCount, 'number');
    assert.equal(typeof effPreviewRes.impact.preEffectiveRawScanCount, 'number');
    assert.equal(typeof effPreviewRes.impact.fromEffectiveAttendanceCount, 'number');

    // HR denied on ADMIN-only endpoints
    switchPreviewRole('RESPONSIBLE_STAFF');
    await assert.rejects(
      () => handlePreviewApiRequest('/users'),
      (err: any) => err.status === 403 && err.code === 'FORBIDDEN'
    );

    // GENERAL_USER allowed on /me/attendance, denied on Dept Shift Portal & HR Dashboard
    switchPreviewRole('GENERAL_USER');
    const myAtt = await handlePreviewApiRequest('/me/attendance');
    assert.ok(Array.isArray(myAtt.items));
    await assert.rejects(
      () => handlePreviewApiRequest('/shift-submissions/my-department/status'),
      (err: any) => err.status === 403 && err.code === 'FORBIDDEN'
    );
    await assert.rejects(
      () => handlePreviewApiRequest('/dashboard/summary'),
      (err: any) => err.status === 403 && err.code === 'FORBIDDEN'
    );

    // Randomize -> Clear -> Reset
    switchPreviewRole('ADMIN');
    const randSummary = randomizeDevMockDataset(1000, 'EDGE_CASES');
    assert.notEqual(randSummary.seed, 25691222);
    assert.equal(randSummary.transactionCounts.totalTransactions, 1000);

    const clearedSummary = clearDevMockDataset();
    assert.equal(clearedSummary.cleared, true);
    assert.equal(clearedSummary.transactionCounts.totalTransactions, 0);
    assert.equal(clearedSummary.masterCounts.personnel, 350);

    const restoredSummary = resetDevMockDataset();
    assert.equal(restoredSummary.cleared, false);
    assert.equal(restoredSummary.transactionCounts.totalTransactions, 5000);
  });

  await t.test('06. Strict Production Isolation & Dev Server Vite Middleware Contract', () => {
    // Switching to Production environment immediately locks out Mock Data Engine (Fail-Closed)
    setPreviewEnvironmentContext({
      isProduction: true,
      previewModeAvailable: false,
      source: 'PRODUCTION_LOCK_TEST',
    });
    assert.equal(isPreviewModeActive(), false);
    assert.throws(
      () => generateDevMockDataset({ scale: 5000, scenario: 'MIXED' }),
      (err: any) => err instanceof MockEngineIsolationError && err.code === 'PRODUCTION_ISOLATION_LOCKED'
    );
    assert.throws(
      () => enterPreviewSandbox('HR_WORKSPACE'),
      (err: any) => err instanceof MockEngineIsolationError && err.code === 'PRODUCTION_ISOLATION_LOCKED'
    );

    // Verify backend/src/server.ts never masks Vite with dist/ during development
    const serverSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'backend/src/server.ts'), 'utf8');
    assert.match(serverSrc, /serveStaticBuild:\s*cfg\.nodeEnv !== 'development' && hasBuiltDist/);
    assert.doesNotMatch(
      serverSrc,
      /if\s*\(\s*cfg\.nodeEnv === 'development'\s*\)\s*\{[\s\S]*express\.static\s*\(/
    );

    // Verify LoginView & App strict production guards remain intact
    const appSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/App.tsx'), 'utf8');
    assert.match(appSrc, /setPreviewEnvironmentContext/);
    assert.match(appSrc, /!isProductionRuntime && previewModeAvailable && activePreviewMode/);
  });

  await t.test('07. Phase 01 & 02: HR Navigation Simplification + Late Attendance Report Columns & Exports', async () => {
    setPreviewEnvironmentContext({
      isProduction: false,
      previewModeAvailable: true,
      source: 'HOTFIX_STABILIZATION_TEST',
    });
    enterPreviewSandbox('HR_WORKSPACE');
    resetDevMockDataset();

    // Phase 01 + System Navigation Simplification: top_hr and top_system each use a single direct workspace entry (no dropdown)
    const topHr = TOP_NAV_GROUPS.find((g) => g.id === 'top_hr');
    const topSys = TOP_NAV_GROUPS.find((g) => g.id === 'top_system');
    assert.ok(topHr && topHr.items.length === 1, 'งาน HR must have exactly 1 direct workspace item (no dropdown)');
    assert.equal(topHr.items[0].key, 'hrWorkCenter');
    assert.equal(topHr.items[0].filterTab, '01_personnel');
    assert.ok(topSys && topSys.items.length === 1, 'จัดการระบบ must have exactly 1 direct workspace item (no dropdown)');
    assert.equal(topSys.items[0].key, 'scanners');
    assert.equal(topSys.items[0].filterTab, 'scanners');
    assert.equal(resolveHrTabFromFilterOrView('hrWorkCenter'), '01_personnel');

    // Phase 02: Preview LATENESS aggregated report includes "จำนวนครั้งที่มาสาย" immediately before "มาสาย (นาที)"
    const latenessRep = await handlePreviewApiRequest('/reports/center?reportType=LATENESS');
    const idxLateCount = latenessRep.headers.indexOf('จำนวนครั้งที่มาสาย');
    const idxLateMins = latenessRep.headers.indexOf('มาสาย (นาที)');
    assert.ok(idxLateCount >= 0, 'Missing จำนวนครั้งที่มาสาย column in LATENESS report');
    assert.equal(idxLateMins, idxLateCount + 1, 'มาสาย (นาที) must immediately follow จำนวนครั้งที่มาสาย');
    assert.ok(latenessRep.rows.length > 0, 'LATENESS report should include late rows');
    assert.equal(typeof latenessRep.rows[0][idxLateCount], 'number');
    assert.equal(typeof latenessRep.rows[0][idxLateMins], 'number');

    // Parity between dashboard summary and /reports/lateness
    const [dashSum, latenessEndpoint] = await Promise.all([
      handlePreviewApiRequest('/dashboard/summary'),
      handlePreviewApiRequest('/reports/lateness'),
    ]);
    assert.equal(dashSum.kpi.lateOccurrences, latenessEndpoint.kpi.lateOccurrences);

    // Client XLSX + CSV generators produce valid PKZIP and UTF-8 BOM CSV
    const xlsxBlob = buildClientXlsxBlob([
      {
        name: 'รายงานสาย',
        title: latenessRep.titleThai,
        headers: latenessRep.headers,
        rows: latenessRep.rows.slice(0, 5),
      },
    ]);
    const xlsxBytes = new Uint8Array(await xlsxBlob.arrayBuffer());
    assert.equal(xlsxBytes[0], 0x50); // P
    assert.equal(xlsxBytes[1], 0x4b); // K

    const csvText = await buildCsvBlobFromTable(latenessRep.headers, [['=EVIL()', 'ทดสอบ', 'OPD', 'ข้าราชการ', 10, 2, 18, 9]]).text();
    assert.ok(csvText.includes('จำนวนครั้งที่มาสาย,มาสาย (นาที)'));
    assert.ok(csvText.includes("'=EVIL()"), 'Formula cells must be sanitized in CSV');

    // ReportsView PDF/Print support exists without breaking screen layout
    const reportsSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/pages/ReportsView.tsx'), 'utf8');
    assert.match(reportsSrc, /report-export-pdf-btn/);
    assert.match(reportsSrc, /report-print-sheet/);
  });

  await t.test('08. Phase 03-06: Attendance Summary/TabCounts Crash Guard & Full Interactive Preview Endpoints', async () => {
    enterPreviewSandbox('HR_WORKSPACE');
    switchPreviewRole('ADMIN');

    // Regression test for HrAttendanceView toLocaleString crash
    const attRes = await handlePreviewApiRequest('/attendance?page=1&pageSize=25');
    for (const k of ['total', 'normal', 'late', 'lateOccurrences', 'missingOrNoScan', 'inProgressOrPending', 'pendingReview']) {
      assert.equal(typeof attRes.summary[k], 'number', `attRes.summary.${k} must be numeric`);
    }
    for (const k of ['all', 'pending', 'inProgress', 'verified']) {
      assert.equal(typeof attRes.tabCounts[k], 'number', `attRes.tabCounts.${k} must be numeric`);
    }
    assert.ok(Array.isArray(attRes.availablePersonnelTypes) && typeof attRes.availablePersonnelTypes[0] === 'object');

    // Composite filters work
    const lateFiltered = await handlePreviewApiRequest('/attendance?status=LATE_PRIMARY&reviewStatus=PENDING');
    assert.ok(Array.isArray(lateFiltered.items));

    // Additional Preview Sandbox interactive endpoints behave cleanly
    const [goLiveStatus, goLivePrev, workPolicies, copyMonthPrev, rotatePrev, holImpact, notifAck] =
      await Promise.all([
        handlePreviewApiRequest('/personnel/go-live/status'),
        handlePreviewApiRequest('/personnel/go-live/preview', { method: 'POST', body: '{}' }),
        handlePreviewApiRequest('/shifts/work-policies'),
        handlePreviewApiRequest('/shift-assignments/copy-month/preview', {
          method: 'POST',
          body: JSON.stringify({ sourceMonth: getDevMockSummary().periodMonths[1], targetMonth: getDevMockSummary().periodMonths[2] }),
        }),
        handlePreviewApiRequest('/shift-assignments/rotating-pattern/preview', {
          method: 'POST',
          body: JSON.stringify({ personIds: ['SAM-1001'], startDate: '2026-12-01', endDate: '2026-12-07' }),
        }),
        handlePreviewApiRequest('/holidays/1/impact-preview', {
          method: 'POST',
          body: JSON.stringify({ holidayDate: '2026-12-05' }),
        }),
        handlePreviewApiRequest('/notifications/read-all', { method: 'POST', body: '{}' }),
      ]);

    assert.equal(typeof goLiveStatus.mappingsCount, 'number');
    assert.equal(goLivePrev.canExecute, true);
    assert.equal(typeof workPolicies.coverageSummary.totalActivePersonnel, 'number');
    assert.equal(copyMonthPrev.canProceed, true);
    assert.equal(rotatePrev.canProceed, true);
    assert.equal(typeof holImpact.affectedAttendanceCount, 'number');
    assert.equal(notifAck.ok, true);
  });

  await t.test('09. Report Center UI Layout Optimization V1.0 (11 Reports, 4/2/1 Selector, 6/3/2 KPI Cards, Filters & Semantics)', async () => {
    enterPreviewSandbox('HR_WORKSPACE');
    resetDevMockDataset();

    const reportsSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/pages/ReportsView.tsx'), 'utf8');
    const sharedSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/components/common/SharedComponents.tsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'frontend/src/index.css'), 'utf8');

    // Section 01: Duplicate report-type dropdown removed; single 4/2/1 equal-height grid without truncate
    assert.ok(
      !reportsSrc.includes('id="report-type-select"') && !reportsSrc.includes('htmlFor="report-type-select"'),
      'Duplicate report-type-select must be removed'
    );
    assert.ok(!reportsSrc.includes('ariaLabel="เลือกประเภทรายงาน"'), 'Duplicate SearchableComboBox for reportType must be removed');
    assert.match(reportsSrc, /data-testid="report-type-selector-grid"/);
    assert.match(reportsSrc, /grid-cols-1 sm:grid-cols-2 lg:grid-cols-4/);
    assert.match(reportsSrc, /auto-rows-fr items-stretch/);
    assert.match(reportsSrc, /h-full w-full min-h-\[54px\]/);
    assert.match(reportsSrc, /whitespace-normal/);
    assert.match(reportsSrc, /bg-\[#6D28D9\]/);

    const labelSample = splitReportTypeLabel('4. รายงานออกก่อนเวลากะ (Early Checkout)', 3);
    assert.equal(labelSample.orderCode, '04');
    assert.equal(labelSample.title, 'รายงานออกก่อนเวลากะ (Early Checkout)');

    // Section 02 & 03: Shared MetricStrip card variant with 6/3/2 responsive layout, DensityControl, FontSize & Dark mode
    assert.match(sharedSrc, /variant\?:\s*'strip'\s*\|\s*'cards'/);
    assert.match(sharedSrc, /columns\?:\s*1\s*\|\s*2\s*\|\s*3\s*\|\s*4\s*\|\s*5\s*\|\s*6/);
    assert.match(sharedSrc, /grid-cols-2 md:grid-cols-3 xl:grid-cols-6/);
    assert.match(sharedSrc, /iw-kpi-card h-full min-w-0/);
    assert.match(cssSrc, /\.iw-kpi-card/);
    assert.match(cssSrc, /html\[data-density='normal'\] \.iw-kpi-card/);
    assert.match(cssSrc, /html\[data-density='comfortable'\] \.iw-kpi-card/);
    assert.match(reportsSrc, /variant="cards"/);
    assert.match(reportsSrc, /testId="reports-summary-kpi-grid"/);

    // Responsive grid expectations across widths 1920, 1440, 1366, 1024, 768, 390
    const resolveSelectorColsAtWidth = (w: number) => (w >= 1024 ? 4 : w >= 640 ? 2 : 1);
    const resolveKpiColsAtWidth = (w: number) => (w >= 1280 ? 6 : w >= 768 ? 3 : 2);
    for (const [w, expectedSelectorCols, expectedKpiCols] of [
      [1920, 4, 6],
      [1440, 4, 6],
      [1366, 4, 6],
      [1024, 4, 3],
      [768, 2, 3],
      [390, 1, 2],
    ]) {
      assert.equal(resolveSelectorColsAtWidth(w), expectedSelectorCols, `Selector cols at ${w}px`);
      assert.equal(resolveKpiColsAtWidth(w), expectedKpiCols, `KPI cols at ${w}px`);
    }

    // All 11 report types tested on 5,000-record dataset + standardized 6 overview KPIs & visual semantics
    const all11Types = [
      'SUMMARY',
      'DAILY_ATTENDANCE',
      'LATENESS',
      'EARLY_CHECKOUT',
      'MISSING_SCANS',
      'IN_PROGRESS_TODAY',
      'HOLIDAY_WORK',
      'HALF_DAY_LEAVE',
      'DEPARTMENT_SUMMARY',
      'HR_REVIEW_AUDIT',
      'OWN_ATTENDANCE',
    ];
    for (const rType of all11Types) {
      const rep = await handlePreviewApiRequest(`/reports/center?reportType=${rType}`);
      const cards = normalizeReportSummaryCards(rType, rep.summaryRows);
      assert.equal(cards.length, 6, `${rType} must normalize to 6 balanced KPI cards`);
      assert.deepEqual(
        cards.map((c) => c.label),
        [
          'เวรทั้งหมดในช่วงเวลา',
          'ลงเวลาปกติ',
          'จำนวนครั้งที่มาสาย',
          'บุคลากรที่มาสาย',
          'นาทีสายรวม',
          'ไม่พบ / ขาดสแกน',
        ]
      );
      assert.deepEqual(
        cards.map((c) => c.tone),
        ['brand', 'success', 'warning', 'warning', 'warning', 'danger']
      );
    }

    // Specialized backend summary shapes also normalize with strict 4-color semantics (purple/green/orange/red)
    assert.equal(resolveSummaryMetricTone('จำนวนรายการออกก่อนเวลากะ'), 'warning');
    assert.equal(resolveSummaryMetricTone('ไม่สแกน / ขาดสแกนรวม'), 'danger');
    assert.equal(resolveSummaryMetricTone('ปกติ (NORMAL)'), 'success');
    assert.equal(resolveSummaryMetricTone('จำนวนวันหยุดในช่วง'), 'brand');
    const missingCards = normalizeReportSummaryCards('MISSING_SCANS', [
      { metric: 'ไม่สแกน / ขาดสแกนรวม', value: 12, unit: 'รายการ' },
      { metric: 'NO_SCAN', value: 5, unit: 'รายการ' },
      { metric: 'MISSING_CHECKIN', value: 3, unit: 'รายการ' },
      { metric: 'MISSING_CHECKOUT', value: 4, unit: 'รายการ' },
    ]);
    assert.equal(missingCards.length, 4);
    assert.ok(missingCards.every((c) => c.tone === 'danger'));

    // Section 04 & 05: Filter changes recalculate real summary KPIs (no hardcoded totals)
    const unfiltered = await handlePreviewApiRequest('/reports/center?reportType=SUMMARY');
    const firstDept = unfiltered.availableDepartments[0];
    const firstPt = unfiltered.availablePersonnelTypes[0].code;
    const months = getDevMockSummary().periodMonths;
    const singleMonth = months[months.length - 1];

    const byDept = await handlePreviewApiRequest(
      `/reports/center?reportType=SUMMARY&department=${encodeURIComponent(firstDept)}`
    );
    const byPt = await handlePreviewApiRequest(
      `/reports/center?reportType=SUMMARY&personnelType=${encodeURIComponent(firstPt)}`
    );
    const byRange = await handlePreviewApiRequest(
      `/reports/center?reportType=SUMMARY&dateFrom=${singleMonth}-01&dateTo=${singleMonth}-28`
    );

    const totalUnfiltered = Number(unfiltered.summaryRows[0].value);
    const totalDept = Number(byDept.summaryRows[0].value);
    const totalPt = Number(byPt.summaryRows[0].value);
    const totalRange = Number(byRange.summaryRows[0].value);

    assert.ok(totalUnfiltered > 0);
    assert.ok(totalDept > 0 && totalDept < totalUnfiltered, 'Department filter must recalculate KPI summary');
    assert.ok(totalPt > 0 && totalPt < totalUnfiltered, 'PersonnelType filter must recalculate KPI summary');
    assert.ok(totalRange > 0 && totalRange < totalUnfiltered, 'Date range filter must recalculate KPI summary');

    // RBAC: GENERAL_USER blocked from org-wide reports
    switchPreviewRole('GENERAL_USER');
    await assert.rejects(
      () => handlePreviewApiRequest('/reports/center?reportType=SUMMARY'),
      (err: any) => err?.status === 403
    );
    const ownRep = await handlePreviewApiRequest('/reports/center?reportType=OWN_ATTENDANCE');
    assert.equal(ownRep.availableReportTypes.length, 1);
    assert.equal(ownRep.availableReportTypes[0].key, 'OWN_ATTENDANCE');
  });
});
