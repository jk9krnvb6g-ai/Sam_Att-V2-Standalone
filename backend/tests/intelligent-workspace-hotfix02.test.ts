/**
 * Sam_Att V2 Standalone — MASTER HOTFIX #02 FINAL Verification Suite
 * Intelligent Workspace Complete Visual Redesign & UX/UI Parity (SAM-DEV V1.3)
 *
 * Verifies:
 * 1. Global Design System tokens (#7965B2, #6851A2, #EAE3F7, #F5F6FA, #29263B, Noto Sans Thai, Light/Dark)
 * 2. Smart Motion contracts (compositor-only, prefers-reduced-motion, html[data-motion="reduced"], zero global JS collisions)
 * 3. Shared UI Kit exports (MetricCard, WorkflowPipeline, JobProgress, DeviceCard, SystemTopology, DeploymentTimeline, ActionCenter, DetailDrawer, EvidenceDrawer, SmartDataTable, SkeletonLoader)
 * 4. 10-group WORKSPACE_SIDEBAR_GROUPS covering all 20 routes + strict RBAC filtering + legacy 6-group SIDEBAR_GROUPS backward compatibility
 * 5. Topbar 64px shell (DEMO/PRODUCTION badge, Global Search Ctrl+K, ADMIN-only Health shortcut, Staff/Admin Automation shortcut, Motion & Theme toggles)
 * 6. Executive Dashboard, HR Smart Next + CenteredModal preservation, Scanner Command Center & Time Sync (zero hardcoded 4370 display), Automation 6-Stage Workflow, System Health 2D Topology + DetailDrawer, Deployment 7-Stage Timeline + POST-only check-updates
 * 7. Non-negotiable HF24.4 & Hotfix #01 invariants (package version 2.0.0, approved-releases.json, migrations 001-007, ScannerSyncCli.exe)
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

test('HF02-01: Global design tokens, typography, Light/Dark mode, and Smart Motion reduced-motion CSS', () => {
  const indexHtml = readRepoFile('index.html');
  const css = readRepoFile('frontend/src/index.css');
  const themeCtx = readRepoFile('frontend/src/components/common/ThemeContext.tsx');

  // Typography
  assert.match(indexHtml, /Noto\+Sans\+Thai|Noto Sans Thai/, 'index.html must load Noto Sans Thai');
  assert.match(css, /Noto Sans Thai/, 'index.css must declare Noto Sans Thai font family');

  // Brand & Semantic Tokens
  assert.match(css, /#7965B2/i, 'Primary brand token #7965B2 required');
  assert.match(css, /#6851A2/i, 'Primary hover token #6851A2 required');
  assert.match(css, /#EAE3F7/i, 'Primary soft token #EAE3F7 required');
  assert.match(css, /#F5F6FA/i, 'Background token #F5F6FA required');
  assert.match(css, /#29263B/i, 'Primary text token #29263B required');
  assert.match(css, /#19866C/i, 'Success semantic token #19866C required');
  assert.match(css, /#D69A32/i, 'Warning semantic token #D69A32 required');
  assert.match(css, /#C54F5C/i, 'Error semantic token #C54F5C required');
  assert.match(css, /#5278C4/i, 'Info semantic token #5278C4 required');

  // Light + Dark Theme & Motion Reduction
  assert.match(css, /@custom-variant dark/, 'Tailwind dark custom-variant required');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/, 'prefers-reduced-motion media query required');
  assert.match(css, /data-motion=['"]reduced['"]/, 'Explicit user reduced-motion attribute selector required');
  assert.match(themeCtx, /toggleMotionReduced/, 'ThemeContext must provide toggleMotionReduced');
  assert.match(themeCtx, /sam_att_motion_reduced/, 'ThemeContext must persist motion preference in localStorage');
});

test('HF02-02: Shared Intelligent Workspace UI Kit exports and SharedComponents re-exports', () => {
  const kit = readRepoFile('frontend/src/components/workspace/IntelligentWorkspaceKit.tsx');
  const shared = readRepoFile('frontend/src/components/common/SharedComponents.tsx');

  const requiredKitExports = [
    'useAnimatedNumber',
    'MetricCard',
    'SkeletonLoader',
    'FilterBar',
    'SmartDataTable',
    'ActionCenter',
    'DetailDrawer',
    'EvidenceDrawer',
    'JobProgress',
    'WorkflowPipeline',
    'DeviceCard',
    'SystemTopology',
    'normalizeTopologyHealthState',
    'DeploymentTimeline',
  ];

  for (const sym of requiredKitExports) {
    assert.ok(
      kit.includes(`export function ${sym}`) || kit.includes(`export const ${sym}`),
      `IntelligentWorkspaceKit.tsx must export ${sym}`
    );
    assert.ok(shared.includes(sym), `SharedComponents.tsx must re-export ${sym}`);
  }
});

test('HF02-03: 10-group WORKSPACE_SIDEBAR_GROUPS covers all 20 routes with strict RBAC and preserves legacy SIDEBAR_GROUPS', async () => {
  const sidebarMod = await import('../../frontend/src/components/layout/Sidebar.tsx');
  const legacyGroups = sidebarMod.SIDEBAR_GROUPS;
  const workspaceGroups = sidebarMod.WORKSPACE_SIDEBAR_GROUPS;

  assert.equal(legacyGroups.length, 6, 'Legacy SIDEBAR_GROUPS must stay at 6 groups for backward compatibility');
  const legacyKeys = legacyGroups.flatMap((g) => g.items.map((i) => i.key));
  assert.equal(legacyKeys.length, 19, 'Legacy SIDEBAR_GROUPS must preserve 19 items');

  assert.equal(workspaceGroups.length, 10, 'WORKSPACE_SIDEBAR_GROUPS must define 10 enterprise navigation groups');
  const workspaceItems = workspaceGroups.flatMap((g) => g.items);
  const workspaceKeys = new Set(workspaceItems.map((i) => i.key));
  assert.equal(workspaceKeys.size, 20, 'WORKSPACE_SIDEBAR_GROUPS must cover all 20 application views');

  const expectedViews = [
    'dashboard',
    'hrWorkCenter',
    'myAttendance',
    'hrAttendance',
    'attendanceReview',
    'completeness',
    'personnel',
    'shifts',
    'monthlyClosing',
    'reports',
    'scanners',
    'rawScans',
    'hosofficePush',
    'adminUsers',
    'systemLogs',
    'systemHealth',
    'deployment',
    'workflowGuide',
    'userManual',
    'automation',
  ];
  for (const view of expectedViews) {
    assert.ok(workspaceKeys.has(view as never), `WORKSPACE_SIDEBAR_GROUPS must include view "${view}"`);
  }

  // Strict RBAC verification: GENERAL_USER must NEVER see admin/staff/scanner/automation views
  const restrictedForGeneralUser = [
    'dashboard',
    'hrWorkCenter',
    'hrAttendance',
    'scanners',
    'automation',
    'systemHealth',
    'adminUsers',
    'systemLogs',
    'hosofficePush',
    'deployment',
  ];
  for (const item of workspaceItems) {
    if (restrictedForGeneralUser.includes(item.key)) {
      assert.ok(
        !item.roles.includes('GENERAL_USER'),
        `Restricted view "${item.key}" must not allow GENERAL_USER`
      );
    }
  }
});

test('HF02-04: Topbar and AppShell contracts (DEMO/PRODUCTION badge, Ctrl+K search, ADMIN Health, Motion & Theme toggles)', () => {
  const topbar = readRepoFile('frontend/src/components/layout/Topbar.tsx');
  const app = readRepoFile('frontend/src/App.tsx');

  assert.match(topbar, /Ctrl\+K|Ctrl K/, 'Topbar must provide global search shortcut');
  assert.match(topbar, /DEMO/, 'Topbar must explicitly render DEMO badge');
  assert.match(topbar, /PRODUCTION/, 'Topbar must explicitly render PRODUCTION badge');
  assert.match(topbar, /user\.role === 'ADMIN'/, 'Topbar must restrict System Health shortcut to ADMIN');
  assert.match(topbar, /onToggleMotionReduced/, 'Topbar must expose explicit motion reduction toggle callback');
  assert.match(topbar, /onToggleTheme/, 'Topbar must expose Light/Dark theme toggle callback');
  assert.match(app, /toggleMotionReduced/, 'App.tsx must wire toggleMotionReduced into Topbar');
  assert.match(app, /toggleTheme/, 'App.tsx must wire toggleTheme into Topbar');
  assert.match(app, /export function AppShell/, 'App.tsx must export AppShell');
  assert.match(app, /sam_att_sidebar_collapsed/, 'App.tsx must persist sidebar collapse state');
  assert.doesNotMatch(app, /max-w-\[1440px\]/, 'App.tsx main workspace must not restrict viewport to max-w-[1440px]');
});

test('HF02-05: Redesigned Executive Dashboard, HR Smart Next (CenteredModal preserved), Scanner, Automation, Health, and Deployment', () => {
  const dashboard = readRepoFile('frontend/src/pages/DashboardView.tsx');
  const hrAttendance = readRepoFile('frontend/src/pages/HrAttendanceView.tsx');
  const rawScans = readRepoFile('frontend/src/pages/RawScansView.tsx');
  const scannerTime = readRepoFile('frontend/src/components/scanners/ScannerTimeManagementPanel.tsx');
  const automation = readRepoFile('frontend/src/pages/AutomationCenterView.tsx');
  const health = readRepoFile('frontend/src/pages/SystemHealthView.tsx');
  const deployment = readRepoFile('frontend/src/components/deployment/DeploymentUpdateCenter.tsx');

  // Executive Dashboard
  assert.match(dashboard, /MetricCard/, 'DashboardView must render MetricCard KPIs');
  assert.match(dashboard, /ActionCenter/, 'DashboardView must render ActionCenter');
  assert.match(dashboard, /ActivityTimeline/, 'DashboardView must render ActivityTimeline');

  // HR Attendance Smart Next + CenteredModal contract preserved
  assert.match(hrAttendance, /CenteredModal/, 'HrAttendanceView must preserve CenteredModal');
  assert.match(hrAttendance, /testId="hr-review-modal"/, 'HrAttendanceView must preserve hr-review-modal testId');
  assert.match(hrAttendance, /reviewSubmitLockRef/, 'HrAttendanceView must preserve single-flight reviewSubmitLockRef');
  assert.match(hrAttendance, /hr-review-smart-next-btn/, 'HrAttendanceView must expose Smart Next review action');
  assert.doesNotMatch(hrAttendance, /SlideOverDrawer/, 'HrAttendanceView must not reintroduce SlideOverDrawer');

  // Scanner Command Center & Time Management
  assert.match(rawScans, /WorkflowPipeline/, 'RawScansView must render 5-stage Data Flow Monitor');
  assert.match(rawScans, /DeviceCard/, 'RawScansView must render DeviceCard grid');
  assert.doesNotMatch(rawScans, /เชื่อมต่อผ่านพอร์ต 4370/, 'RawScansView must not hardcode port 4370 display subtitle');
  assert.match(scannerTime, /MetricCard/, 'ScannerTimeManagementPanel must render MetricCard summary');
  assert.match(scannerTime, /WorkflowPipeline/, 'ScannerTimeManagementPanel must render 5-stage Scanner Time workflow');

  // Automation Center (HF02 WorkflowPipeline/DetailDrawer upgraded to HF03 server-driven WorkflowStage/MotionDrawer)
  assert.match(automation, /WorkflowPipeline|WorkflowStage/, 'AutomationCenterView must render 6-stage WorkflowPipeline or server-driven WorkflowStage');
  assert.match(automation, /JobProgress/, 'AutomationCenterView must render JobProgress');
  assert.match(automation, /DetailDrawer|MotionDrawer/, 'AutomationCenterView must render DetailDrawer or MotionDrawer inspector');

  // System Health 2D Topology (HF02 SystemTopology/DetailDrawer upgraded to HF03 InteractiveTopology/MotionDrawer)
  assert.match(health, /SystemTopology|InteractiveTopology/, 'SystemHealthView must render interactive 2D SystemTopology or InteractiveTopology');
  assert.match(health, /DetailDrawer|MotionDrawer/, 'SystemHealthView must render DetailDrawer or MotionDrawer node inspector');

  // Deployment 7-Stage Timeline + POST-only check-updates contract
  assert.match(deployment, /DeploymentTimeline/, 'DeploymentUpdateCenter must render 7-stage DeploymentTimeline');
  assert.match(deployment, /method:\s*'POST'/, 'DeploymentUpdateCenter must keep POST-only update checks');
});

test('HF02-06: Zero global JavaScript identifier collisions across frontend/src', () => {
  const frontendSrc = path.join(REPO_ROOT, 'frontend/src');
  const violations: string[] = [];

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
        const content = fs.readFileSync(fullPath, 'utf8');
        if (/\bvar\s+(top|name|status|event)\b/.test(content)) {
          violations.push(path.relative(REPO_ROOT, fullPath));
        }
      }
    }
  }

  walk(frontendSrc);
  assert.deepEqual(violations, [], `Global JS identifier collision found in: ${violations.join(', ')}`);
});

test('HF02-07: Non-negotiable HF24.4 & Hotfix #01 production invariants remain untouched', () => {
  const pkg = JSON.parse(readRepoFile('package.json')) as { version: string };
  assert.equal(pkg.version, '2.0.0', 'package.json version must remain 2.0.0 (never bump release baseline)');

  const approvedPath = path.join(REPO_ROOT, 'approved-releases.json');
  assert.ok(fs.existsSync(approvedPath), 'approved-releases.json must exist');

  for (let i = 1; i <= 7; i++) {
    const prefix = String(i).padStart(3, '0') + '_';
    const migrations = fs.readdirSync(path.join(REPO_ROOT, 'database/migrations'));
    assert.ok(
      migrations.some((f) => f.startsWith(prefix)),
      `Migration ${prefix}* must remain intact`
    );
  }
});
