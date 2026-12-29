/**
 * ============================================================================
 * SAM_ATT V2 STANDALONE
 * MASTER HOTFIX — PREBUILT DEPLOYMENT COMPATIBILITY V1.0 Regression Suite
 * ไฟล์: backend/tests/prebuilt-deployment-compatibility.test.ts
 * ============================================================================
 * Covers all 14 mandatory compatibility, security, integrity, upgrade, and
 * rollback regression scenarios for Dual Verified Deployment Paths:
 * - Path A: SOURCE_BUILD
 * - Path B: VERIFIED_PREBUILT / VERIFIED_SELF_CONTAINED
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { formatEnvFileValue } from '../src/config/env.ts';
import { parseMigrationSqlFile, REQUIRED_PRODUCTION_TABLES } from '../src/database/adapter.ts';
import { loadApprovedReleasePolicy } from '../src/modules/deployment/releasePolicy.ts';
import {
  activateVerifiedReleaseFromStaging,
  assertDistBundleComplete,
  classifyAndVerifyPackageMode,
  collectDirectoryDigests,
  stageAndVerifyRelease,
  verifyFileIntegrityManifest,
  verifyPrivateRuntimeManifest,
  verifyRollbackCandidateAgainstPolicy,
  verifyStagedReleaseIntegrity,
} from '../src/modules/deployment/isolatedStaging.ts';

const REPO_ROOT = process.cwd();

function toEsmImportUrl(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href;
}

const ISOLATED_DB_ENV_STRIP_KEYS = new Set([
  'NODE_ENV',
  'DB_ENGINE',
  'DATABASE_URL',
  'DEMO_MODE_ENABLED',
  'SAM_ATT_ENV_PATH',
  'SAM_ATT_TEST_ISOLATION',
  'SAM_ATT_DB_ENGINE',
  'SAM_ATT_DB_HOST',
  'SAM_ATT_DB_PORT',
  'SAM_ATT_DB_NAME',
  'SAM_ATT_DB_USER',
  'SAM_ATT_DB_PASSWORD',
  'SAM_ATT_SQLITE_PATH',
  'SAM_ATT_DATA_MODE',
  'SAM_ATT_AUTO_MIGRATE',
  'JWT_SECRET',
  'SCANNER_INGEST_SHARED_TOKEN',
]);

function buildIsolatedDatabaseCliEnv(options: {
  envPath: string;
  dbPath?: string;
  jwtSecret: string;
  omitDirectSqliteEnv?: boolean;
}): NodeJS.ProcessEnv {
  const nextEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!ISOLATED_DB_ENV_STRIP_KEYS.has(k.toUpperCase())) {
      nextEnv[k] = v;
    }
  }
  nextEnv.NODE_ENV = 'test';
  nextEnv.SAM_ATT_TEST_ISOLATION = 'true';
  nextEnv.SAM_ATT_ENV_PATH = path.resolve(options.envPath);
  nextEnv.JWT_SECRET = options.jwtSecret;
  nextEnv.SCANNER_INGEST_SHARED_TOKEN = 'v103_isolated_scanner_token_min_24_chars_ok';
  if (!options.omitDirectSqliteEnv && options.dbPath) {
    nextEnv.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
    nextEnv.SAM_ATT_DATA_MODE = 'REAL';
    nextEnv.SAM_ATT_SQLITE_PATH = path.resolve(options.dbPath);
  }
  return nextEnv;
}

function sanitizeCliDiagOutput(raw: string): string {
  return raw
    .replace(/(JWT_SECRET|SCANNER_INGEST_SHARED_TOKEN|SAM_ATT_DB_PASSWORD)=([^\s"']+)/gi, '$1=[REDACTED]')
    .replace(/case[ABC]_isolated_test_secret_[a-z0-9_]+/gi, '[REDACTED_SECRET]')
    .replace(/v103_isolated_scanner_token_[a-z0-9_]+/gi, '[REDACTED_SECRET]')
    .slice(-1500);
}

function runBoundedIsolatedCli(
  label: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  expectedStatus: number | null,
  timeoutMs = 45_000
): { res: ReturnType<typeof spawnSync>; durationMs: number } {
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
  });
  const durationMs = Date.now() - startedAt;
  const errObj = res.error as NodeJS.ErrnoException | undefined;
  const diag = `${label} diagnostics=${JSON.stringify({
    status: res.status,
    signal: res.signal,
    errorCode: errObj?.code || null,
    durationMs,
    timeoutMs,
    envFilePath: env.SAM_ATT_ENV_PATH || null,
    configuredSqlitePath: env.SAM_ATT_SQLITE_PATH || null,
    stdoutTail: sanitizeCliDiagOutput(String(res.stdout || '')),
    stderrTail: sanitizeCliDiagOutput(String(res.stderr || '')),
  })}`;
  assert.equal(res.error, undefined, `${label}: child process error/timeout — ${diag}`);
  assert.equal(res.signal, null, `${label}: child process killed by signal — ${diag}`);
  assert.notEqual(res.status, null, `${label}: null exit status — ${diag}`);
  if (expectedStatus !== null) {
    assert.equal(res.status, expectedStatus, `${label}: expected exit code ${expectedStatus}, got ${res.status} — ${diag}`);
  }
  return { res, durationMs };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function sha256Bytes(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex').toLowerCase();
}

function buildMinimalPeX86Stub(fillByte = 0x90): Buffer {
  const buf = Buffer.alloc(512, 0x00);
  buf[0] = 0x4d; // 'M'
  buf[1] = 0x5a; // 'Z'
  buf.writeInt32LE(0x80, 0x3c); // e_lfanew -> PE header
  buf[0x80] = 0x50; // 'P'
  buf[0x81] = 0x45; // 'E'
  buf[0x82] = 0x00;
  buf[0x83] = 0x00;
  buf.writeUInt16LE(0x014c, 0x84); // IMAGE_FILE_MACHINE_I386 (win-x86)
  buf.fill(fillByte, 0x100, 0x120);
  return buf;
}

function writeFileEnsureDir(filePath: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (typeof content === 'string') {
    fs.writeFileSync(filePath, content, 'utf8');
  } else {
    fs.writeFileSync(filePath, content);
  }
}

interface PackageFixtureOptions {
  dir: string;
  mode: 'SOURCE_BUILD' | 'VERIFIED_PREBUILT' | 'VERIFIED_SELF_CONTAINED';
  releaseId: string;
  version: string;
  commitSha: string;
  archiveSha256: string;
  autoUpdateInManifest?: boolean;
  includeSourceMarkersInPrebuilt?: boolean;
  includeScannerArtifacts?: boolean;
  legacyCommitSha?: string;
}

function createReleasePackageFixture(opts: PackageFixtureOptions): {
  policyPath: string;
} {
  const root = opts.dir;
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });

  const approvedDoc = {
    schemaVersion: 1,
    autoUpdate: false,
    allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
    allowedBranch: 'main',
    updatedAt: '2026-12-25T00:00:00.000Z',
    approvedReleases: [
      {
        id: opts.releaseId,
        version: opts.version,
        releaseTag: `v${opts.version}`,
        commitSha: opts.commitSha.toLowerCase(),
        artifactSha256: opts.archiveSha256.toLowerCase(),
        minSchemaVersion: '006',
        publishedAt: '2026-12-25T00:00:00.000Z',
        provenance: 'github:actions:ci-153',
        notesThai: 'Verified fixture release',
        rollbackAllowed: true,
        releaseCapability: 'SCANNER_TIME_CAPABLE',
      },
      ...(opts.legacyCommitSha
        ? [
            {
              id: 'rel-legacy-007',
              version: '2.1.15',
              releaseTag: 'v2.1.15',
              commitSha: opts.legacyCommitSha.toLowerCase(),
              artifactSha256: sha256Bytes('legacy-zip-bytes'),
              minSchemaVersion: '006',
              publishedAt: '2026-11-01T00:00:00.000Z',
              provenance: 'github:actions:ci-100',
              notesThai: 'Legacy baseline',
              rollbackAllowed: true,
              releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
            },
          ]
        : []),
    ],
  };

  // Copy real safe Config templates from repository
  writeFileEnsureDir(
    path.join(root, 'Config', 'application.config.example.json'),
    fs.readFileSync(path.resolve(REPO_ROOT, 'Config', 'application.config.example.json'), 'utf8')
  );
  writeFileEnsureDir(
    path.join(root, 'Config', 'winsw-sam-att.template.xml'),
    fs.readFileSync(path.resolve(REPO_ROOT, 'Config', 'winsw-sam-att.template.xml'), 'utf8')
  );

  // Required application source/runtime files
  writeFileEnsureDir(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'sam-att-v2-standalone', version: opts.version, type: 'module' }, null, 2) + '\n'
  );
  writeFileEnsureDir(path.join(root, 'server.ts'), 'export const serverReady = true;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'app.ts'), 'export const appReady = true;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'server.ts'), 'export const bootPort = 4101;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'config', 'env.ts'), 'export const envLoaded = true;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'config', 'release.ts'), 'export const releaseLoaded = true;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'database', 'adapter.ts'), 'export const dbAdapter = true;\n');
  writeFileEnsureDir(path.join(root, 'backend', 'src', 'database', 'cli-preflight.ts'), 'export const dbPreflight = true;\n');

  // Copy real deployment verifier module files so subprocess cli-stage.ts works when self-contained
  for (const rel of [
    'backend/src/modules/deployment/cli-stage.ts',
    'backend/src/modules/deployment/isolatedStaging.ts',
    'backend/src/modules/deployment/releasePolicy.ts',
    'backend/src/modules/deployment/releaseSelection.ts',
  ]) {
    writeFileEnsureDir(
      path.join(root, ...rel.split('/')),
      fs.readFileSync(path.resolve(REPO_ROOT, ...rel.split('/')), 'utf8')
    );
  }
  // Ensure backend/src/config/env.ts and release.ts exist cleanly for subprocess imports
  writeFileEnsureDir(
    path.join(root, 'backend', 'src', 'config', 'env.ts'),
    fs.readFileSync(path.resolve(REPO_ROOT, 'backend', 'src', 'config', 'env.ts'), 'utf8')
  );
  writeFileEnsureDir(
    path.join(root, 'backend', 'src', 'config', 'release.ts'),
    fs.readFileSync(path.resolve(REPO_ROOT, 'backend', 'src', 'config', 'release.ts'), 'utf8')
  );
  writeFileEnsureDir(
    path.join(root, 'backend', 'src', 'database', 'adapter.ts'),
    fs.readFileSync(path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'adapter.ts'), 'utf8')
  );

  // Copy approved migrations (006, 007, 008)
  for (const mig of [
    '006_security_and_update_audit.sql',
    '007_smart_shift_and_holiday_management.sql',
    '008_department_shift_submissions.sql',
  ]) {
    const srcMig = path.resolve(REPO_ROOT, 'database', 'migrations', mig);
    if (fs.existsSync(srcMig)) {
      writeFileEnsureDir(path.join(root, 'database', 'migrations', mig), fs.readFileSync(srcMig, 'utf8'));
    }
  }

  writeFileEnsureDir(
    path.join(root, 'approved-releases.json'),
    JSON.stringify(approvedDoc, null, 2) + '\n'
  );

  if (opts.mode === 'SOURCE_BUILD') {
    writeFileEnsureDir(path.join(root, 'package-lock.json'), '{"name":"sam-att-v2-standalone","lockfileVersion":3}\n');
    writeFileEnsureDir(path.join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"}}\n');
    writeFileEnsureDir(path.join(root, 'vite.config.ts'), 'export default { base: "/Sam_Att/" };\n');
    writeFileEnsureDir(path.join(root, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>\n');
    return { policyPath: path.join(root, 'approved-releases.json') };
  }

  if (opts.includeSourceMarkersInPrebuilt) {
    writeFileEnsureDir(path.join(root, 'vite.config.ts'), 'export default {};\n');
    writeFileEnsureDir(path.join(root, 'index.html'), '<html><body></body></html>\n');
  }

  // Dist bundle + referenced local assets (Path B does NOT have vite.config.ts or root index.html by default)
  writeFileEnsureDir(
    path.join(root, 'dist', 'assets', 'main-abc123.js'),
    'console.log("SAM_ATT_PREBUILT_OK");\n'
  );
  writeFileEnsureDir(
    path.join(root, 'dist', 'assets', 'main-abc123.css'),
    'body { background: #ffffff; }\n'
  );
  writeFileEnsureDir(
    path.join(root, 'dist', 'index.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="/Sam_Att/assets/main-abc123.css"></head><body><div id="root"></div><script type="module" src="/Sam_Att/assets/main-abc123.js"></script></body></html>\n'
  );

  if (opts.includeScannerArtifacts) {
    const cliExe = buildMinimalPeX86Stub(0x90);
    const cliDll = Buffer.from('scanner-time-cli-dll');
    const cliDeps = Buffer.from('{"runtimeTarget":{}}');
    const cliCfg = Buffer.from('{"runtimeOptions":{}}');
    writeFileEnsureDir(path.join(root, 'ScannerReader', 'ScannerTimeCli.exe'), cliExe);
    writeFileEnsureDir(path.join(root, 'ScannerReader', 'ScannerTimeCli.dll'), cliDll);
    writeFileEnsureDir(path.join(root, 'ScannerReader', 'ScannerTimeCli.deps.json'), cliDeps);
    writeFileEnsureDir(path.join(root, 'ScannerReader', 'ScannerTimeCli.runtimeconfig.json'), cliCfg);
    writeFileEnsureDir(path.join(root, 'ScannerReader', 'ScannerSyncCli.exe'), buildMinimalPeX86Stub(0x91));
    writeFileEnsureDir(
      path.join(root, 'ScannerReader', 'ScannerTimeCli.manifest.json'),
      JSON.stringify(
        {
          targetArchitecture: 'win-x86',
          peMachineTypeHex: '0x014C',
          files: {
            'ScannerTimeCli.exe': { sha256: sha256Bytes(cliExe), sizeBytes: cliExe.length },
            'ScannerTimeCli.dll': { sha256: sha256Bytes(cliDll), sizeBytes: cliDll.length },
            'ScannerTimeCli.deps.json': { sha256: sha256Bytes(cliDeps), sizeBytes: cliDeps.length },
            'ScannerTimeCli.runtimeconfig.json': { sha256: sha256Bytes(cliCfg), sizeBytes: cliCfg.length },
          },
        },
        null,
        2
      ) + '\n'
    );
  }

  writeFileEnsureDir(
    path.join(root, 'build-provenance.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        commitSha: opts.commitSha.toLowerCase(),
        sourceCommitSha: opts.commitSha.toLowerCase(),
        workflowRun: 'CI #153',
        builtAt: '2026-12-25T00:00:00.000Z',
      },
      null,
      2
    ) + '\n'
  );

  const isSelfContained = opts.mode === 'VERIFIED_SELF_CONTAINED';
  writeFileEnsureDir(
    path.join(root, 'release-manifest.json'),
    JSON.stringify(
      {
        serviceName: 'Sam_Att V2 Standalone',
        version: opts.version,
        releaseId: opts.releaseId,
        commitSha: opts.commitSha.toLowerCase(),
        buildTimestamp: '2026-12-25T00:00:00.000Z',
        provenance: 'github:actions:ci-153',
        prebuilt: true,
        selfContained: isSelfContained,
        autoUpdate: opts.autoUpdateInManifest ?? false,
      },
      null,
      2
    ) + '\n'
  );

  if (isSelfContained) {
    const nodeExeStub = Buffer.concat([buildMinimalPeX86Stub(0x41), Buffer.alloc(4096, 0x42)]);
    const winswStub = buildMinimalPeX86Stub(0x55);
    writeFileEnsureDir(path.join(root, 'Runtime', 'Node', 'node.exe'), nodeExeStub);
    writeFileEnsureDir(path.join(root, 'Service', 'WinSW', 'SamAttV2Standalone.exe'), winswStub);
    const rtManifestJson =
      JSON.stringify(
        {
          schemaVersion: 1,
          nodeVersion: 'v26.13.1',
          nodeArch: 'x64',
          nodeExeSha256: sha256Bytes(nodeExeStub),
          winswSha256: sha256Bytes(winswStub),
        },
        null,
        2
      ) + '\n';
    writeFileEnsureDir(path.join(root, 'Runtime', 'Node', 'runtime-manifest.json'), rtManifestJson);
    writeFileEnsureDir(path.join(root, 'runtime-manifest.json'), rtManifestJson);
    writeFileEnsureDir(
      path.join(root, 'dependency-manifest.json'),
      JSON.stringify(
        {
          schemaVersion: 1,
          productionOnly: true,
          requiredModules: ['dotenv', 'express', 'mysql2', 'tsx'],
        },
        null,
        2
      ) + '\n'
    );

    // Production runtime node_modules (link/copy tsx + minimal dotenv/express/mysql2 stubs without dev vite)
    for (const pkg of ['dotenv', 'express', 'mysql2', 'tsx']) {
      if (pkg === 'tsx') {
        const realTsxDir = path.resolve(REPO_ROOT, 'node_modules', 'tsx');
        const dstTsxDir = path.join(root, 'node_modules', 'tsx');
        fs.cpSync(realTsxDir, dstTsxDir, { recursive: true });
      } else {
        writeFileEnsureDir(
          path.join(root, 'node_modules', pkg, 'package.json'),
          JSON.stringify({ name: pkg, version: '1.0.0', main: 'index.js' }) + '\n'
        );
        writeFileEnsureDir(path.join(root, 'node_modules', pkg, 'index.js'), `module.exports = { pkg: "${pkg}" };\n`);
      }
    }
  }

  // Build authoritative file-integrity-manifest.json over the package (excluding node_modules/config secrets)
  const digests = collectDirectoryDigests(root, undefined, {
    includeApprovedConfigTemplates: true,
    forbidExtraConfigFiles: true,
  });
  const fileMap: Record<string, string> = {};
  for (const d of digests) {
    if (d.relativePath === 'file-integrity-manifest.json') continue;
    fileMap[d.relativePath] = d.sha256;
  }
  writeFileEnsureDir(
    path.join(root, 'file-integrity-manifest.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        algorithm: 'SHA-256',
        generatedAt: '2026-12-25T00:00:00.000Z',
        fileCount: Object.keys(fileMap).length,
        files: fileMap,
      },
      null,
      2
    ) + '\n'
  );

  return { policyPath: path.join(root, 'approved-releases.json') };
}

test('SAM-DEV V1.4 Prebuilt & Self-Contained Deployment Compatibility (Scenarios 1-14)', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_prebuilt_compat_'));
  const prevPolicyEnv = process.env.SAM_ATT_APPROVED_RELEASES_FILE;

  try {
    await t.test('Scenario 1: Valid source package routes to Path A (SOURCE_BUILD) and runs build steps', async () => {
      const archivePath = path.join(tmpDir, 's1-src.zip');
      fs.writeFileSync(archivePath, 'source-archive-ci-153', 'utf8');
      const archiveSha = sha256File(archivePath);
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const srcDir = path.join(tmpDir, 's1-source');
      const stageRoot = path.join(tmpDir, 's1-stage');
      const activeApp = path.join(tmpDir, 's1-active');
      fs.mkdirSync(activeApp, { recursive: true });

      const { policyPath } = createReleasePackageFixture({
        dir: srcDir,
        mode: 'SOURCE_BUILD',
        releaseId: 'rel-ci153-src',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      let buildRan = false;
      const staged = await stageAndVerifyRelease({
        policyStatus,
        approvedReleaseId: 'rel-ci153-src',
        stagingRootDir: stageRoot,
        activeAppDir: activeApp,
        sourceDirectory: srcDir,
        artifactArchivePath: archivePath,
        verifiedSourceCommitSha: commitSha,
        runBuildSteps: () => {
          buildRan = true;
        },
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006', '007', '008'],
          errors: [],
        }),
      });

      assert.equal(buildRan, true, 'Path A SOURCE_BUILD must execute runBuildSteps inside staging');
      assert.equal(staged.verification.packageMode, 'SOURCE_BUILD');
      assert.equal(staged.verification.prebuiltVerified, false);

      const verified = verifyStagedReleaseIntegrity({
        stagedReleaseDir: staged.stagedReleaseDir,
        policyStatus,
        approvedReleaseId: 'rel-ci153-src',
      });
      assert.equal(verified.verification.packageMode, 'SOURCE_BUILD');
    });

    await t.test('Scenario 2: Valid prebuilt package (without vite.config.ts/index.html) routes to Path B, skips dev build, and preserves release-manifest.json byte-for-byte', async () => {
      const archivePath = path.join(tmpDir, 's2-prebuilt.zip');
      fs.writeFileSync(archivePath, 'prebuilt-archive-ci-153', 'utf8');
      const archiveSha = sha256File(archivePath);
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const prebuiltDir = path.join(tmpDir, 's2-prebuilt');
      const stageRoot = path.join(tmpDir, 's2-stage');
      const activeApp = path.join(tmpDir, 's2-active');
      fs.mkdirSync(activeApp, { recursive: true });

      const { policyPath } = createReleasePackageFixture({
        dir: prebuiltDir,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-ci153-prebuilt',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
      });
      assert.equal(fs.existsSync(path.join(prebuiltDir, 'vite.config.ts')), false);
      assert.equal(fs.existsSync(path.join(prebuiltDir, 'index.html')), false);
      const originalManifestSha = sha256File(path.join(prebuiltDir, 'release-manifest.json'));

      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      let buildRan = false;
      const staged = await stageAndVerifyRelease({
        policyStatus,
        approvedReleaseId: 'rel-ci153-prebuilt',
        stagingRootDir: stageRoot,
        activeAppDir: activeApp,
        sourceDirectory: prebuiltDir,
        artifactArchivePath: archivePath,
        verifiedSourceCommitSha: commitSha,
        runBuildSteps: () => {
          buildRan = true;
        },
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006', '007', '008'],
          errors: [],
        }),
      });

      assert.equal(buildRan, false, 'Path B VERIFIED_PREBUILT must NOT run dev vite/build steps');
      assert.equal(staged.verification.packageMode, 'VERIFIED_PREBUILT');
      assert.equal(staged.verification.prebuiltVerified, true);
      assert.equal(staged.verification.fileIntegrityManifestVerified, true);
      assert.equal(
        sha256File(path.join(staged.stagedAppDir, 'release-manifest.json')),
        originalManifestSha,
        'Path B must preserve signed release-manifest.json byte-for-byte'
      );

      const verified = verifyStagedReleaseIntegrity({
        stagedReleaseDir: staged.stagedReleaseDir,
        policyStatus,
        approvedReleaseId: 'rel-ci153-prebuilt',
      });
      assert.equal(verified.verification.packageMode, 'VERIFIED_PREBUILT');
    });

    await t.test('Scenario 3: Valid Windows self-contained package verifies Runtime/Node, Service/WinSW, prod node_modules, and cli-stage.ts subprocesses (classify-package, write-staged, verify-staged)', async () => {
      const archivePath = path.join(tmpDir, 's3-selfcontained.zip');
      fs.writeFileSync(archivePath, 'selfcontained-archive-ci-153', 'utf8');
      const archiveSha = sha256File(archivePath);
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const scDir = path.join(tmpDir, 's3-sc-pkg');
      const stageRoot = path.join(tmpDir, 's3-stage');
      const stageReleaseDir = path.join(stageRoot, 'sc_release_01');
      const stageAppDir = path.join(stageReleaseDir, 'app');

      const { policyPath } = createReleasePackageFixture({
        dir: scDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-ci153-sc',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
        includeScannerArtifacts: true,
      });

      const cliStagePath = path.resolve(REPO_ROOT, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');

      // 3a. classify-package subprocess
      const classifyRes = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          cliStagePath,
          'classify-package',
          '--package-dir',
          scDir,
          '--policy',
          policyPath,
          '--release-id',
          'rel-ci153-sc',
        ],
        { encoding: 'utf8', timeout: 20000 }
      );
      assert.equal(classifyRes.status, 0, `classify-package failed: stderr=${classifyRes.stderr}`);
      const classifyJson = JSON.parse(classifyRes.stdout.trim());
      assert.equal(classifyJson.mode, 'VERIFIED_SELF_CONTAINED');
      assert.equal(classifyJson.prebuilt, true);
      assert.equal(classifyJson.selfContained, true);

      // Copy into staged/app preserving prod node_modules and invoke write-staged + verify-staged
      fs.cpSync(scDir, stageAppDir, { recursive: true });
      const writeRes = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          cliStagePath,
          'write-staged',
          '--staged-dir',
          stageReleaseDir,
          '--policy',
          policyPath,
          '--release-id',
          'rel-ci153-sc',
          '--commit-sha',
          commitSha,
          '--artifact-sha',
          archiveSha,
          '--version',
          '2.1.18',
          '--package-mode',
          'VERIFIED_SELF_CONTAINED',
          '--file-integrity-verified',
          'true',
          '--builder-user',
          'ci_unpriv_builder',
        ],
        { encoding: 'utf8', timeout: 20000 }
      );
      assert.equal(writeRes.status, 0, `write-staged failed: stderr=${writeRes.stderr}`);
      const writeJson = JSON.parse(writeRes.stdout.trim());
      assert.equal(writeJson.packageMode, 'VERIFIED_SELF_CONTAINED');

      const verifyRes = spawnSync(
        process.execPath,
        [
          '--import',
          'tsx',
          cliStagePath,
          'verify-staged',
          '--staged-dir',
          stageReleaseDir,
          '--policy',
          policyPath,
          '--release-id',
          'rel-ci153-sc',
        ],
        { encoding: 'utf8', timeout: 20000 }
      );
      assert.equal(verifyRes.status, 0, `verify-staged failed: stderr=${verifyRes.stderr}`);
      const verifyJson = JSON.parse(verifyRes.stdout.trim());
      assert.equal(verifyJson.ok, true);
      assert.equal(verifyJson.packageMode, 'VERIFIED_SELF_CONTAINED');
      assert.equal(verifyJson.prebuiltVerified, true);
      assert.equal(verifyJson.selfContained, true);
    });

    await t.test('Scenario 4: Corrupted prebuilt package fails closed with PREBUILT_INTEGRITY_HASH_MISMATCH', async () => {
      const archivePath = path.join(tmpDir, 's4.zip');
      fs.writeFileSync(archivePath, 's4-zip', 'utf8');
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const pkgDir = path.join(tmpDir, 's4-pkg');
      const { policyPath } = createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s4',
        version: '2.1.18',
        commitSha,
        archiveSha256: sha256File(archivePath),
      });
      // Tamper file after file-integrity-manifest.json generation
      fs.writeFileSync(path.join(pkgDir, 'backend', 'src', 'server.ts'), 'export const hacked = true;\n', 'utf8');

      assert.throws(
        () => classifyAndVerifyPackageMode({ packageRoot: pkgDir, expectedCommitSha: commitSha }),
        (err: any) => err?.code === 'PREBUILT_INTEGRITY_HASH_MISMATCH'
      );

      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();
      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            policyStatus,
            approvedReleaseId: 'rel-s4',
            stagingRootDir: path.join(tmpDir, 's4-stage'),
            activeAppDir: path.join(tmpDir, 's4-active'),
            sourceDirectory: pkgDir,
            artifactArchivePath: archivePath,
            verifiedSourceCommitSha: commitSha,
          }),
        (err: any) => err?.code === 'PREBUILT_INTEGRITY_HASH_MISMATCH'
      );
    });

    await t.test('Scenario 5: Missing dist/index.html or missing referenced dist asset fails closed (PREBUILT_DIST_INDEX_MISSING / PREBUILT_DIST_ASSET_MISSING)', () => {
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const archiveSha = sha256Bytes('s5-zip');

      // 5a: Missing dist/index.html
      const pkgMissingIndex = path.join(tmpDir, 's5a-missing-index');
      createReleasePackageFixture({
        dir: pkgMissingIndex,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s5a',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
      });
      fs.rmSync(path.join(pkgMissingIndex, 'dist', 'index.html'), { force: true });
      assert.throws(
        () => assertDistBundleComplete(pkgMissingIndex),
        (err: any) => err?.code === 'PREBUILT_DIST_INDEX_MISSING'
      );
      assert.throws(
        () => classifyAndVerifyPackageMode({ packageRoot: pkgMissingIndex, expectedCommitSha: commitSha }),
        (err: any) => err?.code === 'PREBUILT_DIST_INDEX_MISSING'
      );

      // 5b: Missing asset referenced in dist/index.html
      const pkgMissingAsset = path.join(tmpDir, 's5b-missing-asset');
      createReleasePackageFixture({
        dir: pkgMissingAsset,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s5b',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
      });
      fs.rmSync(path.join(pkgMissingAsset, 'dist', 'assets', 'main-abc123.js'), { force: true });
      assert.throws(
        () => assertDistBundleComplete(pkgMissingAsset),
        (err: any) => err?.code === 'PREBUILT_DIST_ASSET_MISSING'
      );
      assert.throws(
        () => classifyAndVerifyPackageMode({ packageRoot: pkgMissingAsset, expectedCommitSha: commitSha }),
        (err: any) => err?.code === 'PREBUILT_DIST_ASSET_MISSING'
      );
    });

    await t.test('Scenario 6: Invalid file-integrity-manifest.json (malformed, traversal ../, secret .env, missing mandatory entries) fails closed', () => {
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const archiveSha = sha256Bytes('s6-zip');
      const pkgDir = path.join(tmpDir, 's6-manifest-tests');
      createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s6',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
      });
      const manifestPath = path.join(pkgDir, 'file-integrity-manifest.json');
      const origManifestRaw = fs.readFileSync(manifestPath, 'utf8');

      // 6a: Malformed JSON
      fs.writeFileSync(manifestPath, '{broken json', 'utf8');
      assert.throws(
        () => verifyFileIntegrityManifest(pkgDir),
        (err: any) => err?.code === 'INVALID_INTEGRITY_MANIFEST'
      );

      // 6b: Traversal path
      const parsed = JSON.parse(origManifestRaw);
      parsed.files['../outside.txt'] = sha256Bytes('x');
      parsed.fileCount = Object.keys(parsed.files).length;
      fs.writeFileSync(manifestPath, JSON.stringify(parsed), 'utf8');
      assert.throws(
        () => verifyFileIntegrityManifest(pkgDir),
        (err: any) => err?.code === 'INVALID_INTEGRITY_MANIFEST'
      );

      // 6c: Secret .env listed
      const parsedSecret = JSON.parse(origManifestRaw);
      parsedSecret.files['Config/.env'] = sha256Bytes('secret');
      parsedSecret.fileCount = Object.keys(parsedSecret.files).length;
      fs.writeFileSync(manifestPath, JSON.stringify(parsedSecret), 'utf8');
      assert.throws(
        () => verifyFileIntegrityManifest(pkgDir),
        (err: any) => err?.code === 'UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT'
      );

      // 6d: Missing mandatory entry
      const parsedMissingReq = JSON.parse(origManifestRaw);
      delete parsedMissingReq.files['dist/index.html'];
      parsedMissingReq.fileCount = Object.keys(parsedMissingReq.files).length;
      fs.writeFileSync(manifestPath, JSON.stringify(parsedMissingReq), 'utf8');
      assert.throws(
        () => verifyFileIntegrityManifest(pkgDir),
        (err: any) => err?.code === 'INVALID_INTEGRITY_MANIFEST'
      );
    });

    await t.test('Scenario 7: Invalid artifact SHA-256 rejects release before staging/extraction (ARTIFACT_SHA256_MISMATCH)', async () => {
      const realZip = path.join(tmpDir, 's7-real.zip');
      const tamperedZip = path.join(tmpDir, 's7-tampered.zip');
      fs.writeFileSync(realZip, 'expected-ci153-bytes', 'utf8');
      fs.writeFileSync(tamperedZip, 'evil-modified-bytes', 'utf8');

      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const pkgDir = path.join(tmpDir, 's7-pkg');
      const { policyPath } = createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-s7',
        version: '2.1.18',
        commitSha,
        archiveSha256: sha256File(realZip),
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            policyStatus,
            approvedReleaseId: 'rel-s7',
            stagingRootDir: path.join(tmpDir, 's7-stage'),
            activeAppDir: path.join(tmpDir, 's7-active'),
            sourceDirectory: pkgDir,
            artifactArchivePath: tamperedZip,
            verifiedSourceCommitSha: commitSha,
          }),
        (err: any) => err?.code === 'ARTIFACT_SHA256_MISMATCH'
      );
    });

    await t.test('Scenario 8: Missing or tampered private runtime fails closed (PRIVATE_RUNTIME_MISSING / PRIVATE_RUNTIME_HASH_MISMATCH)', () => {
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const pkgDir = path.join(tmpDir, 's8-sc-pkg');
      createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-s8',
        version: '2.1.18',
        commitSha,
        archiveSha256: sha256Bytes('s8-zip'),
      });

      const nodeExePath = path.join(pkgDir, 'Runtime', 'Node', 'node.exe');
      const origNodeBytes = fs.readFileSync(nodeExePath);

      // 8a: Tamper node.exe -> PRIVATE_RUNTIME_HASH_MISMATCH
      fs.writeFileSync(nodeExePath, Buffer.from('corrupt-node-binary'));
      assert.throws(
        () => verifyPrivateRuntimeManifest(pkgDir),
        (err: any) => err?.code === 'PRIVATE_RUNTIME_HASH_MISMATCH'
      );

      // 8b: Missing node.exe -> PRIVATE_RUNTIME_MISSING
      fs.rmSync(nodeExePath, { force: true });
      assert.throws(
        () => verifyPrivateRuntimeManifest(pkgDir),
        (err: any) => err?.code === 'PRIVATE_RUNTIME_MISSING'
      );

      // Restore node.exe and tamper root runtime-manifest.json
      fs.writeFileSync(nodeExePath, origNodeBytes);
      const rootRtPath = path.join(pkgDir, 'runtime-manifest.json');
      const rootRt = JSON.parse(fs.readFileSync(rootRtPath, 'utf8'));
      rootRt.nodeExeSha256 = '0'.repeat(64);
      fs.writeFileSync(rootRtPath, JSON.stringify(rootRt), 'utf8');
      assert.throws(
        () => verifyPrivateRuntimeManifest(pkgDir),
        (err: any) => err?.code === 'PRIVATE_RUNTIME_HASH_MISMATCH'
      );
    });

    await t.test('Scenario 9: Unapproved release or autoUpdate=true fails closed (RELEASE_NOT_APPROVED / POLICY_INVALID / PREBUILT_AUTO_UPDATE_FORBIDDEN)', async () => {
      const archivePath = path.join(tmpDir, 's9.zip');
      fs.writeFileSync(archivePath, 's9-zip', 'utf8');
      const archiveSha = sha256File(archivePath);
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';

      // 9a: autoUpdate=true inside prebuilt release-manifest.json
      const pkgAutoTrue = path.join(tmpDir, 's9-autoupdate-manifest');
      const { policyPath } = createReleasePackageFixture({
        dir: pkgAutoTrue,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s9-ok',
        version: '2.1.18',
        commitSha,
        archiveSha256: archiveSha,
        autoUpdateInManifest: true,
      });
      assert.throws(
        () => classifyAndVerifyPackageMode({ packageRoot: pkgAutoTrue, expectedCommitSha: commitSha }),
        (err: any) => err?.code === 'PREBUILT_AUTO_UPDATE_FORBIDDEN'
      );

      // 9b: Unapproved releaseId & floating 'latest'
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();
      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            policyStatus,
            approvedReleaseId: 'rel-not-in-policy',
            stagingRootDir: path.join(tmpDir, 's9-stage'),
            activeAppDir: path.join(tmpDir, 's9-active'),
            sourceDirectory: pkgAutoTrue,
            artifactArchivePath: archivePath,
            verifiedSourceCommitSha: commitSha,
          }),
        (err: any) => err?.code === 'RELEASE_NOT_APPROVED'
      );

      // 9c: autoUpdate=true in approved-releases.json
      const badPolicyPath = path.join(tmpDir, 's9-bad-policy.json');
      const badPolicyObj = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
      badPolicyObj.autoUpdate = true;
      fs.writeFileSync(badPolicyPath, JSON.stringify(badPolicyObj), 'utf8');
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = badPolicyPath;
      const badPolicyStatus = loadApprovedReleasePolicy();
      assert.equal(badPolicyStatus.policyValid, false);
      assert.match(String(badPolicyStatus.policyError), /POLICY_AUTO_UPDATE_FORBIDDEN/);
    });

    await t.test('Scenario 10: Failed migration preflight in Path B aborts staging cleanly without touching ActiveApp (CANDIDATE_DB_PREFLIGHT_FAILED)', async () => {
      const archivePath = path.join(tmpDir, 's10.zip');
      fs.writeFileSync(archivePath, 's10-zip', 'utf8');
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const pkgDir = path.join(tmpDir, 's10-pkg');
      const activeApp = path.join(tmpDir, 's10-active');
      writeFileEnsureDir(path.join(activeApp, 'marker.txt'), 'active-untouched');

      const { policyPath } = createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-s10',
        version: '2.1.18',
        commitSha,
        archiveSha256: sha256File(archivePath),
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            policyStatus,
            approvedReleaseId: 'rel-s10',
            stagingRootDir: path.join(tmpDir, 's10-stage'),
            activeAppDir: activeApp,
            sourceDirectory: pkgDir,
            artifactArchivePath: archivePath,
            verifiedSourceCommitSha: commitSha,
            runCandidateDbPreflight: async () => ({
              ok: false,
              pendingMigrations: ['009_future_unapplied.sql'],
              checksumMismatches: [],
              appliedVersions: ['006', '007', '008'],
              errors: ['Pending migration requires DBA execution first'],
            }),
          }),
        (err: any) => err?.code === 'CANDIDATE_DB_PREFLIGHT_FAILED'
      );
      assert.equal(fs.readFileSync(path.join(activeApp, 'marker.txt'), 'utf8'), 'active-untouched');
    });

    await t.test('Scenario 11: Rollback compatibility check enforces approved rollback target and database schema rules', () => {
      const targetCommit = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      const unapprovedCommit = 'ffffffffffffffffffffffffffffffffffffffff';
      const pkgDir = path.join(tmpDir, 's11-snap-base');
      const { policyPath } = createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-s11-valid',
        version: '2.1.18',
        commitSha: targetCommit,
        archiveSha256: sha256Bytes('s11-zip'),
        includeScannerArtifacts: true,
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      // Build backup snapshot matching targetCommit
      const snapValid = path.join(tmpDir, 's11-snap-valid');
      const snapAppDir = path.join(snapValid, 'AppSnapshot');
      fs.cpSync(pkgDir, snapAppDir, { recursive: true });
      const snapDigests = collectDirectoryDigests(snapAppDir, undefined, {
        includeApprovedConfigTemplates: true,
        forbidExtraConfigFiles: true,
      });
      const snapManifestJson =
        JSON.stringify(
          {
            schemaVersion: 1,
            snapshotName: 'app_snapshot_s11',
            commitBefore: targetCommit,
            commitHash: targetCommit,
            versionBefore: '2.1.18',
            releaseId: 'rel-s11-valid',
            fileCount: snapDigests.length,
            files: snapDigests,
          },
          null,
          2
        ) + '\n';
      fs.writeFileSync(path.join(snapValid, 'backup-manifest.json'), snapManifestJson, 'utf8');
      fs.writeFileSync(
        path.join(snapValid, 'backup-manifest.json.sha256'),
        `${sha256Bytes(snapManifestJson)}  backup-manifest.json\n`,
        'utf8'
      );

      // Valid compatible DB schemas [006, 007, 008] passes
      const okRb = verifyRollbackCandidateAgainstPolicy({
        policyStatus,
        snapshotDir: snapValid,
        requestedReleaseId: 'rel-s11-valid',
        appliedSchemaVersions: ['006', '007', '008'],
      });
      assert.equal(okRb.commitSha, targetCommit);

      // Incompatible future schema version ['006', '007', '008', '009'] rejected
      assert.throws(
        () =>
          verifyRollbackCandidateAgainstPolicy({
            policyStatus,
            snapshotDir: snapValid,
            requestedReleaseId: 'rel-s11-valid',
            appliedSchemaVersions: ['006', '007', '008', '009'],
          }),
        (err: any) => err?.code === 'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED'
      );

      // Snapshot pointing to unapproved commit rejected with ROLLBACK_NOT_APPROVED
      const snapUnapproved = path.join(tmpDir, 's11-snap-unapproved');
      fs.cpSync(snapValid, snapUnapproved, { recursive: true });
      const badRelManifest = JSON.parse(
        fs.readFileSync(path.join(snapUnapproved, 'AppSnapshot', 'release-manifest.json'), 'utf8')
      );
      badRelManifest.commitSha = unapprovedCommit;
      fs.writeFileSync(
        path.join(snapUnapproved, 'AppSnapshot', 'release-manifest.json'),
        JSON.stringify(badRelManifest),
        'utf8'
      );
      const unappDigests = collectDirectoryDigests(path.join(snapUnapproved, 'AppSnapshot'), undefined, {
        includeApprovedConfigTemplates: true,
        forbidExtraConfigFiles: true,
      });
      const unappManifestJson =
        JSON.stringify(
          {
            schemaVersion: 1,
            snapshotName: 'app_snapshot_unapproved',
            commitBefore: unapprovedCommit,
            commitHash: unapprovedCommit,
            versionBefore: '2.1.17',
            releaseId: 'rel-unapproved',
            fileCount: unappDigests.length,
            files: unappDigests,
          },
          null,
          2
        ) + '\n';
      fs.writeFileSync(path.join(snapUnapproved, 'backup-manifest.json'), unappManifestJson, 'utf8');
      fs.writeFileSync(
        path.join(snapUnapproved, 'backup-manifest.json.sha256'),
        `${sha256Bytes(unappManifestJson)}  backup-manifest.json\n`,
        'utf8'
      );
      assert.throws(
        () =>
          verifyRollbackCandidateAgainstPolicy({
            policyStatus,
            snapshotDir: snapUnapproved,
            appliedSchemaVersions: ['006', '007', '008'],
          }),
        (err: any) => err?.code === 'ROLLBACK_NOT_APPROVED'
      );
    });

    await t.test('Scenario 12: Existing cd04898 host simulation vs Upgrade_Production_Safe.ps1 remediation contract', () => {
      // Simulate cd04898 host defect: SOURCE validation without prebuilt classification rejects Path B package with REQUIRED_SOURCE_FILE_MISSING: vite.config.ts, index.html
      const pkgDir = path.join(tmpDir, 's12-pkg');
      const commitSha = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-s12',
        version: '2.1.18',
        commitSha,
        archiveSha256: sha256Bytes('s12-zip'),
      });
      const legacySourceCheckMissing = ['vite.config.ts', 'index.html'].filter(
        (rel) => !fs.existsSync(path.join(pkgDir, rel))
      );
      assert.deepEqual(
        legacySourceCheckMissing,
        ['vite.config.ts', 'index.html'],
        'Reproduces exact cd04898 failure REQUIRED_SOURCE_FILE_MISSING: vite.config.ts, index.html on prebuilt package'
      );

      // Verify fixed classifier handles the exact same package as VERIFIED_SELF_CONTAINED
      const cls = classifyAndVerifyPackageMode({ packageRoot: pkgDir, expectedCommitSha: commitSha });
      assert.equal(cls.mode, 'VERIFIED_SELF_CONTAINED');

      // Verify Upgrade_Production_Safe.ps1 addresses cd04898 host remediation safely
      const upgSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Upgrade_Production_Safe.ps1'), 'utf8');
      for (const requiredStep of [
        'ARTIFACT_SHA256_MISMATCH',
        'Resolve-SamAttPackageDeploymentMode',
        'Acquire-AtomicLifecycleLock',
        'updater_scripts_preupgrade_',
        'Stage_Build_Sam_Att.ps1',
        'Deploy_Sam_Att.ps1',
        'ActivateOnly         = $true',
        'PROTECTED_FILES_MUTATED',
      ]) {
        assert.ok(upgSrc.includes(requiredStep), `Upgrade_Production_Safe.ps1 missing '${requiredStep}'`);
      }
    });

    await t.test('Scenario 13: Windows PowerShell 5.1 encoding, BOM, param-block ordering, -PackageMode AUTO, and Gate 7n contracts', () => {
      const psFiles = [
        'scripts/BootstrapRuntime.ps1',
        'scripts/Stage_Build_Sam_Att.ps1',
        'scripts/Upgrade_Production_Safe.ps1',
        'scripts/Build_SamDev_V14_Package_CI.ps1',
        'scripts/Test_Windows_Upgrade_CI.ps1',
        'scripts/migration/Deploy_Sam_Att.ps1',
      ];

      for (const rel of psFiles) {
        const fullPath = path.resolve(REPO_ROOT, rel);
        assert.equal(fs.existsSync(fullPath), true, `Missing ${rel}`);
        const buf = fs.readFileSync(fullPath);
        assert.equal(
          buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf,
          false,
          `${rel} must NOT have a UTF-8 BOM`
        );
        const text = buf.toString('utf8');
        assert.equal(/[^\x00-\x7F]/.test(text), false, `${rel} must remain strictly 7-bit ASCII`);
        assert.equal(
          /-LiteralPath\s+(?:"[^"\r\n]*\*[^"\r\n]*"|'[^'\r\n]*\*[^'\r\n]*'|[^\s"'\r\n]*\*[^\s"'\r\n]*)/.test(text),
          false,
          `${rel} must never pass wildcard '*' to -LiteralPath`
        );
        assert.equal(
          /\$\w+\s*=\s*if\s*\([^\r\n]+\)\s*\{\s*(?:\r?\n\s*)?@\(/.test(text),
          false,
          `${rel} must never use unsafe inline conditional @() unrolling`
        );
      }

      const upgText = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Upgrade_Production_Safe.ps1'), 'utf8');
      assert.equal(
        upgText.includes('[System.Text.UTF8Encoding]::new('),
        false,
        'Upgrade_Production_Safe.ps1 must remain PS 5.1 compatible'
      );

      const bootstrapText = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
      const stageText = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
      const deployText = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'migration', 'Deploy_Sam_Att.ps1'), 'utf8');
      const ciTestText = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');

      assert.ok(bootstrapText.includes('scripts\\Upgrade_Production_Safe.ps1'));
      assert.ok(bootstrapText.includes('[string]$PackageMode = "AUTO"'));
      assert.ok(stageText.includes('Resolve-SamAttPackageDeploymentMode'));
      assert.ok(stageText.includes('-PackageMode AUTO'));
      assert.ok(deployText.includes('-PackageMode AUTO'));
      assert.equal(deployText.includes('-IncludeApprovedConfigTemplates'), false);
      assert.ok(ciTestText.includes('PREBUILT_DIST_ASSET_MISSING') && ciTestText.includes('Upgrade_Production_Safe.ps1'));
    });

    await t.test('Scenario 14: End-to-End controlled update using CI self-contained package layout preserves Config/.env and Certs/* byte-for-byte', async () => {
      const samAttRoot = path.join(tmpDir, 's14-Sam_Att');
      const activeApp = path.join(samAttRoot, 'App');
      const configDir = path.join(samAttRoot, 'Config');
      const certsDir = path.join(samAttRoot, 'Certs');
      const backupRoot = path.join(tmpDir, 's14-Backups');
      const stageRoot = path.join(tmpDir, 's14-Staging');

      // Existing installed commit (cd04898...) with protected files
      const oldCommit = 'cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4';
      const newCommit = '813cfa0a7ed05254a3e4b69a91183371893a6b16';

      writeFileEnsureDir(path.join(configDir, '.env'), 'NODE_ENV=production\nSAM_ATT_DB_PASSWORD=HospitalSecret!\n');
      writeFileEnsureDir(path.join(certsDir, 'server.crt'), '-----BEGIN CERTIFICATE-----\nCERT_DATA\n-----END CERTIFICATE-----\n');
      writeFileEnsureDir(path.join(certsDir, 'server.key'), '-----BEGIN PRIVATE KEY-----\nKEY_DATA\n-----END PRIVATE KEY-----\n');
      const preEnvSha = sha256File(path.join(configDir, '.env'));
      const preCertSha = sha256File(path.join(certsDir, 'server.crt'));
      const preKeySha = sha256File(path.join(certsDir, 'server.key'));

      // Populate activeApp at oldCommit
      writeFileEnsureDir(path.join(activeApp, 'package.json'), '{"name":"sam-att-v2-standalone","version":"2.1.17"}\n');
      writeFileEnsureDir(path.join(activeApp, 'server.ts'), 'export const oldServer = true;\n');
      writeFileEnsureDir(
        path.join(activeApp, 'release-manifest.json'),
        JSON.stringify({ serviceName: 'Sam_Att V2 Standalone', version: '2.1.17', releaseId: 'rel-cd04898', commitSha: oldCommit }) + '\n'
      );

      // Build new CI #153+ self-contained artifact package
      const archivePath = path.join(tmpDir, 's14-samdev-v1.4-windows-selfcontained.zip');
      fs.writeFileSync(archivePath, 'ci153-windows-selfcontained-zip-payload', 'utf8');
      const archiveSha = sha256File(archivePath);
      const pkgDir = path.join(tmpDir, 's14-new-pkg');
      const { policyPath } = createReleasePackageFixture({
        dir: pkgDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-ci153-final',
        version: '2.1.18',
        commitSha: newCommit,
        archiveSha256: archiveSha,
        includeScannerArtifacts: true,
      });

      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      const staged = await stageAndVerifyRelease({
        policyStatus,
        approvedReleaseId: 'rel-ci153-final',
        stagingRootDir: stageRoot,
        activeAppDir: activeApp,
        sourceDirectory: pkgDir,
        artifactArchivePath: archivePath,
        verifiedSourceCommitSha: newCommit,
        runBuildSteps: () => {
          throw new Error('UNEXPECTED_DEV_BUILD_IN_PREBUILT_MODE');
        },
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006', '007', '008'],
          errors: [],
        }),
      });
      assert.equal(staged.verification.packageMode, 'VERIFIED_SELF_CONTAINED');

      const activation = await activateVerifiedReleaseFromStaging({
        samAttRootDir: samAttRoot,
        activeAppDir: activeApp,
        backupRootDir: backupRoot,
        stagedReleaseDir: staged.stagedReleaseDir,
        policyStatus,
        approvedReleaseId: 'rel-ci153-final',
        healthCheck: async ({ expectedCommitSha, activeAppDir: actDir }) => ({
          healthy:
            expectedCommitSha === newCommit &&
            fs.existsSync(path.join(actDir, 'dist', 'index.html')) &&
            fs.existsSync(path.join(actDir, 'Runtime', 'Node', 'node.exe')) &&
            fs.existsSync(path.join(actDir, 'node_modules', 'tsx', 'package.json')),
        }),
      });

      assert.equal(activation.ok, true);
      assert.equal(activation.rolledBack, false);
      assert.equal(activation.installedCommitSha, newCommit);
      assert.equal(sha256File(path.join(configDir, '.env')), preEnvSha);
      assert.equal(sha256File(path.join(certsDir, 'server.crt')), preCertSha);
      assert.equal(sha256File(path.join(certsDir, 'server.key')), preKeySha);
      assert.equal(fs.existsSync(path.join(activeApp, 'Runtime', 'Node', 'node.exe')), true);
      assert.equal(fs.existsSync(path.join(activeApp, 'Service', 'WinSW', 'SamAttV2Standalone.exe')), true);
      assert.equal(fs.existsSync(path.join(activeApp, 'node_modules', 'dotenv', 'package.json')), true);
      assert.equal(fs.existsSync(path.join(activeApp, 'dist', 'index.html')), true);
      assert.equal(fs.existsSync(path.join(activeApp, 'vite.config.ts')), false);
    });

    await t.test('Scenario 15: Hardened WinSW nested winsw.sha256, migrations/scanner checks, CI provenance sidecars & cd04898 trust boundary contracts', () => {
      // 15a: Nested winsw.sha256 verified and tampered WinSW rejected
      const rtDir = path.join(tmpDir, 's15-winsw-nested');
      const nodeStubPath = path.join(rtDir, 'Runtime', 'Node', 'node.exe');
      const winswStubPath = path.join(rtDir, 'Service', 'WinSW', 'SamAttV2Standalone.exe');
      writeFileEnsureDir(nodeStubPath, 'stub-node-binary-v26');
      writeFileEnsureDir(winswStubPath, 'stub-winsw-binary-v2');
      const nodeSha = sha256File(nodeStubPath);
      const winswSha = sha256File(winswStubPath);
      const rtManifest = {
        nodeVersion: 'v26.13.1',
        nodeArch: 'x64',
        nodeExeSha256: nodeSha,
        winsw: {
          version: '2.12.0',
          sha256: winswSha,
        },
      };
      writeFileEnsureDir(path.join(rtDir, 'Runtime', 'Node', 'runtime-manifest.json'), JSON.stringify(rtManifest, null, 2) + '\n');
      writeFileEnsureDir(path.join(rtDir, 'runtime-manifest.json'), JSON.stringify(rtManifest, null, 2) + '\n');

      const rtOk = verifyPrivateRuntimeManifest(rtDir);
      assert.equal(rtOk.nodeExeSha256, nodeSha);
      assert.equal(rtOk.winswSha256, winswSha);

      // Tamper WinSW binary -> must fail with PRIVATE_RUNTIME_HASH_MISMATCH
      fs.writeFileSync(winswStubPath, 'tampered-winsw-binary', 'utf8');
      assert.throws(
        () => verifyPrivateRuntimeManifest(rtDir),
        (err: any) => err?.code === 'PRIVATE_RUNTIME_HASH_MISMATCH'
      );

      // 15b: Missing database/migrations in prebuilt package fails with PREBUILT_MIGRATIONS_MISSING
      const noMigDir = path.join(tmpDir, 's15-no-migrations');
      const s15Commit = '813cfa0a7ed05254a3e4b69a91183371893a6b16';
      createReleasePackageFixture({
        dir: noMigDir,
        mode: 'VERIFIED_PREBUILT',
        releaseId: 'rel-s15-nomig',
        version: '2.1.18',
        commitSha: s15Commit,
        archiveSha256: sha256Bytes('s15-nomig-zip'),
      });
      fs.rmSync(path.join(noMigDir, 'database', 'migrations'), { recursive: true, force: true });
      // Re-sign file-integrity-manifest without migrations so failure is strictly PREBUILT_MIGRATIONS_MISSING
      const digestsNoMig = collectDirectoryDigests(noMigDir, undefined, { includeApprovedConfigTemplates: true });
      const mapNoMig: Record<string, string> = {};
      for (const d of digestsNoMig) {
        if (d.relativePath !== 'file-integrity-manifest.json') mapNoMig[d.relativePath] = d.sha256;
      }
      fs.writeFileSync(
        path.join(noMigDir, 'file-integrity-manifest.json'),
        JSON.stringify({ schemaVersion: 1, algorithm: 'SHA-256', fileCount: Object.keys(mapNoMig).length, files: mapNoMig }, null, 2) + '\n',
        'utf8'
      );
      assert.throws(
        () => classifyAndVerifyPackageMode({ packageRoot: noMigDir, expectedCommitSha: s15Commit }),
        (err: any) => err?.code === 'PREBUILT_MIGRATIONS_MISSING'
      );

      // 15c: Static contract checks across staged runtime scripts (CI workflow checks live in tests/ci/repository-ci-compliance.test.ts)
      const bootstrapSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
      const stageSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
      const upgSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Upgrade_Production_Safe.ps1'), 'utf8');

      assert.ok(bootstrapSrc.includes('"SAM_ATT_DB_ENGINE", "sqlite_sandbox"'), 'Test-SamAttPrebuiltBootSmoke must set SAM_ATT_DB_ENGINE=sqlite_sandbox');
      assert.ok(bootstrapSrc.includes('runtime-manifest.json winsw.sha256'), 'BootstrapRuntime.ps1 must validate nested winsw.sha256');
      assert.ok(bootstrapSrc.includes('PREBUILT_MIGRATIONS_MISSING'), 'BootstrapRuntime.ps1 must verify database/migrations presence');
      assert.ok(stageSrc.includes('Assert-SamAttZipEntriesSafe'), 'Stage_Build_Sam_Att.ps1 must validate ZIP entries before Expand-Archive');
      assert.ok(stageSrc.includes('existingSupportsClassify'), 'Stage_Build_Sam_Att.ps1 must refresh pre-V1.0 verifiers lacking classify-package');
      assert.ok(stageSrc.includes('DB_SCHEMA_CHANGE_BLOCKED:'), 'Stage_Build_Sam_Att.ps1 must keep strict DB_SCHEMA_CHANGE_BLOCKED guard intact');
      assert.ok(upgSrc.includes('BUILD_AS_SYSTEM_FORBIDDEN'), 'Upgrade_Production_Safe.ps1 must refuse NT AUTHORITY\\SYSTEM');
      assert.ok(upgSrc.includes('Invoke-SamAttVerifyAllPreconditions'), 'Upgrade_Production_Safe.ps1 must run full 12-check verification');
      assert.ok(upgSrc.includes('Invoke-SamAttForwardAncestryCheck'), 'Upgrade_Production_Safe.ps1 must verify ancestry via installed verifier before extraction');
      assert.ok(upgSrc.includes('Assert-SamAttZipEntriesSafe'), 'Upgrade_Production_Safe.ps1 must scan ZIP entries before Expand-Archive');
      assert.ok(upgSrc.includes('New-SamAttDirectoryHashSnapshot') && upgSrc.includes('Restore-SamAttDirectoryHashSnapshot'), 'Upgrade_Production_Safe.ps1 must capture and verify hash-checked Worker and Bootstrap snapshots');
      assert.ok(upgSrc.includes('RECOVERY_VERIFICATION_FAILED'), 'Upgrade_Production_Safe.ps1 must explicitly fail recovery if any restored hash check fails');
      assert.ok(upgSrc.includes('MIGRATION_APPROVAL_REQUIRED') && upgSrc.includes('DATABASE_BACKUP_ACK_REQUIRED'), 'Upgrade_Production_Safe.ps1 must enforce explicit migration approval and DB backup risk acknowledgement');
      assert.equal(upgSrc.includes('::new('), false, 'Upgrade_Production_Safe.ps1 must remain PS 5.1 compatible without ::new(');
    });

    await t.test('Scenario 16 (Case A): Isolated DB already at schema 008 passes read-only check, full table/column/index verification, and preflight with zero DDL', () => {
      const caseADir = path.join(tmpDir, 'caseA-already-008');
      fs.mkdirSync(caseADir, { recursive: true });
      const dbPath = path.resolve(path.join(caseADir, 'caseA.sqlite'));
      const envPath = path.resolve(path.join(caseADir, '.env'));
      fs.writeFileSync(
        envPath,
        [
          'NODE_ENV=test',
          'SAM_ATT_TEST_ISOLATION=true',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          'SAM_ATT_DATA_MODE=REAL',
          `SAM_ATT_SQLITE_PATH=${formatEnvFileValue(dbPath)}`,
          'JWT_SECRET=caseA_isolated_test_secret_minimum_32_bytes_ok',
        ].join('\n') + '\n',
        'utf8'
      );

      // Explicitly test the CI #156 .env-only resolution contract under NODE_ENV=test + SAM_ATT_TEST_ISOLATION=true:
      // SAM_ATT_SQLITE_PATH is intentionally omitted from child process.env and MUST be loaded from SAM_ATT_ENV_PATH.
      const cliEnv = buildIsolatedDatabaseCliEnv({
        envPath,
        dbPath,
        jwtSecret: 'caseA_isolated_test_secret_minimum_32_bytes_ok',
        omitDirectSqliteEnv: true,
      });

      const tsxLoaderUrl = toEsmImportUrl(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'));
      const migrateCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
      const preflightCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');

      // Seed isolated DB to schema 008 cleanly
      const { res: initRes } = runBoundedIsolatedCli(
        'Scenario16-init',
        ['--import', tsxLoaderUrl, migrateCli, '--no-seed', '--json'],
        cliEnv,
        0
      );
      const initObj = JSON.parse(String(initRes.stdout || '').trim());
      assert.equal(initObj.ok, true);
      assert.equal(initObj.effectiveDatabase.engine, 'sqlite_sandbox');
      assert.equal(
        path.resolve(initObj.effectiveDatabase.sqlitePath),
        dbPath,
        'Scenario 16 cli-migrate must open the exact isolated caseA.sqlite path resolved from SAM_ATT_ENV_PATH (never shared default DB)'
      );
      assert.equal(path.resolve(initObj.effectiveDatabase.envFilePath), envPath);
      assert.equal(fs.existsSync(dbPath), true, `Isolated SQLite file must exist on disk at ${dbPath}`);

      const readSchemaVersion = (): number => {
        const { res } = runBoundedIsolatedCli(
          'Scenario16-readSchemaVersion',
          [
            '-e',
            `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}, { readOnly: true }); const row = db.prepare('PRAGMA schema_version').get(); console.log(String(row.schema_version)); db.close();`,
          ],
          cliEnv,
          0
        );
        return Number(String(res.stdout || '').trim());
      };
      const schemaVersionBefore = readSchemaVersion();

      // Step 2-3: Read-only check-only reports schema 008 applied and 0 pending on exact isolated DB
      const { res: checkRes } = runBoundedIsolatedCli(
        'Scenario16-checkOnly',
        ['--import', tsxLoaderUrl, migrateCli, '--check-only'],
        cliEnv,
        0
      );
      const checkObj = JSON.parse(String(checkRes.stdout || '').trim());
      assert.equal(path.resolve(checkObj.effectiveDatabase.sqlitePath), dbPath);
      assert.ok(checkObj.appliedVersions.includes('008'), 'Case A must report version 008 applied');
      assert.deepEqual(checkObj.pendingFiles, [], 'Case A must report zero pending migrations');
      assert.deepEqual(checkObj.checksumMismatches, []);

      // Re-running cli-migrate on an already-008 DB must execute ZERO DDL and apply nothing
      const { res: rerunRes } = runBoundedIsolatedCli(
        'Scenario16-idempotentRerun',
        ['--import', tsxLoaderUrl, migrateCli, '--no-seed', '--json'],
        cliEnv,
        0
      );
      const rerunObj = JSON.parse(String(rerunRes.stdout || '').trim());
      assert.equal(rerunObj.ok, true);
      assert.equal(path.resolve(rerunObj.effectiveDatabase.sqlitePath), dbPath);
      assert.deepEqual(rerunObj.migrationResult.applied, [], 'Case A already at schema 008 must apply zero migrations');

      // Step 7: Verify tables, columns, AND all 10 Migration 008 indexes with exact columns, order, and uniqueness
      const { res: verifyRes } = runBoundedIsolatedCli(
        'Scenario16-verifySchema',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        0
      );
      const verifyObj = JSON.parse(String(verifyRes.stdout || '').trim());
      assert.equal(verifyObj.ok, true);
      assert.equal(path.resolve(verifyObj.effectiveDatabase.sqlitePath), dbPath);
      assert.deepEqual(verifyObj.schemaVerification.missingTables, []);
      assert.deepEqual(verifyObj.schemaVerification.missingIndexes, []);
      assert.deepEqual(verifyObj.schemaVerification.mismatchedIndexes || [], []);
      for (const tbl of ['departments', 'shift_submission_batches', 'shift_submission_items', 'hr_shift_batch_runs']) {
        assert.ok(verifyObj.schemaVerification.verifiedTables.includes(tbl), `Case A missing verified table ${tbl}`);
      }
      const verifiedIdxMap = new Map<string, any>();
      for (const item of verifyObj.schemaVerification.verifiedIndexes || []) {
        verifiedIdxMap.set(`${item.table}.${item.indexName}`, item);
      }
      const expectedMig008Indexes: Array<{ key: string; unique: boolean; columns: string[] }> = [
        { key: 'departments.idx_departments_active_name', unique: false, columns: ['is_active', 'department_name'] },
        { key: 'shift_submission_batches.uq_ssb_dept_rev', unique: true, columns: ['period_ym', 'department_code', 'revision_no'] },
        { key: 'shift_submission_batches.uq_ssb_active_slot', unique: true, columns: ['period_ym', 'department_code', 'active_submission_slot'] },
        { key: 'shift_submission_batches.uq_ssb_idempotency', unique: true, columns: ['idempotency_key'] },
        { key: 'shift_submission_batches.idx_ssb_period_status', unique: false, columns: ['period_ym', 'status', 'processing_status'] },
        { key: 'shift_submission_batches.idx_ssb_dept_period', unique: false, columns: ['department_code', 'period_ym', 'created_at'] },
        { key: 'shift_submission_items.idx_ssi_batch_valid', unique: false, columns: ['batch_id', 'valid', 'row_number'] },
        { key: 'shift_submission_items.idx_ssi_person_date', unique: false, columns: ['person_id', 'work_date'] },
        { key: 'hr_shift_batch_runs.uq_hsbr_idempotency', unique: true, columns: ['idempotency_key'] },
        { key: 'hr_shift_batch_runs.idx_hsbr_period_created', unique: false, columns: ['period_ym', 'created_at'] },
      ];
      for (const spec of expectedMig008Indexes) {
        const entry = verifiedIdxMap.get(spec.key);
        assert.ok(entry, `Case A must include Migration 008 index ${spec.key}`);
        assert.equal(entry.status, 'OK', `Case A index ${spec.key} must have status OK`);
        assert.equal(entry.expectedUnique, spec.unique, `Case A index ${spec.key} expectedUnique mismatch`);
        assert.equal(entry.actualUnique, spec.unique, `Case A index ${spec.key} actualUnique mismatch`);
        assert.deepEqual(entry.actualColumns, spec.columns, `Case A index ${spec.key} column list/order mismatch`);
      }

      // Preflight passes cleanly on exact isolated DB and SQLite schema_version remained unchanged (zero DDL executed)
      const { res: pfRes } = runBoundedIsolatedCli(
        'Scenario16-preflight',
        ['--import', tsxLoaderUrl, preflightCli, '--json'],
        cliEnv,
        0
      );
      const pfObj = JSON.parse(String(pfRes.stdout || '').trim());
      assert.equal(pfObj.ok, true);
      assert.equal(path.resolve(pfObj.effectiveSqlitePath), dbPath);
      assert.deepEqual(pfObj.pendingMigrations, []);
      assert.equal(readSchemaVersion(), schemaVersionBefore, 'Case A must execute ZERO DDL on an already-008 database');
    });

    await t.test('Scenario 17 (Case B): Isolated DB at schema 007 detects Migration 008 pending, applies approved 008 preserving existing rows, strictly verifies tables/columns/indexes (name, column order, unique, no autoindex bypass)', () => {
      const caseBDir = path.join(tmpDir, 'caseB-007-to-008');
      fs.mkdirSync(caseBDir, { recursive: true });
      const dbPath = path.resolve(path.join(caseBDir, 'caseB.sqlite'));
      const envPath = path.resolve(path.join(caseBDir, '.env'));
      fs.writeFileSync(
        envPath,
        [
          'NODE_ENV=test',
          'SAM_ATT_TEST_ISOLATION=true',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          'SAM_ATT_DATA_MODE=REAL',
          `SAM_ATT_SQLITE_PATH=${formatEnvFileValue(dbPath)}`,
          'JWT_SECRET=caseB_isolated_test_secret_minimum_32_bytes_ok',
        ].join('\n') + '\n',
        'utf8'
      );

      const cliEnv = buildIsolatedDatabaseCliEnv({
        envPath,
        dbPath,
        jwtSecret: 'caseB_isolated_test_secret_minimum_32_bytes_ok',
      });

      const tsxLoaderUrl = toEsmImportUrl(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'));
      const migrateCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
      const preflightCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');
      const mig007Dir = path.join(caseBDir, 'migrations_007');
      fs.mkdirSync(mig007Dir, { recursive: true });
      const migFiles001To007 = fs
        .readdirSync(path.resolve(REPO_ROOT, 'database', 'migrations'))
        .filter((f) => f.endsWith('.sql') && !f.startsWith('008_'))
        .sort();
      for (const mf of migFiles001To007) {
        fs.copyFileSync(path.resolve(REPO_ROOT, 'database', 'migrations', mf), path.join(mig007Dir, mf));
      }

      // Initialize DB strictly at schema 007 using isolated 001..007 migrations dir
      const { res: init007 } = runBoundedIsolatedCli(
        'Scenario17-init007',
        [
          '--import',
          tsxLoaderUrl,
          migrateCli,
          `--migrations-dir=${mig007Dir}`,
          `--approved-migrations=${migFiles001To007.join(',')}`,
          '--no-seed',
          '--json',
        ],
        cliEnv,
        0
      );
      const init007Obj = JSON.parse(String(init007.stdout || '').trim());
      assert.equal(path.resolve(init007Obj.effectiveDatabase.sqlitePath), dbPath);
      assert.equal(fs.existsSync(dbPath), true, `Case B isolated SQLite file must exist at ${dbPath}`);

      // Insert sentinel user record into exact isolated caseB.sqlite to guarantee Migration 008 does NOT alter unrelated existing rows
      runBoundedIsolatedCli(
        'Scenario17-seedSentinel',
        [
          '-e',
          `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}); db.prepare("INSERT INTO users (username, password_hash, display_name, role, is_active) VALUES ('sentinel_hr', 'hash_keep_exact', 'Sentinel User', 'RESPONSIBLE_STAFF', 1)").run(); db.close();`,
        ],
        cliEnv,
        0
      );

      // Read-only check detects 008 pending on isolated caseB.sqlite
      const { res: preCheck } = runBoundedIsolatedCli(
        'Scenario17-preCheck',
        ['--import', tsxLoaderUrl, migrateCli, '--check-only'],
        cliEnv,
        0
      );
      const preCheckObj = JSON.parse(String(preCheck.stdout || '').trim());
      assert.equal(path.resolve(preCheckObj.effectiveDatabase.sqlitePath), dbPath);
      assert.deepEqual(preCheckObj.pendingFiles, ['008_department_shift_submissions.sql']);
      assert.equal(preCheckObj.appliedVersions.includes('008'), false);

      // Preflight BEFORE approved migration detects pending 008 (what Stage_Build_Sam_Att.ps1 blocks as DB_SCHEMA_CHANGE_BLOCKED)
      const { res: pfBefore } = runBoundedIsolatedCli(
        'Scenario17-preflightBefore',
        ['--import', tsxLoaderUrl, preflightCli, '--json'],
        cliEnv,
        1
      );
      const pfBeforeObj = JSON.parse(String(pfBefore.stdout || '').trim());
      assert.equal(path.resolve(pfBeforeObj.effectiveSqlitePath), dbPath);
      assert.deepEqual(pfBeforeObj.pendingMigrations, ['008_department_shift_submissions.sql']);

      // Execute ONLY approved Migration 008 (--no-seed)
      const { res: apply008 } = runBoundedIsolatedCli(
        'Scenario17-apply008',
        ['--import', tsxLoaderUrl, migrateCli, '--approved-migrations=008_department_shift_submissions.sql', '--no-seed', '--json'],
        cliEnv,
        0
      );
      const applyObj = JSON.parse(String(apply008.stdout || '').trim());
      assert.equal(applyObj.ok, true);
      assert.equal(path.resolve(applyObj.effectiveDatabase.sqlitePath), dbPath);
      assert.deepEqual(applyObj.migrationResult.applied, ['008_department_shift_submissions.sql']);

      // Post-apply verify-schema & preflight both PASS
      const { res: postVerify } = runBoundedIsolatedCli(
        'Scenario17-postVerify',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        0
      );
      const postVerifyObj = JSON.parse(String(postVerify.stdout || '').trim());
      assert.equal(postVerifyObj.ok, true);
      assert.equal(path.resolve(postVerifyObj.effectiveDatabase.sqlitePath), dbPath);
      assert.ok(postVerifyObj.appliedVersions.includes('008'));
      assert.deepEqual(postVerifyObj.schemaVerification.missingIndexes, []);
      assert.deepEqual(postVerifyObj.schemaVerification.mismatchedIndexes || [], []);

      const { res: pfAfter } = runBoundedIsolatedCli(
        'Scenario17-preflightAfter',
        ['--import', tsxLoaderUrl, preflightCli, '--json'],
        cliEnv,
        0
      );
      const pfAfterObj = JSON.parse(String(pfAfter.stdout || '').trim());
      assert.equal(pfAfterObj.ok, true);
      assert.equal(path.resolve(pfAfterObj.effectiveSqlitePath), dbPath);
      assert.deepEqual(pfAfterObj.pendingMigrations, []);

      // Verify sentinel row preserved intact with default can_submit_department_shift = 0
      const { res: checkSentinel } = runBoundedIsolatedCli(
        'Scenario17-checkSentinel',
        [
          '-e',
          `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}); const row = db.prepare("SELECT username, password_hash, display_name, can_submit_department_shift FROM users WHERE username = 'sentinel_hr'").get(); console.log(JSON.stringify(row)); db.close();`,
        ],
        cliEnv,
        0
      );
      const sentinelRow = JSON.parse(String(checkSentinel.stdout || '').trim());
      assert.equal(sentinelRow.password_hash, 'hash_keep_exact');
      assert.equal(sentinelRow.display_name, 'Sentinel User');
      assert.equal(sentinelRow.can_submit_department_shift, 0);

      const execSqliteOnCaseB = (sql: string) => {
        runBoundedIsolatedCli(
          'Scenario17-execSqlite',
          [
            '-e',
            `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}); db.exec(${JSON.stringify(sql)}); db.close();`,
          ],
          cliEnv,
          0
        );
      };

      // Negative index check 1: dropping a Migration 008 index must cause --verify-schema to FAIL CLOSED (MISSING)
      execSqliteOnCaseB('DROP INDEX idx_ssb_period_status;');
      const { res: verifyAfterDrop } = runBoundedIsolatedCli(
        'Scenario17-negDropIndex',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        1
      );
      const dropVerifyObj = JSON.parse(String(verifyAfterDrop.stdout || '').trim());
      assert.equal(dropVerifyObj.ok, false);
      assert.ok(
        (dropVerifyObj.schemaVerification.missingIndexes || []).includes('shift_submission_batches.idx_ssb_period_status'),
        'missingIndexes must identify dropped shift_submission_batches.idx_ssb_period_status'
      );

      // Negative index check 2: wrong column order on idx_ssb_period_status must FAIL CLOSED (MISMATCH)
      execSqliteOnCaseB(
        'CREATE INDEX idx_ssb_period_status ON shift_submission_batches (status, period_ym, processing_status);'
      );
      const { res: verifyWrongOrder } = runBoundedIsolatedCli(
        'Scenario17-negWrongOrder',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        1
      );
      const wrongOrderObj = JSON.parse(String(verifyWrongOrder.stdout || '').trim());
      assert.equal(wrongOrderObj.ok, false);
      assert.ok(
        (wrongOrderObj.schemaVerification.mismatchedIndexes || []).includes('shift_submission_batches.idx_ssb_period_status'),
        'mismatchedIndexes must identify wrong column order on shift_submission_batches.idx_ssb_period_status'
      );
      // Restore correct idx_ssb_period_status
      execSqliteOnCaseB(
        'DROP INDEX idx_ssb_period_status; CREATE INDEX idx_ssb_period_status ON shift_submission_batches (period_ym, status, processing_status);'
      );

      // Negative index check 3: NON-UNIQUE index masquerading as required UNIQUE index uq_ssb_idempotency must FAIL CLOSED (MISMATCH)
      execSqliteOnCaseB(
        'DROP INDEX uq_ssb_idempotency; CREATE INDEX uq_ssb_idempotency ON shift_submission_batches (idempotency_key);'
      );
      const { res: verifyNonUnique } = runBoundedIsolatedCli(
        'Scenario17-negNonUnique',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        1
      );
      const nonUniqueObj = JSON.parse(String(verifyNonUnique.stdout || '').trim());
      assert.equal(nonUniqueObj.ok, false);
      assert.ok(
        (nonUniqueObj.schemaVerification.mismatchedIndexes || []).includes('shift_submission_batches.uq_ssb_idempotency'),
        'mismatchedIndexes must identify non-unique shift_submission_batches.uq_ssb_idempotency'
      );
      // Restore correct UNIQUE index
      execSqliteOnCaseB(
        'DROP INDEX uq_ssb_idempotency; CREATE UNIQUE INDEX uq_ssb_idempotency ON shift_submission_batches (idempotency_key);'
      );

      // Negative index check 4: SQLite sqlite_autoindex_* must NEVER substitute for an expected named unique index
      const { res: autoIdxCheck } = runBoundedIsolatedCli(
        'Scenario17-negAutoIndex',
        [
          '--import',
          tsxLoaderUrl,
          '-e',
          `import path from 'node:path';
           import { DatabaseSync } from 'node:sqlite';
           import { loadConfig } from './backend/src/config/env.ts';
           import { verifyMigrationSchemaPostApply, closeDatabaseConnections } from './backend/src/database/adapter.ts';
           (async () => {
             const effectivePath = path.resolve(loadConfig().samAttDb.sqlitePath);
             if (effectivePath !== path.resolve(${JSON.stringify(dbPath)})) {
               throw new Error('ISOLATION_MISMATCH: ' + effectivePath);
             }
             const db = new DatabaseSync(${JSON.stringify(dbPath)});
             db.exec('CREATE TABLE IF NOT EXISTS autoindex_neg_probe (code TEXT PRIMARY KEY, val TEXT UNIQUE)');
             db.close();
             const res = await verifyMigrationSchemaPostApply([{
               version: '999',
               filename: '999_autoindex_probe.sql',
               checksum: '0'.repeat(64),
               tablesCreated: ['autoindex_neg_probe'],
               columnsAdded: [],
               indexesExpected: [{ table: 'autoindex_neg_probe', indexName: 'uq_autoindex_neg_probe_val', columns: ['val'], unique: true }],
               affectedTables: ['autoindex_neg_probe'],
               statementCount: 1,
               hasDestructiveStatements: false,
               destructiveWarnings: [],
               summaryText: 'probe',
             }]);
             await closeDatabaseConnections();
             console.log(JSON.stringify(res));
           })();`,
        ],
        cliEnv,
        0
      );
      const autoIdxObj = JSON.parse(String(autoIdxCheck.stdout || '').trim());
      assert.equal(autoIdxObj.ok, false, 'sqlite_autoindex_* MUST NEVER automatically satisfy a required named UNIQUE index');
      assert.ok(
        (autoIdxObj.missingIndexes || []).includes('autoindex_neg_probe.uq_autoindex_neg_probe_val'),
        'Missing named unique index must be reported in missingIndexes even when sqlite_autoindex_* exists on the table'
      );
    });

    await t.test('Scenario 18 (Case C): Migration 008 simulated failure does NOT record version 008, rolls back SQLite DDL atomically, closes connections, and rejects production activation fail-closed', async () => {
      const caseCDir = path.join(tmpDir, 'caseC-mig008-failure');
      fs.mkdirSync(caseCDir, { recursive: true });
      const dbPath = path.resolve(path.join(caseCDir, 'caseC.sqlite'));
      const envPath = path.resolve(path.join(caseCDir, '.env'));
      fs.writeFileSync(
        envPath,
        [
          'NODE_ENV=test',
          'SAM_ATT_TEST_ISOLATION=true',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          'SAM_ATT_DATA_MODE=REAL',
          `SAM_ATT_SQLITE_PATH=${formatEnvFileValue(dbPath)}`,
          'JWT_SECRET=caseC_isolated_test_secret_minimum_32_bytes_ok',
        ].join('\n') + '\n',
        'utf8'
      );

      const cliEnv = buildIsolatedDatabaseCliEnv({
        envPath,
        dbPath,
        jwtSecret: 'caseC_isolated_test_secret_minimum_32_bytes_ok',
      });

      const tsxLoaderUrl = toEsmImportUrl(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'));
      const migrateCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
      const preflightCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');
      const mig007DirC = path.join(caseCDir, 'migrations_007');
      fs.mkdirSync(mig007DirC, { recursive: true });
      const migFiles001To007 = fs
        .readdirSync(path.resolve(REPO_ROOT, 'database', 'migrations'))
        .filter((f) => f.endsWith('.sql') && !f.startsWith('008_'))
        .sort();
      for (const mf of migFiles001To007) {
        fs.copyFileSync(path.resolve(REPO_ROOT, 'database', 'migrations', mf), path.join(mig007DirC, mf));
      }

      const { res: init007 } = runBoundedIsolatedCli(
        'Scenario18-init007',
        [
          '--import',
          tsxLoaderUrl,
          migrateCli,
          `--migrations-dir=${mig007DirC}`,
          `--approved-migrations=${migFiles001To007.join(',')}`,
          '--no-seed',
          '--json',
        ],
        cliEnv,
        0
      );
      const init007Obj = JSON.parse(String(init007.stdout || '').trim());
      assert.equal(path.resolve(init007Obj.effectiveDatabase.sqlitePath), dbPath);
      assert.equal(fs.existsSync(dbPath), true);

      // Confirm pre-failure state on isolated caseC.sqlite: 008 MUST be pending before failure simulation
      const { res: preCheckC } = runBoundedIsolatedCli(
        'Scenario18-preCheck',
        ['--import', tsxLoaderUrl, migrateCli, '--check-only'],
        cliEnv,
        0
      );
      const preCheckCObj = JSON.parse(String(preCheckC.stdout || '').trim());
      assert.equal(path.resolve(preCheckCObj.effectiveDatabase.sqlitePath), dbPath);
      assert.deepEqual(preCheckCObj.pendingFiles, ['008_department_shift_submissions.sql']);
      assert.equal(preCheckCObj.appliedVersions.includes('008'), false);

      // Simulate mid-execution failure on Migration 008 statement 2 via runMigrations({ simulateFailureAtStatement: 2 })
      // NOTE: On SQLite, DDL inside BEGIN IMMEDIATE ... ROLLBACK rolls back atomically.
      // MariaDB DDL causes implicit commits and therefore requires DB backup/restore on partial failure (MariaDB = NOT_VERIFIED here).
      const { res: failRun } = runBoundedIsolatedCli(
        'Scenario18-simFailure',
        [
          '--import',
          tsxLoaderUrl,
          '-e',
          `import path from 'node:path';
           import { loadConfig, reloadEnvConfig } from './backend/src/config/env.ts';
           import { runMigrations, closeDatabaseConnections } from './backend/src/database/adapter.ts';
           (async () => {
             try {
               if (process.env.SAM_ATT_ENV_PATH?.trim()) reloadEnvConfig({ override: false });
               const effectivePath = path.resolve(loadConfig().samAttDb.sqlitePath);
               if (effectivePath !== path.resolve(${JSON.stringify(dbPath)})) {
                 throw new Error('ISOLATION_MISMATCH: ' + effectivePath);
               }
               await runMigrations({ approvedFiles: ['008_department_shift_submissions.sql'], simulateFailureAtStatement: 2, forceRunInProductionCli: true });
               process.exitCode = 0;
             } catch (err) {
               console.error(err instanceof Error ? err.message : String(err));
               process.exitCode = 1;
             } finally {
               await closeDatabaseConnections();
             }
           })();`,
        ],
        cliEnv,
        1
      );
      assert.match(
        String(failRun.stderr || ''),
        /SIMULATED_MIGRATION_STATEMENT_FAILURE/,
        'Scenario 18 must fail specifically on SIMULATED_MIGRATION_STATEMENT_FAILURE'
      );

      // Verify 008 was NOT recorded in schema_migrations and --verify-schema fails closed
      const { res: postFailVerify } = runBoundedIsolatedCli(
        'Scenario18-postFailVerify',
        ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'],
        cliEnv,
        1
      );
      const postFailObj = JSON.parse(String(postFailVerify.stdout || '').trim());
      assert.equal(postFailObj.ok, false);
      assert.equal(path.resolve(postFailObj.effectiveDatabase.sqlitePath), dbPath);
      assert.equal(postFailObj.appliedVersions.includes('008'), false, 'Failed Migration 008 must NEVER be recorded as applied');
      assert.ok(
        (postFailObj.pendingFiles || []).includes('008_department_shift_submissions.sql'),
        'Migration 008 must remain pending after simulated failure'
      );

      // Verify SQLite atomic DDL rollback left zero partial Migration 008 tables on caseC.sqlite
      const { res: inspectTablesC } = runBoundedIsolatedCli(
        'Scenario18-sqliteAtomicRollbackCheck',
        [
          '-e',
          `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(${JSON.stringify(dbPath)}, { readOnly: true }); const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('departments','shift_submission_batches','shift_submission_items','hr_shift_batch_runs')").all(); console.log(JSON.stringify(rows.map(r => r.name))); db.close();`,
        ],
        cliEnv,
        0
      );
      assert.deepEqual(
        JSON.parse(String(inspectTablesC.stdout || '').trim()),
        [],
        'SQLite transactional migration must roll back partial Migration 008 DDL atomically on failure'
      );

      // Verify cli-preflight.ts --json fails closed and stageAndVerifyRelease rejects activation (CANDIDATE_DB_PREFLIGHT_FAILED)
      const { res: pfAfterFail } = runBoundedIsolatedCli(
        'Scenario18-preflightFailClosed',
        ['--import', tsxLoaderUrl, preflightCli, '--json'],
        cliEnv,
        1
      );
      const pfAfterFailObj = JSON.parse(String(pfAfterFail.stdout || '').trim());
      assert.equal(pfAfterFailObj.ok, false);
      assert.equal(path.resolve(pfAfterFailObj.effectiveSqlitePath), dbPath);
      assert.ok(
        (pfAfterFailObj.pendingMigrations || []).includes('008_department_shift_submissions.sql'),
        'Preflight must report Migration 008 still pending after failure'
      );

      const archiveC = path.join(caseCDir, 'caseC.zip');
      fs.writeFileSync(archiveC, 'caseC-zip', 'utf8');
      const commitShaC = 'e956f411b21d8936a250b02c1e7b25967e1f74cb';
      const pkgDirC = path.join(caseCDir, 'pkg');
      const activeAppC = path.join(caseCDir, 'active');
      writeFileEnsureDir(path.join(activeAppC, 'marker.txt'), 'caseC-active-untouched');
      const { policyPath: policyPathC } = createReleasePackageFixture({
        dir: pkgDirC,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-caseC-fail',
        version: '2.1.20',
        commitSha: commitShaC,
        archiveSha256: sha256File(archiveC),
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPathC;
      const policyStatusC = loadApprovedReleasePolicy();
      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            policyStatus: policyStatusC,
            approvedReleaseId: 'rel-caseC-fail',
            stagingRootDir: path.join(caseCDir, 'stage'),
            activeAppDir: activeAppC,
            sourceDirectory: pkgDirC,
            artifactArchivePath: archiveC,
            verifiedSourceCommitSha: commitShaC,
            runCandidateDbPreflight: async () => ({
              ok: Boolean(pfAfterFailObj.ok),
              pendingMigrations: pfAfterFailObj.pendingMigrations || [],
              checksumMismatches: [],
              appliedVersions: pfAfterFailObj.appliedSchemaVersions || [],
              errors: pfAfterFailObj.errors || ['MIGRATION_008_FAILED'],
            }),
          }),
        (err: any) => err?.code === 'CANDIDATE_DB_PREFLIGHT_FAILED'
      );
      assert.equal(fs.readFileSync(path.join(activeAppC, 'marker.txt'), 'utf8'), 'caseC-active-untouched');
    });

    await t.test('Scenario 19 (Cases H & I): Activation / HealthCheck failure automatically rolls back ActiveApp and preserves Config/.env and Certs/*', async () => {
      const samRoot = path.join(tmpDir, 'caseHI-root');
      const activeApp = path.join(samRoot, 'App');
      const configDir = path.join(samRoot, 'Config');
      const certsDir = path.join(samRoot, 'Certs');
      const backupRoot = path.join(tmpDir, 'caseHI-backups');
      const stageRoot = path.join(tmpDir, 'caseHI-stage');
      fs.mkdirSync(activeApp, { recursive: true });
      fs.mkdirSync(configDir, { recursive: true });
      fs.mkdirSync(certsDir, { recursive: true });
      fs.mkdirSync(backupRoot, { recursive: true });

      const prevCommit = 'cd04898cb9d94ca67aaa0c2d880c7da73da8c2c4';
      const newCommit = '0c94bab241edae1fffc51b1723756e770ccdea6e';
      writeFileEnsureDir(path.join(activeApp, 'server.ts'), 'export const version = "previous-stable-cd04898";\n');
      writeFileEnsureDir(
        path.join(activeApp, 'release-manifest.json'),
        JSON.stringify({ version: '2.1.15', commitSha: prevCommit, autoUpdate: false }) + '\n'
      );
      writeFileEnsureDir(path.join(configDir, '.env'), 'SAM_ATT_DB_PASSWORD=Protected#CaseHI\n');
      writeFileEnsureDir(path.join(certsDir, 'server.crt'), 'CERT-CASE-HI\n');
      writeFileEnsureDir(path.join(certsDir, 'server.key'), 'KEY-CASE-HI\n');
      const preEnvSha = sha256File(path.join(configDir, '.env'));
      const preCertSha = sha256File(path.join(certsDir, 'server.crt'));
      const preKeySha = sha256File(path.join(certsDir, 'server.key'));

      const archivePath = path.join(tmpDir, 'caseHI-selfcontained.zip');
      fs.writeFileSync(archivePath, 'caseHI-selfcontained-zip', 'utf8');
      const srcDir = path.join(tmpDir, 'caseHI-src');
      const { policyPath } = createReleasePackageFixture({
        dir: srcDir,
        mode: 'VERIFIED_SELF_CONTAINED',
        releaseId: 'rel-caseHI-hc-fail',
        version: '2.1.19',
        commitSha: newCommit,
        archiveSha256: sha256File(archivePath),
      });
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      const staged = await stageAndVerifyRelease({
        policyStatus,
        approvedReleaseId: 'rel-caseHI-hc-fail',
        stagingRootDir: stageRoot,
        activeAppDir: activeApp,
        sourceDirectory: srcDir,
        artifactArchivePath: archivePath,
        verifiedSourceCommitSha: newCommit,
        runBuildSteps: () => {
          throw new Error('UNEXPECTED_DEV_BUILD');
        },
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006', '007', '008'],
          errors: [],
        }),
      });

      await assert.rejects(
        () =>
          activateVerifiedReleaseFromStaging({
            samAttRootDir: samRoot,
            activeAppDir: activeApp,
            backupRootDir: backupRoot,
            stagedReleaseDir: staged.stagedReleaseDir,
            policyStatus,
            approvedReleaseId: 'rel-caseHI-hc-fail',
            healthCheck: async () => ({
              healthy: false,
              detail: 'Simulated strict /api/Sam_Att/health failure (Case I)',
            }),
          }),
        (err: any) => err?.code === 'ACTIVATION_ROLLED_BACK' && String(err?.message || '').includes('UPDATE_FAILED_ROLLBACK_SUCCESS')
      );

      assert.equal(
        fs.readFileSync(path.join(activeApp, 'server.ts'), 'utf8'),
        'export const version = "previous-stable-cd04898";\n',
        'ActiveApp must be restored to previous stable release'
      );
      assert.equal(sha256File(path.join(configDir, '.env')), preEnvSha);
      assert.equal(sha256File(path.join(certsDir, 'server.crt')), preCertSha);
      assert.equal(sha256File(path.join(certsDir, 'server.key')), preKeySha);
    });

    await t.test('Scenario 20 (V1.0.2): Cross-platform ESM --import URL conversion (Windows drive letters, spaces, Linux) & zero raw filesystem loader paths in backend/tests', () => {
      const pathToFileUrlCompat = pathToFileURL as (p: string, opts?: { windows?: boolean }) => URL;

      // Windows drive letter path
      const winDriveUrl = pathToFileUrlCompat(
        'D:\\a\\Sam_Att-V2-Standalone\\Sam_Att-V2-Standalone\\node_modules\\tsx\\dist\\loader.mjs',
        { windows: true }
      ).href;
      assert.equal(
        winDriveUrl,
        'file:///D:/a/Sam_Att-V2-Standalone/Sam_Att-V2-Standalone/node_modules/tsx/dist/loader.mjs'
      );

      // Windows drive letter path containing spaces
      const winSpaceUrl = pathToFileUrlCompat(
        'C:\\Program Files\\Sam Att V2\\node_modules\\tsx\\dist\\loader.mjs',
        { windows: true }
      ).href;
      assert.equal(
        winSpaceUrl,
        'file:///C:/Program%20Files/Sam%20Att%20V2/node_modules/tsx/dist/loader.mjs'
      );

      // POSIX Linux path containing spaces
      const posixSpaceUrl = pathToFileUrlCompat(
        '/opt/Sam Att/node_modules/tsx/dist/loader.mjs',
        { windows: false }
      ).href;
      assert.equal(posixSpaceUrl, 'file:///opt/Sam%20Att/node_modules/tsx/dist/loader.mjs');

      // Real runtime execution of a loader file inside a directory with spaces using toEsmImportUrl
      const spaceLoaderDir = path.join(tmpDir, 'esm space loader dir');
      fs.mkdirSync(spaceLoaderDir, { recursive: true });
      const spaceLoaderFile = path.join(spaceLoaderDir, 'preload hook.mjs');
      fs.writeFileSync(spaceLoaderFile, 'globalThis.__samAttV102SpaceLoader = "LOADED_OK";\n', 'utf8');
      const spaceRun = spawnSync(
        process.execPath,
        ['--import', toEsmImportUrl(spaceLoaderFile), '-e', 'process.stdout.write(String(globalThis.__samAttV102SpaceLoader || ""));'],
        { cwd: REPO_ROOT, encoding: 'utf8' }
      );
      assert.equal(spaceRun.status, 0, `ESM space-path --import failed: ${spaceRun.stderr}`);
      assert.equal(spaceRun.stdout, 'LOADED_OK');

      // Guard: no test in backend/tests may pass raw filesystem path variable (e.g. tsxLoader) directly to --import or --loader
      const testFiles = fs
        .readdirSync(path.resolve(REPO_ROOT, 'backend', 'tests'))
        .filter((f) => f.endsWith('.ts') || f.endsWith('.mjs') || f.endsWith('.js'));
      for (const tf of testFiles) {
        const src = fs.readFileSync(path.resolve(REPO_ROOT, 'backend', 'tests', tf), 'utf8');
        assert.equal(
          /['"]--(?:import|loader)['"]\s*,\s*tsxLoader\b(?!Url)/i.test(src),
          false,
          `backend/tests/${tf} must never pass raw filesystem path tsxLoader directly to --import/--loader (use pathToFileURL)`
        );
      }
    });

    await t.test('Scenario 21 (V1.0.11): Staging Result JSON Contract truth table, 10 negative fail-closed cases, and PS producer/consumer parity', () => {
      type StagingResultContractPayload = {
        ok?: unknown;
        stagedReleaseDir?: unknown;
        stagedAppDir?: unknown;
        approvedRelease?: unknown;
        commitSha?: unknown;
        artifactSha256?: unknown;
        version?: unknown;
        builtAsSystem?: unknown;
        packageMode?: unknown;
        prebuiltVerified?: unknown;
        selfContained?: unknown;
        metadataVerificationMode?: unknown;
        provenanceVerified?: unknown;
        scannerManifestVerified?: unknown;
        logFilePath?: unknown;
      };

      function validateStagingResultContractTs(
        payload: unknown,
        opts: {
          expectedPackageMode?: string;
          expectedCommitSha?: string;
          expectedArtifactSha256?: string;
          requireProvenanceVerified?: boolean;
          requireScannerManifestVerified?: boolean;
        } = {}
      ): void {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new Error('STAGING_CONTRACT_MISSING_FIELD: payload must be JSON object');
        }
        const obj = payload as Record<string, unknown>;
        const required = [
          'ok',
          'stagedReleaseDir',
          'stagedAppDir',
          'approvedRelease',
          'commitSha',
          'artifactSha256',
          'version',
          'builtAsSystem',
          'packageMode',
          'prebuiltVerified',
          'selfContained',
          'metadataVerificationMode',
          'provenanceVerified',
          'scannerManifestVerified',
          'logFilePath',
        ];
        const missing = required.filter((k) => !Object.prototype.hasOwnProperty.call(obj, k));
        if (missing.length > 0) {
          throw new Error(`STAGING_CONTRACT_MISSING_FIELD: missing ${missing.join(', ')}`);
        }
        for (const bp of ['ok', 'builtAsSystem', 'prebuiltVerified', 'selfContained', 'provenanceVerified', 'scannerManifestVerified']) {
          if (typeof obj[bp] !== 'boolean') {
            throw new Error(`STAGING_CONTRACT_INVALID_BOOL_TYPE: ${bp}`);
          }
        }
        if (obj.ok !== true || obj.builtAsSystem !== false) {
          throw new Error('STAGING_CONTRACT_INTEGRITY_FAILED: ok must be true and builtAsSystem must be false');
        }
        for (const sp of ['stagedReleaseDir', 'stagedAppDir', 'approvedRelease', 'commitSha', 'artifactSha256', 'version', 'packageMode', 'metadataVerificationMode', 'logFilePath']) {
          if (typeof obj[sp] !== 'string' || String(obj[sp]).trim() === '') {
            throw new Error(`STAGING_CONTRACT_MISSING_FIELD: ${sp} must be non-empty string`);
          }
        }
        const mode = String(obj.packageMode);
        if (!['SOURCE_BUILD', 'VERIFIED_PREBUILT', 'VERIFIED_SELF_CONTAINED'].includes(mode)) {
          throw new Error(`STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE: ${mode}`);
        }
        const metaMode = String(obj.metadataVerificationMode);
        if (!['MODERN_AUTHORITATIVE', 'LEGACY_COMPATIBILITY_AUTHORIZED'].includes(metaMode)) {
          throw new Error(`STAGING_CONTRACT_PROVENANCE_FAILED: invalid metadataVerificationMode ${metaMode}`);
        }
        if (mode === 'SOURCE_BUILD' && (obj.prebuiltVerified !== false || obj.selfContained !== false)) {
          throw new Error('STAGING_CONTRACT_CONTRADICTION: SOURCE_BUILD must have prebuiltVerified=false, selfContained=false');
        }
        if (mode === 'VERIFIED_PREBUILT' && (obj.prebuiltVerified !== true || obj.selfContained !== false)) {
          throw new Error('STAGING_CONTRACT_CONTRADICTION: VERIFIED_PREBUILT must have prebuiltVerified=true, selfContained=false');
        }
        if (mode === 'VERIFIED_SELF_CONTAINED' && (obj.prebuiltVerified !== true || obj.selfContained !== true)) {
          throw new Error('STAGING_CONTRACT_CONTRADICTION: VERIFIED_SELF_CONTAINED must have prebuiltVerified=true, selfContained=true');
        }
        const cSha = String(obj.commitSha).trim().toLowerCase();
        const aSha = String(obj.artifactSha256).trim().toLowerCase();
        if (!/^[a-f0-9]{40}$/.test(cSha) || !/^[a-f0-9]{64}$/.test(aSha)) {
          throw new Error('STAGING_CONTRACT_INTEGRITY_FAILED: invalid commitSha or artifactSha256');
        }
        if (opts.requireProvenanceVerified && obj.provenanceVerified !== true) {
          throw new Error('STAGING_CONTRACT_PROVENANCE_FAILED: provenanceVerified must be true');
        }
        if (opts.requireScannerManifestVerified && obj.scannerManifestVerified !== true) {
          throw new Error('STAGING_CONTRACT_PROVENANCE_FAILED: scannerManifestVerified must be true');
        }
        if (opts.expectedPackageMode && mode !== opts.expectedPackageMode) {
          throw new Error('STAGING_CONTRACT_STALE_MISMATCH: packageMode mismatch');
        }
        if (opts.expectedCommitSha && cSha !== opts.expectedCommitSha.trim().toLowerCase()) {
          throw new Error('STAGING_CONTRACT_STALE_MISMATCH: commitSha mismatch');
        }
        if (opts.expectedArtifactSha256 && aSha !== opts.expectedArtifactSha256.trim().toLowerCase()) {
          throw new Error('STAGING_CONTRACT_STALE_MISMATCH: artifactSha256 mismatch');
        }
      }

      const validCommit = '1111111111111111111111111111111111111111';
      const validSha256 = 'a'.repeat(64);
      const makePayload = (overrides: StagingResultContractPayload = {}): Record<string, unknown> => ({
        ok: true,
        stagedReleaseDir: 'C:\\Staging\\rel_1',
        stagedAppDir: 'C:\\Staging\\rel_1\\app',
        approvedRelease: 'rel-v1011',
        commitSha: validCommit,
        artifactSha256: validSha256,
        version: '2.1.18',
        builtAsSystem: false,
        packageMode: 'VERIFIED_SELF_CONTAINED',
        prebuiltVerified: true,
        selfContained: true,
        metadataVerificationMode: 'MODERN_AUTHORITATIVE',
        provenanceVerified: true,
        scannerManifestVerified: true,
        logFilePath: 'C:\\Logs\\stage.log',
        ...overrides,
      });

      // 3 positive classification modes
      assert.doesNotThrow(() =>
        validateStagingResultContractTs(makePayload({ packageMode: 'SOURCE_BUILD', prebuiltVerified: false, selfContained: false }), {
          expectedPackageMode: 'SOURCE_BUILD',
          expectedCommitSha: validCommit,
          expectedArtifactSha256: validSha256,
          requireProvenanceVerified: true,
          requireScannerManifestVerified: true,
        })
      );
      assert.doesNotThrow(() =>
        validateStagingResultContractTs(makePayload({ packageMode: 'VERIFIED_PREBUILT', prebuiltVerified: true, selfContained: false }), {
          expectedPackageMode: 'VERIFIED_PREBUILT',
        })
      );
      assert.doesNotThrow(() =>
        validateStagingResultContractTs(makePayload({ packageMode: 'VERIFIED_SELF_CONTAINED', prebuiltVerified: true, selfContained: true }), {
          expectedPackageMode: 'VERIFIED_SELF_CONTAINED',
        })
      );

      // 10 negative cases
      const missingPkgMode = makePayload();
      delete missingPkgMode.packageMode;
      assert.throws(() => validateStagingResultContractTs(missingPkgMode), /STAGING_CONTRACT_MISSING_FIELD/);

      const missingPb = makePayload();
      delete missingPb.prebuiltVerified;
      assert.throws(() => validateStagingResultContractTs(missingPb), /STAGING_CONTRACT_MISSING_FIELD/);

      const missingSc = makePayload();
      delete missingSc.selfContained;
      assert.throws(() => validateStagingResultContractTs(missingSc), /STAGING_CONTRACT_MISSING_FIELD/);

      assert.throws(() => validateStagingResultContractTs(makePayload({ prebuiltVerified: null })), /STAGING_CONTRACT_INVALID_BOOL_TYPE/);
      assert.throws(() => validateStagingResultContractTs(makePayload({ prebuiltVerified: 'true' })), /STAGING_CONTRACT_INVALID_BOOL_TYPE/);
      assert.throws(
        () => validateStagingResultContractTs(makePayload({ packageMode: 'VERIFIED_SELF_CONTAINED', prebuiltVerified: true, selfContained: false })),
        /STAGING_CONTRACT_CONTRADICTION/
      );
      assert.throws(
        () => validateStagingResultContractTs(makePayload({ packageMode: 'UNKNOWN_MODE' })),
        /STAGING_CONTRACT_UNKNOWN_PACKAGE_MODE/
      );
      assert.throws(() => validateStagingResultContractTs(makePayload({ ok: false })), /STAGING_CONTRACT_INTEGRITY_FAILED/);
      assert.throws(
        () => validateStagingResultContractTs(makePayload({ provenanceVerified: false }), { requireProvenanceVerified: true }),
        /STAGING_CONTRACT_PROVENANCE_FAILED/
      );
      assert.throws(
        () => validateStagingResultContractTs(makePayload({ commitSha: '2'.repeat(40) }), { expectedCommitSha: validCommit }),
        /STAGING_CONTRACT_STALE_MISMATCH/
      );

      // Static PS producer vs consumer parity across repository
      const stagePs1 = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
      const livePs1 = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'Test_Live_Lifecycle_CI.ps1'), 'utf8');
      assert.ok(stagePs1.includes('prebuiltVerified         = [bool]$pkgClassification.IsPrebuilt'));
      assert.ok(stagePs1.includes('selfContained            = [bool]$pkgClassification.IsSelfContained'));
      assert.equal(/stageMeta\w*\s*\.\s*isPrebuilt\b/i.test(livePs1), false, 'Test_Live_Lifecycle_CI.ps1 must never read non-existent isPrebuilt on stage result JSON');
      assert.ok(livePs1.includes('$stageMeta12.prebuiltVerified -is [bool]') && livePs1.includes('Assert-SamAttStagingResultContract'));
    });

    await t.test('Scenario 22 (V1.0.12): WinSW/Node service isolation contract (Cases A..H, PID-reuse CreationUtc, SCM RecordId, Stopped invariant)', () => {
      interface ServiceSnapshotModel {
        serviceName: string;
        exists: boolean;
        serviceStatus: string;
        startMode: string;
        serviceExecutablePath: string;
        winSwProcessId: number;
        winSwProcessCreationUtc: string;
        nodeChildProcessId: number;
        nodeChildIdentities: string;
        configFingerprint: string;
        activeAppManifestSha256: string;
        envFileSha256: string;
        tlsCertSha256: string;
        tlsKeySha256: string;
        httpsPort: number;
        httpsListenerActive: boolean;
        httpsHealthProbed: boolean;
        httpsHealthReady: boolean;
        httpsHealthStatusCode: number;
        latestScmRecordId: number;
      }

      const assertServiceIsolationModel = (
        before: ServiceSnapshotModel,
        after: ServiceSnapshotModel,
        opts: {
          expectedStatus?: string;
          scmEventsSinceBefore?: Array<{ recordId: number; eventId: number }>;
          requireHealthyIfRunning?: boolean;
        } = {}
      ) => {
        const violations: string[] = [];
        if (before.serviceName !== after.serviceName) {
          throw new Error(`SERVICE_ISOLATION_VIOLATION: ServiceName mismatch`);
        }
        if (opts.expectedStatus) {
          if (before.serviceStatus !== opts.expectedStatus) violations.push(`BeforeStatus=${before.serviceStatus}`);
          if (after.serviceStatus !== opts.expectedStatus) violations.push(`AfterStatus=${after.serviceStatus}`);
        }
        if (before.exists !== after.exists) violations.push('ServiceExists changed');
        if (before.serviceStatus !== after.serviceStatus) violations.push('ServiceStatus changed');
        if (before.startMode !== after.startMode) violations.push('StartMode changed');
        if (before.serviceExecutablePath !== after.serviceExecutablePath) violations.push('ServiceExecutablePath changed');
        if (before.winSwProcessId !== after.winSwProcessId) violations.push('WinSWProcessId changed');
        if (before.winSwProcessCreationUtc !== after.winSwProcessCreationUtc) violations.push('WinSWProcessCreationUtc changed');
        if (before.nodeChildProcessId !== after.nodeChildProcessId) violations.push('NodeChildProcessId changed');
        if (before.nodeChildIdentities !== after.nodeChildIdentities) violations.push('NodeChildIdentities changed');
        if (before.configFingerprint !== after.configFingerprint) violations.push('ConfigFingerprint changed');
        if (before.activeAppManifestSha256 !== after.activeAppManifestSha256) violations.push('ActiveAppManifestSha256 changed');
        if (before.envFileSha256 !== after.envFileSha256) violations.push('EnvFileSha256 changed');
        if (before.tlsCertSha256 !== after.tlsCertSha256) violations.push('TlsCertSha256 changed');
        if (before.tlsKeySha256 !== after.tlsKeySha256) violations.push('TlsKeySha256 changed');
        const newScm = (opts.scmEventsSinceBefore || []).filter((e) => e.recordId > before.latestScmRecordId);
        if (newScm.length > 0) violations.push('SERVICE_SCM_TRANSITION_DETECTED');
        if (opts.requireHealthyIfRunning && after.serviceStatus === 'Running') {
          if (after.winSwProcessId <= 0 || after.nodeChildProcessId <= 0 || !after.httpsListenerActive || (after.httpsHealthProbed && (!after.httpsHealthReady || after.httpsHealthStatusCode !== 200))) {
            violations.push('Running service unhealthy');
          }
        }
        if (violations.length > 0) {
          throw new Error(`SERVICE_ISOLATION_VIOLATION: ${violations.join('; ')}`);
        }
        return true;
      };

      const makeSnap = (overrides: Partial<ServiceSnapshotModel> = {}): ServiceSnapshotModel => ({
        serviceName: 'SamAttV2CiLive',
        exists: true,
        serviceStatus: 'Running',
        startMode: 'Auto',
        serviceExecutablePath: '"C:\\Sam_Att\\Service\\WinSW\\SamAttV2CiLive.exe"',
        winSwProcessId: 4120,
        winSwProcessCreationUtc: '2026-12-28T07:00:00.0000000Z',
        nodeChildProcessId: 5120,
        nodeChildIdentities: '5120@2026-12-28T07:00:01.0000000Z',
        configFingerprint: 'c'.repeat(64),
        activeAppManifestSha256: 'd'.repeat(64),
        envFileSha256: 'e'.repeat(64),
        tlsCertSha256: 'f'.repeat(64),
        tlsKeySha256: '9'.repeat(64),
        httpsPort: 14101,
        httpsListenerActive: true,
        httpsHealthProbed: true,
        httpsHealthReady: true,
        httpsHealthStatusCode: 200,
        latestScmRecordId: 500,
        ...overrides,
      });

      // Case A: Running + valid untouched passes
      assert.equal(assertServiceIsolationModel(makeSnap(), makeSnap(), { expectedStatus: 'Running', requireHealthyIfRunning: true }), true);
      // Case B: Stopped remains Stopped, reject implicit start
      const stoppedSnap = makeSnap({ serviceStatus: 'Stopped', winSwProcessId: 0, winSwProcessCreationUtc: '', nodeChildProcessId: 0, nodeChildIdentities: '', httpsListenerActive: false, httpsHealthReady: false, httpsHealthStatusCode: 0 });
      assert.equal(assertServiceIsolationModel(stoppedSnap, { ...stoppedSnap }, { expectedStatus: 'Stopped' }), true);
      assert.throws(() => assertServiceIsolationModel(stoppedSnap, makeSnap(), { expectedStatus: 'Stopped' }), /SERVICE_ISOLATION_VIOLATION/);
      // Case C/D/E/F/G: PID reuse (same PID, new CreationUtc), Node swap, Config/Manifest change, SCM EventLog transition
      assert.throws(() => assertServiceIsolationModel(makeSnap(), makeSnap({ winSwProcessCreationUtc: '2026-12-28T07:01:00.0000000Z' }), { expectedStatus: 'Running' }), /WinSWProcessCreationUtc changed/);
      assert.throws(() => assertServiceIsolationModel(makeSnap(), makeSnap({ nodeChildProcessId: 6120 }), { expectedStatus: 'Running' }), /NodeChildProcessId changed/);
      assert.throws(() => assertServiceIsolationModel(makeSnap(), makeSnap({ configFingerprint: '1'.repeat(64) }), { expectedStatus: 'Running' }), /ConfigFingerprint changed/);
      assert.throws(() => assertServiceIsolationModel(makeSnap(), makeSnap({ activeAppManifestSha256: '2'.repeat(64) }), { expectedStatus: 'Running' }), /ActiveAppManifestSha256 changed/);
      assert.throws(() => assertServiceIsolationModel(makeSnap(), makeSnap(), { expectedStatus: 'Running', scmEventsSinceBefore: [{ recordId: 501, eventId: 7036 }] }), /SERVICE_SCM_TRANSITION_DETECTED/);
      // Case H: Unhealthy precondition rejected
      assert.throws(() => assertServiceIsolationModel(makeSnap({ httpsHealthReady: false, httpsHealthStatusCode: 503 }), makeSnap({ httpsHealthReady: false, httpsHealthStatusCode: 503 }), { expectedStatus: 'Running', requireHealthyIfRunning: true }), /Running service unhealthy/);
    });

    await t.test('Scenario 23 (V1.0.13): Authoritative Migration 008 schema inventory & PowerShell 5.1-compatible TLS fixture handshake contracts', () => {
      const mig008Path = path.resolve(REPO_ROOT, 'database', 'migrations', '008_department_shift_submissions.sql');
      const mig008Impact = parseMigrationSqlFile(mig008Path, '008_department_shift_submissions.sql');

      assert.deepEqual(
        mig008Impact.tablesCreated,
        ['departments', 'shift_submission_batches', 'shift_submission_items', 'hr_shift_batch_runs'],
        'Migration 008 must create exact 4 authoritative tables'
      );
      assert.equal(
        mig008Impact.tablesCreated.includes('department_shift_submissions'),
        false,
        'Phantom table department_shift_submissions must never be expected from Migration 008'
      );
      assert.equal(
        (REQUIRED_PRODUCTION_TABLES as readonly string[]).includes('department_shift_submissions'),
        false,
        'REQUIRED_PRODUCTION_TABLES must not contain phantom department_shift_submissions'
      );
      for (const reqTable of ['departments', 'shift_submission_batches', 'shift_submission_items', 'hr_shift_batch_runs']) {
        assert.ok(
          (REQUIRED_PRODUCTION_TABLES as readonly string[]).includes(reqTable),
          `REQUIRED_PRODUCTION_TABLES must contain Migration 008 table '${reqTable}'`
        );
      }

      const addedCols = mig008Impact.columnsAdded.map((c) => `${c.table}.${c.column}`);
      assert.ok(addedCols.includes('users.can_submit_department_shift'), 'Migration 008 must add users.can_submit_department_shift');

      const expected008Indexes = [
        'idx_departments_active_name',
        'uq_ssb_dept_rev',
        'uq_ssb_active_slot',
        'uq_ssb_idempotency',
        'idx_ssb_period_status',
        'idx_ssb_dept_period',
        'idx_ssi_batch_valid',
        'idx_ssi_person_date',
        'uq_hsbr_idempotency',
        'idx_hsbr_period_created',
      ];
      const parsedIndexNames = mig008Impact.indexesExpected.map((idx) => idx.indexName);
      for (const expectedIdx of expected008Indexes) {
        assert.ok(parsedIndexNames.includes(expectedIdx), `Migration 008 must declare expected index '${expectedIdx}'`);
      }

      // Live Node.js execution of BootstrapRuntime.ps1 TLS generator & verifier scripts
      const bootstrapPs1 = fs.readFileSync(path.resolve(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
      const genMatch = bootstrapPs1.match(/\$certGenJs = @'\r?\n([\s\S]*?)\r?\n'@/);
      const verMatch = bootstrapPs1.match(/\$verifyJs = @'\r?\n([\s\S]*?)\r?\n'@/);
      assert.ok(genMatch && genMatch[1], 'BootstrapRuntime.ps1 must define $certGenJs here-string');
      assert.ok(verMatch && verMatch[1], 'BootstrapRuntime.ps1 must define $verifyJs here-string');

      const s23Dir = fs.mkdtempSync(path.join(tmpDir, 's23 tls space '));
      const genScript = path.join(s23Dir, 'tls gen.js');
      const verScript = path.join(s23Dir, 'tls verify.js');
      fs.writeFileSync(genScript, `${genMatch[1].replace(/\r\n/g, '\n')}\n`, 'utf8');
      fs.writeFileSync(verScript, `${verMatch[1].replace(/\r\n/g, '\n')}\n`, 'utf8');

      const certA = path.join(s23Dir, 'server A.crt');
      const keyA = path.join(s23Dir, 'server A.key');
      const certB = path.join(s23Dir, 'server B.crt');
      const keyB = path.join(s23Dir, 'server B.key');

      const gA = spawnSync(process.execPath, [genScript, certA, keyA], { encoding: 'utf8' });
      assert.equal(gA.status, 0, `TLS generator failed: ${gA.stderr}`);
      assert.ok(gA.stdout.includes('CERT_GENERATED_OK'));

      const gB = spawnSync(process.execPath, [genScript, certB, keyB], { encoding: 'utf8' });
      assert.equal(gB.status, 0, `Second TLS generator failed: ${gB.stderr}`);

      const vA = spawnSync(process.execPath, [verScript, certA, keyA, '--verify-handshake'], { encoding: 'utf8' });
      assert.equal(vA.status, 0, `TLS verifier + handshake failed: ${vA.stdout} ${vA.stderr}`);
      assert.ok(vA.stdout.includes('TLS_FIXTURE_VERIFIED|'));
      assert.ok(vA.stdout.includes('HANDSHAKE=HTTP_200'));

      const certPemA = fs.readFileSync(certA, 'utf8');
      const x509A = new crypto.X509Certificate(certPemA);
      assert.match(x509A.subjectAltName || '', /\bDNS\s*:\s*localhost\b/i, 'Generated certificate must contain DNS:localhost SAN');
      assert.equal(x509A.checkHost('localhost'), 'localhost', 'Generated certificate checkHost("localhost") must pass');

      // Negative: mismatched cert/key + corrupt headers
      const mismatchRes = spawnSync(process.execPath, [verScript, certA, keyB], { encoding: 'utf8' });
      assert.notEqual(mismatchRes.status, 0);
      assert.ok(mismatchRes.stderr.includes('CERT_PRIVATE_KEY_MISMATCH'));

      const badCert = path.join(s23Dir, 'bad.crt');
      fs.writeFileSync(badCert, 'NOT_A_CERT\n', 'utf8');
      const badCertRes = spawnSync(process.execPath, [verScript, badCert, keyA], { encoding: 'utf8' });
      assert.notEqual(badCertRes.status, 0);
      assert.ok(badCertRes.stderr.includes('INVALID_CERT_PEM_HEADER'));

      const badKey = path.join(s23Dir, 'bad.key');
      fs.writeFileSync(badKey, 'NOT_A_KEY\n', 'utf8');
      const badKeyRes = spawnSync(process.execPath, [verScript, certA, badKey], { encoding: 'utf8' });
      assert.notEqual(badKeyRes.status, 0);
      assert.ok(badKeyRes.stderr.includes('INVALID_KEY_PEM_HEADER'));
    });

    await t.test('Scenario 24 (V1.0.14): Targeted LIVE-12 DryRun result contract, secret redaction, and .env / BOUND_PROOF parity', () => {
      const redactDryRunDiagnosticText = (text: string): string => {
        if (!text) return '';
        return text
          .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
          .replace(
            /\b(SAM_ATT_ANCESTRY_PROOF_SECRET|SAM_ATT_DB_PASSWORD|HOSOFFICE_DB_PASSWORD|SCANNER_INGEST_SHARED_TOKEN|JWT_SECRET|GITHUB_TOKEN|GH_TOKEN|password|secret|token|authorization)\b\s*([:=])\s*([^\r\n\s"']+|"[^"]*"|'[^']*')/gi,
            '$1$2***REDACTED***'
          )
          .replace(/\b(github_pat_[A-Za-z0-9_]{10,}|gh[pous]_[A-Za-z0-9_]{10,})\b/gi, '***REDACTED***');
      };

      const requiredChecks = [
        'approvedReleasePolicy',
        'releaseIdAndCommitSha',
        'artifactSha256',
        'archiveStructureAndPathSafety',
        'packageClassification',
        'releaseManifest',
        'buildProvenance',
        'fileIntegrityManifest',
        'distAssets',
        'privateRuntimeAndWinSW',
        'migrationInventoryAndPreflight',
        'lifecycleLockAvailability',
      ] as const;

      const makeChecks = (overrideKey?: string, overrideOk = true, overrideStatus = 'PASS', overrideDetail = 'Verified') => {
        const out: Record<string, { ok: boolean; status: string; detail: string }> = {};
        for (const k of requiredChecks) {
          const st =
            k === 'lifecycleLockAvailability'
              ? 'AVAILABLE'
              : k === 'migrationInventoryAndPreflight'
                ? 'PASS_SCHEMA_UP_TO_DATE'
                : 'PASS';
          out[k] = { ok: true, status: st, detail: 'Verified' };
        }
        if (overrideKey) {
          out[overrideKey] = { ok: overrideOk, status: overrideStatus, detail: overrideDetail };
        }
        return out;
      };

      const assertDryRunContract = (
        proc: { exitCode: number; stdout: string; stderr: string },
        opts: { expectFailure?: boolean; expectedPattern?: RegExp; expectedCommit?: string; expectedMode?: string } = {}
      ) => {
        if (!proc.stdout || !proc.stdout.trim()) {
          throw new Error('EMPTY_DRYRUN_STDOUT: DryRun process emitted empty stdout.');
        }
        let parsed: Record<string, any>;
        try {
          parsed = JSON.parse(proc.stdout.trim());
        } catch (err) {
          throw new Error(`MALFORMED_DRYRUN_JSON: ${(err as Error).message}`);
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('MALFORMED_DRYRUN_JSON: DryRun JSON root must be an object.');
        }
        for (const reqField of [
          'ok',
          'dryRun',
          'readOnlyVerified',
          'allPreconditionsVerified',
          'failedChecks',
          'errorCode',
          'error',
          'targetCommit',
          'packageMode',
          'migrationPlan',
          'checks',
        ]) {
          if (!(reqField in parsed)) {
            throw new Error(`MISSING_MANDATORY_FIELDS: Missing '${reqField}'.`);
          }
        }
        for (const chkKey of requiredChecks) {
          if (!parsed.checks || !(chkKey in parsed.checks)) {
            throw new Error(`MISSING_MANDATORY_CHECK_KEYS: Missing check '${chkKey}'.`);
          }
        }
        if (typeof parsed.ok !== 'boolean' || typeof parsed.dryRun !== 'boolean' || typeof parsed.readOnlyVerified !== 'boolean' || typeof parsed.allPreconditionsVerified !== 'boolean') {
          throw new Error('INVALID_BOOLEAN_TYPE: DryRun flags must be strict booleans.');
        }
        if (!parsed.dryRun) {
          throw new Error('DRYRUN_FLAG_FALSE: dryRun must be true.');
        }

        const safeError = redactDryRunDiagnosticText(String(parsed.error || ''));
        if (opts.expectFailure) {
          if (proc.exitCode === 0) throw new Error('UNEXPECTED_ZERO_EXIT_ON_NEGATIVE');
          if (parsed.ok) throw new Error('UNEXPECTED_OK_TRUE_ON_NEGATIVE');
          if (opts.expectedPattern) {
            const corpus = [parsed.errorCode, safeError, ...(parsed.failedChecks || [])].join(' | ');
            if (!opts.expectedPattern.test(corpus)) {
              throw new Error(`UNEXPECTED_FAILURE_PATTERN: ${corpus}`);
            }
          }
          return { parsed, safeError };
        }

        if (proc.exitCode !== 0) {
          throw new Error(`NON_ZERO_EXIT_CODE: Exit=${proc.exitCode} errorCode=${parsed.errorCode} error=${safeError}`);
        }
        if (!parsed.ok) {
          throw new Error(`FALSE_GREEN_OR_FAILED_OK: errorCode=${parsed.errorCode}`);
        }
        if (!parsed.allPreconditionsVerified) {
          throw new Error('PRECONDITIONS_NOT_VERIFIED');
        }
        if (!parsed.readOnlyVerified) {
          throw new Error('READONLY_NOT_VERIFIED');
        }
        if (Array.isArray(parsed.failedChecks) && parsed.failedChecks.length > 0) {
          throw new Error(`NON_EMPTY_FAILED_CHECKS: ${parsed.failedChecks.join(',')}`);
        }
        for (const ck of requiredChecks) {
          const entry = parsed.checks[ck];
          if (!entry.ok || !entry.status || /^(FAIL|BLOCKED|NOT_RUN|UNREADABLE|LOCKED)/.test(entry.status)) {
            throw new Error(`CHECK_NOT_PASS: ${ck}(${entry.status})`);
          }
        }
        if (opts.expectedCommit && String(parsed.targetCommit).toLowerCase() !== opts.expectedCommit.toLowerCase()) {
          throw new Error(`COMMIT_MISMATCH: ${parsed.targetCommit}`);
        }
        if (opts.expectedMode && parsed.packageMode !== opts.expectedMode) {
          throw new Error(`PACKAGE_MODE_MISMATCH: ${parsed.packageMode}`);
        }
        return { parsed, safeError };
      };

      const validCommit = 'a'.repeat(40);
      const validPayload = {
        ok: true,
        dryRun: true,
        readOnlyVerified: true,
        allPreconditionsVerified: true,
        failedChecks: [],
        errorCode: '',
        error: '',
        targetCommit: validCommit,
        packageMode: 'VERIFIED_SELF_CONTAINED',
        migrationPlan: { currentSchemaVersion: '008', pendingMigrations: [], migration008Status: 'ALREADY_APPLIED' },
        checks: makeChecks(),
      };

      // Positive contract including AVAILABLE & PASS_SCHEMA_UP_TO_DATE statuses
      const posOut = assertDryRunContract(
        { exitCode: 0, stdout: JSON.stringify(validPayload), stderr: '' },
        { expectedCommit: validCommit, expectedMode: 'VERIFIED_SELF_CONTAINED' }
      );
      assert.equal(posOut.parsed.ok, true);

      // Secret redaction check
      const redacted = redactDryRunDiagnosticText(
        'JWT_SECRET=MyJwt999 SCANNER_INGEST_SHARED_TOKEN="MyScan888" ghp_AbCdEfGhIjKlMnOpQrStUvWx'
      );
      assert.equal(redacted.includes('MyJwt999'), false);
      assert.equal(redacted.includes('MyScan888'), false);
      assert.equal(redacted.includes('ghp_AbCdEfGh'), false);

      // Case I: Malformed JSON
      assert.throws(() => assertDryRunContract({ exitCode: 1, stdout: '{broken', stderr: '' }), /MALFORMED_DRYRUN_JSON/);
      // Case J: Non-zero exit with valid failure JSON
      const failPayload = {
        ...validPayload,
        ok: false,
        allPreconditionsVerified: false,
        failedChecks: ['buildProvenance'],
        errorCode: 'PROVENANCE_MISMATCH',
        error: 'JWT_SECRET=SecretLeakInCaseJ mismatch',
        checks: makeChecks('buildProvenance', false, 'FAIL', 'PROVENANCE_MISMATCH: sidecar invalid'),
      };
      assert.throws(
        () => assertDryRunContract({ exitCode: 1, stdout: JSON.stringify(failPayload), stderr: '' }),
        /NON_ZERO_EXIT_CODE/
      );
      const negJ = assertDryRunContract(
        { exitCode: 1, stdout: JSON.stringify(failPayload), stderr: '' },
        { expectFailure: true, expectedPattern: /PROVENANCE_MISMATCH/ }
      );
      assert.equal(negJ.safeError.includes('SecretLeakInCaseJ'), false);
      // Case K: Exit 0 with failed precondition rejected as false green
      assert.throws(
        () => assertDryRunContract({ exitCode: 0, stdout: JSON.stringify(failPayload), stderr: '' }),
        /FALSE_GREEN_OR_FAILED_OK/
      );
      // Case L: Empty stdout / missing fields rejected
      assert.throws(() => assertDryRunContract({ exitCode: 0, stdout: '   ', stderr: '' }), /EMPTY_DRYRUN_STDOUT/);
      assert.throws(
        () => assertDryRunContract({ exitCode: 0, stdout: JSON.stringify({ ok: true, dryRun: true }), stderr: '' }),
        /MISSING_MANDATORY_FIELDS/
      );

      // Live CLI parity reproduction: broken CI #167 .env vs fixed V1.0.14 .env against clean schema-008 SQLite DB
      const s24Dir = fs.mkdtempSync(path.join(tmpDir, 's24-parity-'));
      const migsDir = path.resolve(REPO_ROOT, 'database', 'migrations');
      const tsxLoaderUrl = pathToFileURL(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
      const cliMigratePath = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
      const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
      for (const k of ['NODE_ENV', 'SAM_ATT_DB_ENGINE', 'SAM_ATT_SQLITE_PATH', 'SAM_ATT_DATA_MODE', 'SAM_ATT_TEST_ISOLATION', 'SAM_ATT_ENV_PATH', 'JWT_SECRET', 'SCANNER_INGEST_SHARED_TOKEN']) {
        delete cleanEnv[k];
      }

      const dbPath = path.join(s24Dir, 's24.sqlite').replace(/\\/g, '/');
      const fixedEnvPath = path.join(s24Dir, 'fixed.env');
      fs.writeFileSync(
        fixedEnvPath,
        [
          'NODE_ENV=test',
          'PORT=14125',
          'SAM_ATT_HTTPS_PORT=14125',
          'HOST=127.0.0.1',
          'SAM_ATT_DATA_MODE=REAL',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          `SAM_ATT_SQLITE_PATH=${dbPath}`,
          'SAM_ATT_DB_NAME=samchuk_attendance_v2',
          `JWT_SECRET=${'a'.repeat(48)}`,
          `SCANNER_INGEST_SHARED_TOKEN=${'b'.repeat(48)}`,
        ].join('\n') + '\n',
        'utf8'
      );
      const initFixed = spawnSync(
        process.execPath,
        ['--import', tsxLoaderUrl, cliMigratePath, `--migrations-dir=${migsDir}`, '--no-seed', '--json'],
        { cwd: REPO_ROOT, env: { ...cleanEnv, SAM_ATT_ENV_PATH: fixedEnvPath }, encoding: 'utf8' }
      );
      assert.equal(initFixed.status, 0, `Fixed LIVE-12 .env must initialize schema 008: ${initFixed.stderr}`);

      const chkFixed = spawnSync(
        process.execPath,
        ['--import', tsxLoaderUrl, cliMigratePath, '--check-only', `--migrations-dir=${migsDir}`, '--json'],
        { cwd: REPO_ROOT, env: { ...cleanEnv, SAM_ATT_ENV_PATH: fixedEnvPath }, encoding: 'utf8' }
      );
      assert.equal(chkFixed.status, 0, `Fixed LIVE-12 .env --check-only failed: ${chkFixed.stderr}`);
      const chkObj = JSON.parse(chkFixed.stdout.trim());
      assert.ok(Array.isArray(chkObj.appliedVersions) && chkObj.appliedVersions.includes('008'));
      assert.deepEqual(chkObj.pendingFiles, []);

      // Broken CI #167 .env must fail closed with REAL_MODE_SQLITE_FALLBACK_FORBIDDEN
      const brokenEnvPath = path.join(s24Dir, 'broken_167.env');
      fs.writeFileSync(
        brokenEnvPath,
        [
          'NODE_ENV=production',
          'HTTPS_PORT=14125',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          'SAM_ATT_DATA_MODE=DEMO',
          `SAM_ATT_SQLITE_PATH=${dbPath}`,
          `JWT_SECRET=${'c'.repeat(48)}`,
        ].join('\n') + '\n',
        'utf8'
      );
      const chkBroken = spawnSync(
        process.execPath,
        ['--import', tsxLoaderUrl, cliMigratePath, '--check-only', `--migrations-dir=${migsDir}`, '--json'],
        { cwd: REPO_ROOT, env: { ...cleanEnv, SAM_ATT_ENV_PATH: brokenEnvPath }, encoding: 'utf8' }
      );
      assert.notEqual(chkBroken.status, 0, 'Broken NODE_ENV=production + sqlite_sandbox .env must fail closed');
      assert.match(`${chkBroken.stdout}\n${chkBroken.stderr}`, /REAL_MODE_SQLITE_FALLBACK_FORBIDDEN/);
    });
  } finally {
    if (prevPolicyEnv === undefined) {
      delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    } else {
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicyEnv;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
