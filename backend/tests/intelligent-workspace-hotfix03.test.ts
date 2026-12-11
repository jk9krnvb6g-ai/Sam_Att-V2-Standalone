/**
 * ============================================================================
 * SAM_ATT V2 — MASTER HOTFIX #03 FINAL VERIFICATION SUITE
 * (SAM-DEV V1.3 FINAL EDITION | Development Designation: 2.0.0-iw-hf03)
 * File: backend/tests/intelligent-workspace-hotfix03.test.ts
 * ============================================================================
 * Verifies all 10 phases of MASTER HOTFIX #03 FINAL:
 * - Phase 1: Design System Tokens & 100% Offline Intranet Safety
 * - Phase 2: Smart Motion Engine (12 Components + Visibility Pause + RAF Cleanup)
 * - Phase 3: Real-Time Event-Driven Workflow (13 Event Types, SSE, Catch-up, Zero Fake Inference)
 * - Phase 4: Autonomous Automation Engine (12 Tasks, Dependency Chaining, Pause/Resume/Emergency Stop)
 * - Phase 5-6: Operations Command Center & Premium Page Experience
 * - Phase 7: Intelligent Notification Center (8 Categories, Acknowledge, Own-Only Isolation)
 * - Phase 8-9: Production Safety, Root ECONNRESET Fix & HF24.4 Invariants
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_ROOT = path.join(os.tmpdir(), `sam_att_iw_hf03_${TEST_ID}`);
const TEST_DB_PATH = path.join(TMP_ROOT, 'iw_hf03.sqlite');
const TEST_STATE_DIR = path.join(TMP_ROOT, 'State');

fs.mkdirSync(TEST_STATE_DIR, { recursive: true });

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_STATE_DIR = TEST_STATE_DIR;
process.env.JWT_SECRET = 'iw_hf03_jwt_secret_key_for_isolated_tests_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'iw_hf03_ingest_shared_token_min_24_chars';

import {
  dbExecute,
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  runMigrations,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { hashPassword } from '../src/utils/crypto.ts';
import {
  ALL_WORKFLOW_EVENT_TYPES,
  CANONICAL_PIPELINE_STAGES,
  buildInitialJobStages,
  resetWorkflowEventBusForTests,
  sanitizeEventText,
} from '../src/modules/automation/events.ts';
import {
  resetAutomationEngineForTests,
  updateAutomationRule,
} from '../src/modules/automation/engine.ts';
import { resetNotificationStateForTests } from '../src/modules/notifications/service.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

test('MASTER HOTFIX #03 FINAL — Intelligent Automation Experience Verification Suite', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();
  resetAutomationEngineForTests();
  resetWorkflowEventBusForTests();
  resetNotificationStateForTests();

  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (1, 'admin', ?, 'ผู้ดูแลระบบหลัก (System Admin)', 'ADMIN', NULL, 1)`,
    [hashPassword('Admin@1234')]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (2, 'staff', ?, 'เจ้าหน้าที่ผู้รับผิดชอบ (HR Staff)', 'RESPONSIBLE_STAFF', NULL, 1)`,
    [hashPassword('Staff@1234')]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (3, 'user', ?, 'ผู้ใช้งานทั่วไป', 'GENERAL_USER', NULL, 1)`,
    [hashPassword('User@1234')]
  );

  const app = createExpressApp();
  const testServer = await startIsolatedTestServer(app);

  t.after(async () => {
    resetAutomationEngineForTests();
    resetWorkflowEventBusForTests();
    resetNotificationStateForTests();
    await testServer.close();
    resetSqliteInstanceForTests();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  async function login(username: string, password: string): Promise<string> {
    const res = await testServer.request('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    assert.equal(res.status, 200, `Login failed for ${username}`);
    return res.data.token as string;
  }

  const adminToken = await login('admin', 'Admin@1234');
  const staffToken = await login('staff', 'Staff@1234');
  const userToken = await login('user', 'User@1234');

  // ==========================================================================
  // HF03-01: Phase 1 Design System Tokens & 100% Offline Intranet Safety
  // ==========================================================================
  await t.test('HF03-01: Design system preserves #7965B2 brand, dark hierarchy, cyan/teal accents & zero external CDN', () => {
    const indexHtml = readText('index.html');
    assert.equal(
      /fonts\.googleapis\.com|fonts\.gstatic\.com|cdn\.jsdelivr\.net|unpkg\.com/i.test(indexHtml),
      false,
      'HF03-01: index.html must contain ZERO external CDN links for 100% offline Intranet operation'
    );
    assert.match(indexHtml, /Noto Sans Thai/, 'HF03-01: index.html must document offline Thai font stack');

    const css = readText('frontend/src/index.css');
    for (const token of ['#7965B2', '#111722', '#182334', '#1B2535', '#60CDE9', '#5ADBB2']) {
      assert.ok(
        css.toUpperCase().includes(token),
        `HF03-01: frontend/src/index.css must include token ${token}`
      );
    }
    for (const utility of ['.iw-glow-card', '.iw-surface-layered', '.iw-live-ping', 'prefers-reduced-motion']) {
      assert.ok(css.includes(utility), `HF03-01: frontend/src/index.css must define ${utility}`);
    }
  });

  // ==========================================================================
  // HF03-02: Phase 2 Advanced Smart Motion Engine (12 Standardized Components)
  // ==========================================================================
  await t.test('HF03-02: SmartMotionEngine exports all 12 standardized components with visibility pause & RAF cleanup', () => {
    const engineSrc = readText('frontend/src/components/motion/SmartMotionEngine.tsx');
    const requiredComponents = [
      'AnimatedNumber',
      'AnimatedMetricCard',
      'AnimatedChart',
      'LiveStatusIndicator',
      'WorkflowStage',
      'AnimatedConnector',
      'JobProgress',
      'ActivityTimeline',
      'InteractiveTopology',
      'ExpandablePanel',
      'MotionDrawer',
      'MotionDialog',
    ];
    for (const comp of requiredComponents) {
      assert.ok(
        new RegExp(`export\\s+(?:function|const)\\s+${comp}\\b`).test(engineSrc),
        `HF03-02: SmartMotionEngine.tsx must export ${comp}`
      );
    }
    assert.ok(engineSrc.includes('IntersectionObserver'), 'HF03-02: Must pause off-screen animations via IntersectionObserver');
    assert.ok(engineSrc.includes('cancelAnimationFrame'), 'HF03-02: Must cancel RAF on unmount');
    assert.equal(
      /from\s+['"]three['"]|getContext\(\s*['"]webgl/i.test(engineSrc),
      false,
      'HF03-02: Must not import Three.js or create a WebGL context'
    );
  });

  // ==========================================================================
  // HF03-03: Phase 3 Real-Time Event Contract, Canonical Stages & PII Scrubbing
  // ==========================================================================
  await t.test('HF03-03: Workflow event bus defines all 13 event types, 6 canonical stages & scrubs secrets/PII', () => {
    assert.equal(ALL_WORKFLOW_EVENT_TYPES.length, 13, 'HF03-03: Must support all 13 canonical workflow event types');
    assert.equal(CANONICAL_PIPELINE_STAGES.length, 6, 'HF03-03: Must define all 6 canonical pipeline stages');

    const dedupStages = buildInitialJobStages('RAW_DATA_DEDUP_CHECK');
    assert.equal(dedupStages.length, 6);
    assert.equal(
      dedupStages.find((s) => s.stageId === 'matching')?.status,
      'NOT_APPLICABLE',
      'HF03-03: Irrelevant stages must honestly report NOT_APPLICABLE'
    );
    assert.equal(
      dedupStages.find((s) => s.stageId === 'deduplication')?.status,
      'PENDING',
      'HF03-03: Applicable stages must start PENDING'
    );

    const scrubbed = String(
      sanitizeEventText(
        'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig password=SuperSecret123 cid=1100701234567'
      ) || ''
    );
    assert.equal(scrubbed.includes('eyJhbGciOiJIUzI1NiJ9'), false, 'HF03-03: Must scrub Bearer tokens');
    assert.equal(scrubbed.includes('SuperSecret123'), false, 'HF03-03: Must scrub password values');
    assert.equal(scrubbed.includes('1100701234567'), false, 'HF03-03: Must scrub 13-digit Thai national IDs');
  });

  // ==========================================================================
  // HF03-04: Phase 3 Zero progressPercent Stage Inference in AutomationCenterView
  // ==========================================================================
  await t.test('HF03-04: AutomationCenterView renders real server-driven WorkflowStage with zero progressPercent inference', () => {
    const viewSrc = readText('frontend/src/pages/AutomationCenterView.tsx');
    assert.equal(
      /activeStageIndex/.test(viewSrc),
      false,
      'HF03-04: AutomationCenterView must not infer activeStageIndex from progressPercent'
    );
    assert.ok(viewSrc.includes('useAutomationEventStream'), 'HF03-04: Must consume real SSE hook');
    assert.ok(viewSrc.includes('<WorkflowStage'), 'HF03-04: Must render WorkflowStage nodes');
    assert.ok(viewSrc.includes('<AnimatedConnector'), 'HF03-04: Must render AnimatedConnector between stages');
    assert.ok(viewSrc.includes('<MotionDrawer'), 'HF03-04: Must inspect stages in MotionDrawer');
  });

  // ==========================================================================
  // HF03-05: Phase 3 Authenticated SSE Stream + Catch-Up Endpoint
  // ==========================================================================
  await t.test('HF03-05: GET /automation/events/stream enforces RBAC & streams connected + real workflow events', async () => {
    const unauth = await testServer.request('/api/Sam_Att/automation/events/stream');
    assert.equal(unauth.status, 401, 'HF03-05: Unauthenticated SSE must return 401');

    const userForbidden = await testServer.request('/api/Sam_Att/automation/events/stream', {
      token: userToken,
    });
    assert.equal(userForbidden.status, 403, 'HF03-05: GENERAL_USER must receive 403 on SSE stream');

    // Open real SSE connection as ADMIN, trigger a safe task, verify live event: connected + event: workflow
    const sseChunks: string[] = [];
    const sseFinished = new Promise<void>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: testServer.port,
          path: '/api/Sam_Att/automation/events/stream',
          method: 'GET',
          headers: {
            Authorization: `Bearer ${adminToken}`,
            Accept: 'text/event-stream',
          },
        },
        (res) => {
          try {
            assert.equal(res.statusCode, 200, 'HF03-05: Authenticated ADMIN SSE must return 200');
            assert.match(
              String(res.headers['content-type'] || ''),
              /text\/event-stream/,
              'HF03-05: SSE must return text/event-stream'
            );
          } catch (err) {
            req.destroy();
            reject(err);
            return;
          }

          let triggered = false;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            sseChunks.push(chunk);
            const joined = sseChunks.join('');
            if (!triggered && joined.includes('event: connected')) {
              triggered = true;
              // Fire a real allowlisted task so real workflow events arrive over SSE
              testServer
                .request('/api/Sam_Att/automation/jobs/run', {
                  method: 'POST',
                  token: adminToken,
                  body: {
                    ruleKey: 'SCANNER_CONNECTIVITY_CHECK',
                    idempotencyKey: `sse-live-${Date.now()}`,
                  },
                })
                .catch(() => {
                  // handled by timeout if missing
                });
            }
            if (joined.includes('event: workflow') && joined.includes('"JOB_COMPLETED"')) {
              req.destroy();
              resolve();
            }
          });
          res.on('error', () => {
            // Expected on intentional destroy
          });
        }
      );
      req.on('error', (err) => {
        if (sseChunks.join('').includes('"JOB_COMPLETED"')) {
          resolve();
        } else {
          reject(err);
        }
      });
      req.setTimeout(8000, () => {
        req.destroy();
        reject(new Error(`SSE stream timed out before JOB_COMPLETED. Received:\n${sseChunks.join('')}`));
      });
      req.end();
    });

    await sseFinished;
    const rawSse = sseChunks.join('');
    assert.ok(rawSse.includes('event: connected'), 'HF03-05: SSE stream must emit connected event');
    assert.ok(rawSse.includes('event: workflow'), 'HF03-05: SSE stream must emit live workflow events');
    assert.ok(rawSse.includes('"JOB_CREATED"'), 'HF03-05: SSE stream must include JOB_CREATED');
    assert.ok(rawSse.includes('"STAGE_STARTED"'), 'HF03-05: SSE stream must include STAGE_STARTED');
    assert.ok(rawSse.includes('"JOB_COMPLETED"'), 'HF03-05: SSE stream must include JOB_COMPLETED');

    // Verify catch-up endpoint GET /automation/events with sinceSequence
    const catchup = await testServer.request('/api/Sam_Att/automation/events?sinceSequence=0&limit=50', {
      token: staffToken,
    });
    assert.equal(catchup.status, 200, 'HF03-05: RESPONSIBLE_STAFF must be able to read workflow event history');
    assert.ok(Array.isArray(catchup.data.items) && catchup.data.items.length >= 4);
    for (let i = 1; i < catchup.data.items.length; i++) {
      assert.ok(
        catchup.data.items[i].sequence > catchup.data.items[i - 1].sequence,
        'HF03-05: Event sequences must be strictly monotonic'
      );
    }
  });

  // ==========================================================================
  // HF03-06 & HF03-07: Phase 4 12-Task Autonomous Registry & Real Execution
  // ==========================================================================
  await t.test('HF03-06/07: 12 allowlisted tasks default disabled, 6 core rules preserved & read-only tasks execute cleanly', async () => {
    const rulesRes = await testServer.request('/api/Sam_Att/automation/rules', {
      token: adminToken,
    });
    assert.equal(rulesRes.status, 200);
    assert.equal(rulesRes.data.rules.length, 6, 'HF03-06: Legacy 6 core rules contract must be preserved');
    assert.equal(rulesRes.data.taskRegistry.length, 12, 'HF03-06: Autonomous task registry must expose all 12 allowlisted tasks');
    for (const task of rulesRes.data.taskRegistry) {
      assert.equal(task.enabled, false, `HF03-06: Task ${task.ruleKey} must default to enabled=false`);
      assert.equal(
        task.triggerOnParentSuccess,
        false,
        `HF03-06: Task ${task.ruleKey} must default to triggerOnParentSuccess=false`
      );
    }

    const regRes = await testServer.request('/api/Sam_Att/automation/registry', {
      token: staffToken,
    });
    assert.equal(regRes.status, 200);
    assert.equal(regRes.data.tasks.length, 12);

    // Execute new HF03 read-only tasks and verify real stages & completion
    for (const taskKey of [
      'RAW_DATA_DEDUP_CHECK',
      'PERSONNEL_SHIFT_MATCH_CHECK',
      'SCANNER_CLOCK_DRIFT_CHECK',
      'HR_EXCEPTION_SUMMARY',
    ]) {
      const run = await testServer.request('/api/Sam_Att/automation/jobs/run', {
        method: 'POST',
        token: adminToken,
        body: { ruleKey: taskKey, idempotencyKey: `hf03-run-${taskKey}` },
      });
      assert.equal(run.status, 201, `HF03-07: ${taskKey} must return 201 Created`);
      assert.equal(run.data.job.status, 'SUCCESS', `HF03-07: ${taskKey} must complete SUCCESS`);
      assert.equal(run.data.job.stages.length, 6, `HF03-07: ${taskKey} must emit 6 canonical stage statuses`);
      assert.ok(
        run.data.job.stages.some((s: any) => s.status === 'COMPLETED'),
        `HF03-07: ${taskKey} must have completed stages`
      );
      if (taskKey === 'SCANNER_CLOCK_DRIFT_CHECK') {
        assert.equal(
          run.data.job.resultSummary.readOnly,
          true,
          'HF03-07: SCANNER_CLOCK_DRIFT_CHECK must strictly be read-only (never auto-adjust clocks)'
        );
      }
    }
  });

  // ==========================================================================
  // HF03-08: Phase 4 Dependency Workflow Chaining (SUCCESS-Only Trigger)
  // ==========================================================================
  await t.test('HF03-08: Dependency chaining dispatches child ONLY after verified parent SUCCESS', async () => {
    // Enable RAW_DATA_DEDUP_CHECK -> triggers PERSONNEL_SHIFT_MATCH_CHECK when triggerOnParentSuccess=true
    await updateAutomationRule({
      ruleKey: 'PERSONNEL_SHIFT_MATCH_CHECK',
      enabled: true,
      triggerOnParentSuccess: true,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
    });

    const parentRun = await testServer.request('/api/Sam_Att/automation/jobs/run', {
      method: 'POST',
      token: adminToken,
      body: {
        ruleKey: 'RAW_DATA_DEDUP_CHECK',
        idempotencyKey: `chain-parent-${Date.now()}`,
      },
    });
    assert.equal(parentRun.status, 201);
    assert.equal(parentRun.data.job.status, 'SUCCESS');

    const parentJobId = parentRun.data.job.jobId;
    // Allow brief microtask settle for async chained child completion
    await new Promise((r) => setTimeout(r, 150));

    const jobsRes = await testServer.request('/api/Sam_Att/automation/jobs?limit=20', {
      token: adminToken,
    });
    assert.equal(jobsRes.status, 200);
    const chainedChild = jobsRes.data.items.find(
      (j: any) =>
        j.ruleKey === 'PERSONNEL_SHIFT_MATCH_CHECK' &&
        j.parentJobId === parentJobId &&
        j.triggerMode === 'SCHEDULED'
    );
    assert.ok(chainedChild, 'HF03-08: Dependent child task must be automatically dispatched after parent SUCCESS');
    assert.equal(chainedChild.status, 'SUCCESS', 'HF03-08: Chained child task must complete SUCCESS');

    // Restore default disabled state
    await updateAutomationRule({
      ruleKey: 'PERSONNEL_SHIFT_MATCH_CHECK',
      enabled: false,
      triggerOnParentSuccess: false,
      actorUsername: 'admin',
      actorRole: 'ADMIN',
    });
  });

  // ==========================================================================
  // HF03-09 & HF03-10: Phase 4 Pause, Resume, Emergency Stop & 10 Metrics
  // ==========================================================================
  await t.test('HF03-09/10: Pause/Resume/Emergency Stop controls, 503 dispatch block, 10 summary metrics & Human-Only 403', async () => {
    // RBAC: RESPONSIBLE_STAFF cannot pause or trigger emergency stop
    const staffPause = await testServer.request('/api/Sam_Att/automation/control/pause', {
      method: 'POST',
      token: staffToken,
      body: { reason: 'unauthorized' },
    });
    assert.equal(staffPause.status, 403, 'HF03-09: Only ADMIN may pause automation scheduler');

    // ADMIN Pause
    const pauseRes = await testServer.request('/api/Sam_Att/automation/control/pause', {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Maintenance window' },
    });
    assert.equal(pauseRes.status, 200);
    assert.equal(pauseRes.data.status, 'PAUSED');
    assert.equal(pauseRes.data.controlState.schedulerPaused, true);

    // ADMIN Emergency Stop
    const estopRes = await testServer.request('/api/Sam_Att/automation/control/emergency-stop', {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Emergency verification drill' },
    });
    assert.equal(estopRes.status, 200);
    assert.equal(estopRes.data.status, 'EMERGENCY_STOP_ACTIVE');
    assert.equal(estopRes.data.controlState.emergencyStopActive, true);

    // New dispatches must be blocked with 503 AUTOMATION_EMERGENCY_STOP_ACTIVE
    const blockedRun = await testServer.request('/api/Sam_Att/automation/jobs/run', {
      method: 'POST',
      token: adminToken,
      body: {
        ruleKey: 'SCANNER_CONNECTIVITY_CHECK',
        idempotencyKey: `blocked-estop-${Date.now()}`,
      },
    });
    assert.equal(blockedRun.status, 503, 'HF03-09: Emergency Stop must block new jobs with HTTP 503');
    assert.equal(blockedRun.data.error, 'AUTOMATION_EMERGENCY_STOP_ACTIVE');

    // Summary must expose all 10 Operations Command Center metrics
    const summaryRes = await testServer.request('/api/Sam_Att/automation/summary', {
      token: adminToken,
    });
    assert.equal(summaryRes.status, 200);
    for (const metricKey of [
      'runningCount',
      'queuedCount',
      'enabledRulesCount',
      'enabledTaskRegistryCount',
      'totalTaskRegistryCount',
      'successCount',
      'failedCount',
      'successRatePercent',
      'automationCoveragePercent',
      'humanActionRequiredCount',
      'lastSuccessfulRunAt',
      'nextScheduledRunAt',
      'controlState',
    ]) {
      assert.ok(
        metricKey in summaryRes.data,
        `HF03-10: /automation/summary must expose metric "${metricKey}"`
      );
    }

    // Resume restores normal operations
    const resumeRes = await testServer.request('/api/Sam_Att/automation/control/resume', {
      method: 'POST',
      token: adminToken,
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.status, 'ACTIVE');
    assert.equal(resumeRes.data.controlState.emergencyStopActive, false);
    assert.equal(resumeRes.data.controlState.schedulerPaused, false);

    // Human-approval-only actions remain strictly blocked with 403
    const humanBlocked = await testServer.request('/api/Sam_Att/automation/jobs/run', {
      method: 'POST',
      token: adminToken,
      body: { ruleKey: 'SCANNER_CLOCK_ADJUSTMENT' },
    });
    assert.equal(humanBlocked.status, 403, 'HF03-10: Human-approval-only actions must remain blocked with 403');
    assert.equal(humanBlocked.data.error, 'HUMAN_APPROVAL_REQUIRED');
  });

  // ==========================================================================
  // HF03-11: Phase 7 Intelligent Notification Center (8 Categories, Ack, RBAC)
  // ==========================================================================
  await t.test('HF03-11: Notification Center supports source, acknowledge persistence & strict GENERAL_USER isolation', async () => {
    // Pause scheduler briefly so a real automation-scheduler-paused operational alert is generated for ADMIN
    await testServer.request('/api/Sam_Att/automation/control/pause', {
      method: 'POST',
      token: adminToken,
      body: { reason: 'Notification test' },
    });

    const adminNotifs = await testServer.request('/api/Sam_Att/notifications', {
      token: adminToken,
    });
    assert.equal(adminNotifs.status, 200);
    assert.ok(Array.isArray(adminNotifs.data.items));
    const controlNotif = adminNotifs.data.items.find((n: any) => n.id === 'automation-scheduler-paused');
    assert.ok(controlNotif, 'HF03-11: ADMIN must receive automation-scheduler-paused notification when paused');
    assert.ok(controlNotif.source, 'HF03-11: Notification must include source metadata');
    assert.equal(controlNotif.acknowledged, false);

    // Acknowledge notification and verify persistence
    const ackRes = await testServer.request(
      `/api/Sam_Att/notifications/${encodeURIComponent(controlNotif.id)}/acknowledge`,
      { method: 'POST', token: adminToken }
    );
    assert.equal(ackRes.status, 200);
    assert.equal(ackRes.data.status, 'ACKNOWLEDGED');

    const adminNotifsAfterAck = await testServer.request('/api/Sam_Att/notifications', {
      token: adminToken,
    });
    const afterControl = adminNotifsAfterAck.data.items.find(
      (n: any) => n.id === 'automation-scheduler-paused'
    );
    assert.equal(afterControl.acknowledged, true, 'HF03-11: Acknowledged state must persist');
    assert.ok(afterControl.acknowledgedAt, 'HF03-11: acknowledgedAt must be recorded');

    // GENERAL_USER must NEVER see admin/scanner/automation/backup/db operational notifications
    const userNotifs = await testServer.request('/api/Sam_Att/notifications', {
      token: userToken,
    });
    assert.equal(userNotifs.status, 200);
    assert.equal(
      userNotifs.data.items.every((n: any) => n.category === 'PERSONAL'),
      true,
      'HF03-11: GENERAL_USER must strictly remain Own-Only isolated (PERSONAL category only)'
    );

    // Resume scheduler cleanly
    await testServer.request('/api/Sam_Att/automation/control/resume', {
      method: 'POST',
      token: adminToken,
    });
  });

  // ==========================================================================
  // HF03-12: Phase 6, 8 & 9 Page Wiring, Root ECONNRESET Fix & HF24.4 Invariants
  // ==========================================================================
  await t.test('HF03-12: Workspace page upgrades, root ECONNRESET fix & HF24.4 production invariants remain intact', () => {
    const dashboardSrc = readText('frontend/src/pages/DashboardView.tsx');
    assert.equal(
      dashboardSrc.includes('/notifications/center'),
      false,
      'HF03-12: DashboardView must use real /notifications endpoint (not /notifications/center)'
    );
    assert.ok(dashboardSrc.includes('<AnimatedMetricCard'), 'HF03-12: DashboardView must use AnimatedMetricCard');
    assert.ok(dashboardSrc.includes('<AnimatedChart'), 'HF03-12: DashboardView must use AnimatedChart');
    assert.ok(dashboardSrc.includes('<LiveStatusIndicator'), 'HF03-12: DashboardView must use LiveStatusIndicator');

    const healthSrc = readText('frontend/src/pages/SystemHealthView.tsx');
    assert.ok(healthSrc.includes('<InteractiveTopology'), 'HF03-12: SystemHealthView must use InteractiveTopology');
    assert.ok(healthSrc.includes('<MotionDrawer'), 'HF03-12: SystemHealthView must use MotionDrawer');

    const hrSrc = readText('frontend/src/pages/HrAttendanceView.tsx');
    assert.ok(hrSrc.includes('testId="hr-review-modal"'), 'HF03-12: HrAttendanceView must preserve CenteredModal');
    assert.ok(hrSrc.includes('reviewSubmitLockRef'), 'HF03-12: HrAttendanceView must preserve reviewSubmitLockRef');
    assert.equal(hrSrc.includes('SlideOverDrawer'), false, 'HF03-12: HrAttendanceView must not regress to SlideOverDrawer');

    // Verify root ECONNRESET fix in scanner-time-management-hf24.test.ts (no raw app.listen, uses startIsolatedTestServer)
    const hf24TestSrc = readText('backend/tests/scanner-time-management-hf24.test.ts');
    assert.ok(
      hf24TestSrc.includes('startIsolatedTestServer'),
      'HF03-12: scanner-time-management-hf24.test.ts must use startIsolatedTestServer'
    );
    assert.equal(
      /app\.listen\(0/.test(hf24TestSrc),
      false,
      'HF03-12: scanner-time-management-hf24.test.ts must not use raw app.listen(0)'
    );

    // Verify HF24.4 non-negotiable invariants
    const pkg = JSON.parse(readText('package.json'));
    assert.equal(pkg.version, '2.0.0', 'HF03-12: package.json version must remain 2.0.0');

    const migrations = fs
      .readdirSync(path.resolve(process.cwd(), 'database', 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();
    assert.equal(migrations.length, 7, 'HF03-12: Migrations must remain strictly 001..007');

    const syncExeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(process.cwd(), 'ScannerReader', 'ScannerSyncCli.exe')))
      .digest('hex')
      .toLowerCase();
    assert.equal(
      syncExeSha,
      '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2',
      'HF03-12: ScannerSyncCli.exe must remain untouched'
    );
  });
});
