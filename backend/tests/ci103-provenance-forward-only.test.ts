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
  resolveAncestryProofSecretContext,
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
  };
  if (options?.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v === undefined) {
        delete childEnv[k];
      } else {
        childEnv[k] = v;
      }
    }
  }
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
        'scripts/migration/Deploy_Sam_Att.ps1',
        'scripts/Update.ps1',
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

      const updatePs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Update.ps1'), 'utf8');
      assert.ok(updatePs1.includes('if ($Rollback)'), 'Update.ps1 -Rollback path must be preserved');
      assert.ok(!updatePs1.includes('if ($_.Exception.Message -match \'^DOWNGRADE_NOT_ALLOWED:\') { throw }'));

      const deployPs1 = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'migration', 'Deploy_Sam_Att.ps1'), 'utf8');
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

    // -----------------------------------------------------------------------
    // WIN107-01..WIN107-14: CI #107 Ancestry Proof Signing Context & Environment Isolation
    // -----------------------------------------------------------------------
    await t.test('WIN107-01..14: Ancestry proof signing context precedence, env restoration, proof immutability, safe diagnostics & fail-closed guarantees', async () => {
      const sha256File = (p: string) =>
        crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toLowerCase();
      const writeCanonical107Manifest = (dir: string, commitSha: string, version = '2.0.0') => {
        fs.writeFileSync(
          path.join(dir, 'release-manifest.json'),
          JSON.stringify(
            {
              serviceName: 'Sam_Att V2 Standalone',
              version,
              releaseId: `v${version}-${commitSha.slice(0, 8)}`,
              commitSha,
              buildTimestamp: '2026-12-10T00:00:00.000Z',
              provenance: 'win107-canonical-fixture',
            },
            null,
            2
          ) + '\n',
          'utf8'
        );
      };

      const win107Dir = path.join(tmpDir, 'win107_suite');
      const nonGitApp = path.join(win107Dir, 'nongit_app');
      fs.mkdirSync(nonGitApp, { recursive: true });
      fs.writeFileSync(path.join(nonGitApp, 'package.json'), '{"name":"sam-att-v2-standalone","version":"2.0.0"}\n', 'utf8');
      writeCanonical107Manifest(nonGitApp, hist.installedCommit, '2.0.0');

      const prodJwtSecret = 'win107_prod_jwt_signing_secret_minimum_32_bytes_valid';
      const foreignJwtSecret = 'win107_foreign_ext_jwt_secret_minimum_32_bytes_diff';
      const dedicatedAncestrySecret = 'win107_dedicated_ancestry_secret_minimum_32_bytes_ok';
      const conflictingProcessJwt = 'win107_conflicting_process_jwt_secret_32_bytes_bad';
      const conflictingProcessAncestry = 'win107_conflicting_process_ancestry_secret_32_bad';

      const prodEnvFile = path.join(win107Dir, 'prod.env');
      const foreignEnvFile = path.join(win107Dir, 'foreign_ext.env');
      const dedicatedEnvFile = path.join(win107Dir, 'dedicated.env');
      const emptyEnvFile = path.join(win107Dir, 'empty.env');
      const missingEnvFile = path.join(win107Dir, 'does_not_exist.env');

      fs.writeFileSync(prodEnvFile, `NODE_ENV=development\nJWT_SECRET="${prodJwtSecret}"\n`, 'utf8');
      fs.writeFileSync(foreignEnvFile, `NODE_ENV=development\nJWT_SECRET="${foreignJwtSecret}"\n`, 'utf8');
      fs.writeFileSync(
        dedicatedEnvFile,
        `JWT_SECRET="${prodJwtSecret}"\nSAM_ATT_ANCESTRY_PROOF_SECRET="${dedicatedAncestrySecret}"\n`,
        'utf8'
      );
      fs.writeFileSync(emptyEnvFile, `NODE_ENV=development\nSAM_ATT_DATA_MODE=DEMO\n`, 'utf8');

      const policy107 = path.join(win107Dir, 'approved-releases.json');
      fs.writeFileSync(
        policy107,
        JSON.stringify(
          {
            schemaVersion: 1,
            autoUpdate: false,
            allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            allowedBranch: 'main',
            updatedAt: '2026-12-10T00:00:00.000Z',
            approvedReleases: [
              {
                id: 'rel-win107-target',
                version: '2.0.0',
                releaseTag: 'v2.0.0-win107',
                commitSha: hist.targetCommit,
                artifactSha256: validArchiveSha,
                minSchemaVersion: '006',
                publishedAt: '2026-12-10T00:00:00.000Z',
                provenance: 'github-actions:win107',
                notesThai: 'WIN107 Forward Target',
                rollbackAllowed: true,
              },
              {
                id: 'rel-win107-older',
                version: '1.9.0',
                releaseTag: 'v1.9.0-win107',
                commitSha: hist.olderCommit,
                artifactSha256: 'b'.repeat(64),
                minSchemaVersion: '006',
                publishedAt: '2026-11-01T00:00:00.000Z',
                provenance: 'github-actions:win107-older',
                notesThai: 'WIN107 Older',
                rollbackAllowed: true,
              },
              {
                id: 'rel-win107-diverged',
                version: '2.0.1',
                releaseTag: 'v2.0.1-win107-div',
                commitSha: hist.divergedCommit,
                artifactSha256: 'c'.repeat(64),
                minSchemaVersion: '006',
                publishedAt: '2026-12-10T00:00:00.000Z',
                provenance: 'github-actions:win107-div',
                notesThai: 'WIN107 Diverged',
                rollbackAllowed: false,
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      // WIN107-01: Same authorized signing context signs and verifies successfully
      const prodProofPath = path.join(win107Dir, 'prod_proof.json');
      const createProd = runCliStage(
        [
          'create-ancestry-proof', '--policy', policy107,
          '--installed-commit', hist.installedCommit, '--target-commit', hist.targetCommit,
          '--git-repo-dir', hist.repoDir, '--env-file', prodEnvFile,
          '--no-github-compare', '--out', prodProofPath,
        ],
        {
          env: {
            JWT_SECRET: undefined,
            SAM_ATT_ANCESTRY_PROOF_SECRET: undefined,
            SAM_ATT_ENV_PATH: undefined,
          },
        }
      );
      assert.equal(createProd.exitCode, 0, `WIN107-01 create failed: ${formatCliStageDiagnostics(createProd)}`);
      const createProdJson = JSON.parse(createProd.stdout) as {
        ok: boolean;
        diagnostics: { signingContextSource: string; explicitEnvFileSupplied: boolean; proofFileSha256: string };
      };
      assert.equal(createProdJson.ok, true);
      assert.equal(createProdJson.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');
      assert.equal(createProdJson.diagnostics.explicitEnvFileSupplied, true);
      const originalProofSha256 = sha256File(prodProofPath);
      assert.equal(createProdJson.diagnostics.proofFileSha256, originalProofSha256);

      const ver01 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        {
          env: {
            JWT_SECRET: undefined,
            SAM_ATT_ANCESTRY_PROOF_SECRET: undefined,
            SAM_ATT_ENV_PATH: undefined,
          },
        }
      );
      assert.equal(ver01.exitCode, 0, `WIN107-01 verify failed: ${formatCliStageDiagnostics(ver01)}`);
      const ver01Json = JSON.parse(ver01.stdout) as {
        ok: boolean;
        relation: string;
        diagnostics: { signingContextSource: string; explicitEnvFileSupplied: boolean; envOverridePresent: boolean; proofFileSha256: string };
      };
      assert.equal(ver01Json.ok, true);
      assert.equal(ver01Json.relation, 'FORWARD_DESCENDANT');
      assert.equal(ver01Json.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');
      assert.equal(ver01Json.diagnostics.explicitEnvFileSupplied, true);
      assert.equal(ver01Json.diagnostics.envOverridePresent, false);
      assert.equal(ver01Json.diagnostics.proofFileSha256, originalProofSha256);

      // WIN107-01b: Dedicated SAM_ATT_ANCESTRY_PROOF_SECRET in explicit env file takes precedence over JWT_SECRET
      const dedicatedProofPath = path.join(win107Dir, 'dedicated_proof.json');
      const createDedicated = runCliStage(
        [
          'create-ancestry-proof', '--policy', policy107,
          '--installed-commit', hist.installedCommit, '--target-commit', hist.targetCommit,
          '--git-repo-dir', hist.repoDir, '--env-file', dedicatedEnvFile,
          '--no-github-compare', '--out', dedicatedProofPath,
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.equal(createDedicated.exitCode, 0, `WIN107-01b create failed: ${formatCliStageDiagnostics(createDedicated)}`);
      const createDedJson = JSON.parse(createDedicated.stdout) as { diagnostics: { signingContextSource: string } };
      assert.equal(createDedJson.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:SAM_ATT_ANCESTRY_PROOF_SECRET');

      const verDedicated = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', dedicatedEnvFile, '--proof-file', dedicatedProofPath, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.equal(verDedicated.exitCode, 0, `WIN107-01b verify failed: ${formatCliStageDiagnostics(verDedicated)}`);

      // WIN107-02: Different signing context rejects proof (INVALID_ANCESTRY_PROOF)
      const ver02 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', foreignEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.notEqual(ver02.exitCode, 0);
      assert.ok(ver02.stderr.includes('INVALID_ANCESTRY_PROOF'), `WIN107-02: ${ver02.stderr}`);
      assert.equal(ver02.stderr.includes(prodJwtSecret), false);
      assert.equal(ver02.stderr.includes(foreignJwtSecret), false);

      // WIN107-03: Explicit env file vs inherited environment precedence & fail-closed when explicit env file lacks secret
      const prevEnvJwt = process.env.JWT_SECRET;
      const prevEnvAnc = process.env.SAM_ATT_ANCESTRY_PROOF_SECRET;
      try {
        process.env.JWT_SECRET = conflictingProcessJwt;
        process.env.SAM_ATT_ANCESTRY_PROOF_SECRET = conflictingProcessAncestry;

        const ctxProdFile = resolveAncestryProofSecretContext(prodEnvFile);
        assert.equal(ctxProdFile.source, 'EXPLICIT_ENV_FILE:JWT_SECRET');
        assert.equal(ctxProdFile.secret, prodJwtSecret);
        assert.equal(ctxProdFile.explicitEnvFileSupplied, true);
        assert.equal(ctxProdFile.envOverridePresent, true);

        const ctxEmptyFile = resolveAncestryProofSecretContext(emptyEnvFile);
        assert.equal(ctxEmptyFile.source, 'EXPLICIT_ENV_FILE_MISSING_OR_INVALID');
        assert.equal(ctxEmptyFile.secret, null, 'WIN107-03: Invalid/empty explicit env file must fail closed, never fall back to process.env');

        const ctxMissingFile = resolveAncestryProofSecretContext(missingEnvFile);
        assert.equal(ctxMissingFile.source, 'EXPLICIT_ENV_FILE_MISSING_OR_INVALID');
        assert.equal(ctxMissingFile.secret, null, 'WIN107-03: Missing explicit env file must fail closed, never fall back to process.env');

        const ctxNoFile = resolveAncestryProofSecretContext(null);
        assert.equal(ctxNoFile.source, 'PROCESS_ENV:SAM_ATT_ANCESTRY_PROOF_SECRET');
        assert.equal(ctxNoFile.secret, conflictingProcessAncestry);
        assert.equal(ctxNoFile.explicitEnvFileSupplied, false);

        delete process.env.SAM_ATT_ANCESTRY_PROOF_SECRET;
        const ctxNoFileJwt = resolveAncestryProofSecretContext(null);
        assert.equal(ctxNoFileJwt.source, 'PROCESS_ENV:JWT_SECRET');
        assert.equal(ctxNoFileJwt.secret, conflictingProcessJwt);
      } finally {
        if (prevEnvJwt === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevEnvJwt;
        if (prevEnvAnc === undefined) delete process.env.SAM_ATT_ANCESTRY_PROOF_SECRET;
        else process.env.SAM_ATT_ANCESTRY_PROOF_SECRET = prevEnvAnc;
      }

      // WIN107-04: Conflicting inherited JWT_SECRET AND exact CI #107 reproduction (NODE_ENV=production + SAM_ATT_ENV_PATH=foreignEnvFile)
      // must NOT break verification when explicit --env-file matches signer!
      const ver04 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        {
          env: {
            NODE_ENV: 'production',
            SAM_ATT_TEST_ISOLATION: 'false',
            SAM_ATT_ENV_PATH: foreignEnvFile,
            JWT_SECRET: conflictingProcessJwt,
            SAM_ATT_ANCESTRY_PROOF_SECRET: undefined,
          },
        }
      );
      assert.equal(ver04.exitCode, 0, `WIN107-04 CI #107 repro must pass: ${formatCliStageDiagnostics(ver04)}`);
      const ver04Json = JSON.parse(ver04.stdout) as {
        ok: boolean;
        relation: string;
        diagnostics: { signingContextSource: string; explicitEnvFileSupplied: boolean; envOverridePresent: boolean };
      };
      assert.equal(ver04Json.ok, true);
      assert.equal(ver04Json.relation, 'FORWARD_DESCENDANT');
      assert.equal(ver04Json.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');
      assert.equal(ver04Json.diagnostics.explicitEnvFileSupplied, true);
      assert.equal(ver04Json.diagnostics.envOverridePresent, true);

      // Also test exact CI #107 reproduction when JWT_SECRET is NOT set in env, only NODE_ENV=production + SAM_ATT_ENV_PATH=foreignEnvFile
      // (which triggers env.ts import-time reloadEnvConfig() loading foreignEnvFile's JWT_SECRET into process.env!)
      const ver04b = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        {
          env: {
            NODE_ENV: 'production',
            SAM_ATT_TEST_ISOLATION: undefined,
            SAM_ATT_ENV_PATH: foreignEnvFile,
            JWT_SECRET: undefined,
            SAM_ATT_ANCESTRY_PROOF_SECRET: undefined,
          },
        }
      );
      assert.equal(ver04b.exitCode, 0, `WIN107-04b env.ts import auto-load repro must pass: ${formatCliStageDiagnostics(ver04b)}`);

      // WIN107-05: Conflicting inherited SAM_ATT_ANCESTRY_PROOF_SECRET must NOT break verification when explicit --env-file matches signer
      const ver05 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        {
          env: {
            NODE_ENV: 'production',
            SAM_ATT_ENV_PATH: foreignEnvFile,
            JWT_SECRET: conflictingProcessJwt,
            SAM_ATT_ANCESTRY_PROOF_SECRET: conflictingProcessAncestry,
          },
        }
      );
      assert.equal(ver05.exitCode, 0, `WIN107-05 conflicting ancestry secret must pass: ${formatCliStageDiagnostics(ver05)}`);
      const ver05Json = JSON.parse(ver05.stdout) as { diagnostics: { signingContextSource: string; envOverridePresent: boolean } };
      assert.equal(ver05Json.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');
      assert.equal(ver05Json.diagnostics.envOverridePresent, true);

      // WIN107-06 & WIN107-07: Environment restoration after nested test sandbox and after intentional failure
      const bootstrapSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
      const sandboxFnStart = bootstrapSrc.indexOf('function Get-SamAttTestSandboxEnvVarNames');
      const sandboxFnEnd = bootstrapSrc.indexOf('function Remove-SamAttSandboxTempDirectorySafe', sandboxFnStart);
      assert.ok(sandboxFnStart >= 0 && sandboxFnEnd > sandboxFnStart);
      const sandboxFnBody = bootstrapSrc.slice(sandboxFnStart, sandboxFnEnd);
      assert.ok(sandboxFnBody.includes('"JWT_SECRET"'), 'WIN107-06: Get-SamAttTestSandboxEnvVarNames must include JWT_SECRET');
      assert.ok(
        sandboxFnBody.includes('"SAM_ATT_ANCESTRY_PROOF_SECRET"'),
        'WIN107-06: Get-SamAttTestSandboxEnvVarNames must include SAM_ATT_ANCESTRY_PROOF_SECRET'
      );

      // Verify JS try/finally restoration on intentional failure
      const snapBeforeErr = {
        jwt: process.env.JWT_SECRET,
        anc: process.env.SAM_ATT_ANCESTRY_PROOF_SECRET,
      };
      let intentionalCaught = false;
      try {
        try {
          process.env.JWT_SECRET = 'temporary_failing_case_jwt_secret_32b';
          process.env.SAM_ATT_ANCESTRY_PROOF_SECRET = 'temporary_failing_case_anc_secret_32b';
          throw new Error('WIN107_INTENTIONAL_FAILURE');
        } finally {
          if (snapBeforeErr.jwt === undefined) delete process.env.JWT_SECRET;
          else process.env.JWT_SECRET = snapBeforeErr.jwt;
          if (snapBeforeErr.anc === undefined) delete process.env.SAM_ATT_ANCESTRY_PROOF_SECRET;
          else process.env.SAM_ATT_ANCESTRY_PROOF_SECRET = snapBeforeErr.anc;
        }
      } catch (e) {
        intentionalCaught = e instanceof Error && e.message === 'WIN107_INTENTIONAL_FAILURE';
      }
      assert.equal(intentionalCaught, true);
      assert.equal(process.env.JWT_SECRET, snapBeforeErr.jwt);
      assert.equal(process.env.SAM_ATT_ANCESTRY_PROOF_SECRET, snapBeforeErr.anc);

      // WIN107-08 & WIN107-09: Original proof remains byte-exact after tampering test; tampered proof remains rejected (timingSafeEqual intact)
      const tampered107Path = path.join(win107Dir, 'tampered_proof.json');
      assert.notEqual(path.resolve(tampered107Path), path.resolve(prodProofPath));
      const prodProofParsed = JSON.parse(fs.readFileSync(prodProofPath, 'utf8')) as Record<string, unknown>;
      fs.writeFileSync(
        tampered107Path,
        JSON.stringify({ ...prodProofParsed, hmacSignature: 'f'.repeat(64) }, null, 2) + '\n',
        'utf8'
      );
      const ver09 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', tampered107Path, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.notEqual(ver09.exitCode, 0);
      assert.ok(ver09.stderr.includes('INVALID_ANCESTRY_PROOF'), `WIN107-09: ${ver09.stderr}`);
      assert.equal(ver09.stderr.includes(prodJwtSecret), false, 'WIN107-09: stderr must never leak raw secret');
      assert.equal(sha256File(prodProofPath), originalProofSha256, 'WIN107-08: original proof SHA-256 must remain byte-exact after tampered proof test');

      const releaseSelectionSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'backend', 'src', 'modules', 'deployment', 'releaseSelection.ts'),
        'utf8'
      );
      assert.ok(releaseSelectionSrc.includes('crypto.timingSafeEqual('), 'WIN107-09: timingSafeEqual must remain intact');

      // WIN107-10 & WIN107-11: Fresh child process passes with safe diagnostics & Test_Windows_Upgrade_CI.ps1 enforces
      // Test 9 finally env restoration BEFORE Gate 7l and Gate 7m + proof immutability checkpoints + Gate 7m START/PASS markers
      const ver10 = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', prodEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.equal(ver10.exitCode, 0, `WIN107-10: ${formatCliStageDiagnostics(ver10)}`);
      const ver10Out = ver10.stdout + ver10.stderr;
      assert.equal(ver10Out.includes(prodJwtSecret), false, 'WIN107-10: diagnostics must never leak raw secret');
      const ver10Json = JSON.parse(ver10.stdout) as {
        ok: boolean;
        diagnostics: {
          signingContextSource: string;
          explicitEnvFileSupplied: boolean;
          envOverridePresent: boolean;
          proofFileSha256: string;
          proofDigest: string;
          canonicalPayloadDigest: string;
          installedCommitSha: string;
          targetCommitSha: string;
          approvedReleaseId: string;
        };
      };
      assert.equal(ver10Json.ok, true);
      assert.equal(ver10Json.diagnostics.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');
      assert.equal(ver10Json.diagnostics.proofFileSha256, originalProofSha256);
      assert.equal(ver10Json.diagnostics.proofDigest, ver10Json.diagnostics.canonicalPayloadDigest);
      assert.equal(ver10Json.diagnostics.installedCommitSha, hist.installedCommit);
      assert.equal(ver10Json.diagnostics.targetCommitSha, hist.targetCommit);
      assert.equal(ver10Json.diagnostics.approvedReleaseId, 'rel-win107-target');

      const upgradeCiSrc107 = fs.readFileSync(
        path.join(REPO_ROOT, 'scripts', 'Test_Windows_Upgrade_CI.ps1'),
        'utf8'
      );
      const idxTest9Pass = upgradeCiSrc107.indexOf('[PASS] Test 9/9:');
      const idxTest9Restore = upgradeCiSrc107.indexOf('Restore-SamAttProcessEnvSnapshot -Snapshot $origRunnerEnvSnap');
      const idxAfterTest9Proof = upgradeCiSrc107.indexOf('Assert-CiAncestryProofUnchanged -StageLabel "AfterTest9ExtendedIsolation"');
      const idxGate7l = upgradeCiSrc107.indexOf('Win CI Consolidation Gate 7l');
      const idxBeforeGate7mProof = upgradeCiSrc107.indexOf('Assert-CiAncestryProofUnchanged -StageLabel "BeforeGate7m"');
      const idxGate7m = upgradeCiSrc107.indexOf('Win CI Regression Gate 7m');
      const idxAfterGate7mProof = upgradeCiSrc107.indexOf('Assert-CiAncestryProofUnchanged -StageLabel "AfterGate7m"');
      assert.ok(
        idxTest9Pass > 0 &&
          idxTest9Restore > idxTest9Pass &&
          idxAfterTest9Proof > idxTest9Restore &&
          idxGate7l > idxAfterTest9Proof &&
          idxBeforeGate7mProof > idxGate7l &&
          idxGate7m > idxBeforeGate7mProof &&
          idxAfterGate7mProof > idxGate7m,
        'WIN107-11: Test 9 finally env restoration and proof immutability guard MUST execute strictly BEFORE Gate 7l and Gate 7m'
      );
      for (const required107Marker of [
        'Assert-CiAncestryProofUnchanged -StageLabel "BeforeStageBuildTest6"',
        'Assert-CiAncestryProofUnchanged -StageLabel "AfterStageBuildTest6"',
        'Assert-CiAncestryProofUnchanged -StageLabel "BeforeTest9ExtendedIsolation"',
        'Nested sandbox restoration check (WIN107-06)',
        '[GATE-7M] START 7m-08d',
        '[GATE-7M] PASS 7m-08d',
        '[GATE-7M] START 7m-08e',
        '[GATE-7M] PASS 7m-08e',
        'ExpectedProofSha256',
      ]) {
        assert.ok(upgradeCiSrc107.includes(required107Marker), `WIN107-10/11: Test_Windows_Upgrade_CI.ps1 missing '${required107Marker}'`);
      }

      // WIN107-12: Source and Clean Extracted Release verification parity (no .git dependency)
      assert.equal(fs.existsSync(path.join(nonGitApp, '.git')), false);
      const cleanParityCheck = await verifyForwardUpdateAncestryFailClosed({
        appDir: nonGitApp,
        targetCommitSha: hist.targetCommit,
        allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        envFilePath: prodEnvFile,
        passedProof: prodProofParsed,
        allowGitHubCompare: false,
      });
      assert.equal(cleanParityCheck.ok, true);
      assert.equal(cleanParityCheck.relation, 'FORWARD_DESCENDANT');
      assert.equal(cleanParityCheck.method, 'BOUND_PROOF');
      assert.equal(cleanParityCheck.diagnostics?.signingContextSource, 'EXPLICIT_ENV_FILE:JWT_SECRET');

      // WIN107-13: Missing signing secret remains fail-closed (ORDERING_UNPROVABLE; never falls back to ephemeral secret)
      const createNoSecret = runCliStage(
        [
          'create-ancestry-proof', '--policy', policy107,
          '--installed-commit', hist.installedCommit, '--target-commit', hist.targetCommit,
          '--git-repo-dir', hist.repoDir, '--env-file', emptyEnvFile,
          '--no-github-compare', '--out', path.join(win107Dir, 'should_not_exist.json'),
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.notEqual(createNoSecret.exitCode, 0);
      assert.ok(createNoSecret.stderr.includes('ORDERING_UNPROVABLE'), `WIN107-13 create: ${createNoSecret.stderr}`);
      assert.equal(fs.existsSync(path.join(win107Dir, 'should_not_exist.json')), false);

      const verNoSecret = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--env-file', emptyEnvFile, '--proof-file', prodProofPath, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.notEqual(verNoSecret.exitCode, 0);
      assert.ok(verNoSecret.stderr.includes('ORDERING_UNPROVABLE'), `WIN107-13 verify (empty env file): ${verNoSecret.stderr}`);

      const verNoEnvAtAll = runCliStage(
        [
          'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
          '--release-id', 'rel-win107-target', '--target-commit', hist.targetCommit,
          '--proof-file', prodProofPath, '--no-github-compare',
        ],
        { env: { JWT_SECRET: undefined, SAM_ATT_ANCESTRY_PROOF_SECRET: undefined, SAM_ATT_ENV_PATH: undefined } }
      );
      assert.notEqual(verNoEnvAtAll.exitCode, 0);
      assert.ok(verNoEnvAtAll.stderr.includes('ORDERING_UNPROVABLE'), `WIN107-13 verify (no secret anywhere): ${verNoEnvAtAll.stderr}`);

      // WIN107-14: Expired, divergent, downgrade, and spoofed proofs remain rejected
      const expired107 = createBoundForwardAncestryProof({
        repository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        installedCommitSha: hist.installedCommit,
        targetCommitSha: hist.targetCommit,
        method: 'GIT_MERGE_BASE',
        verifiedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
        envFilePath: prodEnvFile,
      });
      const checkExpired = verifyBoundForwardAncestryProof({
        proof: expired107,
        expectedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        envFilePath: prodEnvFile,
      });
      assert.equal(checkExpired.ok, false);
      assert.equal(checkExpired.errorCode, 'INVALID_ANCESTRY_PROOF');

      const checkSpoofedRepo = verifyBoundForwardAncestryProof({
        proof: prodProofParsed,
        expectedRepository: 'attacker/evil-fork',
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        envFilePath: prodEnvFile,
      });
      assert.equal(checkSpoofedRepo.ok, false);
      assert.equal(checkSpoofedRepo.errorCode, 'INVALID_ANCESTRY_PROOF');

      const checkUnsigned = verifyBoundForwardAncestryProof({
        proof: { ...prodProofParsed, hmacSignature: null },
        expectedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
        expectedInstalledCommitSha: hist.installedCommit,
        expectedTargetCommitSha: hist.targetCommit,
        envFilePath: prodEnvFile,
      });
      assert.equal(checkUnsigned.ok, false);
      assert.equal(checkUnsigned.errorCode, 'INVALID_ANCESTRY_PROOF');

      const checkDowngrade = runCliStage([
        'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
        '--release-id', 'rel-win107-older', '--target-commit', hist.olderCommit,
        '--git-repo-dir', hist.repoDir, '--env-file', prodEnvFile, '--no-github-compare',
      ]);
      assert.notEqual(checkDowngrade.exitCode, 0);
      assert.ok(checkDowngrade.stderr.includes('DOWNGRADE_NOT_ALLOWED'), `WIN107-14 downgrade: ${checkDowngrade.stderr}`);

      const checkDiverged = runCliStage([
        'verify-ancestry', '--policy', policy107, '--app-dir', nonGitApp,
        '--release-id', 'rel-win107-diverged', '--target-commit', hist.divergedCommit,
        '--git-repo-dir', hist.repoDir, '--env-file', prodEnvFile, '--no-github-compare',
      ]);
      assert.notEqual(checkDiverged.exitCode, 0);
      assert.ok(checkDiverged.stderr.includes('HISTORY_DIVERGED'), `WIN107-14 diverged: ${checkDiverged.stderr}`);
    });

    // -----------------------------------------------------------------------
    // WIN108-01..WIN108-12: CI #108 Sandbox Ephemeral JWT & Nested Env Contract
    // -----------------------------------------------------------------------
    await t.test('WIN108-01..12: Outer & nested sandbox ephemeral JWT contract, scrubbing, restoration, safe diagnostics, and Gate 7l/7m lifecycle', () => {
      const bootstrapSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
      const upgradeCiSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Test_Windows_Upgrade_CI.ps1'), 'utf8');
      const precheckPath = path.join(REPO_ROOT, 'scripts', 'Test_Sandbox_Contract_Precheck_CI.ps1');
      assert.equal(fs.existsSync(precheckPath), true, 'WIN108: scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must exist');
      const precheckBuf = fs.readFileSync(precheckPath);
      assert.equal(
        precheckBuf.length >= 3 && precheckBuf[0] === 0xef && precheckBuf[1] === 0xbb && precheckBuf[2] === 0xbf,
        false,
        'WIN108: scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must have zero UTF-8 BOM'
      );
      const precheckSrc = precheckBuf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(precheckSrc), false, 'WIN108: scripts/Test_Sandbox_Contract_Precheck_CI.ps1 must be 7-bit ASCII');

      // Deterministic JS mirror of New-SamAttIsolatedTestSandbox / Close-SamAttIsolatedTestSandbox
      // exercising the exact contract from scripts/BootstrapRuntime.ps1 against a case-insensitive Windows env table
      const managedNames = [
        'NODE_ENV', 'SAM_ATT_TEST_ISOLATION', 'SAM_ATT_DB_ENGINE', 'SAM_ATT_DATA_MODE',
        'SAM_ATT_DB_HOST', 'SAM_ATT_DB_PORT', 'SAM_ATT_DB_NAME', 'SAM_ATT_DB_USER', 'SAM_ATT_DB_PASSWORD',
        'SAM_ATT_SQLITE_PATH', 'SAM_ATT_ENV_PATH',
        'HOSOFFICE_DB_HOST', 'HOSOFFICE_DB_PORT', 'HOSOFFICE_DB_NAME', 'HOSOFFICE_DB_USER', 'HOSOFFICE_DB_PASSWORD',
        'SAM_ATT_ROOT', 'JWT_SECRET', 'SAM_ATT_ANCESTRY_PROOF_SECRET', 'SCANNER_INGEST_SHARED_TOKEN',
        'SAM_ATT_WEB_UPDATE_ENABLED', 'SAM_ATT_AUTO_MIGRATE', 'GITHUB_TOKEN',
        'SAM_ATT_APPROVED_RELEASES_FILE', 'SAM_ATT_RELEASE_MANIFEST_PATH', 'npm_config_omit', 'NPM_CONFIG_OMIT',
      ];
      const scrubOnlyNames = [
        'SAM_ATT_DB_PORT', 'SAM_ATT_DB_NAME', 'SAM_ATT_DB_USER', 'SAM_ATT_DB_PASSWORD',
        'HOSOFFICE_DB_HOST', 'HOSOFFICE_DB_PORT', 'HOSOFFICE_DB_NAME', 'HOSOFFICE_DB_USER', 'HOSOFFICE_DB_PASSWORD',
        'SAM_ATT_ROOT', 'SAM_ATT_ANCESTRY_PROOF_SECRET', 'GITHUB_TOKEN',
        'SAM_ATT_APPROVED_RELEASES_FILE', 'SAM_ATT_RELEASE_MANIFEST_PATH', 'npm_config_omit', 'NPM_CONFIG_OMIT',
      ];

      class WinCaseInsensitiveEnv {
        private entries = new Map<string, { originalName: string; value: string }>();
        set(name: string, value: string | null) {
          const k = name.toLowerCase();
          if (value === null) {
            this.entries.delete(k);
          } else {
            this.entries.set(k, { originalName: name, value });
          }
        }
        get(name: string): string | null {
          return this.entries.get(name.toLowerCase())?.value ?? null;
        }
        getOriginalKey(name: string): string | null {
          return this.entries.get(name.toLowerCase())?.originalName ?? null;
        }
        dedupeNames(names: string[]): string[] {
          const seen = new Set<string>();
          const out: string[] = [];
          for (const n of names) {
            const k = n.toLowerCase();
            if (!seen.has(k)) {
              seen.add(k);
              out.push(n);
            }
          }
          return out;
        }
        snapshot(names: string[]) {
          const distinct = this.dedupeNames(names);
          const records = distinct.map((n) => {
            const hit = this.entries.get(n.toLowerCase());
            return {
              requestedName: n,
              originalName: hit?.originalName ?? n,
              existed: Boolean(hit),
              value: hit?.value ?? null,
            };
          });
          return { records, restored: false };
        }
        restore(snap: { records: Array<{ requestedName: string; originalName: string; existed: boolean; value: string | null }>; restored: boolean }) {
          if (snap.restored) return;
          for (const rec of snap.records) {
            this.set(rec.requestedName, null);
          }
          for (const rec of snap.records) {
            if (rec.existed && rec.value !== null) {
              this.set(rec.originalName, rec.value);
            }
          }
          snap.restored = true;
        }
      }

      const simRoot = path.join(tmpDir, 'win108_sim');
      fs.mkdirSync(simRoot, { recursive: true });
      const sentinelPath = path.join(simRoot, 'unrelated_sentinel.txt');
      fs.writeFileSync(sentinelPath, 'KEEP_ME', 'utf8');

      const readDotEnvKey = (envFile: string, key: string): string | null => {
        const lines = fs.readFileSync(envFile, 'utf8').split(/\r?\n/);
        for (const raw of lines) {
          const t = raw.trim();
          if (!t || t.startsWith('#')) continue;
          if (t.startsWith(`${key}=`)) {
            const v = t.slice(key.length + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
              return v.slice(1, -1);
            }
            return v;
          }
        }
        return null;
      };

      const formatSafeDiag = (caseId: string, varName: string, expected: string, actual: string, matched: boolean) =>
        `Case=${caseId} Var=${varName} Expected=${expected} Actual=${actual} Match=${matched ? 'True' : 'False'}`;

      const createSimSandbox = (winEnv: WinCaseInsensitiveEnv, prefix: string, preReturnHook?: () => void) => {
        const snap = winEnv.snapshot(managedNames);
        const sbDir = path.join(simRoot, `${prefix}_${crypto.randomBytes(4).toString('hex')}`);
        const sbEnv = path.join(sbDir, 'sandbox.env');
        const sbSql = path.join(sbDir, 'sandbox.sqlite');
        try {
          fs.mkdirSync(sbDir, { recursive: true });
          const ephemeralJwt = crypto.randomBytes(32).toString('hex');
          const ephemeralScanner = crypto.randomBytes(24).toString('hex');
          fs.writeFileSync(
            sbEnv,
            `NODE_ENV=test\nSAM_ATT_DB_ENGINE=sqlite_sandbox\nSAM_ATT_SQLITE_PATH=${sbSql}\nJWT_SECRET=${ephemeralJwt}\nSCANNER_INGEST_SHARED_TOKEN=${ephemeralScanner}\n`,
            'utf8'
          );
          for (const v of scrubOnlyNames) winEnv.set(v, null);
          winEnv.set('NODE_ENV', 'test');
          winEnv.set('SAM_ATT_TEST_ISOLATION', 'true');
          winEnv.set('SAM_ATT_DB_ENGINE', 'sqlite_sandbox');
          winEnv.set('SAM_ATT_DATA_MODE', 'REAL');
          winEnv.set('SAM_ATT_DB_HOST', '127.0.0.1');
          winEnv.set('SAM_ATT_SQLITE_PATH', sbSql);
          winEnv.set('SAM_ATT_ENV_PATH', sbEnv);
          winEnv.set('JWT_SECRET', ephemeralJwt);
          winEnv.set('SCANNER_INGEST_SHARED_TOKEN', ephemeralScanner);
          winEnv.set('SAM_ATT_WEB_UPDATE_ENABLED', 'false');
          winEnv.set('SAM_ATT_AUTO_MIGRATE', 'false');
          if (preReturnHook) preReturnHook();
          return { sbDir, sbEnv, sbSql, snap, closed: false };
        } catch (err) {
          winEnv.restore(snap);
          fs.rmSync(sbDir, { recursive: true, force: true });
          throw err;
        }
      };

      const closeSimSandbox = (
        winEnv: WinCaseInsensitiveEnv,
        sb: { sbDir: string; snap: ReturnType<WinCaseInsensitiveEnv['snapshot']>; closed: boolean }
      ) => {
        if (sb.closed) return;
        winEnv.restore(sb.snap);
        fs.rmSync(sb.sbDir, { recursive: true, force: true });
        sb.closed = true;
      };

      const winEnv = new WinCaseInsensitiveEnv();
      const prodJwt = 'polluted_win108_prod_jwt_must_never_leak_32b';
      const prodAnc = 'polluted_win108_ancestry_secret_no_leak_32b';
      const prodDbPass = '  Win108#Prod$Secret2026!  ';
      const unrelatedVal = '  Keep Unrelated #108 $Marker  ';
      winEnv.set('NODE_ENV', 'production');
      winEnv.set('SAM_ATT_DB_ENGINE', 'mysql');
      winEnv.set('SAM_ATT_DB_PORT', '3306');
      winEnv.set('SAM_ATT_DB_NAME', 'samchuk_attendance_v2');
      winEnv.set('SAM_ATT_DB_USER', 'prod_user');
      winEnv.set('SAM_ATT_DB_PASSWORD', prodDbPass);
      winEnv.set('HOSOFFICE_DB_HOST', '10.1.0.201');
      winEnv.set('SAM_ATT_ROOT', 'C:\\Sam_Att');
      winEnv.set('JWT_SECRET', prodJwt);
      winEnv.set('SAM_ATT_ANCESTRY_PROOF_SECRET', prodAnc);
      winEnv.set('npm_config_omit', 'dev');
      winEnv.set('SAM_ATT_UNRELATED_CI_MARKER', unrelatedVal);

      // WIN108-01 & WIN108-02 & WIN108-03: Outer sandbox ephemeral JWT + .env parity + scrubbing
      const outer = createSimSandbox(winEnv, 'outer');
      const outerJwt = winEnv.get('JWT_SECRET');
      assert.ok(outerJwt && /^[a-f0-9]{64}$/.test(outerJwt), 'WIN108-01: Outer JWT must be 32-byte lowercase hex');
      assert.notEqual(outerJwt, prodJwt, 'WIN108-01: Outer JWT must differ from production JWT');
      assert.equal(outerJwt, readDotEnvKey(outer.sbEnv, 'JWT_SECRET'), 'WIN108-02: Outer process JWT must match sandbox .env');
      for (const scrubbed of ['SAM_ATT_DB_PORT', 'SAM_ATT_DB_NAME', 'SAM_ATT_DB_USER', 'SAM_ATT_DB_PASSWORD', 'HOSOFFICE_DB_HOST', 'SAM_ATT_ROOT', 'SAM_ATT_ANCESTRY_PROOF_SECRET', 'npm_config_omit', 'NPM_CONFIG_OMIT']) {
        assert.equal(winEnv.get(scrubbed), null, `WIN108-03: ${scrubbed} must be scrubbed inside sandbox`);
      }
      assert.equal(winEnv.get('SAM_ATT_UNRELATED_CI_MARKER'), unrelatedVal, 'WIN108-09: Unrelated env untouched in outer sandbox');
      winEnv.set('GITHUB_TOKEN', 'TEMP_MUTATED_TOKEN');

      // WIN108-04 & WIN108-05: Nested sandbox independent JWT & exact outer JWT restoration
      const nested = createSimSandbox(winEnv, 'nested');
      const nestedJwt = winEnv.get('JWT_SECRET');
      assert.ok(nestedJwt && /^[a-f0-9]{64}$/.test(nestedJwt), 'WIN108-04: Nested JWT must be 32-byte lowercase hex');
      assert.notEqual(nestedJwt, outerJwt, 'WIN108-04: Nested JWT must differ from outer JWT');
      assert.notEqual(nestedJwt, prodJwt, 'WIN108-04: Nested JWT must differ from original production JWT');
      assert.equal(nestedJwt, readDotEnvKey(nested.sbEnv, 'JWT_SECRET'), 'WIN108-04: Nested process JWT must match nested .env');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), null, 'WIN108-04: Ancestry secret absent in nested sandbox');
      winEnv.set('SAM_ATT_ANCESTRY_PROOF_SECRET', 'NESTED_MUTATED_SECRET');
      winEnv.set('JWT_SECRET', 'NESTED_MUTATED_JWT');
      closeSimSandbox(winEnv, nested);
      assert.equal(fs.existsSync(nested.sbDir), false, 'WIN108-05: Nested sandbox dir removed');
      assert.equal(winEnv.get('JWT_SECRET'), outerJwt, 'WIN108-05: Closing nested sandbox must restore EXACT outer sandbox JWT (not null)');
      assert.equal(winEnv.get('SAM_ATT_ENV_PATH'), outer.sbEnv, 'WIN108-05: Closing nested sandbox must restore outer SAM_ATT_ENV_PATH');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), null, 'WIN108-05: Ancestry secret remains absent in outer sandbox');

      // WIN108-06: Closing outer sandbox (idempotent double-close) restores original production caller env
      closeSimSandbox(winEnv, outer);
      closeSimSandbox(winEnv, outer);
      assert.equal(fs.existsSync(outer.sbDir), false, 'WIN108-06: Outer sandbox dir removed');
      assert.equal(winEnv.get('JWT_SECRET'), prodJwt, 'WIN108-06: Outer close restores original caller JWT_SECRET');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), prodAnc, 'WIN108-06: Outer close restores original caller SAM_ATT_ANCESTRY_PROOF_SECRET');
      assert.equal(winEnv.get('SAM_ATT_DB_PASSWORD'), prodDbPass, 'WIN108-06: Outer close restores DB password byte-for-byte');
      assert.equal(winEnv.get('GITHUB_TOKEN'), null, 'WIN108-07: Originally absent GITHUB_TOKEN stays absent');
      assert.equal(winEnv.get('SAM_ATT_UNRELATED_CI_MARKER'), unrelatedVal, 'WIN108-09: Unrelated env preserved');
      assert.equal(fs.existsSync(sentinelPath), true, 'WIN108-09: Unrelated sentinel file preserved');

      // WIN108-07: Originally absent signing variables remain absent after close
      winEnv.set('JWT_SECRET', null);
      winEnv.set('SAM_ATT_ANCESTRY_PROOF_SECRET', null);
      const absSb = createSimSandbox(winEnv, 'absent');
      assert.ok(/^[a-f0-9]{64}$/.test(winEnv.get('JWT_SECRET') || ''), 'WIN108-07: Ephemeral JWT active even when caller had none');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), null);
      closeSimSandbox(winEnv, absSb);
      assert.equal(winEnv.get('JWT_SECRET'), null, 'WIN108-07: Originally absent JWT_SECRET restored as ABSENT');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), null, 'WIN108-07: Originally absent SAM_ATT_ANCESTRY_PROOF_SECRET restored as ABSENT');
      winEnv.set('JWT_SECRET', prodJwt);
      winEnv.set('SAM_ATT_ANCESTRY_PROOF_SECRET', prodAnc);

      // WIN108-08 & WIN108-10: Exception path, partial init failure & Windows case-insensitive dedupe/casing preservation
      assert.equal(winEnv.dedupeNames(['npm_config_omit', 'NPM_CONFIG_OMIT', 'Sam_Att_Case', 'SAM_ATT_CASE']).length, 2, 'WIN108-10: Deduplication');
      winEnv.set('npm_config_omit', null);
      winEnv.set('NPM_CONFIG_OMIT', 'dev');
      let caughtExec = false;
      let errSbDir = '';
      try {
        const errSb = createSimSandbox(winEnv, 'err');
        errSbDir = errSb.sbDir;
        try {
          assert.equal(winEnv.get('NPM_CONFIG_OMIT'), null);
          throw new Error('SIMULATED_WIN108_ERR');
        } finally {
          closeSimSandbox(winEnv, errSb);
        }
      } catch (e) {
        caughtExec = e instanceof Error && e.message === 'SIMULATED_WIN108_ERR';
      }
      assert.equal(caughtExec, true, 'WIN108-08: Simulated exception propagated');
      assert.equal(fs.existsSync(errSbDir), false, 'WIN108-08: Exception path deleted sandbox dir');
      assert.equal(winEnv.get('NPM_CONFIG_OMIT'), 'dev', 'WIN108-10: Uppercase NPM_CONFIG_OMIT restored');
      assert.equal(winEnv.getOriginalKey('npm_config_omit'), 'NPM_CONFIG_OMIT', 'WIN108-10: Exact uppercase key casing preserved');
      assert.equal(winEnv.get('JWT_SECRET'), prodJwt, 'WIN108-08: Exception path restored caller JWT_SECRET');

      let caughtPartial = false;
      assert.throws(
        () =>
          createSimSandbox(winEnv, 'partial', () => {
            caughtPartial = true;
            throw new Error('SIMULATED_WIN108_PARTIAL');
          }),
        /SIMULATED_WIN108_PARTIAL/
      );
      assert.equal(caughtPartial, true, 'WIN108-08: Partial init hook executed');
      assert.equal(winEnv.get('JWT_SECRET'), prodJwt, 'WIN108-08: Partial init rollback restored caller JWT_SECRET');
      assert.equal(winEnv.get('SAM_ATT_ANCESTRY_PROOF_SECRET'), prodAnc, 'WIN108-08: Partial init rollback restored caller ancestry secret');
      assert.equal(fs.existsSync(sentinelPath), true, 'WIN108-09: Sentinel preserved after partial init rollback');

      // WIN108-11: Secret-safe diagnostics never print raw secrets, passwords, or hashes
      const diagSample = formatSafeDiag('9a-1-outer-jwt', 'JWT_SECRET', 'ISOLATED', 'PRESENT', false);
      assert.equal(diagSample, 'Case=9a-1-outer-jwt Var=JWT_SECRET Expected=ISOLATED Actual=PRESENT Match=False');
      for (const secretVal of [prodJwt, prodAnc, prodDbPass, outerJwt, nestedJwt]) {
        assert.equal(diagSample.includes(secretVal), false, 'WIN108-11: Diagnostics must never print raw secret values');
      }

      // Verify production BootstrapRuntime.ps1 contract remained unweakened
      assert.ok(bootstrapSrc.includes('[System.Security.Cryptography.RandomNumberGenerator]::Create()'), 'WIN108-01: BootstrapRuntime.ps1 must keep RNG ephemeral JWT generation');
      assert.ok(bootstrapSrc.includes('JWT_SECRET=$ephemeralJwt'), 'WIN108-02: BootstrapRuntime.ps1 must write ephemeral JWT to sandbox .env');
      assert.ok(bootstrapSrc.includes('[System.Environment]::SetEnvironmentVariable("JWT_SECRET", $ephemeralJwt, "Process")'), 'WIN108-02: BootstrapRuntime.ps1 must set process JWT_SECRET to ephemeral JWT');

      // Verify Test_Windows_Upgrade_CI.ps1 removed invalid null-JWT assertions and enforces granular safe diagnostics + markers
      assert.equal(
        upgradeCiSrc.includes('$null -eq $env:JWT_SECRET'),
        false,
        'WIN108-01: Test_Windows_Upgrade_CI.ps1 must NOT assert $null -eq $env:JWT_SECRET inside an active sandbox'
      );
      assert.equal(
        upgradeCiSrc.includes('$null -eq [System.Environment]::GetEnvironmentVariable("SAM_ATT_ANCESTRY_PROOF_SECRET", "Process") -and $null -eq [System.Environment]::GetEnvironmentVariable("JWT_SECRET", "Process")'),
        false,
        'WIN108-05: Test_Windows_Upgrade_CI.ps1 must NOT assert $null JWT_SECRET after closing nested sandbox inside outer sandbox'
      );
      for (const reqUpgradeMarker of [
        'function Read-WinCiSandboxEnvFileValue',
        'function Format-WinCiSafeEnvDiagnostic',
        'function Assert-WinCiSandboxVarAbsent',
        'function Assert-WinCiSandboxVarExact',
        'function Assert-WinCiSandboxEphemeralJwt',
        '[TEST9-SANDBOX] START 9a-1-outer',
        '[TEST9-SANDBOX] PASS 9a-1-outer',
        '[TEST9-SANDBOX] START 9a-1-nested',
        '[TEST9-SANDBOX] PASS 9a-1-nested',
        '[TEST9-SANDBOX] START 9a-1-outer-close',
        '[TEST9-SANDBOX] PASS 9a-1-outer-close',
        '[TEST9-SANDBOX] START 9a-1b-absent-signing',
        '[TEST9-SANDBOX] PASS 9a-1b-absent-signing',
        '[TEST9-SANDBOX] START 9a-2-exception-restore',
        '[TEST9-SANDBOX] PASS 9a-2-exception-restore',
        '[TEST9-SANDBOX] START 9a-3-partial-init-rollback',
        '[TEST9-SANDBOX] PASS 9a-3-partial-init-rollback',
        '[TEST9-SANDBOX] START 9-final-cleanup',
        '[TEST9-SANDBOX] PASS 9-final-cleanup',
        '^[a-f0-9]{64}$',
      ]) {
        assert.ok(
          upgradeCiSrc.includes(reqUpgradeMarker),
          `WIN108: scripts/Test_Windows_Upgrade_CI.ps1 missing '${reqUpgradeMarker}'`
        );
      }

      // Verify precheck script covers WIN108-01..WIN108-11
      for (const reqPrecheckMarker of [
        'WIN108-01', 'WIN108-03', 'WIN108-04', 'WIN108-05', 'WIN108-06',
        'WIN108-07', 'WIN108-08', 'WIN108-09', 'WIN108-10', 'WIN108-11',
        'Format-PrecheckSafeEnvDiagnostic', 'Assert-PrecheckEphemeralJwt',
      ]) {
        assert.ok(
          precheckSrc.includes(reqPrecheckMarker),
          `WIN108: scripts/Test_Sandbox_Contract_Precheck_CI.ps1 missing '${reqPrecheckMarker}'`
        );
      }

      // WIN108-12: Full lifecycle ordering in Test_Windows_Upgrade_CI.ps1 (Test 9 outer -> nested -> outer close -> absent -> exception -> partial -> Test 9 finally -> 9-final-cleanup -> Gate 7l -> Gate 7m)
      const lifecycleMarkers = [
        '[TEST9-SANDBOX] PASS 9a-1-outer',
        '[TEST9-SANDBOX] PASS 9a-1-nested',
        '[TEST9-SANDBOX] PASS 9a-1-outer-close',
        '[TEST9-SANDBOX] PASS 9a-1b-absent-signing',
        '[TEST9-SANDBOX] PASS 9a-2-exception-restore',
        '[TEST9-SANDBOX] PASS 9a-3-partial-init-rollback',
        '[PASS] Test 9/9:',
        'Restore-SamAttProcessEnvSnapshot -Snapshot $origRunnerEnvSnap',
        '[TEST9-SANDBOX] PASS 9-final-cleanup',
        'Win CI Consolidation Gate 7l',
        'Win CI Regression Gate 7m',
        '[GATE-7M] PASS 7m-08d',
        '[GATE-7M] PASS 7m-08e',
      ];
      let lastPos = -1;
      for (const m of lifecycleMarkers) {
        const pos = upgradeCiSrc.indexOf(m);
        assert.ok(pos > lastPos, `WIN108-12: Expected lifecycle marker '${m}' in strict sequence (pos=${pos}, prev=${lastPos})`);
        lastPos = pos;
      }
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
