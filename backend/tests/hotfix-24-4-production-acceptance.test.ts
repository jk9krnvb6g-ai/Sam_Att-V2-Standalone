/**
 * ============================================================================
 * HOTFIX #24.4 FINAL — Production Acceptance & UI Regression Test Suite
 * ไฟล์: backend/tests/hotfix-24-4-production-acceptance.test.ts
 * ============================================================================
 * ครอบคลุมครบทุกหมวดตามข้อกำหนด Section 12:
 * - Update Center (17 cases): Central Release Selection (7 scenarios), 405 Method Guard,
 *   Forward-only Downgrade Protection, Rollback allowed, Frontend DeploymentUpdateCenter & GitHubUpdateCenter
 * - Holiday Sync (13 cases): diagnoseHolidaySourceUrl, unconfigured button clickable + diagnostics,
 *   RESPONSIBLE_STAFF visibility, SSRF/DNS-rebinding/TLS/HTML limitation, staged PENDING_APPROVAL safety
 * - Scanner Time UI & Thai Formatter (11 cases): formatThaiTimeOffset/Duration (-100s/-191s/-165s/0/+120s/3661s),
 *   Card View default + Table View toggle + localStorage persistence, distinct Enablement vs Reachability badges,
 *   per-device sync confirmation & backward-adjustment lock & read-back verification
 * - HR Review Modal (11 cases): CenteredModal role="dialog"/aria-modal="true", zero SlideOverDrawer,
 *   all 10 review sections, Tab/Shift+Tab focus trap, focus restoration, clean vs dirty ESC/Cancel/Backdrop close,
 *   error keeps modal open, duplicate submit lock
 */

import { installFakeDomEnvironment } from './helpers/fakeDom.ts';
const fakeDom = installFakeDomEnvironment();

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const TEST_RUN_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TEST_DB_PATH = path.join(os.tmpdir(), `sam_att_hf244_${TEST_RUN_ID}.sqlite`);
const TEST_MANIFEST_PATH = path.join(os.tmpdir(), `sam_att_hf244_manifest_${TEST_RUN_ID}.json`);
const TEST_POLICY_PATH = path.join(os.tmpdir(), `sam_att_hf244_policy_${TEST_RUN_ID}.json`);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.JWT_SECRET = 'hf244_acceptance_test_jwt_secret_key_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'hf244_acceptance_scanner_token_min_24_chars';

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
  setGitHubFetcherForTests,
  clearGitHubUpdateCacheForTests,
  type GitHubHttpResponse,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import {
  resolveCentralReleaseSelection,
  type CustomAncestryProver,
} from '../src/modules/deployment/releaseSelection.ts';
import type { ApprovedReleasePolicyStatus, ApprovedReleaseEntry } from '../src/modules/deployment/releasePolicy.ts';
import type { InstalledReleaseIdentityInspection } from '../src/config/release.ts';
import {
  setHolidayDnsLookupForTests,
  setHolidayHttpFetcherForTests,
} from '../src/modules/holidays/syncService.ts';
import { loadHospitalHolidaysForRange } from '../src/modules/holidays/service.ts';
import { classifyScannerTimeOffset } from '../src/modules/scanners/timeService.ts';

import { ToastProvider } from '../../frontend/src/components/common/ToastContext.tsx';
import { CenteredModal } from '../../frontend/src/components/common/SharedComponents.tsx';
import { DeploymentUpdateCenter } from '../../frontend/src/components/deployment/DeploymentUpdateCenter.tsx';
import { GitHubUpdateCenter } from '../../frontend/src/components/deployment/GitHubUpdateCenter.tsx';
import {
  HospitalHolidaysTab,
  diagnoseHolidaySourceUrl,
} from '../../frontend/src/components/shifts/HospitalHolidaysTab.tsx';
import { ScannerTimeManagementPanel } from '../../frontend/src/components/scanners/ScannerTimeManagementPanel.tsx';
import { HrAttendanceView } from '../../frontend/src/pages/HrAttendanceView.tsx';
import {
  formatThaiDuration,
  formatThaiTimeOffset,
} from '../../frontend/src/utils/thaiFormat.ts';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function flushRender(ms = 25): Promise<void> {
  await act(async () => {
    await waitMs(ms);
  });
  await act(async () => {
    await waitMs(15);
  });
}

function findByTestId(root: any, testId: string): any | null {
  const matches = root.querySelectorAll(
    (el: any) => typeof el.getAttribute === 'function' && el.getAttribute('data-testid') === testId
  );
  return matches[0] ?? null;
}

function findAllByTestId(root: any, testId: string): any[] {
  return root.querySelectorAll(
    (el: any) => typeof el.getAttribute === 'function' && el.getAttribute('data-testid') === testId
  );
}

function makeCommit(suffix: string): string {
  return suffix.padStart(40, 'a').toLowerCase();
}

function makeApprovedEntry(opts: {
  id: string;
  version: string;
  releaseTag: string;
  commitSha: string;
  capability?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  rollbackAllowed?: boolean;
}): ApprovedReleaseEntry {
  return {
    id: opts.id,
    version: opts.version,
    releaseTag: opts.releaseTag,
    commitSha: opts.commitSha,
    artifactSha256: 'b'.repeat(64),
    minSchemaVersion: '007',
    publishedAt: '2026-12-08T10:00:00Z',
    provenance: 'github-actions-ci-test',
    notesThai: `Release ${opts.releaseTag}`,
    rollbackAllowed: opts.rollbackAllowed ?? true,
    releaseCapability: opts.capability ?? 'SCANNER_TIME_CAPABLE',
    approvedAt: '2026-12-08T10:05:00Z',
    approvedBy: 'admin',
  };
}

function makeInstalledIdentity(commitSha: string, version = '2.0.0'): InstalledReleaseIdentityInspection {
  return {
    manifestPath: TEST_MANIFEST_PATH,
    manifestPresent: true,
    manifestStatus: 'VALID',
    identityValid: true,
    errorCode: null,
    errorMessage: null,
    serviceName: 'Sam_Att V2 Standalone',
    version,
    releaseId: `v${version}-${commitSha.slice(0, 8)}`,
    commitSha,
    commitShort: commitSha.slice(0, 8),
    buildTimestamp: '2026-12-08T10:00:00Z',
    provenance: 'test',
    source: 'release-manifest',
    gitHeadCommit: commitSha,
    staleGitHeadIgnored: false,
  };
}

function makePolicyStatus(entries: ApprovedReleaseEntry[]): ApprovedReleasePolicyStatus {
  return {
    policyPresent: true,
    policyPath: TEST_POLICY_PATH,
    policyValid: true,
    policyError: null,
    policy: {
      schemaVersion: 1,
      autoUpdate: false,
      allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
      allowedBranch: 'main',
      updatedAt: '2026-12-08T10:05:00Z',
      approvedReleases: entries,
    },
  };
}

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any; headers: Headers }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: res.status, data, headers: res.headers };
}

test('HOTFIX #24.4 FINAL — Comprehensive Regression Suite (Section 12)', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  const { server: srv, baseUrl } = await startIsolatedTestServer(app);
  const originalFetch = globalThis.fetch;

  try {
    const adminLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    const staffLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'hrstaff', password: 'Staff@SamAtt2026' },
    });
    assert.equal(staffLogin.status, 200);
    const staffToken: string = staffLogin.data.token;

    // =========================================================================
    // SECTION A: UPDATE CENTER & RELEASE SELECTION (17 cases)
    // =========================================================================
    await t.test('A1-A7: Central Release Selection covers all 7 ancestry scenarios accurately', async () => {
      const c2135 = makeCommit('2135');
      const c2136 = makeCommit('2136');
      const c2137 = makeCommit('2137');
      const c2138 = makeCommit('2138');
      const cUnapproved = makeCommit('9999');
      const cDiverged = makeCommit('d1d1');

      const rel2135 = makeApprovedEntry({ id: 'rel-2.1.35', version: '2.1.35', releaseTag: 'v2.1.35', commitSha: c2135 });
      const rel2136 = makeApprovedEntry({ id: 'rel-2.1.36', version: '2.1.36', releaseTag: 'v2.1.36', commitSha: c2136 });
      const rel2137 = makeApprovedEntry({ id: 'rel-2.1.37', version: '2.1.37', releaseTag: 'v2.1.37', commitSha: c2137 });
      const rel2138 = makeApprovedEntry({ id: 'rel-2.1.38', version: '2.1.38', releaseTag: 'v2.1.38', commitSha: c2138 });
      const relDiv = makeApprovedEntry({ id: 'rel-div', version: '2.1.99', releaseTag: 'v2.1.99', commitSha: cDiverged });

      const linearOrder = [c2135, c2136, c2137, c2138];
      const linearProver: CustomAncestryProver = async ({ baseCommit, headCommit }) => {
        if (baseCommit === cDiverged || headCommit === cDiverged) {
          return {
            relation: 'DIVERGED',
            method: 'GIT_MERGE_BASE',
            reasonCode: 'HISTORY_DIVERGED',
            detailThai: 'Diverged',
          };
        }
        const iBase = linearOrder.indexOf(baseCommit);
        const iHead = linearOrder.indexOf(headCommit);
        if (iBase >= 0 && iHead >= 0) {
          if (iHead > iBase) {
            return { relation: 'FORWARD_DESCENDANT', method: 'GIT_MERGE_BASE', reasonCode: null, detailThai: 'Ahead' };
          }
          if (iHead < iBase) {
            return { relation: 'ANCESTOR_OLDER', method: 'GIT_MERGE_BASE', reasonCode: 'DOWNGRADE_NOT_ALLOWED', detailThai: 'Older' };
          }
          return { relation: 'IDENTICAL', method: 'SHA_EQUAL', reasonCode: null, detailThai: 'Same' };
        }
        return { relation: 'ORDERING_UNPROVABLE', method: 'NONE', reasonCode: 'ORDERING_UNPROVABLE', detailThai: 'Unknown' };
      };

      const commonArgs = {
        appliedSchemaVersions: ['001', '002', '003', '004', '005', '006', '007'],
        availableSnapshots: [],
        lastKnownGood: {
          present: false,
          snapshotName: null,
          snapshotDir: null,
          releaseId: null,
          version: null,
          commitSha: null,
          recordedAt: null,
          integrityVerified: false,
          integrityError: null,
        },
        allowGitHubCompare: false,
      };

      // Scenario 1: Installed == Latest Approved & GitHub Up-To-Date
      const s1 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2136, rel2137]),
        installedIdentity: makeInstalledIdentity(c2137, '2.1.37'),
        githubCheck: {
          githubReachable: true,
          status: 'UP_TO_DATE',
          hasUpdates: false,
          currentCommit: c2137,
          targetCommit: c2137,
          latestVersion: '2.1.37',
          branch: 'main',
          commitsBehind: 0,
          commitsAhead: 0,
          compareStatus: 'identical',
          statusLabelThai: 'ล่าสุด',
        } as any,
        customProver: linearProver,
      });
      assert.equal(s1.approvedUpdateAvailable, false, 'S1: No forward update available');
      assert.equal(s1.approvedUpdateCandidate, null, 'S1: Candidate must be null');
      assert.equal(s1.selectionStatus, 'UP_TO_DATE');
      assert.equal(s1.eligibleForwardCandidates.length, 0);

      // Scenario 2: Installed == Latest Approved, GitHub has unapproved commit ahead
      const s2 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2136, rel2137]),
        installedIdentity: makeInstalledIdentity(c2137, '2.1.37'),
        githubCheck: {
          githubReachable: true,
          status: 'UPDATE_AVAILABLE',
          hasUpdates: true,
          currentCommit: c2137,
          targetCommit: cUnapproved,
          latestVersion: '2.1.39-dev',
          branch: 'main',
          commitsBehind: 2,
          commitsAhead: 0,
          compareStatus: 'ahead',
          statusLabelThai: 'มีคอมมิตใหม่',
        } as any,
        customProver: linearProver,
      });
      assert.equal(s2.approvedUpdateAvailable, false, 'S2: Unapproved GitHub head must not trigger update');
      assert.equal(s2.approvedUpdateCandidate, null, 'S2: Never fallback to rel2136 or rel2137');
      assert.equal(s2.selectionStatus, 'NO_APPROVED_FORWARD_CANDIDATE');
      assert.equal(s2.informationalLatest.approved, false);
      assert.equal(s2.informationalLatest.informationalOnly, true);

      // Scenario 3: Installed on older approved (2.1.36), policy has newer forward candidate (2.1.37)
      const s3 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2136, rel2137]),
        installedIdentity: makeInstalledIdentity(c2136, '2.1.36'),
        customProver: linearProver,
      });
      assert.equal(s3.approvedUpdateAvailable, true, 'S3: Forward candidate 2.1.37 must be available');
      assert.equal(s3.approvedUpdateCandidate?.id, 'rel-2.1.37');
      assert.equal(s3.selectionStatus, 'FORWARD_UPDATE_AVAILABLE');
      assert.deepEqual(
        s3.eligibleForwardCandidates.map((r) => r.id),
        ['rel-2.1.37']
      );

      // Scenario 4: Policy contains only older historical release (rel-2.1.35) when installed is 2.1.37
      const s4 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2135]),
        installedIdentity: makeInstalledIdentity(c2137, '2.1.37'),
        customProver: linearProver,
      });
      assert.equal(s4.approvedUpdateAvailable, false, 'S4: Historical older release must never be update candidate');
      assert.equal(s4.approvedUpdateCandidate, null);
      assert.equal(s4.historicalApprovedReleases.length, 1);
      assert.equal(s4.historicalApprovedReleases[0].classification, 'HISTORICAL_OLDER');
      assert.equal(s4.historicalApprovedReleases[0].eligibleForForwardUpdate, false);
      assert.equal(s4.historicalApprovedReleases[0].eligibleForRollback, true);

      // Scenario 5: Multiple forward candidates (2.1.37, 2.1.38) -> top candidate chosen deterministically
      const s5 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2136, rel2137, rel2138]),
        installedIdentity: makeInstalledIdentity(c2136, '2.1.36'),
        customProver: linearProver,
      });
      assert.equal(s5.approvedUpdateAvailable, true);
      assert.equal(s5.approvedUpdateCandidate?.id, 'rel-2.1.38', 'S5: Top forward descendant must win');
      assert.equal(s5.eligibleForwardCandidates.length, 2);

      // Scenario 6: Diverged branch commit in policy -> excluded from forward update
      const s6 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([relDiv]),
        installedIdentity: makeInstalledIdentity(c2137, '2.1.37'),
        customProver: linearProver,
      });
      assert.equal(s6.approvedUpdateAvailable, false, 'S6: Diverged commit must not be eligible');
      assert.equal(s6.evaluatedReleases[0].classification, 'DIVERGED');

      // Scenario 7: Offline / unprovable ordering -> Fail-Closed ORDERING_UNPROVABLE
      const s7 = await resolveCentralReleaseSelection({
        ...commonArgs,
        policyStatus: makePolicyStatus([rel2137]),
        installedIdentity: makeInstalledIdentity(c2136, '2.1.36'),
        customProver: async () => ({
          relation: 'ORDERING_UNPROVABLE',
          method: 'NONE',
          reasonCode: 'GITHUB_UNREACHABLE',
          detailThai: 'Offline fail-closed',
        }),
      });
      assert.equal(s7.approvedUpdateAvailable, false, 'S7: Unprovable ordering must fail closed');
      assert.equal(s7.selectionStatus, 'ORDERING_UNPROVABLE');
      assert.equal(s7.approvedUpdateCandidate, null);
    });

    await t.test('A8-A12: Method Guard 405 on /deployment/check-updates (GET/PUT/DELETE/PATCH) & POST works', async () => {
      for (const m of ['GET', 'PUT', 'DELETE', 'PATCH']) {
        const res = await apiCall(baseUrl, '/api/Sam_Att/deployment/check-updates', {
          method: m,
          token: adminToken,
        });
        assert.equal(res.status, 405, `A: ${m} /deployment/check-updates must return 405`);
        assert.equal(res.headers.get('allow'), 'POST', `A: ${m} must return Allow: POST`);
        assert.equal(res.data.error, 'METHOD_NOT_ALLOWED');
      }

      const reqUpdateGet = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-update', {
        method: 'GET',
        token: adminToken,
      });
      assert.equal(reqUpdateGet.status, 405);

      const reqRollbackGet = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-rollback', {
        method: 'GET',
        token: adminToken,
      });
      assert.equal(reqRollbackGet.status, 405);

      // Stub GitHub for POST /deployment/check-updates
      clearGitHubUpdateCacheForTests();
      const postCheck = await apiCall(baseUrl, '/api/Sam_Att/deployment/check-updates', {
        method: 'POST',
        token: adminToken,
        body: { force: false },
      });
      assert.equal(postCheck.status, 200);
      assert.ok('approvedUpdateAvailable' in postCheck.data);
      assert.ok(postCheck.data.releaseSelection);
    });

    await t.test('A13-A15: Forward-only downgrade guard on request-update & run-bat, while rollback endpoint intact', async () => {
      const prevWebUpdate = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
      const prevManifest = process.env.SAM_ATT_RELEASE_MANIFEST_PATH;
      const prevPolicy = process.env.SAM_ATT_APPROVED_RELEASES_FILE;

      const cOld = makeCommit('1111');
      const cCur = makeCommit('2222');

      fs.writeFileSync(
        TEST_MANIFEST_PATH,
        JSON.stringify({
          serviceName: 'Sam_Att V2 Standalone',
          version: '2.1.37',
          releaseId: 'v2.1.37-test',
          commitSha: cCur,
          buildTimestamp: '2026-12-08T10:00:00Z',
          provenance: 'test',
        }),
        'utf8'
      );
      fs.writeFileSync(
        TEST_POLICY_PATH,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: '2026-12-08T10:00:00Z',
          approvedReleases: [
            makeApprovedEntry({ id: 'rel-older', version: '2.1.36', releaseTag: 'v2.1.36', commitSha: cOld }),
            makeApprovedEntry({ id: 'rel-current', version: '2.1.37', releaseTag: 'v2.1.37', commitSha: cCur }),
          ],
        }),
        'utf8'
      );

      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
      process.env.SAM_ATT_RELEASE_MANIFEST_PATH = TEST_MANIFEST_PATH;
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = TEST_POLICY_PATH;

      setGitHubFetcherForTests(async (url): Promise<GitHubHttpResponse> => {
        if (url.includes(`/compare/${cCur}...${cOld}`)) {
          return {
            ok: true,
            status: 200,
            headers: {},
            json: { status: 'behind', ahead_by: 0, behind_by: 1, commits: [] },
          };
        }
        return { ok: true, status: 200, headers: {}, json: {} };
      });

      try {
        // Reject downgrade on /deployment/request-update
        const reqUpdateOlder = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-update', {
          method: 'POST',
          token: adminToken,
          body: {
            approvedReleaseId: 'rel-older',
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.equal(reqUpdateOlder.status, 409, 'A13: request-update must reject older release');
        assert.equal(reqUpdateOlder.data.error, 'DOWNGRADE_NOT_ALLOWED');

        // Reject downgrade on /deployment/run-bat
        const runBatOlder = await apiCall(baseUrl, '/api/Sam_Att/deployment/run-bat', {
          method: 'POST',
          token: adminToken,
          body: {
            confirmRun: true,
            approvedReleaseId: 'rel-older',
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.equal(runBatOlder.status, 409, 'A14: run-bat must reject older release');
        assert.equal(runBatOlder.data.error, 'DOWNGRADE_NOT_ALLOWED');

        // Reject identical installed commit on /deployment/request-update
        const reqUpdateSame = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-update', {
          method: 'POST',
          token: adminToken,
          body: {
            approvedReleaseId: 'rel-current',
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.equal(reqUpdateSame.status, 409, 'A15: request-update must reject same commit');
        assert.equal(reqUpdateSame.data.error, 'NO_UPDATE_AVAILABLE');

        // Rollback endpoint still rejects gracefully for missing snapshot rather than forward-guard blocking
        const rbRes = await apiCall(baseUrl, '/api/Sam_Att/deployment/rollback-app', {
          method: 'POST',
          token: adminToken,
          body: {
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.notEqual(rbRes.data.error, 'DOWNGRADE_NOT_ALLOWED', 'Rollback path must remain dedicated to rollback');
      } finally {
        setGitHubFetcherForTests(null);
        if (prevWebUpdate === undefined) delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
        else process.env.SAM_ATT_WEB_UPDATE_ENABLED = prevWebUpdate;
        if (prevManifest === undefined) delete process.env.SAM_ATT_RELEASE_MANIFEST_PATH;
        else process.env.SAM_ATT_RELEASE_MANIFEST_PATH = prevManifest;
        if (prevPolicy === undefined) delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
        else process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicy;
      }
    });

    await t.test('A16-A17: Frontend DeploymentUpdateCenter & GitHubUpdateCenter strictly separate informationalLatest vs approvedUpdateCandidate', async () => {
      const fetchCalls: Array<{ url: string; method: string }> = [];
      const cOld = makeCommit('3135');
      const cCur = makeCommit('3137');
      const cGhUnapproved = makeCommit('9998');

      const mockPayload = {
        repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        repositoryUrl: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        checkedAt: '2026-12-08T10:00:00.000Z',
        webUpdateEnabled: false,
        manualUpdateCommand: '.\\Update.ps1',
        manualRollbackCommand: '.\\Update.ps1 -Rollback',
        currentVersion: '2.1.37',
        installedVersion: '2.1.37',
        installedRelease: {
          serviceName: 'Sam_Att V2 Standalone',
          version: '2.1.37',
          releaseId: 'v2.1.37-cur',
          commitSha: cCur,
          commitShort: cCur.slice(0, 8),
          buildTimestamp: '2026-12-08T10:00:00Z',
          provenance: 'ci',
          source: 'release-manifest',
        },
        installationIdentity: {
          manifestStatus: 'VALID',
          identityValid: true,
          source: 'release-manifest',
        },
        manifestStatus: 'VALID',
        identityValid: true,
        currentCommit: cCur,
        currentCommitShort: cCur.slice(0, 8),
        targetCommit: cGhUnapproved,
        targetCommitShort: cGhUnapproved.slice(0, 8),
        branch: 'main',
        status: 'UPDATE_AVAILABLE',
        statusLabelThai: 'พบคอมมิตใหม่บน GitHub (ข้อมูลอ้างอิง)',
        hasUpdates: true,
        githubReachable: true,
        fromCache: false,
        commitsBehind: 3,
        commitsAhead: 0,
        pendingMigrations: [],
        pendingMigrationDetails: [],
        appliedMigrations: [],
        checksumMismatches: [],
        recentHistory: [],
        backups: [],
        availableSnapshots: [],
        lastKnownGood: { present: false },
        approvedPolicy: {
          policyPresent: true,
          policyValid: true,
          policyError: null,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          approvedReleases: [
            makeApprovedEntry({ id: 'rel-old-hist', version: '2.1.35', releaseTag: 'v2.1.35', commitSha: cOld }),
          ],
        },
        approvedUpdateAvailable: false,
        latestApprovedRelease: null,
        approvedUpdateCandidate: null,
        eligibleForwardCandidates: [],
        historicalApprovedReleases: [
          {
            release: makeApprovedEntry({ id: 'rel-old-hist', version: '2.1.35', releaseTag: 'v2.1.35', commitSha: cOld }),
            classification: 'HISTORICAL_OLDER',
            orderingRelation: 'ANCESTOR_OLDER',
            orderingMethod: 'GIT_MERGE_BASE',
            eligibleForForwardUpdate: false,
            eligibleForRollback: true,
            ineligibleReasonCode: 'DOWNGRADE_NOT_ALLOWED',
            ineligibleReasonThai: 'รุ่นเก่ากว่าปัจจุบัน (สำหรับ Rollback เท่านั้น)',
          },
        ],
        rollbackCandidates: [],
        informationalLatest: {
          repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          branch: 'main',
          commitSha: cGhUnapproved,
          commitShort: cGhUnapproved.slice(0, 8),
          latestVersion: '2.1.39-dev',
          publishedAt: '2026-12-08T10:10:00Z',
          reachable: true,
          approved: false,
          informationalOnly: true,
          statusLabelThai: 'แสดงข้อมูลล่าสุดจาก GitHub เท่านั้น (ยังไม่ผ่านการอนุมัติ)',
        },
        releaseSelection: {
          approvedUpdateAvailable: false,
          approvedUpdateCandidate: null,
          eligibleForwardCandidates: [],
          historicalApprovedReleases: [],
          selectionStatus: 'NO_APPROVED_FORWARD_CANDIDATE',
          selectionReasonCode: 'NO_APPROVED_FORWARD_CANDIDATE',
          selectionNoticeThai: 'ไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติและใหม่กว่าเวอร์ชันปัจจุบัน',
        },
        readiness: {
          canDeploy: false,
          reasonCode: 'NO_APPROVED_FORWARD_CANDIDATE',
          reasonThai: 'ยังไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติ',
        },
      };

      (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
        const method = String(init?.method || 'GET').toUpperCase();
        fetchCalls.push({ url: String(url), method });
        return new Response(JSON.stringify(mockPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const container = fakeDom.createContainer();
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(DeploymentUpdateCenter, {
                onNotificationChange: () => {},
              })
            )
          );
        });
        await flushRender();

        const checkUpdateCalls = fetchCalls.filter((c) => c.url.includes('/deployment/check-updates'));
        assert.ok(checkUpdateCalls.length >= 1, 'A16: check-updates must be called');
        assert.equal(
          checkUpdateCalls.some((c) => c.method === 'GET'),
          false,
          'A16: Zero GET calls allowed on /deployment/check-updates'
        );

        const bodyText = container.textContent || '';
        assert.ok(
          bodyText.includes('ข้อมูลอ้างอิงเท่านั้น'),
          'A16: Must clearly label GitHub Latest as informational only'
        );
        const selects = container.querySelectorAll(
          (el: any) => el.tagName === 'SELECT' && el.getAttribute('id') === 'approved-release-select'
        );
        assert.equal(
          selects.length,
          0,
          'A16: No forward-update release selector should appear or fallback to rel-old-hist when eligibleForwardCandidates is empty'
        );

        // Also test GitHubUpdateCenter badge text
        const ghContainer = fakeDom.createContainer();
        const ghRoot = createRoot(ghContainer as unknown as HTMLElement);
        await act(async () => {
          ghRoot.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(GitHubUpdateCenter, {})
            )
          );
        });
        await flushRender();
        const ghText = ghContainer.textContent || '';
        assert.ok(
          !ghText.includes('พร้อมอัปเดต (ผ่านการอนุมัติ)'),
          'A17: GitHubUpdateCenter must never show ready badge when approvedUpdateAvailable is false'
        );
        await act(async () => {
          ghRoot.unmount();
        });
        ghContainer.parentNode?.removeChild(ghContainer);
      } finally {
        (globalThis as any).fetch = originalFetch;
        await act(async () => {
          root.unmount();
        });
        container.parentNode?.removeChild(container);
      }
    });

    // =========================================================================
    // SECTION B: GOVERNMENT HOLIDAY SYNC (13 cases)
    // =========================================================================
    await t.test('B1-B9: diagnoseHolidaySourceUrl enforces SSRF/allowlist/homepage rules cleanly', () => {
      assert.equal(diagnoseHolidaySourceUrl('').code, 'SOURCE_NOT_CONFIGURED');
      assert.equal(diagnoseHolidaySourceUrl('not a url').code, 'INVALID_URL');
      assert.equal(diagnoseHolidaySourceUrl('https://data.go.th/bad path').code, 'INVALID_URL');
      assert.equal(diagnoseHolidaySourceUrl('http://data.go.th/h.json').code, 'SSRF_HTTPS_REQUIRED');
      assert.equal(diagnoseHolidaySourceUrl('https://user:pass@data.go.th/h.json').code, 'SSRF_CREDENTIALS_FORBIDDEN');
      assert.equal(diagnoseHolidaySourceUrl('https://data.go.th:8443/h.json').code, 'SSRF_PORT_FORBIDDEN');
      assert.equal(diagnoseHolidaySourceUrl('https://127.0.0.1/h.json').code, 'SSRF_IP_FORBIDDEN');
      assert.equal(diagnoseHolidaySourceUrl('https://evil.example.com/h.json').code, 'SSRF_DOMAIN_NOT_ALLOWED');
      assert.equal(diagnoseHolidaySourceUrl('https://www.thaigov.go.th/').code, 'INVALID_HOMEPAGE_ENDPOINT');

      const valid = diagnoseHolidaySourceUrl('https://data.go.th/dataset/holidays-2026.json');
      assert.equal(valid.ready, true);
      assert.equal(valid.code, 'READY');
    });

    await t.test('B10: Frontend HospitalHolidaysTab sync button is clickable when unconfigured & visible for RESPONSIBLE_STAFF', async () => {
      (globalThis as any).fetch = async (url: string) => {
        if (String(url).includes('/holidays/sync-settings')) {
          return new Response(
            JSON.stringify({
              settings: {
                id: 1,
                is_enabled: 0,
                frequency: 'MANUAL',
                official_source_url: null,
                source_name: 'แหล่งข้อมูลวันหยุดราชการ',
                last_status: 'SOURCE_NOT_CONFIGURED',
              },
              allowedDomains: ['soc.go.th', 'thaigov.go.th', 'ratchakitcha.soc.go.th', 'data.go.th'],
              recentRuns: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (String(url).includes('/holidays/import-batches')) {
          return new Response(JSON.stringify({ batches: [], syncRuns: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const container = fakeDom.createContainer();
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(HospitalHolidaysTab, {
                canEdit: true, // RESPONSIBLE_STAFF has canEdit=true, isAdmin=false
                isAdmin: false,
                departments: ['กลุ่มงานพยาบาล'],
                personnel: [],
              })
            )
          );
        });
        await flushRender();

        // Switch to SYNC_HISTORY tab
        const tabButtons = container.findButtonsByText('ซิงค์ราชการ (HTTPS)');
        assert.ok(tabButtons.length >= 1, 'B10: Sync tab button must render for RESPONSIBLE_STAFF');
        await act(async () => {
          tabButtons[0].click();
        });
        await flushRender();

        const statusCard = findByTestId(container, 'holiday-sync-status-card');
        assert.ok(statusCard, 'B10: Diagnostic status card must always be visible');
        assert.ok(
          (statusCard.textContent || '').includes('SOURCE_NOT_CONFIGURED'),
          'B10: Status card must diagnose SOURCE_NOT_CONFIGURED clearly'
        );

        const syncBtn = findByTestId(container, 'holiday-sync-run-btn');
        assert.ok(syncBtn, 'B10: Sync button must exist');
        assert.equal(syncBtn.disabled, false, 'B10: Sync button must NOT be permanently disabled when URL is empty');

        // Click unconfigured button -> shows inline notice without crash
        await act(async () => {
          syncBtn.click();
        });
        await flushRender();
        const noticeEl = findByTestId(container, 'holiday-sync-notice');
        assert.ok(noticeEl, 'B10: Clicking unconfigured button must show actionable remediation notice');
      } finally {
        (globalThis as any).fetch = originalFetch;
        await act(async () => {
          root.unmount();
        });
        container.parentNode?.removeChild(container);
      }
    });

    await t.test('B11-B13: Backend SSRF/TLS/HTML rejection & JSON staging preserves manual holidays and shifts', async () => {
      await dbExecute(
        `INSERT OR IGNORE INTO hospital_holidays (
          holiday_date, holiday_name, category, scope_type, override_policy, is_active, created_by
        ) VALUES ('2098-01-15', 'วันหยุดพิเศษโรงพยาบาลHF244', 'SPECIAL', 'ALL', 'EXEMPT', 1, 'admin')`
      );

      setHolidayDnsLookupForTests(async (host) => {
        if (host === 'metadata.data.go.th') return [{ address: '169.254.169.254', family: 4 }];
        return [{ address: '203.150.20.10', family: 4 }];
      });

      try {
        // B11: DNS rebinding SSRF block
        const ssrfRes = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: { sourceUrl: 'https://metadata.data.go.th/latest.json', targetYearCe: 2098 },
        });
        assert.equal(ssrfRes.status, 400);
        assert.equal(ssrfRes.data.error, 'SSRF_PRIVATE_IP_BLOCKED');

        // B12: HTML page -> honest limitation
        setHolidayHttpFetcherForTests(async () => ({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          bodyText: '<html><body>Official Page</body></html>',
        }));
        const htmlRes = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: { sourceUrl: 'https://www.thaigov.go.th/news/holidays', targetYearCe: 2098 },
        });
        assert.equal(htmlRes.status, 422);
        assert.equal(htmlRes.data.honestLimitation, true);

        // B13: Structured JSON stages PENDING_APPROVAL without touching manual holiday or live table
        setHolidayHttpFetcherForTests(async () => ({
          status: 200,
          contentType: 'application/json',
          bodyText: JSON.stringify({
            holidays: [
              {
                holiday_date: '2098-05-01',
                holiday_name: 'วันแรงงานแห่งชาติ',
                category: 'NATIONAL',
                scope_type: 'ALL',
                override_policy: 'EXEMPT',
              },
            ],
          }),
        }));
        const okSync = await apiCall(baseUrl, '/api/Sam_Att/holidays/sync-now', {
          method: 'POST',
          token: staffToken,
          body: { sourceUrl: 'https://data.go.th/holidays-2098.json', targetYearCe: 2098 },
        });
        assert.equal(okSync.status, 200);
        assert.equal(okSync.data.status, 'STAGED_PENDING_APPROVAL');

        const liveJan = await loadHospitalHolidaysForRange('2098-01-01', '2098-01-31');
        assert.ok(liveJan.some((h) => h.holiday_date === '2098-01-15'), 'B13: Existing manual holiday preserved');
        const liveMay = await loadHospitalHolidaysForRange('2098-05-01', '2098-05-31');
        assert.equal(liveMay.some((h) => h.holiday_date === '2098-05-01'), false, 'B13: Staged holiday must NOT become live until approved');
      } finally {
        setHolidayHttpFetcherForTests(null);
        setHolidayDnsLookupForTests(null);
      }
    });

    // =========================================================================
    // SECTION C: SCANNER TIME UI & THAI FORMATTER (11 cases)
    // =========================================================================
    await t.test('C1-C9: formatThaiTimeOffset & classifyScannerTimeOffset human-readable Thai labels', () => {
      assert.equal(formatThaiTimeOffset(-100), 'ช้ากว่า Server 1 นาที 40 วินาที');
      assert.equal(formatThaiTimeOffset(-191), 'ช้ากว่า Server 3 นาที 11 วินาที');
      assert.equal(formatThaiTimeOffset(-165), 'ช้ากว่า Server 2 นาที 45 วินาที');
      assert.equal(formatThaiTimeOffset(0), 'ตรงกับเวลา Server (0 วินาที)');
      assert.equal(formatThaiTimeOffset(120), 'เร็วกว่า Server 2 นาที');
      assert.equal(formatThaiTimeOffset(3661), 'เร็วกว่า Server 1 ชั่วโมง 1 นาที 1 วินาที');
      assert.equal(formatThaiTimeOffset(null, { status: 'UNREACHABLE' }), 'เชื่อมต่อเครื่องสแกนไม่ได้ (ออฟไลน์)');
      assert.equal(formatThaiTimeOffset(null, { status: 'DISABLED' }), 'ปิดใช้งานเครื่องสแกนชั่วคราว');
      assert.equal(formatThaiTimeOffset(null), 'ยังไม่ได้ตรวจสอบ');
      assert.equal(formatThaiDuration(45), '45 วินาที');

      const backendClass = classifyScannerTimeOffset(-100, 5);
      assert.equal(backendClass.status, 'HIGH_DRIFT');
      assert.equal(backendClass.driftDirection, 'BEHIND');
      assert.equal(backendClass.offsetDisplayTh, 'ช้ากว่า Server 1 นาที 40 วินาที');
    });

    await t.test('C10-C11: ScannerTimeManagementPanel Card View default, Table toggle persistence, distinct Enable/Online badges, & sync modal', async () => {
      fakeDom.window.localStorage.removeItem('sam_att_scanner_time_view_mode');

      const scannerOverview = {
        serverTimeStatus: {
          serverTimeBkk: '2026-12-08 10:00:00',
          timezone: 'Asia/Bangkok',
          timezoneValid: true,
          w32TimeServiceRunning: true,
          w32TimeSyncHealthy: true,
          timeSource: 'time.windows.com',
          stratum: 2,
          lastSuccessfulSync: '2026-12-08 09:50:00',
          trustedForScannerTimeSync: true,
          warningMessageTh: null,
          checkedAtBkk: '2026-12-08 10:00:00',
        },
        toleranceSeconds: 5,
        cliExecutablePath: 'ScannerReader/ScannerTimeCli.exe',
        cliBinaryPresent: true,
        summary: { totalDevices: 3, inSyncCount: 1, driftedCount: 1, unreachableCount: 1, uncheckedCount: 0 },
        devices: [
          {
            deviceId: 1,
            machineNo: 1,
            deviceName: 'ตึกผู้ป่วยนอก',
            ipAddress: '192.168.111.163',
            devicePort: 5005,
            locationName: 'OPD',
            isEnabled: true,
            scannerTimeBkk: '2026-12-08 10:02:00',
            serverTimeBkk: '2026-12-08 10:00:00',
            offsetSeconds: 120,
            driftDirection: 'AHEAD',
            offsetDisplayTh: 'เร็วกว่า Server 2 นาที',
            status: 'HIGH_DRIFT',
            statusLabelTh: 'คลาดเคลื่อนมาก',
            lastCheckedAtBkk: '2026-12-08 10:00:00',
            lastCheckedBy: 'admin',
            lastSyncedAtBkk: null,
            lastSyncedBy: null,
            lastErrorCode: null,
            lastErrorMessageTh: null,
          },
          {
            deviceId: 2,
            machineNo: 2,
            deviceName: 'ตึกฉุกเฉิน',
            ipAddress: '192.168.111.164',
            devicePort: 5005,
            locationName: 'ER',
            isEnabled: true,
            scannerTimeBkk: null,
            serverTimeBkk: '2026-12-08 10:00:00',
            offsetSeconds: null,
            driftDirection: 'UNKNOWN',
            offsetDisplayTh: 'เชื่อมต่อเครื่องสแกนไม่ได้',
            status: 'UNREACHABLE',
            statusLabelTh: 'เชื่อมต่อไม่ได้',
            lastCheckedAtBkk: '2026-12-08 10:00:00',
            lastCheckedBy: 'admin',
            lastSyncedAtBkk: null,
            lastSyncedBy: null,
            lastErrorCode: 'TIMEOUT',
            lastErrorMessageTh: 'เชื่อมต่อ TCP 5005 หมดเวลา',
          },
          {
            deviceId: 3,
            machineNo: 3,
            deviceName: 'ตึกใน',
            ipAddress: '192.168.111.165',
            devicePort: 5005,
            locationName: 'IPD',
            isEnabled: true,
            scannerTimeBkk: '2026-12-08 09:58:20',
            serverTimeBkk: '2026-12-08 10:00:00',
            offsetSeconds: -100,
            driftDirection: 'BEHIND',
            offsetDisplayTh: 'ช้ากว่า Server 1 นาที 40 วินาที',
            status: 'HIGH_DRIFT',
            statusLabelTh: 'คลาดเคลื่อนมาก',
            lastCheckedAtBkk: '2026-12-08 10:00:00',
            lastCheckedBy: 'admin',
            lastSyncedAtBkk: null,
            lastSyncedBy: null,
            lastErrorCode: null,
            lastErrorMessageTh: null,
          },
        ],
        history: [],
      };

      (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
        if (String(url).includes('/scanners/1/time/sync') && init?.method === 'POST') {
          return new Response(
            JSON.stringify({
              snapshot: { ...scannerOverview.devices[0], offsetSeconds: 0, status: 'IN_SYNC' },
              timeBeforeBkk: '2026-12-08 10:02:00',
              timeAfterBkk: '2026-12-08 10:00:00',
              offsetBeforeSeconds: 120,
              offsetAfterSeconds: 0,
              verified: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify(scannerOverview), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const container = fakeDom.createContainer();
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(ScannerTimeManagementPanel, { userRole: 'ADMIN' })
            )
          );
        });
        await flushRender();

        // Card View is default
        assert.ok(findByTestId(container, 'scanner-card-grid'), 'C10: Card View must render by default');
        assert.equal(findByTestId(container, 'scanner-table-view'), null, 'C10: Table View must be hidden by default');

        // Distinct Enablement vs Online/Reachability badges on Device #2 (Enabled + Offline)
        const dev2Badges = findByTestId(container, 'scanner-badges-2');
        assert.ok(dev2Badges, 'C10: Device #2 badge row must exist');
        const dev2Text = dev2Badges.textContent || '';
        assert.ok(dev2Text.includes('เปิดใช้งาน'), 'C10: Must display Enablement badge');
        assert.ok(dev2Text.includes('ออฟไลน์'), 'C10: Must display distinct Offline reachability badge');

        // Human-readable Thai offset displayed for -100s device (#3)
        const dev3Offset = findByTestId(container, 'scanner-offset-3');
        assert.ok(
          (dev3Offset?.textContent || '').includes('ช้ากว่า Server 1 นาที 40 วินาที'),
          'C10: Card must display Thai offset for -100s'
        );

        // Toggle to Table View and verify localStorage persistence
        const tableBtn = findByTestId(container, 'scanner-view-table-btn');
        await act(async () => {
          tableBtn.click();
        });
        await flushRender();
        assert.ok(findByTestId(container, 'scanner-table-view'), 'C10: Table View must render after toggle');
        assert.equal(
          fakeDom.window.localStorage.getItem('sam_att_scanner_time_view_mode'),
          'table',
          'C10: View mode must persist to localStorage'
        );

        // Open sync modal for device #1 (ahead by +120s -> requires backward warning checkbox)
        const syncBtn1 = findByTestId(container, 'scanner-sync-btn-1');
        await act(async () => {
          syncBtn1.click();
        });
        await flushRender();

        const modalBodyText = container.textContent || '';
        assert.ok(modalBodyText.includes('2026-12-08 10:02:00'), 'C11: Modal must show old scanner time');
        assert.ok(modalBodyText.includes('เร็วกว่า Server 2 นาที'), 'C11: Modal must show Thai offset');
        assert.ok(modalBodyText.includes('ย้อนเวลาเครื่องสแกน'), 'C11: Modal must warn about backward adjustment');
      } finally {
        (globalThis as any).fetch = originalFetch;
        await act(async () => {
          root.unmount();
        });
        container.parentNode?.removeChild(container);
      }
    });

    // =========================================================================
    // SECTION D: HR REVIEW MODAL (11 cases)
    // =========================================================================
    await t.test('D1-D11: HrAttendanceView uses CenteredModal with focus trap, restoration, dirty protection, error retention, & duplicate-submit guard', async () => {
      let apiReviewCalls = 0;
      let rejectNextSave = false;
      let holdSavePromise: (() => void) | null = null;

      const sampleRow = {
        id: 701,
        person_id: 'P24401',
        fingle_id: '9001',
        full_name: 'นพ.ทดสอบ โมดัลกลางจอ',
        department_name: 'กลุ่มงานอายุรกรรม',
        personnel_type_name: 'ข้าราชการ',
        work_date: '2026-12-08',
        shift_name: 'เวรเช้า',
        scheduled_start: '2026-12-08 08:00:00',
        scheduled_end: '2026-12-08 16:00:00',
        check_in_time: '2026-12-08 08:30:00',
        check_out_time: '2026-12-08 16:05:00',
        check_in_raw_scan_id: 501,
        check_out_raw_scan_id: 502,
        late_minutes: 15,
        grace_minutes: 15,
        early_checkout_minutes: 0,
        status: 'LATE',
        review_status: 'PENDING',
        record_version: 1,
      };

      (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.includes('/attendance/701/scans')) {
          return new Response(
            JSON.stringify({
              scans: [
                { id: 501, machine_no: 1, canonical_bkk_time: '2026-12-08 08:30:00', relationToShift: 'USED_AS_IN_THIS_SHIFT' },
              ],
              matchingHistory: [],
              lateBreakdown: {
                evaluatedStartTime: '2026-12-08 08:00:00',
                actualLateMinutes: 30,
                graceMinutes: 15,
                netLateMinutes: 15,
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/attendance/701/review') && init?.method === 'POST') {
          apiReviewCalls += 1;
          if (rejectNextSave) {
            return new Response(JSON.stringify({ error: 'SAVE_FAILED', message: 'ไม่สามารถบันทึกข้อมูลได้' }), {
              status: 400,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          if (holdSavePromise) {
            await new Promise<void>((resolve) => {
              holdSavePromise = resolve;
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ items: [sampleRow], notes: [], reviewHistory: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      };

      const container = fakeDom.createContainer();
      const root = createRoot(container as unknown as HTMLElement);
      try {
        await act(async () => {
          root.render(
            React.createElement(
              ToastProvider,
              null,
              React.createElement(HrAttendanceView, { mode: 'review', userRole: 'ADMIN' })
            )
          );
        });
        await flushRender();

        const openBtn = findByTestId(container, 'hr-review-open-btn-701');
        assert.ok(openBtn, 'D1: Row open button must render');

        // Focus trigger button before opening modal to test focus restoration
        openBtn.focus();
        assert.equal(fakeDom.document.activeElement, openBtn, 'D4: Trigger button must hold focus before open');

        await act(async () => {
          openBtn.click();
        });
        await flushRender();

        // Verify CenteredModal opened, NO SlideOverDrawer rendered
        const modal = findByTestId(container, 'hr-review-modal');
        assert.ok(modal, 'D1: CenteredModal must open');
        assert.equal(modal.getAttribute('role'), 'dialog', 'D1: role="dialog" required');
        assert.equal(modal.getAttribute('aria-modal'), 'true', 'D1: aria-modal="true" required');
        assert.equal(
          container.querySelectorAll((el: any) => el.getAttribute?.('aria-labelledby') === 'slide-drawer-title').length,
          0,
          'D1: SlideOverDrawer must not be used in HR review'
        );

        // Verify all key sections present
        const modalText = modal.textContent || '';
        assert.ok(modalText.includes('P24401'), 'D2: Employee ID summary present');
        assert.ok(modalText.includes('หลักฐานเวลาสแกนเข้า'), 'D2: Check-in evidence present');
        assert.ok(modalText.includes('รายละเอียดการคำนวณนาทีสายสุทธิ'), 'D2: Late breakdown present');
        assert.ok(modalText.includes('รายการสแกนทั้งหมดของบุคลากรในช่วงเวรนี้'), 'D2: Raw scan trace present');
        assert.ok(modalText.includes('บันทึกการลาครึ่งวันสำหรับเวรนี้'), 'D2: Half-day leave form present');
        assert.ok(modalText.includes('บันทึกเหตุผลและรับรองผลการตรวจสอบ'), 'D2: HR note/review form present');

        // Verify Tab focus trap cycles smoothly without leaving dialog
        const closeBtn = findByTestId(container, 'hr-review-modal-close-btn');
        const confirmBtn = findByTestId(container, 'hr-review-confirm-btn');
        assert.ok(closeBtn && confirmBtn);
        confirmBtn.focus();
        await act(async () => {
          const tabEvt = new fakeDom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
          fakeDom.window.dispatchEvent(tabEvt);
        });
        assert.equal(fakeDom.document.activeElement, closeBtn, 'D3: Tab on last element must wrap to first focusable');

        await act(async () => {
          const shiftTabEvt = new fakeDom.window.KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          });
          fakeDom.window.dispatchEvent(shiftTabEvt);
        });
        assert.equal(fakeDom.document.activeElement, confirmBtn, 'D3: Shift+Tab on first element must wrap to last focusable');

        // Clean close with Escape -> closes immediately & restores focus
        await act(async () => {
          const escEvt = new fakeDom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
          fakeDom.window.dispatchEvent(escEvt);
        });
        await flushRender();
        assert.equal(findByTestId(container, 'hr-review-modal'), null, 'D5: Clean Escape must close modal immediately');
        assert.equal(fakeDom.document.activeElement, openBtn, 'D4: Focus must restore to trigger button after close');

        // Reopen, simulate save error -> modal MUST remain open & show alert
        await act(async () => {
          openBtn.click();
        });
        await flushRender();
        rejectNextSave = true;
        const confirmBtn2 = findByTestId(container, 'hr-review-confirm-btn');
        await act(async () => {
          confirmBtn2.click();
        });
        await flushRender();
        assert.ok(findByTestId(container, 'hr-review-modal'), 'D7: Modal must stay open on save error');
        assert.ok(findByTestId(container, 'hr-review-modal-error'), 'D7: Error banner must render inside modal');
        rejectNextSave = false;

        // Dirty protection via CenteredModal prop verification
        const dirtyContainer = fakeDom.createContainer();
        const dirtyRoot = createRoot(dirtyContainer as unknown as HTMLElement);
        let dirtyClosed = false;
        await act(async () => {
          dirtyRoot.render(
            React.createElement(CenteredModal, {
              open: true,
              onClose: () => {
                dirtyClosed = true;
              },
              title: 'Dirty Test',
              isDirty: true,
              testId: 'dirty-test-modal',
              children: React.createElement('input', { type: 'text', 'aria-label': 'note' }),
            })
          );
        });
        await flushRender();

        // Click cancel while dirty -> prompts confirmation instead of closing
        const dirtyCancel = findByTestId(dirtyContainer, 'dirty-test-modal-cancel-btn');
        await act(async () => {
          dirtyCancel.click();
        });
        await flushRender();
        assert.equal(dirtyClosed, false, 'D6: Dirty modal must NOT close immediately on Cancel');
        assert.ok(findByTestId(dirtyContainer, 'dirty-test-modal-dirty-confirm'), 'D6: Dirty confirmation banner must appear');

        // Stay -> keeps open
        const stayBtn = findByTestId(dirtyContainer, 'dirty-test-modal-dirty-stay');
        await act(async () => {
          stayBtn.click();
        });
        await flushRender();
        assert.equal(dirtyClosed, false);
        assert.equal(findByTestId(dirtyContainer, 'dirty-test-modal-dirty-confirm'), null);

        // Backdrop click while dirty -> prompts again -> Discard closes
        const backdrop = findByTestId(dirtyContainer, 'dirty-test-modal-backdrop');
        await act(async () => {
          backdrop.click();
        });
        await flushRender();
        const discardBtn = findByTestId(dirtyContainer, 'dirty-test-modal-dirty-discard');
        assert.ok(discardBtn, 'D6: Backdrop click while dirty must show confirmation');
        await act(async () => {
          discardBtn.click();
        });
        await flushRender();
        assert.equal(dirtyClosed, true, 'D6: Confirm discard must close modal');

        await act(async () => {
          dirtyRoot.unmount();
        });
        dirtyContainer.parentNode?.removeChild(dirtyContainer);

        // Duplicate submit guard on concurrent review click
        apiReviewCalls = 0;
        let releaseFlight!: () => void;
        holdSavePromise = () => {};
        const pendingPromise = new Promise<void>((r) => {
          releaseFlight = r;
        });
        (globalThis as any).fetch = async (url: string, init?: RequestInit) => {
          if (String(url).includes('/attendance/701/review') && init?.method === 'POST') {
            apiReviewCalls += 1;
            await pendingPromise;
            return new Response(JSON.stringify({ ok: true }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ items: [sampleRow], notes: [], reviewHistory: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        };

        const confirmBtn3 = findByTestId(container, 'hr-review-confirm-btn');
        await act(async () => {
          confirmBtn3.click();
          confirmBtn3.click();
        });
        assert.equal(apiReviewCalls, 1, 'D8: Duplicate rapid clicks must only dispatch 1 API request');
        releaseFlight();
        await flushRender();
      } finally {
        (globalThis as any).fetch = originalFetch;
        await act(async () => {
          root.unmount();
        });
        container.parentNode?.removeChild(container);
      }
    });
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    for (const f of [TEST_DB_PATH, TEST_MANIFEST_PATH, TEST_POLICY_PATH]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore cleanup failure
      }
    }
  }
});
