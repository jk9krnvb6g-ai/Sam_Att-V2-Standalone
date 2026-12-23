/**
 * ============================================================================
 * SAM_ATT V2 — Intelligent Workspace (Phases 1–6) Comprehensive Verification Suite
 * File: backend/tests/intelligent-workspace-phases.test.ts
 * ============================================================================
 * Covers:
 * - Phase 1: Design System tokens, Light/Dark mode, Shared Components, App Shell, Sidebar 6-group/19-item invariant
 * - Phase 2: Holiday canonical 9-field JSON import, diff preview, manual-holiday overwrite protection, Personnel drawer & Dashboard Admin strip
 * - Phase 3: Central Automation Engine (default-disabled rules, 6 approved rules, HUMAN_APPROVAL_REQUIRED 403 blocklist,
 *            concurrency locks, idempotency, retries, timeout, cancellation, restart crash recovery, RBAC & audit)
 * - Phase 4: Notification Center (deterministic rules, dedupeKey, role isolation, GENERAL_USER Own-Only, read/read-all),
 *            System Health Center 9-subsystem parity, Scanner 4-dimension strip
 * - Phase 5: Backup & Recovery Center (ADMIN-only, App Snapshots vs DB Backups separation, honest recoveryVerified=false,
 *            autoRestoreEnabled=false), Update Center & HOSOffice fail-closed guardrails, Help Center automation guide
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_iw_${TEST_RUN_ID}.sqlite`);
const TEST_AUTO_STATE_PATH = path.join(os.tmpdir(), `sam_att_iw_auto_${TEST_RUN_ID}.json`);
const TEST_NOTIF_STATE_PATH = path.join(os.tmpdir(), `sam_att_iw_notif_${TEST_RUN_ID}.json`);
const TEST_BACKUP_DIR = path.join(os.tmpdir(), `sam_att_iw_dbbackup_${TEST_RUN_ID}`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_NOTIFICATION_STATE_PATH = TEST_NOTIF_STATE_PATH;
process.env.SAM_ATT_BACKUP_DIR = TEST_BACKUP_DIR;
process.env.JWT_SECRET = 'intelligent_workspace_test_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'intelligent_workspace_scanner_token_min_24_chars';

const CURRENT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(CURRENT_DIR, '..', '..');

import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';
import {
  HUMAN_APPROVAL_ONLY_ACTIONS,
  enqueueAndRunAutomationJob,
  recoverAutomationEngineAfterRestart,
  resetAutomationEngineForTests,
  setAutomationHandlerForTests,
  updateAutomationRule,
} from '../src/modules/automation/engine.ts';
import {
  CANONICAL_HOLIDAY_JSON_FIELDS,
  parseHolidayImportRowsFromJson,
} from '../src/modules/holidays/syncService.ts';
import { resetNotificationStateForTests } from '../src/modules/notifications/service.ts';
import { SIDEBAR_GROUPS, resolveSafeNavView } from '../../frontend/src/components/layout/Sidebar.tsx';
import { HELP_GUIDES, getGuideEntry } from '../../frontend/src/data/helpGuides.ts';

interface ApiCallResult {
  status: number;
  body: any;
}

async function apiCall(
  baseUrl: string,
  method: string,
  route: string,
  token?: string,
  payload?: unknown
): Promise<ApiCallResult> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}/api/Sam_Att${route}`, {
    method,
    headers,
    body: payload !== undefined ? JSON.stringify(payload) : undefined,
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { rawText: text };
  }
  return { status: res.status, body };
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await apiCall(baseUrl, 'POST', '/auth/login', undefined, { username, password });
  assert.equal(res.status, 200, `Login failed for ${username}: ${JSON.stringify(res.body)}`);
  assert.ok(res.body?.token, `Missing JWT token for ${username}`);
  return String(res.body.token);
}

let serverUrl = '';
let closeServer: (() => Promise<void>) | null = null;
let adminToken = '';
let staffToken = '';
let generalToken = '';

test.before(async () => {
  fs.mkdirSync(TEST_BACKUP_DIR, { recursive: true });
  const sampleDumpContent = '-- test backup dump header\nSELECT 1;\n';
  const sampleDumpSha256 = crypto.createHash('sha256').update(sampleDumpContent, 'utf8').digest('hex');
  fs.writeFileSync(
    path.join(TEST_BACKUP_DIR, 'sam_att_20261210_0200.sql'),
    sampleDumpContent,
    'utf8'
  );
  fs.writeFileSync(
    path.join(TEST_BACKUP_DIR, 'sam_att_20261210_0200.sql.sha256'),
    `${sampleDumpSha256}  sam_att_20261210_0200.sql\n`,
    'utf8'
  );

  resetSqliteInstanceForTests();
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);
  resetNotificationStateForTests(TEST_NOTIF_STATE_PATH);

  const app = createExpressApp();
  const started = await startIsolatedTestServer(app);
  serverUrl = started.baseUrl;
  closeServer = started.close;

  adminToken = await loginAs(serverUrl, 'admin', 'Admin@SamAtt2026');
  staffToken = await loginAs(serverUrl, 'hrstaff', 'Staff@SamAtt2026');
  generalToken = await loginAs(serverUrl, 'user1003', 'User@SamAtt2026');
});

test.after(async () => {
  resetAutomationEngineForTests(null);
  if (closeServer) {
    await closeServer();
    closeServer = null;
  }
  resetSqliteInstanceForTests();
  for (const p of [TEST_DB_PATH, TEST_AUTO_STATE_PATH, TEST_NOTIF_STATE_PATH]) {
    if (fs.existsSync(p)) {
      try {
        fs.unlinkSync(p);
      } catch {
        // ignore cleanup error
      }
    }
  }
  if (fs.existsSync(TEST_BACKUP_DIR)) {
    try {
      fs.rmSync(TEST_BACKUP_DIR, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

/* ============================================================================
 * PHASE 1: Design Foundation, Dark Mode, Shared Components & App Shell
 * ============================================================================ */
test('Phase 1 — Design system tokens, dark mode variant, reduced motion, and Sidebar 6/19 invariant', () => {
  const indexCss = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/index.css'), 'utf8');
  assert.match(indexCss, /@custom-variant dark/, 'index.css must declare Tailwind v4 @custom-variant dark');
  assert.match(indexCss, /\.dark\s*\{/, 'index.css must define .dark semantic tokens');
  assert.match(indexCss, /prefers-reduced-motion:\s*reduce/, 'index.css must respect prefers-reduced-motion');
  assert.match(indexCss, /#8066B5/i, 'index.css must preserve soft purple #8066B5 brand color');

  const themeSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'frontend/src/components/common/ThemeContext.tsx'),
    'utf8'
  );
  assert.match(themeSrc, /sam_att_theme_mode/, 'ThemeContext must persist mode in localStorage');
  assert.match(themeSrc, /return 'light'/, 'ThemeContext must default to light mode');

  const sharedSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'frontend/src/components/common/SharedComponents.tsx'),
    'utf8'
  );
  for (const symbol of [
    'export function KpiCard',
    'export function SearchInput',
    'export function DateRangeSelector',
    'export function ProgressBar',
    'export function SkeletonBlock',
    'export function ErrorState',
    'export function ActivityTimeline',
    'export function JobStatusCard',
  ]) {
    assert.ok(sharedSrc.includes(symbol), `SharedComponents.tsx missing ${symbol}`);
  }

  // UAT-F01 Sidebar structure guardrail preserved (6 groups / 19 items)
  assert.equal(SIDEBAR_GROUPS.length, 6, 'SIDEBAR_GROUPS must remain 6 groups');
  const totalNavItems = SIDEBAR_GROUPS.reduce((acc, g) => acc + g.items.length, 0);
  assert.equal(totalNavItems, 19, 'SIDEBAR_GROUPS must remain 19 items');

  // RBAC route resolution for 'automation' (ADMIN-only per V1.3)
  assert.equal(resolveSafeNavView('automation', 'ADMIN'), 'automation');
  assert.equal(resolveSafeNavView('automation', 'RESPONSIBLE_STAFF'), 'dashboard');
  assert.equal(resolveSafeNavView('automation', 'GENERAL_USER'), 'myAttendance');

  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/App.tsx'), 'utf8');
  const sysMgmtSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'frontend/src/pages/SystemManagementWorkspaceView.tsx'),
    'utf8'
  );
  assert.ok(appSrc.includes('ThemeProvider'), 'App.tsx must wrap shell with ThemeProvider');
  assert.ok(appSrc.includes('GlobalSearchModal'), 'App.tsx must mount GlobalSearchModal (Ctrl+K)');
  assert.ok(appSrc.includes('NotificationCenterPopover'), 'App.tsx must mount NotificationCenterPopover');
  assert.ok(appSrc.includes('SystemManagementWorkspaceView'), 'App.tsx must wire SystemManagementWorkspaceView');
  assert.ok(sysMgmtSrc.includes('AutomationCenterView'), 'SystemManagementWorkspaceView.tsx must wire AutomationCenterView');
});

/* ============================================================================
 * PHASE 2: Holiday Canonical 9-Field JSON Import & Manual Overwrite Protection
 * ============================================================================ */
test('Phase 2 — Holiday 9-field JSON parser validates canonical schema and rejects malformed JSON', () => {
  assert.equal(CANONICAL_HOLIDAY_JSON_FIELDS.length, 9);
  const sampleJson = JSON.stringify([
    {
      holiday_date: '2098-04-13',
      holiday_name: 'วันสงกรานต์ (ทดสอบ JSON)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      announcement_ref: 'มติ ครม. 2598',
      notes: 'ทดสอบนำเข้า 9 ฟิลด์มาตรฐาน',
    },
  ]);

  const rows = parseHolidayImportRowsFromJson({ jsonText: sampleJson });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].holidayDate, '2098-04-13');
  assert.equal(rows[0].holidayName, 'วันสงกรานต์ (ทดสอบ JSON)');
  assert.equal(rows[0].category, 'NATIONAL');
  assert.equal(rows[0].scopeType, 'ALL');
  assert.equal(rows[0].overridePolicy, 'EXEMPT');
  assert.equal(rows[0].announcementRef, 'มติ ครม. 2598');

  assert.throws(() => parseHolidayImportRowsFromJson({ jsonText: '{invalid-json' }), /JSON/);
  assert.throws(() => parseHolidayImportRowsFromJson({ jsonText: '{"notAnArray":true}' }), /อาเรย์|JSON/);
});

test('Phase 2 — Holiday JSON import preview, manual-holiday overwrite protection, approval & audit trail', async () => {
  // 1. Create a manually-entered holiday (import_batch_id = NULL) on 2098-05-01
  const manualCreate = await apiCall(serverUrl, 'POST', '/holidays', staffToken, {
    holidayDate: '2098-05-01',
    holidayName: 'วันแรงงาน (HR กำหนดเอง)',
    category: 'NATIONAL',
    scopeType: 'ALL',
    overridePolicy: 'EXEMPT',
    notes: 'เพิ่มด้วยตนเอง',
  });
  assert.ok(
    manualCreate.status === 201 || manualCreate.status === 200,
    `Manual holiday creation failed: ${JSON.stringify(manualCreate.body)}`
  );

  // 2. Preview JSON import containing 1 NEW holiday (2098-05-05) and 1 CHANGED manual-protected holiday (2098-05-01)
  const jsonPayload = JSON.stringify([
    {
      holiday_date: '2098-05-05',
      holiday_name: 'วันฉัตรมงคล (JSON 9 ฟิลด์)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      announcement_ref: 'ประกาศ JSON-TEST-2098',
      notes: 'นำเข้าผ่าน JSON',
    },
    {
      holiday_date: '2098-05-01',
      holiday_name: 'วันแรงงานแห่งชาติ (ชื่อใหม่จาก JSON)',
      category: 'NATIONAL',
      scope_type: 'ALL',
      department_name: null,
      person_id: null,
      override_policy: 'EXEMPT',
      announcement_ref: 'ประกาศ JSON-TEST-2098',
      notes: 'พยายามเขียนทับรายการ Manual',
    },
  ]);

  const previewRes = await apiCall(serverUrl, 'POST', '/holidays/import/preview', staffToken, {
    mode: 'JSON',
    targetYearCe: 2098,
    sourceName: 'ไฟล์ JSON มาตรฐาน 9 ฟิลด์',
    announcementRef: 'JSON-TEST-2098',
    jsonText: jsonPayload,
  });
  assert.ok(
    previewRes.status === 201 || previewRes.status === 200,
    `JSON preview failed: ${JSON.stringify(previewRes.body)}`
  );
  assert.ok(previewRes.body.batchId > 0);
  assert.equal(previewRes.body.summary.newCount, 1);
  assert.equal(previewRes.body.summary.changedCount, 1);

  const newItem = previewRes.body.items.find((i: any) => i.holidayDate === '2098-05-05');
  const protectedItem = previewRes.body.items.find((i: any) => i.holidayDate === '2098-05-01');
  assert.ok(newItem, 'Missing NEW JSON item');
  assert.ok(protectedItem, 'Missing CHANGED manual-protected item');
  assert.equal(protectedItem.isManualProtected, true, 'Existing manual holiday must be marked isManualProtected=true');

  // 3. Attempting to approve ONLY the manual-protected item without allowOverwriteManual must be blocked (409)
  const blockedApprove = await apiCall(
    serverUrl,
    'POST',
    `/holidays/import/${previewRes.body.batchId}/approve`,
    staffToken,
    {
      itemIds: [protectedItem.id],
      previewDigest: previewRes.body.previewDigest,
    }
  );
  assert.equal(blockedApprove.status, 409, `Expected 409 manual overwrite block, got ${JSON.stringify(blockedApprove.body)}`);
  assert.equal(blockedApprove.body.error || blockedApprove.body.code, 'MANUAL_HOLIDAY_PROTECTED');

  // 4. Approving the NEW item succeeds and explicitly declares historicalAttendanceAutoRecalculated = false
  const approveNew = await apiCall(
    serverUrl,
    'POST',
    `/holidays/import/${previewRes.body.batchId}/approve`,
    staffToken,
    {
      itemIds: [newItem.id],
      previewDigest: previewRes.body.previewDigest,
    }
  );
  assert.equal(approveNew.status, 200, `Approve NEW JSON item failed: ${JSON.stringify(approveNew.body)}`);
  assert.equal(approveNew.body.historicalAttendanceAutoRecalculated, false);

  // 5. Verify manual holiday was NOT overwritten
  const manualRow = await dbQuery<{ holiday_name: string }>(
    "SELECT holiday_name FROM hospital_holidays WHERE holiday_date = '2098-05-01' AND is_active = 1 LIMIT 1"
  );
  assert.equal(manualRow[0]?.holiday_name, 'วันแรงงาน (HR กำหนดเอง)');

  // 6. Verify audit logs recorded preview & approval
  const auditRows = await dbQuery<{ action: string }>(
    "SELECT action FROM audit_logs WHERE action IN ('HOLIDAY_IMPORT_PREVIEW_CREATED', 'HOLIDAY_IMPORT_BATCH_APPROVED')"
  );
  const actions = new Set(auditRows.map((r) => r.action));
  assert.ok(actions.has('HOLIDAY_IMPORT_PREVIEW_CREATED'), 'Missing HOLIDAY_IMPORT_PREVIEW_CREATED audit log');
  assert.ok(actions.has('HOLIDAY_IMPORT_BATCH_APPROVED'), 'Missing HOLIDAY_IMPORT_BATCH_APPROVED audit log');

  // Clean up test holidays
  await dbExecute("DELETE FROM hospital_holidays WHERE holiday_date IN ('2098-05-01', '2098-05-05')");
});

/* ============================================================================
 * PHASE 3: Central Automation Engine (Rules, Safety, Locks, Idempotency,
 *          Timeout, Retry, Cancel, Crash Recovery, RBAC & Audit)
 * ============================================================================ */
test('Phase 3 — Automation Engine enforces default-disabled rules, 6 approved rules, and RBAC', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  // GENERAL_USER blocked (403)
  const genSummary = await apiCall(serverUrl, 'GET', '/automation/summary', generalToken);
  assert.equal(genSummary.status, 403);

  // RESPONSIBLE_STAFF can read rules & summary, but CANNOT toggle rules (403)
  const staffRules = await apiCall(serverUrl, 'GET', '/automation/rules', staffToken);
  assert.equal(staffRules.status, 200);
  assert.equal(staffRules.body.rules.length, 6, 'Must have exactly 6 approved automation rules');
  for (const r of staffRules.body.rules) {
    assert.equal(r.enabled, false, `Rule ${r.ruleKey} must be default-disabled`);
  }

  const staffToggle = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', staffToken, {
    enabled: true,
  });
  assert.equal(staffToggle.status, 403, 'RESPONSIBLE_STAFF must not toggle automation rules');

  // ADMIN can toggle rule and reset back to disabled
  const adminToggleOn = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: true,
    intervalMinutes: 30,
  });
  assert.equal(adminToggleOn.status, 200);
  assert.equal(adminToggleOn.body.rule.enabled, true);
  assert.equal(adminToggleOn.body.rule.intervalMinutes, 30);

  const adminToggleOff = await apiCall(serverUrl, 'PUT', '/automation/rules/SYSTEM_HEALTH_CHECK', adminToken, {
    enabled: false,
  });
  assert.equal(adminToggleOff.status, 200);
  assert.equal(adminToggleOff.body.rule.enabled, false);
});

test('Phase 3 — Automation Engine blocks ALL HUMAN_APPROVAL_ONLY_ACTIONS with 403 and writes audit log', async () => {
  assert.ok(HUMAN_APPROVAL_ONLY_ACTIONS.size >= 8);
  for (const forbidden of [
    'PERIOD_CLOSE_REOPEN',
    'HOSOFFICE_LIVE_PUSH',
    'PRODUCTION_SYSTEM_UPDATE',
    'DATABASE_MIGRATION_OR_RESTORE',
    'HOLIDAY_APPROVAL_APPLY',
  ]) {
    const res = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
      ruleKey: forbidden,
    });
    assert.equal(res.status, 403, `Forbidden action ${forbidden} must return 403`);
    assert.equal(res.body.error || res.body.code, 'HUMAN_APPROVAL_REQUIRED');
  }

  const auditRows = await dbQuery<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'AUTOMATION_JOB_BLOCKED' AND error_code = 'HUMAN_APPROVAL_REQUIRED'"
  );
  assert.ok(Number(auditRows[0]?.cnt || 0) >= 5, 'Must audit every HUMAN_APPROVAL_REQUIRED rejection');
});

test('Phase 3 — Automation Engine executes jobs, deduplicates via idempotency, enforces concurrency lock, timeout, retry, cancel & crash recovery', async () => {
  resetAutomationEngineForTests(TEST_AUTO_STATE_PATH);

  // 1. Live execution of DATA_INTEGRITY_CHECK, SYSTEM_HEALTH_CHECK, BACKUP_STATUS_CHECK
  const healthRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    idempotencyKey: 'idem-health-001',
    awaitCompletion: true,
  });
  assert.equal(healthRun.status, 201, `Health job failed: ${JSON.stringify(healthRun.body)}`);
  assert.equal(healthRun.body.job.status, 'SUCCESS');
  assert.equal(healthRun.body.deduplicated, false);

  // 2. Idempotency deduplication returns existing job without re-running
  const healthDup = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    idempotencyKey: 'idem-health-001',
    awaitCompletion: true,
  });
  assert.equal(healthDup.status, 200);
  assert.equal(healthDup.body.deduplicated, true);
  assert.equal(healthDup.body.job.jobId, healthRun.body.job.jobId);

  // 3. Real DATA_INTEGRITY_CHECK & BACKUP_STATUS_CHECK
  const integrityRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', staffToken, {
    ruleKey: 'DATA_INTEGRITY_CHECK',
    awaitCompletion: true,
  });
  assert.equal(integrityRun.status, 201);
  assert.equal(integrityRun.body.job.status, 'SUCCESS');
  assert.equal(integrityRun.body.job.resultSummary.readOnly, true);

  const backupRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'BACKUP_STATUS_CHECK',
    awaitCompletion: true,
  });
  assert.equal(backupRun.status, 201);
  assert.equal(backupRun.body.job.status, 'SUCCESS');
  assert.equal(backupRun.body.job.resultSummary.autoRestorePerformed, false);
  assert.equal(backupRun.body.job.resultSummary.dbRecoveryVerifiedByRestoreDrill, false);

  // 4. Concurrency lock & safe cancellation
  const releaseHolder: { fn: (() => void) | null } = { fn: null };
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async (ctx) => {
    await new Promise<void>((resolve) => {
      releaseHolder.fn = resolve;
      setTimeout(resolve, 400);
    });
    if (ctx.isCancelled()) {
      return { status: 'SKIPPED', summary: { cancelled: true } };
    }
    return { status: 'SUCCESS', summary: { slow: true } };
  });

  const firstSlow = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'DATA_INTEGRITY_CHECK',
    async: true,
  });
  assert.ok(firstSlow.status === 201 || firstSlow.status === 202, `Expected 201/202, got ${firstSlow.status}`);
  const slowJobId = firstSlow.body.job.jobId;

  // Same lockGroup ('DIAGNOSTICS') while firstSlow is RUNNING must fail with 409
  const conflictRun = await apiCall(serverUrl, 'POST', '/automation/jobs/run', adminToken, {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    async: true,
  });
  assert.equal(conflictRun.status, 409);
  assert.equal(conflictRun.body.error || conflictRun.body.code, 'AUTOMATION_CONCURRENCY_CONFLICT');

  // Cancel the running slow job safely
  const cancelRes = await apiCall(serverUrl, 'POST', `/automation/jobs/${slowJobId}/cancel`, adminToken);
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.job.status, 'CANCELLED');
  if (releaseHolder.fn) releaseHolder.fn();
  await new Promise((r) => setTimeout(r, 40));

  // 5. Timeout handling (bounded timeout -> FAILED with AUTOMATION_TIMEOUT)
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async () => {
    await new Promise((r) => setTimeout(r, 250));
    return { status: 'SUCCESS', summary: {} };
  });

  const timeoutResult = await enqueueAndRunAutomationJob({
    ruleKey: 'DATA_INTEGRITY_CHECK',
    actorUsername: 'admin',
    actorRole: 'ADMIN',
    triggerMode: 'MANUAL',
    timeoutMs: 80,
    maxRetries: 0,
    awaitCompletion: true,
  });
  assert.equal(timeoutResult.ok, true);
  if (timeoutResult.ok) {
    assert.equal(timeoutResult.job.status, 'FAILED');
    assert.equal(timeoutResult.job.errorCode, 'AUTOMATION_TIMEOUT');
  }

  // 6. Retry recovery (handler succeeds on retry)
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', async () => ({
    status: 'SUCCESS',
    summary: { recoveredOnRetry: true },
  }));
  await updateAutomationRule({
    ruleKey: 'DATA_INTEGRITY_CHECK',
    timeoutMs: 5000,
    actorUsername: 'admin',
    actorRole: 'ADMIN',
  });
  if (timeoutResult.ok) {
    const retryRes = await apiCall(
      serverUrl,
      'POST',
      `/automation/jobs/${timeoutResult.job.jobId}/retry`,
      adminToken,
      { awaitCompletion: true }
    );
    assert.equal(retryRes.status, 201);
    assert.equal(retryRes.body.job.status, 'SUCCESS');
  }

  // 7. Restart crash recovery marks leftover RUNNING job as FAILED (INTERRUPTED_BY_RESTART)
  setAutomationHandlerForTests('DATA_INTEGRITY_CHECK', null);
  const persisted = JSON.parse(fs.readFileSync(TEST_AUTO_STATE_PATH, 'utf8'));
  persisted.jobs.unshift({
    jobId: 'job-crash-sim-001',
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    labelThai: 'ตรวจสุขภาพระบบ (Crash Sim)',
    safetyClass: 'READ_ONLY_AUTOMATION',
    lockGroup: 'DIAGNOSTICS',
    status: 'RUNNING',
    triggerMode: 'MANUAL',
    idempotencyKey: null,
    actorUsername: 'admin',
    actorRole: 'ADMIN',
    currentStep: 'Simulated mid-flight crash',
    progressCurrent: 1,
    progressTotal: 3,
    progressPercent: 33,
    attemptCount: 1,
    maxRetries: 1,
    timeoutMs: 60000,
    queuedAt: '2026-12-10 10:00:00',
    startedAt: '2026-12-10 10:00:01',
    finishedAt: null,
    errorCode: null,
    errorMessage: null,
    resultSummary: null,
    logs: [],
  });
  fs.writeFileSync(TEST_AUTO_STATE_PATH, JSON.stringify(persisted, null, 2), 'utf8');

  const recovered = recoverAutomationEngineAfterRestart();
  assert.ok(recovered.recoveredInterruptedCount >= 1, 'Crash recovery must reconcile leftover RUNNING jobs');
  const crashedJob = await apiCall(serverUrl, 'GET', '/automation/jobs/job-crash-sim-001', adminToken);
  assert.equal(crashedJob.status, 200);
  assert.equal(crashedJob.body.job.status, 'FAILED');
  assert.equal(crashedJob.body.job.errorCode, 'INTERRUPTED_BY_RESTART');
});

/* ============================================================================
 * PHASE 4: Notification Center, System Health 9-Subsystems & Scanner Strip
 * ============================================================================ */
test('Phase 4 — Notification Center enforces role isolation, dedupeKey uniqueness, and read/read-all persistence', async () => {
  resetNotificationStateForTests(TEST_NOTIF_STATE_PATH);

  const adminNotifs = await apiCall(serverUrl, 'GET', '/notifications', adminToken);
  assert.equal(adminNotifs.status, 200);
  assert.ok(Array.isArray(adminNotifs.body.items));
  const dedupeSet = new Set(adminNotifs.body.items.map((n: any) => n.dedupeKey));
  assert.equal(dedupeSet.size, adminNotifs.body.items.length, 'dedupeKey must be unique per notification');

  // GENERAL_USER must ONLY receive personal notifications (zero admin/backup/system alerts)
  const generalNotifs = await apiCall(serverUrl, 'GET', '/notifications', generalToken);
  assert.equal(generalNotifs.status, 200);
  for (const item of generalNotifs.body.items) {
    assert.equal(
      item.category,
      'PERSONAL',
      `GENERAL_USER leaked non-personal notification category: ${item.category}`
    );
  }

  // Mark individual notification read and mark all read
  if (adminNotifs.body.items.length > 0) {
    const firstId = adminNotifs.body.items[0].id;
    const markOne = await apiCall(serverUrl, 'POST', `/notifications/${encodeURIComponent(firstId)}/read`, adminToken);
    assert.equal(markOne.status, 200);

    const afterOne = await apiCall(serverUrl, 'GET', '/notifications', adminToken);
    const updated = afterOne.body.items.find((n: any) => n.id === firstId);
    assert.equal(updated?.isRead, true);

    const markAll = await apiCall(serverUrl, 'POST', '/notifications/read-all', adminToken);
    assert.equal(markAll.status, 200);
    const afterAll = await apiCall(serverUrl, 'GET', '/notifications', adminToken);
    assert.equal(afterAll.body.unreadCount, 0);
  }
});

test('Phase 4 — System Health Center exposes all 9 subsystems including automationEngine', async () => {
  const healthRes = await apiCall(serverUrl, 'GET', '/system/health-center', adminToken);
  assert.equal(healthRes.status, 200);
  const keys = healthRes.body.components.map((c: any) => c.key);
  assert.equal(keys.length, 9, `Expected 9 health components, got ${keys.length}: ${keys.join(', ')}`);
  assert.ok(keys.includes('automationEngine'), 'System Health Center must include automationEngine component');
  assert.ok(keys.includes('backup'), 'System Health Center must include backup component');

  // Non-admin blocked
  const staffHealth = await apiCall(serverUrl, 'GET', '/system/health-center', staffToken);
  assert.equal(staffHealth.status, 403);
});

/* ============================================================================
 * PHASE 5: Backup & Recovery Center, Fail-Closed Guardrails & Help Center
 * ============================================================================ */
test('Phase 5 — Backup & Recovery Center enforces ADMIN-only, separates App vs DB, and never fabricates restore readiness', async () => {
  const staffDenied = await apiCall(serverUrl, 'GET', '/backup-recovery/status', staffToken);
  assert.equal(staffDenied.status, 403);
  const generalDenied = await apiCall(serverUrl, 'GET', '/backup-recovery/status', generalToken);
  assert.equal(generalDenied.status, 403);

  const res = await apiCall(serverUrl, 'GET', '/backup-recovery/status', adminToken);
  assert.equal(res.status, 200, `Backup status failed: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.autoRestoreEnabled, false, 'autoRestoreEnabled must always be false');
  assert.ok(res.body.applicationSnapshots, 'Must include applicationSnapshots section');
  assert.ok(res.body.databaseBackups, 'Must include databaseBackups section');
  assert.equal(res.body.databaseBackups.recoveryVerified, false, 'Must never claim DB restore verified from file presence alone');
  assert.equal(res.body.databaseBackups.recoveryReadiness, 'UNVERIFIED_FILE_ONLY');
  assert.equal(res.body.databaseBackups.fileCount, 1);
  assert.equal(res.body.databaseBackups.files[0].hasSha256Companion, true);
});

test('Phase 5 — Production safety invariants & Help Center automation guide remain intact', () => {
  // package.json version remains 2.0.0
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '2.0.0');

  // approved-releases.json remains fail-closed
  const policy = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'approved-releases.json'), 'utf8'));
  assert.equal(policy.autoUpdate, false);
  assert.deepEqual(policy.approvedReleases, []);

  // Help Center includes automation guide for ADMIN & RESPONSIBLE_STAFF
  const autoGuide = getGuideEntry('automation');
  assert.ok(autoGuide, 'HELP_GUIDES must contain automation entry');
  assert.deepEqual(autoGuide.roles, ['ADMIN', 'RESPONSIBLE_STAFF']);
  assert.ok(HELP_GUIDES.systemHealth.whatItDoes.includes('9'), 'systemHealth guide should reflect 9 components');
});
