import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createBoundForwardAncestryProof,
  verifyBoundForwardAncestryProof,
  verifyForwardUpdateAncestryFailClosed,
} from '../src/modules/deployment/releaseSelection.ts';
import {
  computeBoundedDeployRequestHash,
  loadApprovedReleasePolicy,
  validateBoundedDeployRequestSchema,
  verifyApprovedRollbackTarget,
  type ApprovedReleaseEntry,
  type BoundedDeployRequest,
} from '../src/modules/deployment/releasePolicy.ts';
import {
  diagnoseDeploymentFailure,
  verifyGitHubReleaseAssetMetadata,
} from '../src/modules/deployment/githubUpdateCenter.ts';
import { inspectInstalledReleaseIdentity } from '../src/config/release.ts';

const CURRENT_FILE = fileURLToPath(import.meta.url);
const CURRENT_DIR = path.dirname(CURRENT_FILE);
const REPO_ROOT = path.resolve(CURRENT_DIR, '..', '..');
const CLI_STAGE_PATH = path.join(REPO_ROOT, 'backend', 'src', 'modules', 'deployment', 'cli-stage.ts');
const TSX_LOADER_PATH = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs');
const TSX_LOADER_URL = pathToFileURL(TSX_LOADER_PATH).href;

function resolveRepoRootFromFileUrl(moduleUrl: string, targetPlatform: 'win32' | 'posix'): string {
  const winMode = targetPlatform === 'win32';
  const filePath = (fileURLToPath as (u: string, opts?: { windows?: boolean }) => string)(moduleUrl, {
    windows: winMode,
  });
  const pathImpl = winMode ? path.win32 : path.posix;
  return pathImpl.resolve(pathImpl.dirname(filePath), '..', '..');
}

function runGit(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function createTempHistoryRepo(baseDir: string): {
  repoDir: string;
  olderCommit: string;
  installedCommit: string;
  targetCommit: string;
  divergedCommit: string;
} {
  const repoDir = path.join(baseDir, 'history-repo');
  fs.mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ['init']);
  runGit(repoDir, ['config', 'user.email', 'ci103-test@samatt.local']);
  runGit(repoDir, ['config', 'user.name', 'CI103 Test']);

  fs.writeFileSync(path.join(repoDir, 'ver.txt'), 'v1-older\n', 'utf8');
  runGit(repoDir, ['add', '.']);
  runGit(repoDir, ['commit', '-m', 'older baseline']);
  const olderCommit = runGit(repoDir, ['rev-parse', 'HEAD']).toLowerCase();

  fs.writeFileSync(path.join(repoDir, 'ver.txt'), 'v2-installed\n', 'utf8');
  runGit(repoDir, ['add', '.']);
  runGit(repoDir, ['commit', '-m', 'installed release']);
  const installedCommit = runGit(repoDir, ['rev-parse', 'HEAD']).toLowerCase();

  fs.writeFileSync(path.join(repoDir, 'ver.txt'), 'v3-target\n', 'utf8');
  runGit(repoDir, ['add', '.']);
  runGit(repoDir, ['commit', '-m', 'target release']);
  const targetCommit = runGit(repoDir, ['rev-parse', 'HEAD']).toLowerCase();

  runGit(repoDir, ['checkout', '-b', 'diverged-branch', olderCommit]);
  fs.writeFileSync(path.join(repoDir, 'div.txt'), 'diverged-work\n', 'utf8');
  runGit(repoDir, ['add', '.']);
  runGit(repoDir, ['commit', '-m', 'diverged commit']);
  const divergedCommit = runGit(repoDir, ['rev-parse', 'HEAD']).toLowerCase();

  return { repoDir, olderCommit, installedCommit, targetCommit, divergedCommit };
}

interface CliStageRunResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  error: Error | undefined;
  errorCode: string | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  executable: string;
  cliPath: string;
  cwd: string;
  args: string[];
}

function formatCliStageDiagnostics(res: CliStageRunResult): string {
  const sanitize = (s: string) =>
    s
      .replace(/(JWT_SECRET|SAM_ATT_ANCESTRY_PROOF_SECRET|GITHUB_TOKEN)=([^\s"']+)/gi, '$1=[REDACTED]')
      .slice(-1000);
  return JSON.stringify({
    executable: res.executable,
    cliPath: res.cliPath,
    cwd: res.cwd,
    args: res.args,
    status: res.exitCode,
    signal: res.signal,
    errorCode: res.errorCode,
    errorMessage: res.error ? res.error.message : null,
    durationMs: res.durationMs,
    stdoutTail: sanitize(res.stdout),
    stderrTail: sanitize(res.stderr),
  });
}

function runCliStage(
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
): CliStageRunResult {
  const cwd = options?.cwd ? path.resolve(options.cwd) : REPO_ROOT;
  const fullArgs = ['--import', TSX_LOADER_URL, CLI_STAGE_PATH, ...args];
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    SAM_ATT_TEST_ISOLATION: 'true',
    ...(options?.env || {}),
  };
  const startedAt = Date.now();
  const res = spawnSync(process.execPath, fullArgs, {
    cwd,
    env: childEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: options?.timeoutMs ?? 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const errWithCode = res.error as NodeJS.ErrnoException | undefined;
  return {
    exitCode: res.status,
    signal: res.signal,
    error: res.error,
    errorCode: errWithCode?.code || null,
    durationMs: Date.now() - startedAt,
    stdout: String(res.stdout || '').trim(),
    stderr: String(res.stderr || '').trim(),
    executable: process.execPath,
    cliPath: CLI_STAGE_PATH,
    cwd,
    args: fullArgs,
  };
}

test('HOTFIX #24.4 CI #103 Regression Suite: Provenance Binding, 7-Path Metadata & Fail-Closed Forward-Only Protection', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_ci103_test_'));
  const prevJwtSecret = process.env.JWT_SECRET;
  const testSecret = 'ci103_unit_test_hmac_signing_secret_minimum_32_bytes_valid';

  try {
    const hist = createTempHistoryRepo(tmpDir);
    const validArchiveSha = 'a'.repeat(64);
    const validExeSha = 'e'.repeat(64);

    // -----------------------------------------------------------------------
    // 1. P0-01 PowerShell 5.1 parameter binding contract in Stage_Build_Sam_Att.ps1
    // -----------------------------------------------------------------------
    await t.test('1. Stage_Build_Sam_Att.ps1 allows empty/null ProvenancePath binding and enforces internal validation', () => {
      const stagePs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
      const fnIdx = stagePs1.indexOf('function Assert-SamAttProvenanceAndScannerManifest');
      assert.ok(fnIdx >= 0, 'Assert-SamAttProvenanceAndScannerManifest must exist');
      const fnHeader = stagePs1.slice(fnIdx, fnIdx + 800);
      assert.ok(
        /\[AllowEmptyString\(\)\]\[AllowNull\(\)\]\[string\]\$ProvenancePath\s*=\s*""/.test(fnHeader),
        'ProvenancePath must use [AllowEmptyString()][AllowNull()] to prevent PS 5.1 ParameterArgumentValidationErrorEmptyStringNotAllowed'
      );
      assert.ok(
        !/\[Parameter\(Mandatory\s*=\s*\$true\)\]\[string\]\$ProvenancePath/.test(fnHeader),
        'ProvenancePath must NOT declare bare Mandatory string without AllowEmptyString'
      );
      assert.ok(stagePs1.includes('PROVENANCE_REQUIRED:'));
      assert.ok(stagePs1.includes('PROVENANCE_MALFORMED:'));
      assert.ok(stagePs1.includes('PROVENANCE_MISMATCH:'));
      assert.ok(stagePs1.includes('SCANNER_MANIFEST_REQUIRED:'));
      assert.ok(stagePs1.includes('SCANNER_MANIFEST_MISMATCH:'));
      assert.ok(stagePs1.includes('LEGACY_COMPATIBILITY_AUTHORIZED'));
      assert.ok(stagePs1.includes('MODERN_AUTHORITATIVE'));
    });

    // -----------------------------------------------------------------------
    // 2-11. Modern Authoritative vs Legacy Metadata Verification Contract
    // -----------------------------------------------------------------------
    await t.test('2-11. verifyGitHubReleaseAssetMetadata enforces modern provenance/scanner requirements and explicit legacy compatibility', () => {
      // 2. Modern release missing build-provenance.json -> PROVENANCE_REQUIRED
      const missingProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        provenanceJsonText: null,
      });
      assert.equal(missingProv.ok, false);
      assert.equal(missingProv.errorCode, 'PROVENANCE_REQUIRED');

      // 3. Modern release missing ScannerTimeCli.manifest.json -> SCANNER_MANIFEST_REQUIRED
      const missingScanner = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.targetCommit,
          releasePackageSha256: validArchiveSha,
        }),
        scannerManifestJsonText: null,
      });
      assert.equal(missingScanner.ok, false);
      assert.equal(missingScanner.errorCode, 'SCANNER_MANIFEST_REQUIRED');

      // 4. Malformed build-provenance.json -> PROVENANCE_MALFORMED
      const malformedProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        provenanceJsonText: '{not-valid-json',
      });
      assert.equal(malformedProv.ok, false);
      assert.equal(malformedProv.errorCode, 'PROVENANCE_MALFORMED');

      // 5. Provenance commit mismatch -> PROVENANCE_MISMATCH
      const wrongCommitProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.olderCommit,
          releasePackageSha256: validArchiveSha,
        }),
      });
      assert.equal(wrongCommitProv.ok, false);
      assert.equal(wrongCommitProv.errorCode, 'PROVENANCE_MISMATCH');

      // 6a. Provenance archive SHA mismatch -> PROVENANCE_MISMATCH
      const wrongShaProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        provenanceIsExternal: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.targetCommit,
          releasePackageSha256: 'f'.repeat(64),
        }),
      });
      assert.equal(wrongShaProv.ok, false);
      assert.equal(wrongShaProv.errorCode, 'PROVENANCE_MISMATCH');

      // 6b. External provenance missing archive SHA -> PROVENANCE_MISMATCH
      const missingShaExtProv = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        provenanceIsExternal: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.targetCommit,
        }),
      });
      assert.equal(missingShaExtProv.ok, false);
      assert.equal(missingShaExtProv.errorCode, 'PROVENANCE_MISMATCH');

      // 7. Scanner manifest nested buildProvenance.sourceCommitSha mismatch -> SCANNER_MANIFEST_MISMATCH
      const wrongScannerCommit = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.targetCommit,
          releasePackageSha256: validArchiveSha,
        }),
        scannerManifestJsonText: JSON.stringify({
          buildProvenance: { sourceCommitSha: hist.olderCommit },
          files: [{ path: 'ScannerTimeCli.exe', sha256: validExeSha }],
        }),
      });
      assert.equal(wrongScannerCommit.ok, false);
      assert.equal(wrongScannerCommit.errorCode, 'SCANNER_MANIFEST_MISMATCH');

      // 8. Valid bundled provenance (no outer zip SHA inside bundled JSON) + valid scanner manifest -> PASS
      const validBundled = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        provenanceIsExternal: false,
        provenanceJsonText: JSON.stringify({
          commitSha: hist.targetCommit,
          releaseTag: 'v2.1.38',
        }),
        scannerManifestJsonText: JSON.stringify({
          buildProvenance: { sourceCommitSha: hist.targetCommit },
          files: [{ path: 'ScannerTimeCli.exe', sha256: validExeSha }],
        }),
        expectedReleaseTag: 'v2.1.38',
        expectedScannerCliSha256: validExeSha,
      });
      assert.equal(validBundled.ok, true);
      assert.equal(validBundled.details.metadataVerificationMode, 'MODERN_AUTHORITATIVE');
      assert.equal(validBundled.details.provenanceMatched, true);
      assert.equal(validBundled.details.scannerManifestMatched, true);

      // 9. Valid external provenance (with releasePackageSha256) + sidecar .sha256 + scanner manifest -> PASS
      const validExternal = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        sha256SidecarText: `${validArchiveSha}  Sam_Att_v2.1.38.zip\n`,
        expectedArchiveName: 'Sam_Att_v2.1.38.zip',
        expectedCommitSha: hist.targetCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        provenanceIsExternal: true,
        provenanceJsonText: JSON.stringify({
          sourceCommitSha: hist.targetCommit,
          releasePackageSha256: validArchiveSha,
          releaseTag: 'v2.1.38',
        }),
        scannerManifestJsonText: JSON.stringify({
          buildProvenance: { sourceCommitSha: hist.targetCommit },
          files: [{ path: 'ScannerTimeCli.exe', sha256: validExeSha }],
        }),
        expectedReleaseTag: 'v2.1.38',
        expectedScannerCliSha256: validExeSha,
      });
      assert.equal(validExternal.ok, true);
      assert.equal(validExternal.details.metadataVerificationMode, 'MODERN_AUTHORITATIVE');
      assert.equal(validExternal.details.sidecarMatched, true);

      // 10. Explicitly authorized legacy archive (no ScannerTimeCli in archive) -> LEGACY_COMPATIBILITY_AUTHORIZED
      const validLegacy = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.olderCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
        allowLegacyWithoutMetadata: true,
        hasScannerTimeCliInArchive: false,
      });
      assert.equal(validLegacy.ok, true);
      assert.equal(validLegacy.details.metadataVerificationMode, 'LEGACY_COMPATIBILITY_AUTHORIZED');

      // 11. Legacy archive masquerading with ScannerTimeCli -> fail closed SCANNER_MANIFEST_MISMATCH
      const masqueradeLegacy = verifyGitHubReleaseAssetMetadata({
        expectedSha256: validArchiveSha,
        actualArchiveSha256: validArchiveSha,
        expectedCommitSha: hist.olderCommit,
        requireProvenance: true,
        requireScannerManifest: true,
        releaseCapability: 'LEGACY_PRE_SCANNER_TIME',
        allowLegacyWithoutMetadata: true,
        hasScannerTimeCliInArchive: true,
      });
      assert.equal(masqueradeLegacy.ok, false);
      assert.equal(masqueradeLegacy.errorCode, 'SCANNER_MANIFEST_MISMATCH');
    });

    // -----------------------------------------------------------------------
    // 12. P0-02 7-Path Artifact Resolution & approved-releases.json intact
    // -----------------------------------------------------------------------
    await t.test('12. Stage_Build_Sam_Att.ps1 supports all 7 artifact/metadata resolution paths and approved-releases.json remains untouched', () => {
      const stagePs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
      assert.ok(stagePs1.includes('function Resolve-SamAttLocalMetadataSidecars'));
      assert.ok(stagePs1.includes('${safeRel}_build-provenance.json'));
      assert.ok(stagePs1.includes('${safeRel}_ScannerTimeCli.manifest.json'));
      assert.ok(stagePs1.includes('$baseArtifactDirUrl/build-provenance.json'));
      assert.ok(stagePs1.includes('$baseArtifactDirUrl/ScannerTimeCli.manifest.json'));
      assert.ok(stagePs1.includes('AllowLegacyWithoutExternalMetadata'));

      const approvedJson = JSON.parse(
        fs.readFileSync(path.join(REPO_ROOT, 'approved-releases.json'), 'utf8')
      ) as { autoUpdate: boolean; approvedReleases: unknown[] };
      assert.equal(approvedJson.autoUpdate, false);
      assert.deepEqual(approvedJson.approvedReleases, []);
    });

    // -----------------------------------------------------------------------
    // 13-19. P0-03 Non-.git Fail-Closed Forward-Only Ancestry & Bound Proof Verification
    // -----------------------------------------------------------------------
    await t.test('13-19. BoundForwardAncestryProof and verifyForwardUpdateAncestryFailClosed enforce fail-closed forward-only rules without .git', async () => {
      process.env.JWT_SECRET = testSecret;
      const repoSlug = 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';

      const validProof = createBoundForwardAncestryProof({
        repository: repoSlug,
        installedCommitSha: hist.installedCommit,
        targetCommitSha: hist.targetCommit,
        method: 'GIT_MERGE_BASE',
        secret: testSecret,
      });

      // 13. Non-.git installed app + valid bound proof -> PASS
      const nonGitAppDir = path.join(tmpDir, 'nongit-app');
      fs.mkdirSync(nonGitAppDir, { recursive: true });
      fs.writeFileSync(path.join(nonGitAppDir, 'package.json'), '{"name":"sam-att"}', 'utf8');
      fs.writeFileSync(
        path.join(nonGitAppDir, 'release-manifest.json'),
        JSON.stringify({ version: '2.0.0', commitSha: hist.installedCommit }),
        'utf8'
      );

      const passBound = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.targetCommit,
        targetReleaseCapability: 'SCANNER_TIME_CAPABLE',
        passedProof: validProof,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(passBound.ok, true);
      assert.equal(passBound.relation, 'FORWARD_DESCENDANT');
      assert.equal(passBound.method, 'BOUND_PROOF');

      // 14a. LEGACY_PRE_SCANNER_TIME target -> DOWNGRADE_NOT_ALLOWED
      const legacyBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.olderCommit,
        targetReleaseCapability: 'LEGACY_PRE_SCANNER_TIME',
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(legacyBlock.ok, false);
      assert.equal(legacyBlock.errorCode, 'DOWNGRADE_NOT_ALLOWED');

      // 14b. Older commit (via git history repo) -> DOWNGRADE_NOT_ALLOWED
      const olderBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        gitRepoDir: hist.repoDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.olderCommit,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(olderBlock.ok, false);
      assert.equal(olderBlock.errorCode, 'DOWNGRADE_NOT_ALLOWED');

      // 15. Identical commit without .git -> NO_UPDATE_AVAILABLE
      const sameBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.installedCommit,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(sameBlock.ok, false);
      assert.equal(sameBlock.errorCode, 'NO_UPDATE_AVAILABLE');

      // 16. Diverged commit -> HISTORY_DIVERGED
      const divBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        gitRepoDir: hist.repoDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.divergedCommit,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(divBlock.ok, false);
      assert.equal(divBlock.errorCode, 'HISTORY_DIVERGED');

      // 17. Unprovable ordering without .git, no GitHub compare, no proof -> ORDERING_UNPROVABLE
      const unprovableBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.targetCommit,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(unprovableBlock.ok, false);
      assert.equal(unprovableBlock.errorCode, 'ORDERING_UNPROVABLE');

      // 18a. Missing/corrupt release-manifest.json on existing install -> INVALID_INSTALLATION_IDENTITY
      const corruptAppDir = path.join(tmpDir, 'corrupt-app');
      fs.mkdirSync(corruptAppDir, { recursive: true });
      fs.writeFileSync(path.join(corruptAppDir, 'package.json'), '{"name":"sam-att"}', 'utf8');
      fs.writeFileSync(path.join(corruptAppDir, 'release-manifest.json'), '{broken', 'utf8');
      const corruptBlock = await verifyForwardUpdateAncestryFailClosed({
        appDir: corruptAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.targetCommit,
        passedProof: validProof,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(corruptBlock.ok, false);
      assert.equal(corruptBlock.errorCode, 'INVALID_INSTALLATION_IDENTITY');

      // 18b. Fresh empty AppDir (initial installation) -> ALLOWED cleanly
      const emptyAppDir = path.join(tmpDir, 'fresh-initial-install');
      fs.mkdirSync(emptyAppDir, { recursive: true });
      const initialOk = await verifyForwardUpdateAncestryFailClosed({
        appDir: emptyAppDir,
        allowedRepository: repoSlug,
        targetCommitSha: hist.targetCommit,
        secret: testSecret,
        allowGitHubCompare: false,
      });
      assert.equal(initialOk.ok, true);
      assert.equal(initialOk.initialInstall, true);

      // 19a. Bare boolean true MUST be rejected with INVALID_ANCESTRY_PROOF
      const bareBoolCheck = verifyBoundForwardAncestryProof({
        proof: true,
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        secret: testSecret,
      });
      assert.equal(bareBoolCheck.ok, false);
      assert.equal(bareBoolCheck.errorCode, 'INVALID_ANCESTRY_PROOF');

      // 19b. Tampered signature MUST be rejected with INVALID_ANCESTRY_PROOF
      const tamperedSig = verifyBoundForwardAncestryProof({
        proof: { ...validProof, hmacSignature: '0'.repeat(64) },
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        secret: testSecret,
      });
      assert.equal(tamperedSig.ok, false);
      assert.equal(tamperedSig.errorCode, 'INVALID_ANCESTRY_PROOF');

      // 19c. Wrong targetCommit binding MUST be rejected with INVALID_ANCESTRY_PROOF
      const wrongTargetBind = verifyBoundForwardAncestryProof({
        proof: validProof,
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.divergedCommit,
        secret: testSecret,
      });
      assert.equal(wrongTargetBind.ok, false);
      assert.equal(wrongTargetBind.errorCode, 'INVALID_ANCESTRY_PROOF');

      // 19d. Expired proof MUST be rejected with INVALID_ANCESTRY_PROOF
      const expiredProof = createBoundForwardAncestryProof({
        repository: repoSlug,
        installedCommitSha: hist.installedCommit,
        targetCommitSha: hist.targetCommit,
        method: 'GIT_MERGE_BASE',
        secret: testSecret,
        verifiedAt: new Date(Date.now() - 120 * 60 * 1000).toISOString(),
      });
      const expiredCheck = verifyBoundForwardAncestryProof({
        proof: expiredProof,
        expectedRepository: repoSlug,
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        secret: testSecret,
        maxAgeMs: 1000,
      });
      assert.equal(expiredCheck.ok, false);
      assert.equal(expiredCheck.errorCode, 'INVALID_ANCESTRY_PROOF');

      // 19e. BoundedDeployRequest schema validation rejects bare-boolean ancestryProof and accepts valid signed proof
      const baseReq: Omit<BoundedDeployRequest, 'requestHash'> = {
        schemaVersion: 1,
        requestId: 'req-ci103-001',
        jobId: 'job-ci103-001',
        operation: 'UPDATE',
        approvedReleaseId: 'rel-ci103',
        repository: repoSlug,
        branch: 'main',
        targetCommitSha: hist.targetCommit,
        expectedVersion: '2.0.0',
        expectedArtifactSha256: validArchiveSha,
        snapshotDir: null,
        requestedBy: 'admin',
        requestedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        nonce: crypto.randomBytes(16).toString('hex'),
        ancestryProof: validProof,
      };
      const reqWithHash: BoundedDeployRequest = {
        ...baseReq,
        requestHash: computeBoundedDeployRequestHash(baseReq),
      };
      assert.doesNotThrow(() =>
        validateBoundedDeployRequestSchema(reqWithHash as unknown as Record<string, unknown>)
      );

      const badBoolReq = {
        ...reqWithHash,
        ancestryProof: true,
      };
      assert.throws(() => validateBoundedDeployRequestSchema(badBoolReq), /INVALID_ANCESTRY_PROOF/);
    });

    // -----------------------------------------------------------------------
    // 20. End-to-End cli-stage.ts create-ancestry-proof + verify-ancestry
    // -----------------------------------------------------------------------
    await t.test('20. cli-stage.ts create-ancestry-proof & verify-ancestry execute fail-closed end-to-end', () => {
      const envFile = path.join(tmpDir, 'cli.env');
      fs.writeFileSync(envFile, `JWT_SECRET="${testSecret}"\n`, 'utf8');

      const policyFile = path.join(tmpDir, 'approved-releases.json');
      const policy = {
        schemaVersion: 1,
        autoUpdate: false,
        allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        allowedBranch: 'main',
        updatedAt: new Date().toISOString(),
        approvedReleases: [
          {
            id: 'rel-forward',
            version: '2.0.0',
            releaseTag: 'v2.1.38',
            commitSha: hist.targetCommit,
            artifactSha256: validArchiveSha,
            minSchemaVersion: '006',
            publishedAt: new Date().toISOString(),
            provenance: 'ci103-test',
            notesThai: 'CI #103 forward release test fixture',
            rollbackAllowed: true,
            releaseCapability: 'SCANNER_TIME_CAPABLE',
          } satisfies ApprovedReleaseEntry,
          {
            id: 'rel-older',
            version: '2.0.0',
            releaseTag: 'v2.1.30',
            commitSha: hist.olderCommit,
            artifactSha256: validArchiveSha,
            minSchemaVersion: '006',
            publishedAt: new Date().toISOString(),
            provenance: 'ci103-test',
            notesThai: 'CI #103 older release test fixture',
            rollbackAllowed: true,
            releaseCapability: 'SCANNER_TIME_CAPABLE',
          } satisfies ApprovedReleaseEntry,
        ],
      };
      fs.writeFileSync(policyFile, JSON.stringify(policy, null, 2), 'utf8');

      const proofOut = path.join(tmpDir, 'cli-proof.json');
      const createRes = runCliStage([
        'create-ancestry-proof',
        '--policy',
        policyFile,
        '--installed-commit',
        hist.installedCommit,
        '--target-commit',
        hist.targetCommit,
        '--git-repo-dir',
        hist.repoDir,
        '--env-file',
        envFile,
        '--no-github-compare',
        '--out',
        proofOut,
      ]);
      assert.equal(createRes.error, undefined, `WIN104-05 create-ancestry-proof spawn error: ${formatCliStageDiagnostics(createRes)}`);
      assert.equal(createRes.signal, null, `WIN104-05 create-ancestry-proof unexpected signal: ${formatCliStageDiagnostics(createRes)}`);
      assert.equal(createRes.exitCode, 0, `WIN104-05 create-ancestry-proof failed: ${formatCliStageDiagnostics(createRes)}`);
      assert.ok(fs.existsSync(proofOut));
      const createdJson = JSON.parse(createRes.stdout) as { ok: boolean; boundProof?: { hmacSignature?: string } };
      assert.equal(createdJson.ok, true);
      assert.ok(typeof createdJson.boundProof?.hmacSignature === 'string' && createdJson.boundProof.hmacSignature.length === 64);

      // Creating proof for downgrade MUST fail closed!
      const badCreate = runCliStage([
        'create-ancestry-proof',
        '--policy',
        policyFile,
        '--installed-commit',
        hist.installedCommit,
        '--target-commit',
        hist.olderCommit,
        '--git-repo-dir',
        hist.repoDir,
        '--env-file',
        envFile,
        '--no-github-compare',
      ]);
      assert.equal(badCreate.error, undefined, `Downgrade create probe must exit cleanly without timeout: ${formatCliStageDiagnostics(badCreate)}`);
      assert.equal(badCreate.signal, null);
      assert.equal(typeof badCreate.exitCode, 'number');
      assert.notEqual(badCreate.exitCode, 0);
      assert.ok(badCreate.stderr.includes('DOWNGRADE_NOT_ALLOWED'));

      // Non-.git AppDir verifies bound proof cleanly
      const cliAppDir = path.join(tmpDir, 'cli-nongit-app');
      fs.mkdirSync(cliAppDir, { recursive: true });
      fs.writeFileSync(path.join(cliAppDir, 'package.json'), '{"name":"sam-att"}', 'utf8');
      fs.writeFileSync(
        path.join(cliAppDir, 'release-manifest.json'),
        JSON.stringify({ version: '2.0.0', commitSha: hist.installedCommit }),
        'utf8'
      );

      const verOk = runCliStage([
        'verify-ancestry',
        '--policy',
        policyFile,
        '--app-dir',
        cliAppDir,
        '--release-id',
        'rel-forward',
        '--target-commit',
        hist.targetCommit,
        '--env-file',
        envFile,
        '--proof-file',
        proofOut,
        '--no-github-compare',
      ]);
      assert.equal(verOk.error, undefined, `WIN104-06 verify-ancestry spawn error: ${formatCliStageDiagnostics(verOk)}`);
      assert.equal(verOk.signal, null);
      assert.equal(verOk.exitCode, 0, `WIN104-06 verify-ancestry failed: ${formatCliStageDiagnostics(verOk)}`);
      const verJson = JSON.parse(verOk.stdout) as { ok: boolean; relation: string };
      assert.equal(verJson.ok, true);
      assert.equal(verJson.relation, 'FORWARD_DESCENDANT');

      // Missing proof without .git MUST fail closed with ORDERING_UNPROVABLE
      const verNoProof = runCliStage([
        'verify-ancestry',
        '--policy',
        policyFile,
        '--app-dir',
        cliAppDir,
        '--release-id',
        'rel-forward',
        '--target-commit',
        hist.targetCommit,
        '--env-file',
        envFile,
        '--no-github-compare',
      ]);
      assert.equal(verNoProof.error, undefined);
      assert.equal(verNoProof.signal, null);
      assert.equal(typeof verNoProof.exitCode, 'number');
      assert.notEqual(verNoProof.exitCode, 0);
      assert.ok(verNoProof.stderr.includes('ORDERING_UNPROVABLE'));

      // Tampered proof file MUST fail closed with INVALID_ANCESTRY_PROOF
      const tamperedProofPath = path.join(tmpDir, 'cli-proof-tampered.json');
      const rawProof = JSON.parse(fs.readFileSync(proofOut, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(
        tamperedProofPath,
        JSON.stringify({ ...rawProof, hmacSignature: '0'.repeat(64) }, null, 2),
        'utf8'
      );
      const verTampered = runCliStage([
        'verify-ancestry',
        '--policy',
        policyFile,
        '--app-dir',
        cliAppDir,
        '--release-id',
        'rel-forward',
        '--target-commit',
        hist.targetCommit,
        '--env-file',
        envFile,
        '--proof-file',
        tamperedProofPath,
        '--no-github-compare',
      ]);
      assert.equal(verTampered.error, undefined);
      assert.equal(verTampered.signal, null);
      assert.notEqual(verTampered.exitCode, 0);
      assert.ok(verTampered.stderr.includes('INVALID_ANCESTRY_PROOF'));
    });

    // -----------------------------------------------------------------------
    // 21-22. Entrypoint Parity, Rollback Preservation & Diagnostics Coverage
    // -----------------------------------------------------------------------
    await t.test('21-22. All update/deploy entrypoints enforce Invoke-SamAttForwardAncestryCheck, preserve Rollback, and diagnose CI #103 codes', () => {
      const scriptsToCheck = [
        'scripts/Stage_Build_Sam_Att.ps1',
        'scripts/UpdateWorker.ps1',
        'Deploy_Sam_Att.ps1',
        'Update.ps1',
      ];
      for (const rel of scriptsToCheck) {
        const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        assert.ok(
          content.includes('Invoke-SamAttForwardAncestryCheck'),
          `${rel} must invoke Invoke-SamAttForwardAncestryCheck`
        );
      }

      // Ensure UpdateWorker.ps1 and Update.ps1 no longer contain silent catch {} swallowing around ancestry checks
      const workerPs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'UpdateWorker.ps1'), 'utf8');
      assert.ok(workerPs1.includes('-RequestFilePath $claimedPath'));
      assert.ok(workerPs1.includes('if ($op -eq "ROLLBACK")'), 'Worker ROLLBACK path must be preserved');

      const updatePs1 = fs.readFileSync(path.join(REPO_ROOT, 'Update.ps1'), 'utf8');
      assert.ok(updatePs1.includes('if ($Rollback)'), 'Update.ps1 -Rollback path must be preserved');
      assert.ok(!updatePs1.includes('if ($_.Exception.Message -match \'^DOWNGRADE_NOT_ALLOWED:\') { throw }'));

      const deployPs1 = fs.readFileSync(path.join(REPO_ROOT, 'Deploy_Sam_Att.ps1'), 'utf8');
      assert.ok(deployPs1.includes('-StagedDirPath $canonicalStagedDir'), 'Phase B activation must re-verify ancestry');

      const depDeployPs1 = fs.readFileSync(path.join(REPO_ROOT, 'deployment', 'Deploy_Sam_Att.ps1'), 'utf8');
      assert.ok(depDeployPs1.includes('ORDERING_UNPROVABLE:'));
      assert.ok(depDeployPs1.includes('INVALID_INSTALLATION_IDENTITY:'));

      // Verify all new CI #103 error codes produce specific diagnostics in diagnoseDeploymentFailure
      for (const code of [
        'PROVENANCE_REQUIRED',
        'PROVENANCE_MALFORMED',
        'SCANNER_MANIFEST_REQUIRED',
        'INVALID_INSTALLATION_IDENTITY',
        'ORDERING_UNPROVABLE',
        'HISTORY_DIVERGED',
        'INVALID_ANCESTRY_PROOF',
      ]) {
        const diag = diagnoseDeploymentFailure(1, `ERROR [Step]: ${code}: details`, '');
        assert.equal(diag.errorCode, code, `diagnoseDeploymentFailure must classify ${code}`);
        assert.ok(diag.detectedCause.length > 10, `diagnoseDeploymentFailure must provide Thai cause for ${code}`);
      }
    });

    // -----------------------------------------------------------------------
    // WIN104-01..WIN104-04: Cross-Platform Path Resolution, Unicode/Spaces & .git-free Root
    // -----------------------------------------------------------------------
    await t.test('WIN104-01..04: Cross-platform Windows/Linux path resolution, Spaces/Unicode paths, and .git-free extracted root', () => {
      // WIN104-01: Windows Native Path Resolution (never produces duplicated D:\D:\ drive prefix)
      const winUrl =
        'file:///D:/a/Sam_Att-V2-Standalone/Sam_Att-V2-Standalone/backend/tests/provenance-forward-only.test.ts';
      const resolvedWinRoot = resolveRepoRootFromFileUrl(winUrl, 'win32');
      assert.equal(resolvedWinRoot, 'D:\\a\\Sam_Att-V2-Standalone\\Sam_Att-V2-Standalone');
      assert.equal(/^[A-Za-z]:\\[A-Za-z]:\\/.test(resolvedWinRoot), false);
      const winLoaderUrl = (pathToFileURL as (p: string, opts?: { windows?: boolean }) => URL)(
        path.win32.join(resolvedWinRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
        { windows: true }
      ).href;
      assert.equal(
        winLoaderUrl,
        'file:///D:/a/Sam_Att-V2-Standalone/Sam_Att-V2-Standalone/node_modules/tsx/dist/loader.mjs'
      );

      // Ensure zero tests under backend/tests/ use raw URL pathname or string file-URI concatenation
      const testsDir = path.join(REPO_ROOT, 'backend', 'tests');
      for (const fname of fs.readdirSync(testsDir)) {
        if (!fname.endsWith('.test.ts')) continue;
        const codeLines = fs
          .readFileSync(path.join(testsDir, fname), 'utf8')
          .split(/\r?\n/)
          .filter((line) => !line.trim().startsWith('//') && !line.includes('WIN104-01:'))
          .join('\n');
        assert.equal(
          /new\s+URL\(\s*import\.meta\.url\s*\)\.pathname/.test(codeLines),
          false,
          `WIN104-01: ${fname} must use fileURLToPath instead of URL pathname`
        );
        assert.equal(
          /['"]file:\/\/['"]\s*\+/.test(codeLines),
          false,
          `WIN104-01: ${fname} must use pathToFileURL instead of string file-URI concatenation`
        );
      }

      // WIN104-02: Linux Native Path Resolution
      const linuxUrl = 'file:///app/applet/backend/tests/provenance-forward-only.test.ts';
      const resolvedLinuxRoot = resolveRepoRootFromFileUrl(linuxUrl, 'posix');
      assert.equal(resolvedLinuxRoot, '/app/applet');
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'scripts', 'Stage_Build_Sam_Att.ps1')));
      assert.ok(fs.existsSync(path.join(REPO_ROOT, 'approved-releases.json')));
      assert.ok(fs.existsSync(CLI_STAGE_PATH));
      assert.ok(fs.existsSync(TSX_LOADER_PATH));

      // WIN104-03: Paths containing Spaces and Thai Unicode round-trip cleanly and work with CLI child process
      const winUnicodeUrl =
        'file:///C:/Hospital%20Deploy/%E0%B8%A3%E0%B8%B0%E0%B8%9A%E0%B8%9A%20Sam_Att%20V2/backend/tests/provenance-forward-only.test.ts';
      const winUnicodeRoot = resolveRepoRootFromFileUrl(winUnicodeUrl, 'win32');
      assert.equal(winUnicodeRoot, 'C:\\Hospital Deploy\\ระบบ Sam_Att V2');

      const unicodeBase = path.join(tmpDir, 'ทดสอบ Sam_Att Release (Spaces & Unicode)');
      const unicodeAppDir = path.join(unicodeBase, 'App Dir ไม่มี git');
      fs.mkdirSync(unicodeAppDir, { recursive: true });
      fs.writeFileSync(path.join(unicodeAppDir, 'package.json'), '{"name":"sam-att"}', 'utf8');
      fs.writeFileSync(
        path.join(unicodeAppDir, 'release-manifest.json'),
        JSON.stringify({ version: '2.0.0', commitSha: hist.installedCommit }),
        'utf8'
      );
      const unicodeEnv = path.join(unicodeBase, 'config .env');
      fs.writeFileSync(unicodeEnv, `JWT_SECRET="${testSecret}"\n`, 'utf8');
      const unicodePolicy = path.join(unicodeBase, 'approved releases ทดสอบ.json');
      fs.writeFileSync(
        unicodePolicy,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: new Date().toISOString(),
          approvedReleases: [
            {
              id: 'rel-win104-unicode',
              version: '2.0.0',
              releaseTag: 'v2.1.38',
              commitSha: hist.targetCommit,
              artifactSha256: validArchiveSha,
              minSchemaVersion: '006',
              publishedAt: new Date().toISOString(),
              provenance: 'win104-unicode-test',
              notesThai: 'ทดสอบพาธที่มีช่องว่างและภาษาไทย',
              rollbackAllowed: true,
              releaseCapability: 'SCANNER_TIME_CAPABLE',
            } satisfies ApprovedReleaseEntry,
          ],
        }),
        'utf8'
      );
      const unicodeProofOut = path.join(unicodeBase, 'proof ทดสอบ.json');
      assert.equal(fileURLToPath(pathToFileURL(unicodeProofOut)), unicodeProofOut);

      const uniCreate = runCliStage([
        'create-ancestry-proof',
        '--policy',
        unicodePolicy,
        '--installed-commit',
        hist.installedCommit,
        '--target-commit',
        hist.targetCommit,
        '--git-repo-dir',
        hist.repoDir,
        '--env-file',
        unicodeEnv,
        '--no-github-compare',
        '--out',
        unicodeProofOut,
      ]);
      assert.equal(uniCreate.error, undefined, `WIN104-03 create failed: ${formatCliStageDiagnostics(uniCreate)}`);
      assert.equal(uniCreate.signal, null);
      assert.equal(uniCreate.exitCode, 0, `WIN104-03 create non-zero: ${formatCliStageDiagnostics(uniCreate)}`);

      // WIN104-04: .git-free Extracted Release Root Resolution (explicitly verify zero .git in unicodeAppDir)
      assert.equal(fs.existsSync(path.join(unicodeAppDir, '.git')), false);
      const uniVerify = runCliStage([
        'verify-ancestry',
        '--policy',
        unicodePolicy,
        '--app-dir',
        unicodeAppDir,
        '--release-id',
        'rel-win104-unicode',
        '--target-commit',
        hist.targetCommit,
        '--env-file',
        unicodeEnv,
        '--proof-file',
        unicodeProofOut,
        '--no-github-compare',
      ]);
      assert.equal(uniVerify.error, undefined, `WIN104-04 verify failed: ${formatCliStageDiagnostics(uniVerify)}`);
      assert.equal(uniVerify.signal, null);
      assert.equal(uniVerify.exitCode, 0, `WIN104-04 verify non-zero: ${formatCliStageDiagnostics(uniVerify)}`);
      const uniVerObj = JSON.parse(uniVerify.stdout) as { ok: boolean; relation: string };
      assert.equal(uniVerObj.ok, true);
      assert.equal(uniVerObj.relation, 'FORWARD_DESCENDANT');
    });

    // -----------------------------------------------------------------------
    // WIN106-01..WIN106-12: Gate 7m Canonical Release Manifest & 12-Case Forward-Only Matrix
    // -----------------------------------------------------------------------
    await t.test('WIN106-01..12: Gate 7m canonical release-manifest fixture contract & complete 12-case fail-closed identity/ancestry matrix', () => {
      const envFile106 = path.join(tmpDir, 'win106.env');
      fs.writeFileSync(envFile106, `JWT_SECRET="${testSecret}"\n`, 'utf8');

      const policyDir106 = path.join(tmpDir, 'win106-policy');
      fs.mkdirSync(policyDir106, { recursive: true });
      const policyFile106 = path.join(policyDir106, 'approved-releases.json');
      fs.writeFileSync(
        policyFile106,
        JSON.stringify(
          {
            schemaVersion: 1,
            autoUpdate: false,
            allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            allowedBranch: 'main',
            updatedAt: new Date().toISOString(),
            approvedReleases: [
              {
                id: 'rel-win106-target',
                version: '2.0.0',
                releaseTag: 'v2.1.38',
                commitSha: hist.targetCommit,
                artifactSha256: validArchiveSha,
                minSchemaVersion: '006',
                publishedAt: new Date().toISOString(),
                provenance: 'win106-test',
                notesThai: 'CI #106 forward target',
                rollbackAllowed: true,
                releaseCapability: 'SCANNER_TIME_CAPABLE',
              } satisfies ApprovedReleaseEntry,
              {
                id: 'rel-win106-older',
                version: '2.0.0',
                releaseTag: 'v2.1.30',
                commitSha: hist.olderCommit,
                artifactSha256: validArchiveSha,
                minSchemaVersion: '006',
                publishedAt: new Date().toISOString(),
                provenance: 'win106-test',
                notesThai: 'CI #106 older rollback-approved release',
                rollbackAllowed: true,
                releaseCapability: 'SCANNER_TIME_CAPABLE',
              } satisfies ApprovedReleaseEntry,
              {
                id: 'rel-win106-diverged',
                version: '2.0.0',
                releaseTag: 'v2.1.38-div',
                commitSha: hist.divergedCommit,
                artifactSha256: validArchiveSha,
                minSchemaVersion: '006',
                publishedAt: new Date().toISOString(),
                provenance: 'win106-test',
                notesThai: 'CI #106 diverged release',
                rollbackAllowed: false,
                releaseCapability: 'SCANNER_TIME_CAPABLE',
              } satisfies ApprovedReleaseEntry,
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      const writeCanonicalManifest = (appDir: string, commitSha: string, version = '2.0.0') => {
        const shortSha = commitSha.length >= 8 ? commitSha.slice(0, 8) : commitSha;
        const payload = {
          serviceName: 'Sam_Att V2 Standalone',
          version,
          releaseId: `v${version}-${shortSha}`,
          commitSha,
          buildTimestamp: '2026-12-01T00:00:00.000Z',
          provenance: 'ci106-gate7m-fixture',
        };
        fs.writeFileSync(
          path.join(appDir, 'release-manifest.json'),
          JSON.stringify(payload, null, 2) + '\n',
          'utf8'
        );
      };

      const validProofPath = path.join(tmpDir, 'win106-valid-proof.json');
      const createProofRes = runCliStage([
        'create-ancestry-proof',
        '--policy',
        policyFile106,
        '--installed-commit',
        hist.installedCommit,
        '--target-commit',
        hist.targetCommit,
        '--git-repo-dir',
        hist.repoDir,
        '--env-file',
        envFile106,
        '--no-github-compare',
        '--out',
        validProofPath,
      ]);
      assert.equal(createProofRes.exitCode, 0, `WIN106 create-ancestry-proof failed: ${formatCliStageDiagnostics(createProofRes)}`);

      const appDir = path.join(tmpDir, 'win106-nongit-app');
      fs.mkdirSync(appDir, { recursive: true });
      fs.writeFileSync(path.join(appDir, 'package.json'), '{"name":"sam-att"}\n', 'utf8');

      // WIN106-01: No release-manifest.json on existing non-.git app -> INVALID_INSTALLATION_IDENTITY
      const idNoManifest = inspectInstalledReleaseIdentity(appDir, { requireManifest: true });
      assert.equal(idNoManifest.identityValid, false);
      assert.equal(idNoManifest.errorCode, 'INVALID_INSTALLATION_IDENTITY');
      const r01 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r01.exitCode, 0);
      assert.ok(r01.stderr.includes('INVALID_INSTALLATION_IDENTITY'), `WIN106-01: ${r01.stderr}`);

      // WIN106-02: Incomplete manifest missing version -> INVALID_INSTALLATION_IDENTITY (validator NOT weakened)
      fs.writeFileSync(
        path.join(appDir, 'release-manifest.json'),
        JSON.stringify({ commitSha: hist.targetCommit }) + '\n',
        'utf8'
      );
      const idMissingVersion = inspectInstalledReleaseIdentity(appDir, { requireManifest: true });
      assert.equal(idMissingVersion.identityValid, false);
      assert.equal(idMissingVersion.errorCode, 'INVALID_INSTALLATION_IDENTITY');
      const r02 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r02.exitCode, 0);
      assert.ok(r02.stderr.includes('INVALID_INSTALLATION_IDENTITY'), `WIN106-02: ${r02.stderr}`);

      // WIN106-03: Manifest with invalid commitSha -> INVALID_INSTALLATION_IDENTITY
      writeCanonicalManifest(appDir, 'not-a-valid-commit-sha', '2.0.0');
      const idBadSha = inspectInstalledReleaseIdentity(appDir, { requireManifest: true });
      assert.equal(idBadSha.identityValid, false);
      assert.equal(idBadSha.errorCode, 'INVALID_INSTALLATION_IDENTITY');
      const r03 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r03.exitCode, 0);
      assert.ok(r03.stderr.includes('INVALID_INSTALLATION_IDENTITY'), `WIN106-03: ${r03.stderr}`);

      // WIN106-04: Valid canonical manifest with commitSha == target -> NO_UPDATE_AVAILABLE
      writeCanonicalManifest(appDir, hist.targetCommit, '2.0.0');
      const idSame = inspectInstalledReleaseIdentity(appDir, { requireManifest: true });
      assert.equal(idSame.identityValid, true);
      assert.equal(idSame.version, '2.0.0');
      assert.equal(idSame.commitSha, hist.targetCommit);
      const r04 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r04.exitCode, 0);
      assert.ok(r04.stderr.includes('NO_UPDATE_AVAILABLE'), `WIN106-04: ${r04.stderr}`);

      // WIN106-05: Valid canonical manifest (installed) + bare boolean proof -> INVALID_ANCESTRY_PROOF
      writeCanonicalManifest(appDir, hist.installedCommit, '2.0.0');
      const bareBoolPath = path.join(tmpDir, 'win106-bare-bool.json');
      fs.writeFileSync(bareBoolPath, 'true', 'utf8');
      const r05 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--proof-file', bareBoolPath, '--no-github-compare',
      ]);
      assert.notEqual(r05.exitCode, 0);
      assert.ok(r05.stderr.includes('INVALID_ANCESTRY_PROOF'), `WIN106-05: ${r05.stderr}`);

      // WIN106-06: Valid canonical manifest (installed) + tampered signed proof -> INVALID_ANCESTRY_PROOF
      const tamperedPath = path.join(tmpDir, 'win106-tampered-proof.json');
      const parsedValidProof = JSON.parse(fs.readFileSync(validProofPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(
        tamperedPath,
        JSON.stringify({ ...parsedValidProof, hmacSignature: '0'.repeat(64) }, null, 2) + '\n',
        'utf8'
      );
      const r06 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--proof-file', tamperedPath, '--no-github-compare',
      ]);
      assert.notEqual(r06.exitCode, 0);
      assert.ok(r06.stderr.includes('INVALID_ANCESTRY_PROOF'), `WIN106-06: ${r06.stderr}`);

      // WIN106-07: Valid canonical manifest (installed) + valid signed proof -> FORWARD_DESCENDANT
      const r07 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--proof-file', validProofPath, '--no-github-compare',
      ]);
      assert.equal(r07.exitCode, 0, `WIN106-07: ${formatCliStageDiagnostics(r07)}`);
      const r07Json = JSON.parse(r07.stdout) as { ok: boolean; relation: string };
      assert.equal(r07Json.ok, true);
      assert.equal(r07Json.relation, 'FORWARD_DESCENDANT');

      // WIN106-08: Older target -> DOWNGRADE_NOT_ALLOWED
      const r08 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-older', '--target-commit', hist.olderCommit,
        '--git-repo-dir', hist.repoDir, '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r08.exitCode, 0);
      assert.ok(r08.stderr.includes('DOWNGRADE_NOT_ALLOWED'), `WIN106-08: ${r08.stderr}`);

      // WIN106-09: Diverged commit -> HISTORY_DIVERGED (with git evidence) or ORDERING_UNPROVABLE (without git/proof)
      const r09Git = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-diverged', '--target-commit', hist.divergedCommit,
        '--git-repo-dir', hist.repoDir, '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r09Git.exitCode, 0);
      assert.ok(r09Git.stderr.includes('HISTORY_DIVERGED'), `WIN106-09 (git): ${r09Git.stderr}`);
      const r09NoGit = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-diverged', '--target-commit', hist.divergedCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r09NoGit.exitCode, 0);
      assert.ok(r09NoGit.stderr.includes('ORDERING_UNPROVABLE'), `WIN106-09 (no-git): ${r09NoGit.stderr}`);

      // WIN106-10: Initial install without existing app -> preserved
      const freshDir = path.join(tmpDir, 'win106-fresh-empty-app');
      fs.mkdirSync(freshDir, { recursive: true });
      const r10 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', freshDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.equal(r10.exitCode, 0, `WIN106-10: ${formatCliStageDiagnostics(r10)}`);
      const r10Json = JSON.parse(r10.stdout) as { ok: boolean; initialInstall?: boolean };
      assert.equal(r10Json.ok, true);
      assert.equal(r10Json.initialInstall, true);

      // WIN106-11: Explicit approved rollback -> preserved
      const prevPolicyEnv = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      try {
        delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
        const loadedPolicy = loadApprovedReleasePolicy(policyDir106);
        const rbApproved = verifyApprovedRollbackTarget(
          loadedPolicy,
          hist.olderCommit,
          'rel-win106-older'
        );
        assert.equal(rbApproved.id, 'rel-win106-older');
        assert.equal(rbApproved.rollbackAllowed, true);
      } finally {
        if (prevPolicyEnv === undefined) {
          delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
        } else {
          process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicyEnv;
        }
      }

      // WIN106-12: Non-.git deployment cannot bypass ancestry verification & Gate 7m uses canonical release-manifest helper
      assert.equal(fs.existsSync(path.join(appDir, '.git')), false);
      const r12 = runCliStage([
        'verify-ancestry', '--policy', policyFile106, '--app-dir', appDir,
        '--release-id', 'rel-win106-target', '--target-commit', hist.targetCommit,
        '--env-file', envFile106, '--no-github-compare',
      ]);
      assert.notEqual(r12.exitCode, 0);
      assert.ok(r12.stderr.includes('ORDERING_UNPROVABLE'), `WIN106-12: ${r12.stderr}`);

      const upgradeCiSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
        'utf8'
      );
      const gate7mIdx = upgradeCiSrc.indexOf('Win CI Regression Gate 7m');
      assert.ok(gate7mIdx >= 0, 'WIN106-12: Test_Windows_Upgrade_CI.ps1 must contain Gate 7m');
      const gate7mEndIdx = upgradeCiSrc.indexOf('Regression Gate 7m (7m-01 .. 7m-08)', gate7mIdx);
      assert.ok(gate7mEndIdx > gate7mIdx, 'WIN106-12: Test_Windows_Upgrade_CI.ps1 must contain Gate 7m completion banner');
      const gate7mSlice = upgradeCiSrc.slice(gate7mIdx, gate7mEndIdx + 120);
      assert.ok(gate7mSlice.includes('function Write-Gate7mReleaseManifest'), 'WIN106-12: Gate 7m must define Write-Gate7mReleaseManifest');
      for (const requiredField of ['serviceName', 'version', 'releaseId', 'commitSha', 'buildTimestamp', 'provenance']) {
        assert.ok(gate7mSlice.includes(requiredField), `WIN106-12: Write-Gate7mReleaseManifest must populate canonical field ${requiredField}`);
      }
      for (const marker of ['7m-08a', '7m-08a2', '7m-08a3', '7m-08b', '7m-08c', '7m-08c2', '7m-08d', 'CI103_GATE_7M_PROBE_AST_INVALID']) {
        assert.ok(gate7mSlice.includes(marker), `WIN106-12: Gate 7m must include ${marker}`);
      }
      assert.ok(
        gate7mSlice.includes('Write-Gate7mReleaseManifest -AppDir $nonGitApp -CommitSha $TargetCommit -Version "2.0.0"'),
        'WIN106-12: Gate 7m-08b must write complete canonical release-manifest.json for TargetCommit'
      );
      assert.ok(
        gate7mSlice.includes('Write-Gate7mReleaseManifest -AppDir $nonGitApp -CommitSha $InstalledCommit -Version "2.0.0"'),
        'WIN106-12: Gate 7m-08c/08d must write complete canonical release-manifest.json for InstalledCommit'
      );
    });
  } finally {
    if (prevJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = prevJwtSecret;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
