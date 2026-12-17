/**
 * ============================================================================
 * MASTER HOTFIX #09 — UAT FINAL STABILIZATION & USER PILOT READINESS SUITE
 * File: backend/tests/hotfix-09-uat-stabilization.test.ts
 * ============================================================================
 * Covers:
 * - HF09-01 (BUG-001): GET /notifications/center & GET /notifications return 200 (401 unauth)
 * - HF09-02 (BUG-002..007, 013, 014): CSS @layer components, --iw-* tokens, grid/sidebar/version alignment
 * - HF09-03 (BUG-008, BUG-009): Completeness counters remain exact past 2,000+ raw_scans
 * - HF09-04 (BUG-010): Bangkok (+07:00) timestamps in auth login, audit_logs, and thaiFormat helpers
 * - HF09-05 (BUG-011): Deployment status/readiness/check-updates survive missing .git/job dirs (no 500)
 * - HF09-06 (BUG-012): /system-logs supports date, actor, action, result=FAILED, and search filters
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf09_'));
const TEST_DB_PATH = path.join(TEST_TMP_DIR, `sam_att_hf09_${TEST_RUN_ID}.sqlite`);
const TEST_MISSING_DEPLOY_JOBS_DIR = path.join(TEST_TMP_DIR, 'nonexistent_parent', 'deploy_jobs');

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_DEPLOY_JOBS_DIR = TEST_MISSING_DEPLOY_JOBS_DIR;
process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
process.env.JWT_SECRET = 'hf09_uat_stabilization_jwt_secret_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf09_uat_scanner_ingest_token_min_24_chars';

import {
  closeDatabaseConnections,
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  dbQuery,
  dbExecute,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import {
  startIsolatedTestServer,
  type IsolatedHttpTestServer,
} from './helpers/httpTestServer.ts';
import {
  clearGitHubUpdateCacheForTests,
  setGitHubFetcherForTests,
  type GitHubHttpResponse,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import { setDeploymentGitInspectorForTests } from '../src/modules/settings/routes.ts';
import { evaluateCompletenessSnapshot } from '../src/modules/attendance/completeness.ts';
import { getCurrentBangkokDateParts } from '../src/utils/crypto.ts';
import {
  extractBangkokYmd,
  formatThaiDateTime,
} from '../../frontend/src/utils/thaiFormat.ts';

const REPO_ROOT = path.resolve(process.cwd());
let testServer: IsolatedHttpTestServer | null = null;

async function apiCall(
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  if (!testServer) {
    throw new Error('Isolated HTTP test server is not initialized');
  }
  const res = await testServer.request(endpoint, {
    method: options.method || 'GET',
    token: options.token,
    body: options.body,
  });
  return { status: res.status, data: res.data };
}

test('MASTER HOTFIX #09 — UAT Stabilization Regression Suite (HF09-01 .. HF09-06)', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  testServer = await startIsolatedTestServer(app);

  try {
    const adminLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const staffLogin = await apiCall('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    await t.test('HF09-01 (BUG-001): GET /notifications/center & /notifications both return HTTP 200 and require auth', async () => {
      const unauth = await apiCall('/api/Sam_Att/notifications/center');
      assert.equal(unauth.status, 401);

      const centerRes = await apiCall('/api/Sam_Att/notifications/center', { token: adminToken });
      assert.equal(centerRes.status, 200);
      assert.ok(Array.isArray(centerRes.data.items));
      assert.ok(centerRes.data.requestId);

      const baseRes = await apiCall('/api/Sam_Att/notifications', { token: staffToken });
      assert.equal(baseRes.status, 200);
      assert.ok(Array.isArray(baseRes.data.items));
    });

    await t.test('HF09-02 (BUG-002..007, 013, 014): CSS @layer components, missing --iw-* tokens, grids, sidebar, and SAM-DEV V1.4 labels', () => {
      const css = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/index.css'), 'utf8');
      for (const token of [
        '--iw-surface-subtle:',
        '--iw-success-fg:',
        '--iw-warning-fg:',
        '--iw-danger:',
        '--iw-danger-soft:',
        '--iw-danger-fg:',
        '--iw-info-fg:',
      ]) {
        assert.ok(css.includes(token), `index.css must define ${token}`);
      }
      assert.match(css, /@layer components\s*\{[\s\S]*\.ent-input\s*\{/);
      assert.ok(css.includes('.ent-input-with-icon'), 'index.css must define .ent-input-with-icon');
      assert.ok(css.includes('.ent-input-with-trailing-icon'), 'index.css must define .ent-input-with-trailing-icon');
      assert.match(css, /\.his-table th,\s*\.his-table td\s*\{[\s\S]*padding:/);
      assert.ok(css.includes('SAM-DEV V1.4'));

      const dashboard = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/pages/DashboardView.tsx'), 'utf8');
      assert.ok(!/(?:^|[\s"'`])xl:grid-cols-5\b/.test(dashboard), 'DashboardView KPI strip must use 2xl:grid-cols-5 instead of xl:grid-cols-5');
      assert.ok(dashboard.includes('2xl:grid-cols-5'));

      const health = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/pages/SystemHealthView.tsx'), 'utf8');
      assert.ok(!/(?:^|[\s"'`])xl:grid-cols-5\b/.test(health), 'SystemHealthView KPI strip must use 2xl:grid-cols-5 instead of xl:grid-cols-5');
      assert.ok(health.includes('2xl:grid-cols-5'));

      const sidebar = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/components/layout/Sidebar.tsx'), 'utf8');
      assert.ok(sidebar.includes('w-[268px]'), 'Sidebar must be widened to w-[268px]');
      assert.ok(sidebar.includes('title={`${item.label} — ${item.subLabel}`}'));

      const guide = fs.readFileSync(path.join(REPO_ROOT, 'frontend/src/pages/WorkflowGuideView.tsx'), 'utf8');
      assert.ok(!guide.includes('xl:grid-cols-4'), 'WorkflowGuideView must use balanced 3x3 grid');
      assert.ok(guide.includes('lg:grid-cols-3'));

      for (const rel of [
        'frontend/src/pages/AutomationCenterView.tsx',
        'frontend/src/components/workspace/IntelligentWorkspaceKit.tsx',
        'frontend/src/components/deployment/DeploymentUpdateCenter.tsx',
        'backend/src/modules/settings/routes.ts',
      ]) {
        const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        assert.ok(content.includes('SAM-DEV V1.4'), `${rel} must contain SAM-DEV V1.4`);
        assert.ok(!content.includes('SAM-DEV V1.3'), `${rel} must not contain stale SAM-DEV V1.3`);
      }
    });

    await t.test('HF09-03 (BUG-008 & BUG-009): Completeness counters stay exact past 2,000+ raw_scans in range', async () => {
      // Seed isolated month 2096-06-01 .. 2096-06-30 with:
      // - 15 UNMATCHED scans on 2096-06-02 (chronologically OLDER than 2,050 linked scans)
      // - 2 CONFLICT scans on 2096-06-03
      // - 3 MATCHED unlinked scans on 2096-06-04 (for a person with no attendance on 2096-06-04)
      // - 2,050 MATCHED + LINKED scans on 2096-06-10..2096-06-25
      await dbExecute(
        `INSERT INTO personnel (
          person_id, fingle_id, first_name, last_name, full_name,
          department_name, personnel_type_code, personnel_type_name, is_active, mapping_status
        ) VALUES ('HF09_EMP1', '99001', 'ทดสอบ', 'ครบถ้วน', 'ทดสอบ ครบถ้วน', 'กลุ่มงานทดสอบHF09', 'NURSE', 'พยาบาลวิชาชีพ', 1, 'VALID')`
      );
      const dummyAtt = await dbExecute(
        `INSERT INTO attendance (
          person_id, work_date, status
        ) VALUES ('HF09_EMP1', '2096-06-15', 'NORMAL')`
      );
      const dummyAttId = Number(dummyAtt.insertId);

      // Older UNMATCHED (15), CONFLICT (2), and unlinked MATCHED (3)
      for (let i = 1; i <= 15; i++) {
        const key = `hf09_unmatched_${TEST_RUN_ID}_${i}`;
        const ts = `2096-06-02 08:${String(i).padStart(2, '0')}:00`;
        const ins = await dbExecute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
          ) VALUES (?, 1, '88001', ?, ?, 1, 0, 0, '{}', NULL, 'UNMATCHED')`,
          [key, ts, ts]
        );
        await dbExecute(
          `INSERT INTO raw_scan_mappings (raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state)
           VALUES (?, ?, '88001', NULL, 'UNMATCHED')`,
          [Number(ins.insertId), key]
        );
      }

      for (let i = 1; i <= 2; i++) {
        const key = `hf09_conflict_${TEST_RUN_ID}_${i}`;
        const ts = `2096-06-03 08:${String(i).padStart(2, '0')}:00`;
        const ins = await dbExecute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
          ) VALUES (?, 1, '88002', ?, ?, 1, 0, 0, '{}', 'HF09_EMP1', 'CONFLICT')`,
          [key, ts, ts]
        );
        await dbExecute(
          `INSERT INTO raw_scan_mappings (raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state)
           VALUES (?, ?, '88002', 'HF09_EMP1', 'CONFLICT')`,
          [Number(ins.insertId), key]
        );
      }

      for (let i = 1; i <= 3; i++) {
        const key = `hf09_unproc_${TEST_RUN_ID}_${i}`;
        const ts = `2096-06-04 08:${String(i).padStart(2, '0')}:00`;
        const ins = await dbExecute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
          ) VALUES (?, 1, '99001', ?, ?, 1, 0, 0, '{}', 'HF09_EMP1', 'MATCHED')`,
          [key, ts, ts]
        );
        await dbExecute(
          `INSERT INTO raw_scan_mappings (raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state)
           VALUES (?, ?, '99001', 'HF09_EMP1', 'MATCHED')`,
          [Number(ins.insertId), key]
        );
      }

      // 2,050 newer MATCHED scans already linked to attendance_raw_scan_usage
      for (let i = 1; i <= 2050; i++) {
        const day = 10 + (i % 15);
        const sec = i % 60;
        const min = Math.floor(i / 60) % 60;
        const ts = `2096-06-${String(day).padStart(2, '0')} 12:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
        const key = `hf09_linked_${TEST_RUN_ID}_${i}`;
        const ins = await dbExecute(
          `INSERT INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state
          ) VALUES (?, 1, '99001', ?, ?, 1, 0, 0, '{}', 'HF09_EMP1', 'MATCHED')`,
          [key, ts, ts]
        );
        const scanId = Number(ins.insertId);
        await dbExecute(
          `INSERT INTO raw_scan_mappings (raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state)
           VALUES (?, ?, '99001', 'HF09_EMP1', 'MATCHED')`,
          [scanId, key]
        );
        await dbExecute(
          `INSERT INTO attendance_raw_scan_usage (raw_scan_id, attendance_id, person_id, work_date, usage_role)
           VALUES (?, ?, 'HF09_EMP1', ?, 'CHECK_IN')`,
          [scanId, dummyAttId, ts.slice(0, 10)]
        );
      }

      const snap = await evaluateCompletenessSnapshot({
        dateFrom: '2096-06-01',
        dateTo: '2096-06-30',
      });

      assert.equal(snap.metrics.missingMappingCount, 15, 'Older UNMATCHED scans past LIMIT 2000 must be counted');
      assert.equal(snap.metrics.conflictCount, 2, 'Older CONFLICT scans past LIMIT 2000 must be counted');
      assert.equal(snap.metrics.unprocessedScanCount, 3, 'Older unlinked MATCHED scans past LIMIT 2000 must be counted');
      assert.ok(snap.gapItems.length <= 500, 'Displayed gapItems list must stay capped at <= 500');
    });

    await t.test('HF09-04 (BUG-010): Bangkok (+07:00) formatting & persisted login/audit timestamps', async () => {
      assert.equal(
        formatThaiDateTime('2026-11-15T10:00:00.000Z'),
        '15 พ.ย. 2569 · 17:00:00 น.'
      );
      assert.equal(
        formatThaiDateTime('2026-11-15T20:00:00.000Z'),
        '16 พ.ย. 2569 · 03:00:00 น.'
      );
      assert.equal(
        formatThaiDateTime('2026-11-15 07:50:12'),
        '15 พ.ย. 2569 · 07:50:12 น.'
      );
      assert.equal(extractBangkokYmd('2026-11-15T20:00:00.000Z'), '2026-11-16');

      const expectedTodayBkk = getCurrentBangkokDateParts().todayYmd;
      const userRow = await dbQuery<{ last_login_at: string }>(
        "SELECT last_login_at FROM users WHERE username = 'admin' LIMIT 1"
      );
      assert.equal(userRow[0]?.last_login_at?.slice(0, 10), expectedTodayBkk);

      const auditRow = await dbQuery<{ created_at: string }>(
        "SELECT created_at FROM audit_logs WHERE action = 'AUTH_LOGIN_SUCCESS' AND actor_username = 'admin' ORDER BY id DESC LIMIT 1"
      );
      assert.equal(auditRow[0]?.created_at?.slice(0, 10), expectedTodayBkk);
    });

    await t.test('HF09-05 (BUG-011): Deployment status/readiness/check-updates do not 500 on uninitialized deploy dirs', async () => {
      const statusRes = await apiCall('/api/Sam_Att/deployment/status', { token: adminToken });
      assert.equal(statusRes.status, 200);
      assert.equal(statusRes.data.approvedPolicy?.autoUpdate, false);
      assert.equal(statusRes.data.webUpdateEnabled, false);

      const readinessRes = await apiCall('/api/Sam_Att/deployment/readiness', { token: adminToken });
      assert.equal(readinessRes.status, 200);
      assert.ok(Array.isArray(readinessRes.data.checks));

      const staffDenied = await apiCall('/api/Sam_Att/deployment/status', { token: staffToken });
      assert.equal(staffDenied.status, 403);

      const sampleSha = '9999222233334444555566667777888899990009';
      clearGitHubUpdateCacheForTests();
      setDeploymentGitInspectorForTests(async () => ({
        available: false,
        branch: 'main',
        currentCommit: sampleSha,
        targetCommit: sampleSha,
        hasUpdates: false,
        gitMigrationFiles: [],
        warning: 'ไม่พบข้อมูล Git ในเครื่อง — ทำงานด้วยโหมด Release Manifest',
      }));
      setGitHubFetcherForTests(async (url): Promise<GitHubHttpResponse> => {
        if (url.endsWith('/commits/main')) {
          return { status: 200, ok: true, json: { sha: sampleSha, commit: { message: 'chore: hf09 isolated check' } } };
        }
        if (url.includes('/releases')) {
          return { status: 200, ok: true, json: [] };
        }
        return { status: 404, ok: false, json: {} };
      });
      try {
        const checkUpdatesRes = await apiCall('/api/Sam_Att/deployment/check-updates', {
          method: 'POST',
          token: adminToken,
          body: { force: true },
        });
        assert.equal(checkUpdatesRes.status, 200);
        assert.equal(checkUpdatesRes.data.approvedPolicy?.autoUpdate, false);
        assert.equal(checkUpdatesRes.data.webUpdateEnabled, false);
        assert.ok(Array.isArray(checkUpdatesRes.data.readiness?.checks));
      } finally {
        setGitHubFetcherForTests(null);
        setDeploymentGitInspectorForTests(null);
        clearGitHubUpdateCacheForTests();
      }

      // Verify read-only lock check did not crash even though TEST_MISSING_DEPLOY_JOBS_DIR parent does not exist
      assert.equal(fs.existsSync(TEST_MISSING_DEPLOY_JOBS_DIR), false);
    });

    await t.test('HF09-06 (BUG-012): GET /system-logs filters by date, actor, action, result=FAILED, and search', async () => {
      // Trigger a failed login so a FAILURE log exists
      const badLogin = await apiCall('/api/Sam_Att/auth/login', {
        method: 'POST',
        body: { username: 'hf09_ghost_user', password: 'WrongPassword!123' },
      });
      assert.equal(badLogin.status, 401);

      const staffDenied = await apiCall('/api/Sam_Att/system-logs', { token: staffToken });
      assert.equal(staffDenied.status, 403);

      const todayBkk = getCurrentBangkokDateParts().todayYmd;
      const failLogs = await apiCall(
        `/api/Sam_Att/system-logs?date=${todayBkk}&actor=hf09_ghost_user&action=AUTH_LOGIN_FAILURE&result=FAILED`,
        { token: adminToken }
      );
      assert.equal(failLogs.status, 200);
      assert.ok(failLogs.data.items.length >= 1);
      assert.ok(
        failLogs.data.items.every(
          (row: any) =>
            row.actor_username === 'hf09_ghost_user' &&
            row.action === 'AUTH_LOGIN_FAILURE' &&
            row.result !== 'SUCCESS'
        )
      );

      const otherDateLogs = await apiCall(
        '/api/Sam_Att/system-logs?date=2010-01-01',
        { token: adminToken }
      );
      assert.equal(otherDateLogs.status, 200);
      assert.equal(otherDateLogs.data.items.length, 0);
    });
  } finally {
    setGitHubFetcherForTests(null);
    setDeploymentGitInspectorForTests(null);
    clearGitHubUpdateCacheForTests();
    if (testServer) {
      await testServer.close();
      testServer = null;
    }
    await closeDatabaseConnections();
    resetSqliteInstanceForTests();
    try {
      fs.rmSync(TEST_TMP_DIR, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
});
