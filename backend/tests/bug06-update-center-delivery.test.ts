/**
 * ============================================================================
 * HOTFIX #24.4 FINAL (CONSOLIDATED COMPLETION GATE)
 * BUG-06: GitHub Update Center Mode Decoupling, Reasons & Artifact Delivery
 * File: backend/tests/bug06-update-center-delivery.test.ts
 * ============================================================================
 */
import { installFakeDomEnvironment } from './helpers/fakeDom.ts';
const fakeDom = installFakeDomEnvironment();

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const TEST_SANDBOX_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_bug06_'));
const TEST_DB_PATH = path.join(TEST_SANDBOX_DIR, 'sandbox.sqlite');
const TEST_POLICY_PATH = path.join(TEST_SANDBOX_DIR, 'approved-releases.json');
const TEST_MANIFEST_PATH = path.join(TEST_SANDBOX_DIR, 'release-manifest.json');
const TEST_ENV_PATH = path.join(TEST_SANDBOX_DIR, '.env');

const PREV_ENV_SNAPSHOT: Record<string, string | undefined> = {
  NODE_ENV: process.env.NODE_ENV,
  DB_ENGINE: process.env.DB_ENGINE,
  DEMO_MODE_ENABLED: process.env.DEMO_MODE_ENABLED,
  SAM_ATT_TEST_ISOLATION: process.env.SAM_ATT_TEST_ISOLATION,
  SAM_ATT_DATA_MODE: process.env.SAM_ATT_DATA_MODE,
  SAM_ATT_DB_ENGINE: process.env.SAM_ATT_DB_ENGINE,
  SAM_ATT_SQLITE_PATH: process.env.SAM_ATT_SQLITE_PATH,
  SAM_ATT_ENV_PATH: process.env.SAM_ATT_ENV_PATH,
  SAM_ATT_APPROVED_RELEASES_FILE: process.env.SAM_ATT_APPROVED_RELEASES_FILE,
  SAM_ATT_RELEASE_MANIFEST_PATH: process.env.SAM_ATT_RELEASE_MANIFEST_PATH,
  SAM_ATT_DEPLOY_SNAPSHOT_DIR: process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR,
  SAM_ATT_WEB_UPDATE_ENABLED: process.env.SAM_ATT_WEB_UPDATE_ENABLED,
  JWT_SECRET: process.env.JWT_SECRET,
  SCANNER_INGEST_SHARED_TOKEN: process.env.SCANNER_INGEST_SHARED_TOKEN,
};

fs.writeFileSync(
  TEST_ENV_PATH,
  [
    'NODE_ENV=test',
    'SAM_ATT_TEST_ISOLATION=true',
    'SAM_ATT_DB_ENGINE=sqlite_sandbox',
    'SAM_ATT_DATA_MODE=DEMO',
    'SAM_ATT_WEB_UPDATE_ENABLED=false',
    '',
  ].join('\n'),
  'utf8'
);

process.env.NODE_ENV = 'test';
process.env.DB_ENGINE = 'sqlite';
process.env.DEMO_MODE_ENABLED = 'true';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'DEMO';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_ENV_PATH = TEST_ENV_PATH;
process.env.SAM_ATT_APPROVED_RELEASES_FILE = TEST_POLICY_PATH;
process.env.SAM_ATT_RELEASE_MANIFEST_PATH = TEST_MANIFEST_PATH;
process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = TEST_SANDBOX_DIR;
process.env.JWT_SECRET = 'bug06_update_center_delivery_jwt_secret_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'bug06_scanner_ingest_token_min_24_chars';

import {
  isPathWithinTempDir,
  resolveDotEnvFilePath,
} from '../src/config/env.ts';
import {
  getInstalledReleaseMetadata,
} from '../src/config/release.ts';
import {
  resetSqliteInstanceForTests,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';
import {
  buildDeploymentModeStatus,
  diagnoseDeploymentFailure,
  evaluateDeploymentReadiness,
  validateGitHubArtifactUrl,
  verifyGitHubReleaseAssetMetadata,
  setGitHubFetcherForTests,
  clearGitHubUpdateCacheForTests,
  type GitHubVersionCheckResult,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import {
  setDeployBatRunnerForTests,
} from '../src/modules/settings/routes.ts';
import {
  shouldRequireOnlineUpdateWorker,
} from '../src/modules/deployment/releasePolicy.ts';
import { ToastProvider } from '../../frontend/src/components/common/ToastContext.tsx';
import { DeploymentUpdateCenter } from '../../frontend/src/components/deployment/DeploymentUpdateCenter.tsx';
import { GitHubUpdateCenter } from '../../frontend/src/components/deployment/GitHubUpdateCenter.tsx';

function makeCommit(seed: string): string {
  return seed.padStart(40, 'c').toLowerCase();
}

function makeSha256(seed: string): string {
  return crypto.createHash('sha256').update(seed).digest('hex');
}

function makeGithubCheck(commitSha: string, status: GitHubVersionCheckResult['status'] = 'UPDATE_AVAILABLE'): GitHubVersionCheckResult {
  return {
    repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
    repositoryUrl: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone',
    branch: 'main',
    checkedAt: '2026-12-09T01:00:00Z',
    status,
    statusLabelThai: status === 'UPDATE_AVAILABLE' ? 'มีอัปเดตใหม่' : 'ล่าสุดแล้ว',
    hasUpdates: status === 'UPDATE_AVAILABLE',
    githubReachable: true,
    githubError: null,
    githubErrorCode: null,
    remediationThai: null,
    installedVersion: '2.1.37',
    installedReleaseTag: 'v2.1.37',
    currentCommit: makeCommit('2137'),
    currentCommitShort: makeCommit('2137').slice(0, 8),
    latestVersion: 'v2.1.38',
    latestRelease: {
      tagName: 'v2.1.38',
      name: 'Sam_Att v2.1.38',
      publishedAt: '2026-12-09T01:00:00Z',
      targetCommitish: 'main',
      prerelease: false,
      url: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/tag/v2.1.38',
    },
    targetCommit: commitSha,
    targetCommitShort: commitSha.slice(0, 8),
    latestCommitDate: '2026-12-09T01:00:00Z',
    latestCommitMessage: 'chore: release v2.1.38',
    latestCommitAuthor: 'ci-bot',
    commitsBehind: status === 'UPDATE_AVAILABLE' ? 1 : 0,
    commitsAhead: 0,
    compareStatus: status === 'UPDATE_AVAILABLE' ? 'behind' : 'identical',
    localGitAvailable: false,
    workingTreeClean: true,
    dirtyFiles: [],
    compareMigrationFiles: [],
    changelog: {
      sourceType: 'GITHUB_RELEASES',
      sourceLabelThai: 'Release Notes',
      hasOfficialReleaseNotes: true,
      isAutomatedThaiSummary: false,
      noticeThai: 'OK',
      versionRangeLabel: 'v2.1.37 -> v2.1.38',
      isMultiVersionJump: false,
      includedReleases: [],
      totalEntries: 0,
      categories: {
        features: [],
        fixes: [],
        improvements: [],
        security: [],
        database: [],
        breaking: [],
      },
    },
    tokenConfigured: false,
    tokenMaskedHint: null,
    fromCache: false,
    cacheExpiresAt: null,
    cacheTtlMinutes: 5,
    isStale: false,
    staleWarningThai: null,
    lastSuccessfulCheckedAt: '2026-12-09T01:00:00Z',
    cooldownActive: false,
    cooldownUntil: null,
    cooldownUntilThai: null,
    rateLimit: null,
  };
}

async function apiCall(
  baseUrl: string,
  endpoint: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: any }> {
  const headers: Record<string, string> = {};
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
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
  return { status: res.status, data };
}

test('BUG-06: 3-Mode Decoupling, Exact Disabled Reasons, GitHub Asset Delivery & PS1 Contracts', async (t) => {
  const installedCommit = makeCommit('2137');
  const nextCommit = makeCommit('2138');
  process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = TEST_SANDBOX_DIR;
  process.env.SAM_ATT_ENV_PATH = TEST_ENV_PATH;

  fs.writeFileSync(
    TEST_MANIFEST_PATH,
    JSON.stringify({
      serviceName: 'Sam_Att V2 Standalone',
      version: '2.1.37',
      releaseId: `v2.1.37-${installedCommit.slice(0, 8)}`,
      commitSha: installedCommit,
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
      updatedAt: '2026-12-09T00:00:00Z',
      approvedReleases: [
        {
          id: 'rel-v2.1.38',
          version: '2.1.38',
          releaseTag: 'v2.1.38',
          commitSha: nextCommit,
          artifactSha256: makeSha256('release-zip-v2.1.38'),
          artifactUrl:
            'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/download/v2.1.38/sam-att-v2.1.38.zip',
          minSchemaVersion: '007',
          publishedAt: '2026-12-09T00:00:00Z',
          provenance: 'github-actions-ci',
          notesThai: 'Release v2.1.38',
          rollbackAllowed: true,
          releaseCapability: 'SCANNER_TIME_CAPABLE',
          approvedAt: '2026-12-09T00:05:00Z',
          approvedBy: 'admin',
        },
      ],
    }),
    'utf8'
  );

  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();

  const app = createExpressApp();
  const { server, baseUrl } = await startIsolatedTestServer(app);
  const originalFetch = globalThis.fetch;

  try {
    const adminLogin = await apiCall(baseUrl, '/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: 'Admin@SamAtt2026' },
    });
    assert.equal(adminLogin.status, 200);
    const adminToken: string = adminLogin.data.token;

    await t.test('1. autoUpdate=false ONLY governs Mode C and NEVER disables Mode B when web update gate is enabled and gates pass', () => {
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
      const gh = makeGithubCheck(nextCommit, 'UPDATE_AVAILABLE');
      const readiness = evaluateDeploymentReadiness({
        actorRole: 'ADMIN',
        githubCheck: gh,
        dbInspection: {
          appliedMigrations: ['001.sql'],
          pendingMigrations: [],
          checksumMismatches: [],
          migrationsTablePresent: true,
        } as any,
        combinedPendingMigrations: [],
        hasCustomDeployRunner: true,
        approvedUpdateAvailable: true,
        selectionStatus: 'UPDATE_AVAILABLE',
      });

      assert.equal(readiness.canDeploy, true);
      assert.equal(readiness.canExecuteUpdate, true);
      assert.equal(readiness.modeStatus?.modeA_VersionCheck.enabled, true);
      assert.equal(readiness.modeStatus?.modeB_ManualWebUpdate.enabled, true);
      assert.equal(readiness.modeStatus?.modeB_ManualWebUpdate.autoUpdateIndependent, true);
      assert.equal(readiness.modeStatus?.modeC_AutoUpdate.enabled, false);
      assert.equal(readiness.modeStatus?.modeC_AutoUpdate.policyValue, false);
    });

    await t.test('2. Mode B surfaces exact blocking reasons when SAM_ATT_WEB_UPDATE_ENABLED=false, pending migrations, or ORDERING_UNPROVABLE', () => {
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
      const gh = makeGithubCheck(nextCommit, 'UPDATE_AVAILABLE');
      const disabledReadiness = evaluateDeploymentReadiness({
        actorRole: 'ADMIN',
        githubCheck: gh,
        dbInspection: {
          appliedMigrations: ['001.sql'],
          pendingMigrations: ['008_future.sql'],
          checksumMismatches: [],
          migrationsTablePresent: true,
        } as any,
        combinedPendingMigrations: ['008_future.sql'],
        hasCustomDeployRunner: true,
        approvedUpdateAvailable: true,
        selectionStatus: 'ORDERING_UNPROVABLE',
      });

      assert.equal(disabledReadiness.canExecuteUpdate, false);
      assert.equal(disabledReadiness.modeStatus?.modeA_VersionCheck.enabled, true);
      assert.equal(disabledReadiness.modeStatus?.modeB_ManualWebUpdate.enabled, false);
      assert.ok(disabledReadiness.modeStatus?.modeB_ManualWebUpdate.blockingReasonCodes.includes('WEB_UPDATE_DISABLED'));
      assert.ok(disabledReadiness.modeStatus?.modeB_ManualWebUpdate.blockingReasonCodes.includes('DATABASE_MIGRATIONS'));
      assert.ok(disabledReadiness.modeStatus?.modeB_ManualWebUpdate.blockingReasonCodes.includes('ORDERING_UNPROVABLE'));
      assert.equal(disabledReadiness.modeStatus?.modeB_ManualWebUpdate.manualFallbackCommand, '.\\Update.ps1');

      // Direct buildDeploymentModeStatus check for NO_APPROVED_FORWARD_CANDIDATE
      const noCandidateMode = buildDeploymentModeStatus({
        checks: [],
        webUpdateEnabled: true,
        approvedUpdateAvailable: false,
        selectionStatus: 'UP_TO_DATE',
        pendingMigrationsCount: 0,
        checksumMismatchesCount: 0,
        isAlreadyUpToDate: false,
      });
      assert.equal(noCandidateMode.modeB_ManualWebUpdate.enabled, false);
      assert.ok(noCandidateMode.modeB_ManualWebUpdate.blockingReasonCodes.includes('NO_APPROVED_FORWARD_CANDIDATE'));
    });

    await t.test('3. validateGitHubArtifactUrl rejects non-HTTPS, credentials, untrusted hosts, and repo mismatches', () => {
      const repo = 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';
      const httpBad = validateGitHubArtifactUrl('http://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/download/v2.1.38/a.zip', repo);
      assert.equal(httpBad.valid, false);
      assert.equal(httpBad.errorCode, 'INSECURE_ARTIFACT_URL');

      const credBad = validateGitHubArtifactUrl('https://user:pass@github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/a.zip', repo);
      assert.equal(credBad.valid, false);
      assert.equal(credBad.errorCode, 'SSRF_BLOCKED_GITHUB_URL');

      const evilHost = validateGitHubArtifactUrl('https://evil.example.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/a.zip', repo);
      assert.equal(evilHost.valid, false);
      assert.equal(evilHost.errorCode, 'ARTIFACT_HOST_NOT_ALLOWED');

      const wrongRepo = validateGitHubArtifactUrl('https://github.com/other-org/other-repo/releases/download/v1/a.zip', repo);
      assert.equal(wrongRepo.valid, false);
      assert.equal(wrongRepo.errorCode, 'ARTIFACT_REPO_MISMATCH');

      const okRelease = validateGitHubArtifactUrl(
        'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/download/v2.1.38/sam-att-v2.1.38.zip',
        repo
      );
      assert.equal(okRelease.valid, true);

      const okCdn = validateGitHubArtifactUrl(
        'https://objects.githubusercontent.com/github-production-release-asset-123/sam-att.zip?X-Amz-Signature=abc',
        repo
      );
      assert.equal(okCdn.valid, true);
    });

    await t.test('4. verifyGitHubReleaseAssetMetadata validates archive, .sha256 sidecar, build-provenance.json, and ScannerTimeCli.manifest.json fail-closed', () => {
      const zipSha = makeSha256('release-v2.1.38-zip');
      const exeSha = makeSha256('scanner-time-cli-exe');
      const validProv = JSON.stringify({
        commitSha: nextCommit,
        releaseTag: 'v2.1.38',
        archiveSha256: zipSha,
      });
      const validScannerManifest = JSON.stringify({
        commitSha: nextCommit,
        files: [{ path: 'ScannerReader/ScannerTimeCli.exe', sha256: exeSha }],
      });

      const okRes = verifyGitHubReleaseAssetMetadata({
        expectedSha256: zipSha,
        actualArchiveSha256: zipSha,
        expectedCommitSha: nextCommit,
        expectedReleaseTag: 'v2.1.38',
        expectedArchiveName: 'sam-att-v2.1.38.zip',
        sha256SidecarText: `${zipSha}  sam-att-v2.1.38.zip`,
        provenanceJsonText: validProv,
        scannerManifestJsonText: validScannerManifest,
        expectedScannerCliSha256: exeSha,
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.details.sidecarMatched, true);
      assert.equal(okRes.details.provenanceMatched, true);
      assert.equal(okRes.details.scannerManifestMatched, true);

      const badZip = verifyGitHubReleaseAssetMetadata({
        expectedSha256: zipSha,
        actualArchiveSha256: makeSha256('tampered'),
        expectedCommitSha: nextCommit,
      });
      assert.equal(badZip.ok, false);
      assert.equal(badZip.errorCode, 'ARTIFACT_SHA256_MISMATCH');

      const badSidecar = verifyGitHubReleaseAssetMetadata({
        expectedSha256: zipSha,
        actualArchiveSha256: zipSha,
        expectedCommitSha: nextCommit,
        sha256SidecarText: `${makeSha256('wrong')}  sam-att.zip`,
      });
      assert.equal(badSidecar.ok, false);
      assert.equal(badSidecar.errorCode, 'ARTIFACT_SHA256_MISMATCH');

      const badProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: zipSha,
        actualArchiveSha256: zipSha,
        expectedCommitSha: nextCommit,
        provenanceJsonText: JSON.stringify({ commitSha: makeCommit('dead'), archiveSha256: zipSha }),
      });
      assert.equal(badProv.ok, false);
      assert.equal(badProv.errorCode, 'PROVENANCE_MISMATCH');

      const badScanner = verifyGitHubReleaseAssetMetadata({
        expectedSha256: zipSha,
        actualArchiveSha256: zipSha,
        expectedCommitSha: nextCommit,
        scannerManifestJsonText: JSON.stringify({
          commitSha: nextCommit,
          files: [{ path: 'ScannerReader/ScannerTimeCli.exe', sha256: makeSha256('tampered-exe') }],
        }),
        expectedScannerCliSha256: exeSha,
      });
      assert.equal(badScanner.ok, false);
      assert.equal(badScanner.errorCode, 'SCANNER_MANIFEST_MISMATCH');
    });

    await t.test('5. diagnoseDeploymentFailure resolves all BUG-06 error codes cleanly', () => {
      for (const code of [
        'WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE',
        'WEB_UPDATE_DISABLED',
        'DOWNGRADE_NOT_ALLOWED',
        'ARTIFACT_NOT_AVAILABLE',
        'ARTIFACT_SHA256_MISMATCH',
        'PROVENANCE_MISMATCH',
        'SCANNER_MANIFEST_MISMATCH',
      ]) {
        const diag = diagnoseDeploymentFailure(1, `ERROR [Step]: ${code}: detail failed`, '');
        assert.equal(diag.errorCode, code);
        assert.ok(diag.detectedCause.length > 10);
        assert.ok(diag.remediation.length > 10);
      }
    });

    await t.test('6. /deployment/status and /deployment/readiness expose modeStatus, manualUpdateDisabledReasons, and keep autoUpdate=false', async () => {
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
      clearGitHubUpdateCacheForTests();
      setGitHubFetcherForTests(async (url: string) => {
        if (url.includes('/branches/')) {
          return {
            status: 200,
            ok: true,
            json: {
              commit: {
                sha: nextCommit,
                commit: { message: 'release v2.1.38', committer: { name: 'ci', date: '2026-12-09T01:00:00Z' } },
              },
            },
            headers: {},
          };
        }
        if (url.includes('/releases/latest')) {
          return {
            status: 200,
            ok: true,
            json: {
              tag_name: 'v2.1.38',
              name: 'Sam_Att v2.1.38',
              published_at: '2026-12-09T01:00:00Z',
              html_url: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/tag/v2.1.38',
              body: 'Release v2.1.38',
            },
            headers: {},
          };
        }
        if (url.includes('/releases')) {
          return { status: 200, ok: true, json: [], headers: {} };
        }
        if (url.includes('/compare/')) {
          return {
            status: 200,
            ok: true,
            json: { status: 'ahead', ahead_by: 1, behind_by: 0, commits: [], files: [] },
            headers: {},
          };
        }
        return { status: 404, ok: false, json: { message: 'Not Found' }, headers: {} };
      });
      setDeployBatRunnerForTests(async () => ({
        exitCode: 0,
        stdout: 'ok',
        stderr: '',
        scriptPath: 'Deploy_Sam_Att.ps1',
        durationMs: 10,
      }));

      try {
        const statusRes = await apiCall(baseUrl, '/api/Sam_Att/deployment/status', { token: adminToken });
        assert.equal(statusRes.status, 200);
        assert.ok(statusRes.data.modeStatus);
        assert.equal(statusRes.data.modeStatus.modeA_VersionCheck.enabled, true);
        assert.equal(statusRes.data.modeStatus.modeC_AutoUpdate.enabled, false);
        assert.equal(statusRes.data.modeStatus.modeB_ManualWebUpdate.enabled, false);
        assert.ok(Array.isArray(statusRes.data.manualUpdateDisabledReasons));
        assert.ok(statusRes.data.manualUpdateDisabledReasons.length >= 1);

        const readinessRes = await apiCall(baseUrl, '/api/Sam_Att/deployment/readiness', { token: adminToken });
        assert.equal(readinessRes.status, 200);
        assert.equal(readinessRes.data.modeStatus.modeB_ManualWebUpdate.enabled, false);
        assert.equal(readinessRes.data.artifactDelivery.httpsGitHubAllowlistOnly, true);
      } finally {
        setGitHubFetcherForTests(null);
        setDeployBatRunnerForTests(null);
      }
    });

    await t.test('7. Frontend DeploymentUpdateCenter & GitHubUpdateCenter enable Manual Update when Mode B passes even with autoUpdate=false, and show reasons when disabled', async () => {
      const readinessPass = {
        canDeploy: true,
        canExecuteUpdate: true,
        blockingFailures: 0,
        blockingReasons: [],
        warnings: 0,
        passedCount: 9,
        totalChecks: 9,
        checks: [],
        modeStatus: {
          modeA_VersionCheck: { enabled: true, status: 'ENABLED', labelThai: 'Mode A', descriptionThai: 'OK' },
          modeB_ManualWebUpdate: {
            enabled: true,
            policyGateEnabled: true,
            autoUpdateIndependent: true,
            approvedUpdateAvailable: true,
            blockingReasons: [],
            blockingReasonCodes: [],
            manualFallbackCommand: '.\\Update.ps1',
            labelThai: 'Mode B',
            disabledSummaryThai: null,
          },
          modeC_AutoUpdate: {
            enabled: false,
            policyValue: false,
            status: 'DISABLED_BY_POLICY',
            labelThai: 'Mode C',
            noticeThai: 'autoUpdate=false applies only to Mode C',
          },
          artifactDelivery: {
            strategy: 'GITHUB_RELEASE_ASSET_WITH_SHA256',
            requiresSha256Sidecar: true,
            requiresProvenanceJson: true,
            requiresScannerManifest: true,
            httpsGitHubAllowlistOnly: true,
            allowedHosts: ['github.com'],
          },
        },
      };

      const targetReleaseObj = {
        id: 'rel-v2.1.38',
        version: '2.1.38',
        releaseTag: 'v2.1.38',
        commitSha: nextCommit,
        artifactSha256: makeSha256('zip'),
        provenance: 'ci',
        releaseCapability: 'SCANNER_TIME_CAPABLE',
        approvedAt: '2026-12-09T01:00:00Z',
      };

      const checkPayload = {
        ...makeGithubCheck(nextCommit, 'UPDATE_AVAILABLE'),
        autoUpdate: false,
        webUpdateEnabled: true,
        readiness: readinessPass,
        modeStatus: readinessPass.modeStatus,
        installedRelease: {
          version: '2.1.37',
          commitSha: installedCommit,
          commitShort: installedCommit.slice(0, 8),
        },
        approvedUpdateAvailable: true,
        approvedUpdateCandidate: targetReleaseObj,
        latestApprovedRelease: targetReleaseObj,
        eligibleForwardCandidates: [targetReleaseObj],
        releaseSelection: {
          selectionStatus: 'UPDATE_AVAILABLE',
          updateAvailable: true,
          approvedUpdateAvailable: true,
          targetRelease: targetReleaseObj,
          installedCommit: installedCommit,
          installedVersion: '2.1.37',
          comparisonMethod: 'GITHUB_COMPARE',
          eligibilityReasonCode: 'APPROVED_FORWARD_RELEASE',
          eligibilityReasonThai: 'Verified forward release v2.1.38',
          latestTagOnGitHub: 'v2.1.38',
          latestCommitOnGitHub: nextCommit,
          latestReleaseApproved: true,
          pendingMigrationsCount: 0,
        },
        dbMigrationStatus: {
          requiresManualMigration: false,
          pendingMigrations: [],
          checksumMismatches: [],
        },
      };

      try {
        globalThis.fetch = (async (input: any) => {
        const url = String(typeof input === 'string' ? input : input?.url || '');
        if (url.includes('/deployment/status')) {
          return new Response(
            JSON.stringify({
              webUpdateEnabled: true,
              configuredWebUpdateEnabled: true,
              modeStatus: readinessPass.modeStatus,
              readiness: readinessPass,
              github: checkPayload,
              approvedUpdateAvailable: true,
              approvedUpdateCandidate: targetReleaseObj,
              latestApprovedRelease: targetReleaseObj,
              eligibleForwardCandidates: [targetReleaseObj],
              installedRelease: checkPayload.installedRelease,
              installed: {
                packageVersion: '2.1.37',
                currentCommit: installedCommit,
                currentCommitShort: installedCommit.slice(0, 8),
                installedReleaseTag: 'v2.1.37',
                manifestPresent: true,
                manifestStatus: 'VALID',
                identityValid: true,
              },
              updateWorker: {
                workerOnline: true,
                taskName: 'SamAttUpdateWorker',
                interruptedProcessingCount: 0,
              },
              approvedPolicy: {
                policyPresent: true,
                policyValid: true,
                autoUpdate: false,
                allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
                allowedBranch: 'main',
                approvedCount: 1,
                approvedReleases: [targetReleaseObj],
              },
              database: { appliedMigrations: ['001.sql'], pendingMigrations: [], checksumMismatches: [] },
              activeJob: null,
              latestJob: null,
              recentJobs: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('/deployment/check-updates') || url.includes('/deployment/readiness')) {
          return new Response(JSON.stringify(checkPayload), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }) as typeof fetch;

      const host1 = fakeDom.document.createElement('div');
      fakeDom.document.body.appendChild(host1);
      const root1 = createRoot(host1 as unknown as Element);
      await act(async () => {
        root1.render(
          React.createElement(
            ToastProvider,
            null,
            React.createElement(DeploymentUpdateCenter, { userRole: 'ADMIN' })
          )
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 40));
      });

      const executeBtn = host1.findButtonsByText('อัปเดตระบบ')[0];
      assert.ok(executeBtn, 'Mode B execute button should render');
      assert.equal(Boolean(executeBtn.disabled), false, 'Manual Web Update MUST NOT be disabled solely by autoUpdate=false');
      assert.ok(String(host1.textContent || '').includes('Mode A'));
      assert.ok(String(host1.textContent || '').includes('Mode B'));
      assert.ok(String(host1.textContent || '').includes('Mode C'));

      await act(async () => {
        root1.unmount();
      });

      // Also verify GitHubUpdateCenter renders 3-mode policy summary and enables execute button
      const host2 = fakeDom.document.createElement('div');
      fakeDom.document.body.appendChild(host2);
      const root2 = createRoot(host2 as unknown as Element);
      await act(async () => {
        root2.render(
          React.createElement(
            ToastProvider,
            null,
            React.createElement(GitHubUpdateCenter, {
              userRole: 'ADMIN',
            })
          )
        );
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 80));
      });
      const host2Text = String(host2.textContent || '');
      assert.ok(host2Text.includes('Mode C (Auto-Update)'));
      assert.ok(host2Text.includes('autoUpdate=false'));
      const ghBtn = host2.findButtonsByText('อัปเดตระบบ')[0];
      assert.ok(ghBtn);
      assert.equal(Boolean(ghBtn.disabled), false);

        await act(async () => {
          root2.unmount();
        });
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    await t.test('8. PowerShell update scripts enforce artifact integrity & forward-only downgrade guards while staying 7-bit ASCII', () => {
      const stagePs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
      const workerPs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/UpdateWorker.ps1'), 'utf8');
      const deployPs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Deploy_Sam_Att.ps1'), 'utf8');
      const updatePs1 = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Update.ps1'), 'utf8');
      const prodDeployPs1 = fs.readFileSync(path.resolve(process.cwd(), 'deployment/Deploy_Sam_Att.ps1'), 'utf8');

      for (const [name, src] of [
        ['scripts/Stage_Build_Sam_Att.ps1', stagePs1],
        ['scripts/UpdateWorker.ps1', workerPs1],
        ['scripts/migration/Deploy_Sam_Att.ps1', deployPs1],
        ['scripts/Update.ps1', updatePs1],
        ['deployment/Deploy_Sam_Att.ps1', prodDeployPs1],
      ] as const) {
        assert.equal(/[^\x00-\x7F]/.test(src), false, `${name} must remain strictly 7-bit ASCII`);
      }

      assert.ok(stagePs1.includes('Test-SamAttAllowedGitHubUrl'));
      assert.ok(stagePs1.includes('ARTIFACT_HOST_NOT_ALLOWED'));
      assert.ok(stagePs1.includes('ARTIFACT_SHA256_MISMATCH'));
      assert.ok(stagePs1.includes('PROVENANCE_MISMATCH'));
      assert.ok(stagePs1.includes('SCANNER_MANIFEST_MISMATCH'));
      assert.ok(stagePs1.includes('ARTIFACT_NOT_AVAILABLE'));

      assert.ok(workerPs1.includes('DOWNGRADE_NOT_ALLOWED'));
      assert.ok(workerPs1.includes('NO_UPDATE_AVAILABLE'));
      assert.ok(deployPs1.includes('DOWNGRADE_NOT_ALLOWED'));
      assert.ok(updatePs1.includes('DOWNGRADE_NOT_ALLOWED'));
      assert.ok(prodDeployPs1.includes('DOWNGRADE_NOT_ALLOWED'));
    });

    await t.test('9. WIN105-01..05: Clean Extracted Test Environment Isolation, Temp Sandbox & UNSAFE_TEST_ENV_PATH Guard', async () => {
      // WIN105-01: Source Checkout test environment isolation — SAM_ATT_ENV_PATH resolves strictly inside os.tmpdir()
      assert.equal(resolveDotEnvFilePath(), path.resolve(TEST_ENV_PATH));
      assert.equal(isPathWithinTempDir(TEST_ENV_PATH, os.tmpdir()), true);

      // WIN105-02: Clean Extracted Release without .git resolves identity cleanly via release-manifest.json
      const extractedNoGitDir = path.join(TEST_SANDBOX_DIR, 'extracted_no_git_release');
      fs.mkdirSync(extractedNoGitDir, { recursive: true });
      fs.writeFileSync(
        path.join(extractedNoGitDir, 'package.json'),
        JSON.stringify({ name: 'sam-att-v2-standalone', version: '2.0.0' }, null, 2) + '\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(extractedNoGitDir, 'release-manifest.json'),
        JSON.stringify(
          {
            serviceName: 'Sam_Att V2 Standalone',
            version: '2.0.0',
            releaseId: `v2.1.38-${installedCommit.slice(0, 8)}`,
            commitSha: installedCommit,
            buildTimestamp: '2026-12-09T01:00:00Z',
            provenance: 'ci105-clean-extracted-parity',
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      assert.equal(fs.existsSync(path.join(extractedNoGitDir, '.git')), false);
      const extractedMeta = getInstalledReleaseMetadata(extractedNoGitDir);
      assert.equal(extractedMeta.source, 'release-manifest');
      assert.equal(extractedMeta.commitSha, installedCommit);

      // WIN105-03: Temporary environment path inside approved sandbox (Unicode/spaces + win32 case parity + symlink escape blocked)
      const unicodeSandboxDir = path.join(TEST_SANDBOX_DIR, 'env ทดสอบ sandbox 105');
      fs.mkdirSync(unicodeSandboxDir, { recursive: true });
      const unicodeEnvFile = path.join(unicodeSandboxDir, '.env');
      fs.writeFileSync(unicodeEnvFile, 'NODE_ENV=test\nSAM_ATT_TEST_ISOLATION=true\n', 'utf8');
      const savedEnvPath = process.env.SAM_ATT_ENV_PATH;
      try {
        process.env.SAM_ATT_ENV_PATH = unicodeEnvFile;
        assert.equal(resolveDotEnvFilePath(), path.resolve(unicodeEnvFile));
        assert.equal(
          isPathWithinTempDir(
            'c:\\users\\runneradmin\\appdata\\local\\temp\\sam_att_stage_test_01\\.env',
            'C:\\Users\\runneradmin\\AppData\\Local\\Temp',
            'win32'
          ),
          true
        );

        // Symlink inside os.tmpdir() pointing outside os.tmpdir() must be rejected fail-closed
        const outsideTarget = path.parse(path.resolve(os.tmpdir())).root;
        const escapeLink = path.join(TEST_SANDBOX_DIR, 'symlink_escape_outside_tmp');
        try {
          fs.symlinkSync(outsideTarget, escapeLink, 'dir');
          const escapedEnvCandidate = path.join(escapeLink, 'sam_att_escape.env');
          assert.equal(isPathWithinTempDir(escapedEnvCandidate, os.tmpdir()), false);
          process.env.SAM_ATT_ENV_PATH = escapedEnvCandidate;
          assert.throws(
            () => resolveDotEnvFilePath(),
            (err: any) => String(err?.message || '').includes('UNSAFE_TEST_ENV_PATH')
          );
        } catch (symErr: any) {
          // On restricted Windows environments without symlink privileges, fall back to direct cross-root check
          if (symErr?.code !== 'EPERM' && symErr?.code !== 'EACCES') {
            throw symErr;
          }
        }

        // WIN105-04: Unsafe environment path outside os.tmpdir() & cross-drive Windows path remain strictly rejected
        const unsafeOutsideEnv = path.join(
          path.parse(path.resolve(os.tmpdir())).root,
          'sam_att_win105_unsafe_outside_tmp',
          'Config',
          '.env'
        );
        process.env.SAM_ATT_ENV_PATH = unsafeOutsideEnv;
        assert.throws(
          () => resolveDotEnvFilePath(),
          (err: any) => String(err?.message || '').includes('UNSAFE_TEST_ENV_PATH')
        );
        assert.equal(
          isPathWithinTempDir(
            'D:\\WebApps\\Sam_Att\\Config\\.env',
            'C:\\Users\\runneradmin\\AppData\\Local\\Temp',
            'win32'
          ),
          false
        );
      } finally {
        if (savedEnvPath === undefined) {
          delete process.env.SAM_ATT_ENV_PATH;
        } else {
          process.env.SAM_ATT_ENV_PATH = savedEnvPath;
        }
      }

      // WIN105-05: /deployment/status and /deployment/readiness return real HTTP 200 with isolated temp .env and autoUpdate=false
      process.env.SAM_ATT_ENV_PATH = TEST_ENV_PATH;
      process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'false';
      clearGitHubUpdateCacheForTests();
      setGitHubFetcherForTests(async (url: string) => {
        if (url.includes('/branches/')) {
          return {
            status: 200,
            ok: true,
            json: {
              commit: {
                sha: nextCommit,
                commit: { message: 'release v2.1.38', committer: { name: 'ci', date: '2026-12-09T01:00:00Z' } },
              },
            },
            headers: {},
          };
        }
        if (url.includes('/releases/latest')) {
          return {
            status: 200,
            ok: true,
            json: {
              tag_name: 'v2.1.38',
              name: 'Sam_Att v2.1.38',
              published_at: '2026-12-09T01:00:00Z',
              html_url: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/tag/v2.1.38',
              body: 'Release v2.1.38',
            },
            headers: {},
          };
        }
        if (url.includes('/releases')) {
          return { status: 200, ok: true, json: [], headers: {} };
        }
        if (url.includes('/compare/')) {
          return {
            status: 200,
            ok: true,
            json: { status: 'ahead', ahead_by: 1, behind_by: 0, commits: [], files: [] },
            headers: {},
          };
        }
        return { status: 404, ok: false, json: { message: 'Not Found' }, headers: {} };
      });
      try {
        const statusRes = await apiCall(baseUrl, '/api/Sam_Att/deployment/status', { token: adminToken });
        assert.equal(statusRes.status, 200);
        assert.equal(statusRes.data.envFileExists, true);
        assert.equal(statusRes.data.approvedPolicy?.autoUpdate, false);
        assert.equal(statusRes.data.modeStatus?.modeC_AutoUpdate?.enabled, false);

        const readinessRes = await apiCall(baseUrl, '/api/Sam_Att/deployment/readiness', { token: adminToken });
        assert.equal(readinessRes.status, 200);
        assert.equal(readinessRes.data.modeStatus?.modeC_AutoUpdate?.enabled, false);
      } finally {
        setGitHubFetcherForTests(null);
      }
    });

    await t.test('10. CI #150 Regression: Windows test runtime isolates missing worker heartbeat while preserving production win32 enforcement and security gate precedence', async () => {
      const missingHbPath = path.join(TEST_SANDBOX_DIR, 'missing_worker_heartbeat.json');
      const existingHbPath = path.join(TEST_SANDBOX_DIR, 'present_worker_heartbeat.json');
      fs.writeFileSync(existingHbPath, JSON.stringify({ workerStatus: 'OFFLINE' }), 'utf8');

      const prevRequireHb = process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
      const prevWebGate = process.env.SAM_ATT_WEB_UPDATE_ENABLED;
      const prevSnapshotDir = process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR;
      delete process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;

      try {
        // Windows automated test runtime without heartbeat file must NOT block Mode B or queue routes
        assert.equal(
          shouldRequireOnlineUpdateWorker({
            webEnabled: true,
            platform: 'win32',
            automatedTestRuntime: true,
            workerHb: { heartbeatPath: missingHbPath, interruptedProcessingCount: 0 },
          }),
          false
        );

        // Windows production runtime (!automatedTestRuntime) MUST strictly require online worker
        assert.equal(
          shouldRequireOnlineUpdateWorker({
            webEnabled: true,
            platform: 'win32',
            automatedTestRuntime: false,
            workerHb: { heartbeatPath: missingHbPath, interruptedProcessingCount: 0 },
          }),
          true
        );

        // Existing heartbeat file or interrupted processing or explicit env flag enforces online worker even in tests
        assert.equal(
          shouldRequireOnlineUpdateWorker({
            webEnabled: true,
            platform: 'win32',
            automatedTestRuntime: true,
            workerHb: { heartbeatPath: existingHbPath, interruptedProcessingCount: 0 },
          }),
          true
        );
        assert.equal(
          shouldRequireOnlineUpdateWorker({
            webEnabled: true,
            platform: 'win32',
            automatedTestRuntime: true,
            workerHb: { heartbeatPath: missingHbPath, interruptedProcessingCount: 1 },
          }),
          true
        );

        // Gate precedence check: even when SAM_ATT_REQUIRE_WORKER_HEARTBEAT=true (offline worker):
        // - valid forward update still fails closed with 409 UPDATE_WORKER_OFFLINE
        // - same-commit / unapproved rollback fail with their specific security codes BEFORE UPDATE_WORKER_OFFLINE
        process.env.SAM_ATT_WEB_UPDATE_ENABLED = 'true';
        process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT = 'true';

        setGitHubFetcherForTests(async (url: string) => {
          if (url.includes('/compare/')) {
            return { status: 200, ok: true, json: { status: 'ahead', ahead_by: 1, behind_by: 0 }, headers: {} };
          }
          return { status: 404, ok: false, json: { message: 'Not Found' }, headers: {} };
        });

        const validForwardOffline = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-update', {
          method: 'POST',
          token: adminToken,
          body: {
            approvedReleaseId: 'rel-v2.1.38',
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.equal(validForwardOffline.status, 409);
        assert.equal(validForwardOffline.data.error, 'UPDATE_WORKER_OFFLINE');

        // Unapproved rollback snapshot returns 403 ROLLBACK_NOT_APPROVED rather than 409 UPDATE_WORKER_OFFLINE
        const rbSnapDir = path.join(TEST_SANDBOX_DIR, 'app_snapshot_ci150_unapproved');
        fs.mkdirSync(path.join(rbSnapDir, 'AppSnapshot', 'dist'), { recursive: true });
        fs.writeFileSync(path.join(rbSnapDir, 'AppSnapshot', 'dist', 'index.html'), '<html>old</html>', 'utf8');
        fs.writeFileSync(
          path.join(rbSnapDir, 'backup-manifest.json'),
          JSON.stringify({ snapshotName: 'app_snapshot_ci150_unapproved', commitHash: makeCommit('9999') }),
          'utf8'
        );
        const unapprovedRbOffline = await apiCall(baseUrl, '/api/Sam_Att/deployment/request-rollback', {
          method: 'POST',
          token: adminToken,
          body: {
            snapshotDir: rbSnapDir,
            confirmPassword: 'Admin@SamAtt2026',
            impactAcknowledged: true,
          },
        });
        assert.equal(unapprovedRbOffline.status, 403);
        assert.equal(unapprovedRbOffline.data.error, 'ROLLBACK_NOT_APPROVED');
      } finally {
        setGitHubFetcherForTests(null);
        if (prevRequireHb === undefined) delete process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT;
        else process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT = prevRequireHb;
        if (prevWebGate === undefined) delete process.env.SAM_ATT_WEB_UPDATE_ENABLED;
        else process.env.SAM_ATT_WEB_UPDATE_ENABLED = prevWebGate;
        if (prevSnapshotDir === undefined) delete process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR;
        else process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR = prevSnapshotDir;
      }
    });
  } finally {
    globalThis.fetch = originalFetch;
    setGitHubFetcherForTests(null);
    setDeployBatRunnerForTests(null);
    clearGitHubUpdateCacheForTests();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    resetSqliteInstanceForTests();
    for (const [key, value] of Object.entries(PREV_ENV_SNAPSHOT)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(TEST_SANDBOX_DIR, { recursive: true, force: true });
  }
});
