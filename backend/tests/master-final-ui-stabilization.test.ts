/**
 * ============================================================================
 * MASTER FINAL UI/UX & PRODUCTION STABILIZATION — Risk-Based Verification Suite
 * File: backend/tests/master-final-ui-stabilization.test.ts
 * ============================================================================
 * Covers:
 * - MF-01: Global Font Size Offset (+0/+4/+8/+12 px), per-user persistence, density separation, Header/Profile/Mobile sync
 * - MF-02: Zero-zoom CSS token architecture, 100% arbitrary text-[Npx] coverage, strict @media print isolation, Purple Enterprise zero blue/indigo policy
 * - MF-03: Unified System Management Console 6-group Thai-First consolidation, legacy deep-link mapping, collapsible technical details & safety invariants
 * - MF-04: Dynamic virtualized table row height, interactive summary cards, viewport-clamped popovers/dropdowns, Help Center alignment
 * - MF-05: System Status Accuracy (§12) — worker heartbeat honesty (no false ONLINE), DEMO vs PRODUCTION, runtime paths, backup NOT_CONFIGURED / recoveryVerified=false
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-mf-test-'));
const TEST_DB_PATH = path.join(TMP_ROOT, 'sam_att_mf.sqlite');
const TEST_STATE_DIR = path.join(TMP_ROOT, 'state');
const TEST_HB_PATH = path.join(TEST_STATE_DIR, 'worker_heartbeat.json');
const TEST_BACKUP_DIR = path.join(TMP_ROOT, 'nonexistent_backups');

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_ROOT = TMP_ROOT;
process.env.SAM_ATT_UNIFIED_ROOT = 'true';
process.env.SAM_ATT_BACKUP_DIR = TEST_BACKUP_DIR;
process.env.SAM_ATT_STATE_DIR = TEST_STATE_DIR;
process.env.SAM_ATT_AUTOMATION_STATE_DIR = TEST_STATE_DIR;
process.env.SAM_ATT_WORKER_HEARTBEAT_PATH = TEST_HB_PATH;
process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
process.env.JWT_SECRET = 'master_final_jwt_secret_for_isolated_tests_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'master_final_ingest_shared_token_min_24_chars';

import {
  FONT_SIZE_OFFSETS,
  FONT_SIZE_STEP,
  normalizeFontOffset,
  buildFontStorageKey,
} from '../../frontend/src/components/common/ThemeContext.tsx';
import {
  CONSOLE_GROUP_TABS,
  resolveConsoleGroupKey,
} from '../../frontend/src/components/management/SystemManagementConsole.tsx';
import {
  getUpdateWorkerHeartbeatStatus,
  writeUpdateWorkerHeartbeat,
} from '../src/modules/deployment/releasePolicy.ts';
import { createExpressApp } from '../src/app.ts';
import {
  dbExecute,
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  runMigrations,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { hashPassword } from '../src/utils/crypto.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function collectFilesRecursive(dirPath: string, exts: string[]): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;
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

test('MASTER FINAL UI/UX & PRODUCTION STABILIZATION Verification Suite', async (t) => {
  t.after(() => {
    resetSqliteInstanceForTests();
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  });

  await t.test(
    'MF-01: Global Font Size (+0/+4/+8/+12 px), per-user persistence, density separation, and Header/Profile/Mobile sync',
    () => {
      assert.deepEqual([...FONT_SIZE_OFFSETS], [0, 4, 8, 12]);
      assert.equal(FONT_SIZE_STEP, 4);

      assert.equal(normalizeFontOffset(-4), 0);
      assert.equal(normalizeFontOffset(0), 0);
      assert.equal(normalizeFontOffset(4), 4);
      assert.equal(normalizeFontOffset(8), 8);
      assert.equal(normalizeFontOffset(12), 12);
      assert.equal(normalizeFontOffset(99), 12);
      assert.equal(normalizeFontOffset('invalid'), 0);

      // Per-user storage key isolation
      const adminKey = buildFontStorageKey('1_admin');
      const hrKey = buildFontStorageKey('2_hr_staff');
      const guestKey = buildFontStorageKey(null);
      assert.equal(adminKey, 'sam_att_font_offset:1_admin');
      assert.equal(hrKey, 'sam_att_font_offset:2_hr_staff');
      assert.equal(guestKey, 'sam_att_font_offset:guest');
      assert.notEqual(adminKey, hrKey);

      // AppShell syncs per-user font scope
      const appSrc = readRepoFile('frontend/src/App.tsx');
      assert.match(appSrc, /setFontUserScope/);

      // Header Row 1 + Profile Dropdown + Mobile Drawer all share FontSizeControl
      const topbarSrc = readRepoFile('frontend/src/components/layout/Topbar.tsx');
      assert.match(topbarSrc, /<FontSizeControl\s+variant="header"/);
      assert.match(topbarSrc, /<FontSizeControl\s+variant="surface"\s+showLevelSelector/);
      assert.match(topbarSrc, /<DensityControl\s+compact/);

      const sidebarSrc = readRepoFile('frontend/src/components/layout/Sidebar.tsx');
      assert.match(sidebarSrc, /<FontSizeControl\s+variant="surface"/);

      // Shared FontSizeControl implements A− / A / A+ with Thai tooltips and disabled states
      const sharedSrc = readRepoFile('frontend/src/components/common/SharedComponents.tsx');
      assert.match(sharedSrc, /export function FontSizeControl/);
      assert.match(sharedSrc, /A−/);
      assert.match(sharedSrc, /A\+/);
      assert.match(sharedSrc, /disabled=\{!canDecreaseFont\}/);
      assert.match(sharedSrc, /disabled=\{!canIncreaseFont\}/);
    }
  );

  await t.test(
    'MF-02: Zero-zoom CSS Font Scaling covers 100% of arbitrary text-[Npx] classes, isolates @media print, and enforces zero blue/indigo tokens',
    () => {
      const cssSrc = readRepoFile('frontend/src/index.css');

      assert.match(cssSrc, /--iw-font-offset:\s*0px;/);
      assert.match(cssSrc, /html\[data-font-offset="4"\]/);
      assert.match(cssSrc, /html\[data-font-offset="8"\]/);
      assert.match(cssSrc, /html\[data-font-offset="12"\]/);
      assert.doesNotMatch(cssSrc, /data-font-offset[\s\S]*?(?:zoom:|transform:\s*scale\()/);

      // Strict print/PDF isolation
      assert.match(
        cssSrc,
        /@media print\s*\{[\s\S]*?--iw-font-offset:\s*0px\s*!important;[\s\S]*?font-size:\s*16px\s*!important;/
      );

      // Every unique text-[Npx] across frontend/src must be covered by index.css
      const frontendFiles = collectFilesRecursive(path.join(REPO_ROOT, 'frontend', 'src'), ['.ts', '.tsx']);
      const arbitraryPxSet = new Set<string>();
      const pxRe = /text-\[([0-9.]+)px\]/g;
      for (const filePath of frontendFiles) {
        const content = fs.readFileSync(filePath, 'utf8');
        let match: RegExpExecArray | null;
        while ((match = pxRe.exec(content)) !== null) {
          arbitraryPxSet.add(match[1]);
        }
      }
      assert.ok(arbitraryPxSet.size > 0, 'Expected arbitrary text-[Npx] classes in frontend/src');
      for (const pxVal of arbitraryPxSet) {
        const escaped = pxVal.replace('.', '\\.');
        assert.ok(
          cssSrc.includes(`.text-\\[${escaped}px\\]`),
          `index.css must scale .text-[${pxVal}px] when data-font-offset != 0`
        );
      }

      // Zero blue/indigo palette leak across frontend/src
      const allFrontend = collectFilesRecursive(path.join(REPO_ROOT, 'frontend', 'src'), [
        '.ts',
        '.tsx',
        '.css',
      ]);
      const forbiddenRe = /#2563EB|#1D4ED8|\b(?:text|bg|border)-(?:blue|indigo)-/i;
      for (const filePath of allFrontend) {
        const content = fs.readFileSync(filePath, 'utf8');
        assert.doesNotMatch(
          content,
          forbiddenRe,
          `Forbidden blue/indigo token found in ${path.relative(REPO_ROOT, filePath)}`
        );
      }
    }
  );

  await t.test(
    'MF-03: Unified System Management Console consolidates into 6 Thai-First groups with backward-compatible deep-link mapping and safety invariants',
    () => {
      assert.equal(CONSOLE_GROUP_TABS.length, 6);
      assert.deepEqual(
        CONSOLE_GROUP_TABS.map((t) => t.key),
        ['health', 'settings', 'update', 'backup', 'automation', 'infoLogs']
      );

      assert.equal(resolveConsoleGroupKey('overview'), 'health');
      assert.equal(resolveConsoleGroupKey('health'), 'health');
      assert.equal(resolveConsoleGroupKey('configuration'), 'settings');
      assert.equal(resolveConsoleGroupKey('update'), 'update');
      assert.equal(resolveConsoleGroupKey('backup'), 'backup');
      assert.equal(resolveConsoleGroupKey('restore'), 'backup');
      assert.equal(resolveConsoleGroupKey('automation'), 'automation');
      assert.equal(resolveConsoleGroupKey('logs'), 'infoLogs');
      assert.equal(resolveConsoleGroupKey('migration'), 'infoLogs');
      assert.equal(resolveConsoleGroupKey('info'), 'infoLogs');

      const consoleSrc = readRepoFile('frontend/src/components/management/SystemManagementConsole.tsx');
      assert.match(consoleSrc, /<details/);
      assert.match(consoleSrc, /StickyActionBar/);
      assert.match(consoleSrc, /BeforeAfterDiff/);
      assert.match(consoleSrc, /setEffectivePolicyData\(null\)/);
      assert.match(consoleSrc, /setEffPreviewData\(null\)/);
      assert.match(consoleSrc, /autoUpdate:\s*false/);
      assert.match(consoleSrc, /Auto-Restore Disabled/);
      assert.match(consoleSrc, /Dry-Run Only/);

      const healthViewSrc = readRepoFile('frontend/src/pages/SystemHealthView.tsx');
      assert.match(healthViewSrc, /6 กลุ่มงาน/);
      assert.doesNotMatch(healthViewSrc, /\(10 ส่วน\)/);
    }
  );

  await t.test(
    'MF-04: Dynamic virtualized row height, interactive summary cards, viewport-clamped popovers, and Help Center sync',
    () => {
      const hrSrc = readRepoFile('frontend/src/pages/HrAttendanceView.tsx');
      assert.doesNotMatch(hrSrc, /const\s+VIRTUAL_ROW_HEIGHT\s*=\s*60\s*;/);
      assert.match(hrSrc, /useTheme\(\)/);
      assert.match(hrSrc, /fontOffset/);
      assert.match(hrSrc, /tableDensity/);

      const healthViewSrc = readRepoFile('frontend/src/pages/SystemHealthView.tsx');
      assert.match(healthViewSrc, /componentStatusFilter/);
      assert.match(healthViewSrc, /2xl:grid-cols-5/);
      assert.match(healthViewSrc, /<MotionDrawer/);

      const topbarSrc = readRepoFile('frontend/src/components/layout/Topbar.tsx');
      assert.match(topbarSrc, /min-h-\[56px\]/);
      assert.match(topbarSrc, /min-h-\[44px\]/);
      assert.match(topbarSrc, /max-w-\[calc\(100vw-1\.5rem\)\]/);

      const notifSrc = readRepoFile('frontend/src/components/layout/NotificationCenterPopover.tsx');
      assert.match(notifSrc, /max-w-\[calc\(100vw-1\.5rem\)\]/);

      const sharedSrc = readRepoFile('frontend/src/components/common/SharedComponents.tsx');
      assert.match(sharedSrc, /max-w-\[calc\(100vw-1\.5rem\)\]/);

      const helpSrc = readRepoFile('frontend/src/data/helpGuides.ts');
      assert.doesNotMatch(helpSrc, /แถบเมนูซ้าย|ใน Sidebar/);
      assert.match(helpSrc, /A− \/ A \/ A\+/);
      assert.match(helpSrc, /6 กลุ่มงาน/);
    }
  );

  await t.test(
    'MF-05: System Status Accuracy (§12) — Worker Heartbeat honesty & live API runtime checks',
    async () => {
      // 1. Absent heartbeat file MUST NEVER report workerOnline = true
      const missingHb = getUpdateWorkerHeartbeatStatus();
      assert.equal(missingHb.heartbeatPresent, false);
      assert.equal(missingHb.workerOnline, false);
      assert.notEqual(missingHb.workerStatus, 'ONLINE');

      // 2. Expired heartbeat MUST report STALE and workerOnline = false
      writeUpdateWorkerHeartbeat({
        workerStatus: 'ONLINE',
        heartbeatAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      });
      const staleHb = getUpdateWorkerHeartbeatStatus({ maxAgeMs: 60_000 });
      assert.equal(staleHb.heartbeatPresent, true);
      assert.equal(staleHb.workerOnline, false);
      assert.equal(staleHb.workerStatus, 'STALE');

      // 3. Fresh valid heartbeat reports ONLINE and workerOnline = true
      writeUpdateWorkerHeartbeat({
        workerStatus: 'ONLINE',
        message: 'Verified fresh heartbeat',
      });
      const freshHb = getUpdateWorkerHeartbeatStatus({ maxAgeMs: 60_000 });
      assert.equal(freshHb.heartbeatPresent, true);
      assert.equal(freshHb.workerOnline, true);
      assert.equal(freshHb.workerStatus, 'ONLINE');

      // Remove heartbeat before API test so API reports honest absent heartbeat
      fs.unlinkSync(TEST_HB_PATH);

      // 4. Live Express API verification
      resetSqliteInstanceForTests();
      await runMigrations();
      await ensureBaselineSystemCatalog();
      await seedDemoSyntheticData();

      const adminHash = hashPassword('AdminMFTest@2026!');
      await dbExecute(
        `INSERT INTO users (username, password_hash, display_name, role, is_active, must_change_password)
         VALUES (?, ?, ?, 'ADMIN', 1, 0)`,
        ['mf_admin', adminHash, 'ผู้ดูแลระบบทดสอบ MF']
      );

      const app = createExpressApp();
      const server = await startIsolatedTestServer(app);
      try {
        const loginRes = await server.request('/api/Sam_Att/auth/login', {
          method: 'POST',
          body: { username: 'mf_admin', password: 'AdminMFTest@2026!' },
        });
        assert.equal(loginRes.status, 200);
        const token = (loginRes.data as { token: string }).token;

        const monitorRes = await server.request('/api/Sam_Att/monitoring/sam-monitor', {
          token,
        });
        assert.equal(monitorRes.status, 200);
        const monitor = monitorRes.data as any;
        assert.equal(monitor.application.environmentMode, 'DEMO');
        assert.equal(monitor.application.dataMode, 'DEMO');
        assert.equal(monitor.application.autoUpdate, false);
        assert.equal(monitor.application.webUpdateEnabled, false);
        assert.equal(monitor.worker.heartbeat.heartbeatPresent, false);
        assert.equal(monitor.worker.heartbeat.workerOnline, false);
        assert.equal(monitor.application.applicationRoot, TMP_ROOT);
        assert.ok(monitor.application.updateDir.startsWith(TMP_ROOT));
        assert.ok(monitor.application.backupDir.startsWith(TMP_ROOT));

        const healthRes = await server.request('/api/Sam_Att/system/health-center', {
          token,
        });
        assert.equal(healthRes.status, 200);
        const healthBody = healthRes.data as any;
        const backupComp = healthBody.components.find((c: any) => c.key === 'backup');
        assert.ok(backupComp);
        assert.equal(backupComp.status, 'NOT_CONFIGURED');
        assert.equal(backupComp.metrics.recoveryVerified, false);
        assert.equal(backupComp.metrics.autoRestoreEnabled, false);

        const githubComp = healthBody.components.find((c: any) => c.key === 'githubUpdater');
        assert.ok(githubComp);
        assert.equal(githubComp.metrics.autoUpdate, false);
        assert.equal(githubComp.metrics.webUpdateEnabled, false);
      } finally {
        await server.close();
      }
    }
  );
});
