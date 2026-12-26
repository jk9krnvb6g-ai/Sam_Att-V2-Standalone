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
      assert.ok(upgSrc.includes('BUILD_AS_SYSTEM_FORBIDDEN'), 'Upgrade_Production_Safe.ps1 must refuse NT AUTHORITY\\SYSTEM');
      assert.ok(upgSrc.includes('Invoke-SamAttUpgradeVerifyPrebuiltPackage'), 'Upgrade_Production_Safe.ps1 must provide standalone cd04898 fallback verification');
      assert.ok(upgSrc.includes('Invoke-SamAttForwardAncestryCheck'), 'Upgrade_Production_Safe.ps1 must verify ancestry via installed verifier before extraction');
      assert.ok(upgSrc.includes('Assert-SamAttZipEntriesSafe'), 'Upgrade_Production_Safe.ps1 must scan ZIP entries before Expand-Archive');
      assert.ok(upgSrc.includes('WORKER_ROLLBACK_FAILED'), 'Upgrade_Production_Safe.ps1 must restore worker backup on failure');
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
