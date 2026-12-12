/**
 * ============================================================================
 * SAM-DEV V1.2 Windows Production Upgrade Remediation Tests
 * ไฟล์: backend/tests/p0-windows-upgrade-remediation.test.ts
 * ============================================================================
 * Covers:
 * - P0-01: Root-scoped exclusions preserve nested backend/src/config/{env,release}.ts;
 *          zero bare recursive Config/Certs/Logs /XD exclusions in deployment scripts.
 * - P0-02: Trusted verifier runtime never falls back to candidate staging dir;
 *          BootstrapRuntime.ps1 contains zero npm invocations.
 * - P0-03: Working directory isolation (Push-Location/WorkingDirectory) & module probe.
 * - P0-04: npm ci --include=dev with NODE_ENV=development & npm_config_omit cleanup.
 * - P0-05/P0-06: PS 5.1 native ProcessStartInfo runner + secret redaction + ResultJsonPath.
 * - P0-07: Real artifact SHA-256 computation + releasePolicy HTTPS artifactUrl validation +
 *          fail-closed REQUIRED_SOURCE_FILE_MISSING in isolatedStaging.ts.
 */
import assert from 'node:assert/strict';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';

import { loadApprovedReleasePolicy } from '../src/modules/deployment/releasePolicy.ts';
import {
  APPROVED_CONFIG_TEMPLATE_FILES,
  assertApprovedConfigTemplateSafe,
  assertNoUnauthorizedConfigFiles,
  assertRequiredSourceFilesPresent,
  collectDirectoryDigests,
  copyApprovedConfigTemplates,
  stageAndVerifyRelease,
  verifyStagedReleaseIntegrity,
} from '../src/modules/deployment/isolatedStaging.ts';

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function stripPowerShellComments(src: string): string {
  return src
    .replace(/<#[\s\S]*?#>/g, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
}

test('SAM-DEV V1.2 Windows Upgrade Remediation', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_win_upg_'));
  const prevPolicyEnv = process.env.SAM_ATT_APPROVED_RELEASES_FILE;

  try {
    await t.test('1. All PowerShell upgrade scripts remain 7-bit ASCII and free of bare recursive Config/Logs exclusions', () => {
      const psFiles = [
        'scripts/BootstrapRuntime.ps1',
        'scripts/Stage_Build_Sam_Att.ps1',
        'scripts/UpdateWorker.ps1',
        'scripts/Register_UpdateWorker.ps1',
        'scripts/Test_Windows_Upgrade_CI.ps1',
        'scripts/migration/Deploy_Sam_Att.ps1',
        'scripts/Update.ps1',
        'scripts/migration/Backup_Sam_Att.ps1',
        'scripts/migration/Rollback_Sam_Att.ps1',
        'scripts/migration/Install_Sam_Att.ps1',
        'scripts/migration/HealthCheck_Sam_Att.ps1',
      ];

      for (const rel of psFiles) {
        const fullPath = path.resolve(process.cwd(), rel);
        assert.equal(fs.existsSync(fullPath), true, `Missing script ${rel}`);
        const content = fs.readFileSync(fullPath, 'utf8');
        assert.equal(/[^\x00-\x7F]/.test(content), false, `${rel} must contain strictly 7-bit ASCII characters`);
        assert.equal(/--scripts-prepend-node-path/.test(content), false, `${rel} must not use deprecated npm flag`);
        assert.equal(
          /\/XD[^\r\n]*?(?:^|\s)"(?:Config|Certs|Logs|logs)"/.test(content),
          false,
          `${rel} must NEVER pass bare recursive /XD "Config"|"Certs"|"Logs"|"logs"`
        );
      }

      const hcText = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/HealthCheck_Sam_Att.ps1'), 'utf8');
      assert.equal(/\[Enum\]::TryParse/i.test(hcText), false, 'HealthCheck_Sam_Att.ps1 must use PS 5.1 safe Enum::IsDefined + Enum::Parse');
    });

    await t.test('2. Deploy_Sam_Att.ps1 and UpdateWorker.ps1 enforce zero npm calls & never fallback verifier to candidate staging', () => {
      const deployCode = stripPowerShellComments(fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Deploy_Sam_Att.ps1'), 'utf8'));
      const workerCode = stripPowerShellComments(fs.readFileSync(path.resolve(process.cwd(), 'scripts/UpdateWorker.ps1'), 'utf8'));
      const bootstrapCode = fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8');

      assert.equal(/\bnpm(\.cmd)?\b/i.test(deployCode), false, 'Deploy_Sam_Att.ps1 must contain zero npm invocations');
      assert.equal(/\bnpm(\.cmd)?\b/i.test(workerCode), false, 'UpdateWorker.ps1 must contain zero npm invocations');

      // Ensure candidate staged directory is NEVER used as verifier cli-stage.ts source
      assert.equal(
        /canonicalStagedDir[^\r\n]*cli-stage\.ts/i.test(deployCode),
        false,
        'Deploy_Sam_Att.ps1 must NEVER fall back to candidate staged cli-stage.ts'
      );
      assert.ok(
        deployCode.includes('Resolve-SamAttTrustedVerifierRuntime') &&
          workerCode.includes('Resolve-SamAttTrustedVerifierRuntime'),
        'Both Deploy_Sam_Att.ps1 and UpdateWorker.ps1 must resolve trusted verifier runtimes'
      );
      assert.ok(bootstrapCode.includes('Test-SamAttNodeModuleIsolation'));
    });

    await t.test('3. Stage_Build_Sam_Att.ps1 enforces --include=dev and computes archive SHA-256 without policy pre-fill', () => {
      const stageSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
      const installSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');

      assert.ok(stageSrc.includes('--include=dev') && installSrc.includes('--include=dev'));
      assert.ok(stageSrc.includes('npm_config_omit') && installSrc.includes('npm_config_omit'));
      assert.ok(stageSrc.includes('$actualArchiveSha   = ""') || stageSrc.includes('$actualArchiveSha = ""'));
      assert.equal(
        /\$actualArchiveSha\s*=\s*\(\s*\[string\]\$approvedEntry\.artifactSha256/i.test(stageSrc),
        false,
        'Stage_Build_Sam_Att.ps1 must NEVER pre-initialize actualArchiveSha from expected policy'
      );
      assert.ok(stageSrc.includes('ARTIFACT_ARCHIVE_REQUIRED'));
      assert.ok(stageSrc.includes('Protect-SamAttLogText') || fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8').includes('Protect-SamAttLogText'));
    });

    await t.test('4. releasePolicy.ts validates optional HTTPS artifactUrl and rejects insecure http:// URLs', () => {
      const policyPath = path.join(tmpDir, 'approved-releases.json');
      const fakeZip = path.join(tmpDir, 'rel.zip');
      fs.writeFileSync(fakeZip, 'zip-content-ok', 'utf8');
      const fakeSha = sha256File(fakeZip);

      fs.writeFileSync(
        policyPath,
        JSON.stringify(
          {
            schemaVersion: 1,
            autoUpdate: false,
            allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
            allowedBranch: 'main',
            updatedAt: '2026-11-30T00:00:00.000Z',
            approvedReleases: [
              {
                id: 'rel-https-ok',
                version: '2.0.1',
                releaseTag: 'v2.0.1',
                commitSha: 'a'.repeat(40),
                artifactSha256: fakeSha,
                minSchemaVersion: '006',
                publishedAt: '2026-11-30T00:00:00.000Z',
                provenance: 'github:actions',
                notesThai: 'https url allowed',
                rollbackAllowed: true,
                artifactUrl: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/download/v2.0.1/app.zip',
              },
              {
                id: 'rel-http-bad',
                version: '2.0.2',
                releaseTag: 'v2.0.2',
                commitSha: 'b'.repeat(40),
                artifactSha256: fakeSha,
                minSchemaVersion: '006',
                publishedAt: '2026-11-30T00:00:00.000Z',
                provenance: 'github:actions',
                notesThai: 'http url rejected',
                rollbackAllowed: true,
                artifactUrl: 'http://insecure.example.com/app.zip',
              },
            ],
          },
          null,
          2
        ),
        'utf8'
      );
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const status = loadApprovedReleasePolicy();
      assert.equal(status.policyValid, true);
      assert.equal(
        status.policy.approvedReleases[0].artifactUrl,
        'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/releases/download/v2.0.1/app.zip'
      );
      assert.equal(status.policy.approvedReleases[1].artifactUrl, null);
    });

    await t.test('5. isolatedStaging.ts preserves nested backend/src/config and fails closed if missing', async () => {
      const srcDir = path.join(tmpDir, 'src_ok');
      const activeDir = path.join(tmpDir, 'active_app');
      const stagingRoot = path.join(tmpDir, 'staging');
      const zipPath = path.join(tmpDir, 'release.zip');
      const policyPath = path.join(tmpDir, 'policy_iso.json');
      const commitSha = 'c'.repeat(40);

      fs.mkdirSync(path.join(srcDir, 'backend/src/config'), { recursive: true });
      fs.mkdirSync(path.join(srcDir, 'Config'), { recursive: true });
      fs.mkdirSync(activeDir, { recursive: true });
      fs.writeFileSync(path.join(srcDir, 'package.json'), '{"name":"sam-att","version":"2.0.1"}', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'server.ts'), 'export const srv = 1;', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'backend/src/config/env.ts'), 'export const cfg = 1;', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'backend/src/config/release.ts'), 'export const rel = 1;', 'utf8');
      fs.writeFileSync(path.join(srcDir, 'Config/secret.env'), 'SHOULD_NOT_COPY=1', 'utf8');
      fs.writeFileSync(zipPath, 'release-archive-bytes', 'utf8');
      const zipSha = sha256File(zipPath);

      fs.writeFileSync(
        policyPath,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: '2026-11-30T00:00:00.000Z',
          approvedReleases: [
            {
              id: 'rel-iso-1',
              version: '2.0.1',
              releaseTag: 'v2.0.1',
              commitSha,
              artifactSha256: zipSha,
              minSchemaVersion: '006',
              publishedAt: '2026-11-30T00:00:00.000Z',
              provenance: 'ci:test',
              notesThai: 'test',
              rollbackAllowed: true,
            },
          ],
        }),
        'utf8'
      );
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      const digests = collectDirectoryDigests(srcDir);
      assert.ok(digests.some((d) => d.relativePath === 'backend/src/config/env.ts'));
      assert.equal(digests.some((d) => d.relativePath.startsWith('Config/')), false);

      const staged = await stageAndVerifyRelease({
        releaseId: 'rel_iso_ok',
        policyStatus,
        approvedReleaseId: 'rel-iso-1',
        stagingRootDir: stagingRoot,
        activeAppDir: activeDir,
        sourceDirectory: srcDir,
        artifactArchivePath: zipPath,
        verifiedSourceCommitSha: commitSha,
        buildIdentity: { username: 'SamAttBuilder' },
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006'],
          errors: [],
        }),
      });
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'backend/src/config/env.ts')), true);
      const verified = verifyStagedReleaseIntegrity({
        stagedReleaseDir: staged.stagedReleaseDir,
        policyStatus,
        approvedReleaseId: 'rel-iso-1',
      });
      assert.equal(verified.verification.commitSha, commitSha);

      // Missing backend/src/config/env.ts must fail closed immediately
      const brokenSrc = path.join(tmpDir, 'src_broken');
      fs.mkdirSync(brokenSrc, { recursive: true });
      fs.writeFileSync(path.join(brokenSrc, 'package.json'), '{"name":"broken","version":"2.0.1"}', 'utf8');
      fs.writeFileSync(path.join(brokenSrc, 'server.ts'), 'export const s = 1;', 'utf8');
      assert.throws(() => assertRequiredSourceFilesPresent(brokenSrc), (e: any) => e?.code === 'REQUIRED_SOURCE_FILE_MISSING');
      await assert.rejects(
        () =>
          stageAndVerifyRelease({
            releaseId: 'rel_iso_broken',
            policyStatus,
            approvedReleaseId: 'rel-iso-1',
            stagingRootDir: stagingRoot,
            activeAppDir: activeDir,
            sourceDirectory: brokenSrc,
            artifactArchivePath: zipPath,
            verifiedSourceCommitSha: commitSha,
            buildIdentity: { username: 'SamAttBuilder' },
            runCandidateDbPreflight: async () => ({
              ok: true,
              pendingMigrations: [],
              checksumMismatches: [],
              appliedVersions: ['006'],
              errors: [],
            }),
          }),
        (e: any) => e?.code === 'REQUIRED_SOURCE_FILE_MISSING'
      );
    });

    await t.test('6. P0-08 & P0-09: Windows ESM file:/// URI conversion at all loader --import sites & PATH-first Node runtime precedence', () => {
      const bootstrapSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8');
      const stageSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
      const workerSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/UpdateWorker.ps1'), 'utf8');
      const installSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
      const preflightSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Preflight_Sam_Att.ps1'), 'utf8');
      const upgradeCiSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');

      // P0-08: ConvertTo-SamAttNodeFileUri exists and is used at all absolute loader --import call sites
      assert.ok(bootstrapSrc.includes('function ConvertTo-SamAttNodeFileUri'));
      assert.ok(bootstrapSrc.includes('[System.Uri]::EscapeDataString'));
      assert.ok(bootstrapSrc.includes('NODE_IMPORT_FILE_NOT_FOUND'));

      for (const [name, src] of [
        ['scripts/BootstrapRuntime.ps1', bootstrapSrc],
        ['scripts/Stage_Build_Sam_Att.ps1', stageSrc],
        ['scripts/UpdateWorker.ps1', workerSrc],
        ['Install_Sam_Att.ps1', installSrc],
        ['scripts/Test_Windows_Upgrade_CI.ps1', upgradeCiSrc],
      ] as const) {
        assert.ok(src.includes('ConvertTo-SamAttNodeFileUri'), `${name} must convert loader.mjs paths via ConvertTo-SamAttNodeFileUri`);
        assert.equal(
          /"--import"\s*,\s*\$(?:tsxLoader|stagedTsxLoader|wsTsxLoader|preflightLoader|appTsxLoader)\b(?!Uri)/.test(src),
          false,
          `${name} must NEVER pass raw filesystem variable directly to --import`
        );
      }

      // P0-09: Every Node resolver must prioritize Get-Command node (active PATH) BEFORE fixed C:\Program Files\nodejs\node.exe
      for (const [name, src, fnMarker] of [
        ['scripts/BootstrapRuntime.ps1', bootstrapSrc, 'function Resolve-SamAttNodeRuntime'],
        ['scripts/UpdateWorker.ps1', workerSrc, 'function Resolve-NodeExecutableSafe'],
        ['Install_Sam_Att.ps1', installSrc, 'function Resolve-NodeExecutable'],
        ['Preflight_Sam_Att.ps1', preflightSrc, 'function Resolve-NodeExecutable'],
      ] as const) {
        const fnStart = src.indexOf(fnMarker);
        assert.ok(fnStart >= 0, `${name} missing ${fnMarker}`);
        const fnBody = src.slice(fnStart, fnStart + 2500);
        const pathLookupIdx = fnBody.indexOf('Get-Command node');
        const fixedProgIdx = fnBody.indexOf('C:\\Program Files\\nodejs\\node.exe');
        assert.ok(
          pathLookupIdx >= 0 && fixedProgIdx > pathLookupIdx,
          `${name} ${fnMarker} must check Get-Command node (PATH) BEFORE C:\\Program Files\\nodejs\\node.exe`
        );
      }

      assert.ok(bootstrapSrc.includes('NODE_VERSION_MISMATCH'));
      assert.ok(upgradeCiSrc.includes('WIN_ESM_SPECIAL_URI_EXEC_FAILED'));
    });

    await t.test('7. Final Production Test Isolation: Stage 4b/FreshInstall run inside os.tmpdir(), scrub prod env, & preserve UNSAFE_TEST_ENV_PATH guard', async () => {
      const bootstrapSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8');
      const stageSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
      const installSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
      const upgradeCiSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');
      const { resolveDotEnvFilePath } = await import('../src/config/env.ts');

      // Stage_Build_Sam_Att.ps1 must NEVER write stage_test_sandbox.env inside canonicalStagedDir
      assert.equal(/canonicalStagedDir[^\r\n]*stage_test_sandbox\.env/i.test(stageSrc), false);
      assert.equal(/canonicalStagedDir[^\r\n]*stage_test_sandbox\.sqlite/i.test(stageSrc), false);
      assert.ok(stageSrc.includes('New-SamAttIsolatedTestSandbox'));
      assert.ok(stageSrc.includes('Close-SamAttIsolatedTestSandbox'));

      // Install_Sam_Att.ps1 must also use shared os.tmpdir() sandbox helper & two-phase case-safe env snapshot/restore
      assert.ok(installSrc.includes('New-SamAttIsolatedTestSandbox'));
      assert.ok(installSrc.includes('Close-SamAttIsolatedTestSandbox'));
      assert.ok(installSrc.includes('Save-SamAttProcessEnvSnapshot'));
      assert.ok(installSrc.includes('Restore-SamAttProcessEnvSnapshot'));

      // BootstrapRuntime.ps1 must query Node os.tmpdir() and scrub production DB/HOSOffice/Root/omit env vars
      assert.ok(bootstrapSrc.includes('function Get-SamAttNodeTempRoot'));
      assert.ok(bootstrapSrc.includes('function New-SamAttIsolatedTestSandbox'));
      assert.ok(bootstrapSrc.includes('function Close-SamAttIsolatedTestSandbox'));
      assert.ok(bootstrapSrc.includes("require('os').tmpdir()"));
      assert.ok(bootstrapSrc.includes('UNSAFE_TEST_SANDBOX_PATH'));
      assert.ok(bootstrapSrc.includes('.sam-att-test-sandbox'));
      for (const reqVar of [
        'SAM_ATT_DB_PASSWORD',
        'SAM_ATT_DB_NAME',
        'SAM_ATT_DB_USER',
        'HOSOFFICE_DB_HOST',
        'HOSOFFICE_DB_PASSWORD',
        'SAM_ATT_ROOT',
        'npm_config_omit',
      ]) {
        assert.ok(bootstrapSrc.includes(`"${reqVar}"`), `BootstrapRuntime.ps1 must scrub/restore ${reqVar}`);
      }

      // Windows CI regression suite must cover non-tmpdir Stage 4b execution without -SkipTests and failure-safe cleanup
      assert.ok(upgradeCiSrc.includes('Win CI Upgrade Test 9/9'));
      assert.ok(upgradeCiSrc.includes('UNSAFE_GUARD_PROBE_FAILED'));
      assert.ok(upgradeCiSrc.includes('STAGING_TEST_FAILED'));

      // UNSAFE_TEST_ENV_PATH in env.ts must reject external/non-tmpdir paths and allow os.tmpdir() paths
      const prevEnvPath = process.env.SAM_ATT_ENV_PATH;
      try {
        const unsafeNonTmpEnv = path.join(
          path.parse(path.resolve(os.tmpdir())).root,
          'sam_att_unsafe_non_tmpdir_probe',
          'Config',
          '.env'
        );
        process.env.SAM_ATT_ENV_PATH = unsafeNonTmpEnv;
        assert.throws(
          () => resolveDotEnvFilePath(),
          (err: any) => String(err?.message || '').includes('UNSAFE_TEST_ENV_PATH')
        );

        const safeSandboxEnv = path.join(tmpDir, '.env');
        process.env.SAM_ATT_ENV_PATH = safeSandboxEnv;
        assert.equal(resolveDotEnvFilePath(), path.resolve(safeSandboxEnv));
      } finally {
        if (prevEnvPath === undefined) {
          delete process.env.SAM_ATT_ENV_PATH;
        } else {
          process.env.SAM_ATT_ENV_PATH = prevEnvPath;
        }
      }
    });

    await t.test('8. FIX #9: Windows case-insensitive two-phase env snapshot/restore invariants & full regression matrix', () => {
      const bootstrapSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8');
      const stageSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Stage_Build_Sam_Att.ps1'), 'utf8');
      const installSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
      const upgradeCiSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Test_Windows_Upgrade_CI.ps1'), 'utf8');

      // Two-phase snapshot + deduplication helpers must exist
      for (const fn of [
        'function Test-SamAttIsWindowsPlatform',
        'function Resolve-SamAttDistinctEnvVarNames',
        'function Save-SamAttProcessEnvSnapshot',
        'function Restore-SamAttProcessEnvSnapshot',
      ]) {
        assert.ok(bootstrapSrc.includes(fn), `BootstrapRuntime.ps1 missing ${fn}`);
      }
      assert.ok(bootstrapSrc.includes('[System.StringComparer]::OrdinalIgnoreCase'));
      assert.ok(bootstrapSrc.includes('PreReturnValidationHook'));
      assert.ok(bootstrapSrc.includes('if ($Snapshot.Restored) { return }'));
      assert.ok(bootstrapSrc.includes('if ($Sandbox.Closed) { return }'));

      // Phase 1 snapshot MUST occur BEFORE Phase 3 scrub inside New-SamAttIsolatedTestSandbox
      const newSandboxStart = bootstrapSrc.indexOf('function New-SamAttIsolatedTestSandbox');
      const closeSandboxStart = bootstrapSrc.indexOf('function Close-SamAttIsolatedTestSandbox');
      assert.ok(newSandboxStart >= 0 && closeSandboxStart > newSandboxStart);
      const newSandboxBody = bootstrapSrc.slice(newSandboxStart, closeSandboxStart);
      const snapIdx = newSandboxBody.indexOf('Save-SamAttProcessEnvSnapshot -Names $managedVarNames');
      const scrubIdx = newSandboxBody.indexOf('foreach ($entry in $envSnapshot.Items)');
      assert.ok(snapIdx >= 0 && scrubIdx > snapIdx, 'Phase 1 read-only snapshot must execute strictly BEFORE Phase 3 env scrub');

      // On Windows, Get-SamAttTestSandboxEnvVarNames must not list duplicate NPM_CONFIG_OMIT
      assert.ok(
        bootstrapSrc.includes('if (-not (Test-SamAttIsWindowsPlatform))') &&
          bootstrapSrc.includes('$rawVars += "NPM_CONFIG_OMIT"'),
        'Get-SamAttTestSandboxEnvVarNames must guard duplicate NPM_CONFIG_OMIT on Windows'
      );

      // All callers in Stage_Build_Sam_Att.ps1, Install_Sam_Att.ps1, and Test_Windows_Upgrade_CI.ps1 must use two-phase snapshot helpers
      for (const [name, src] of [
        ['scripts/Stage_Build_Sam_Att.ps1', stageSrc],
        ['Install_Sam_Att.ps1', installSrc],
        ['scripts/Test_Windows_Upgrade_CI.ps1', upgradeCiSrc],
      ] as const) {
        assert.ok(src.includes('Save-SamAttProcessEnvSnapshot'), `${name} must use Save-SamAttProcessEnvSnapshot`);
        assert.ok(src.includes('Restore-SamAttProcessEnvSnapshot'), `${name} must use Restore-SamAttProcessEnvSnapshot`);
        assert.equal(/\$prevOmitLower\b/i.test(src), false, `${name} must not use legacy duplicate $prevOmitLower/$prevOmitUpper vars`);
      }

      // Verify Test_Windows_Upgrade_CI.ps1 explicitly covers all 10 FIX #9 regression scenarios
      for (const marker of [
        'npm_config_omit',
        'NPM_CONFIG_OMIT',
        'Resolve-SamAttDistinctEnvVarNames',
        'GITHUB_TOKEN',
        'SAM_ATT_ABSENT_CI_VAR',
        'SAM_ATT_UNRELATED_CI_MARKER',
        'SIMULATED_SANDBOX_EXEC_FAILURE',
        'SIMULATED_PARTIAL_INIT_FAILURE',
        'PreReturnValidationHook',
        'STAGING_TEST_FAILED',
      ]) {
        assert.ok(upgradeCiSrc.includes(marker), `Test_Windows_Upgrade_CI.ps1 must assert scenario marker '${marker}'`);
      }
    });

    await t.test('9. SAM-DEV V1.4 MASTER HOTFIX #05: Allowlisted Config template preservation, secret exclusion, and tamper/missing fail-closed guards', async () => {
      assert.deepEqual(
        [...APPROVED_CONFIG_TEMPLATE_FILES],
        ['Config/application.config.example.json', 'Config/winsw-sam-att.template.xml']
      );

      // 9a. Copy from a source containing BOTH approved templates AND protected secrets -> ONLY approved templates copied
      const tplSrc = path.join(tmpDir, 'hf05_tpl_src');
      const tplDst = path.join(tmpDir, 'hf05_tpl_dst');
      fs.mkdirSync(path.join(tplSrc, 'Config', 'nested'), { recursive: true });
      fs.mkdirSync(path.join(tplSrc, 'backend', 'src', 'config'), { recursive: true });
      fs.copyFileSync(
        path.resolve(process.cwd(), 'Config/application.config.example.json'),
        path.join(tplSrc, 'Config/application.config.example.json')
      );
      fs.copyFileSync(
        path.resolve(process.cwd(), 'Config/winsw-sam-att.template.xml'),
        path.join(tplSrc, 'Config/winsw-sam-att.template.xml')
      );
      fs.writeFileSync(path.join(tplSrc, 'Config/.env'), 'SAM_ATT_DB_PASSWORD=ProdSecret123\n', 'utf8');
      fs.writeFileSync(path.join(tplSrc, 'Config/secret.txt'), 'DO_NOT_COPY\n', 'utf8');
      fs.writeFileSync(path.join(tplSrc, 'Config/unknown.json'), '{"unknown":true}\n', 'utf8');
      fs.writeFileSync(path.join(tplSrc, 'Config/nested/leak.txt'), 'SUBDIR_SECRET\n', 'utf8');
      fs.writeFileSync(path.join(tplSrc, 'backend/src/config/env.ts'), 'export const ok = true;\n', 'utf8');

      const copied = copyApprovedConfigTemplates(tplSrc, tplDst, { requireAll: true });
      assert.deepEqual(copied, ['Config/application.config.example.json', 'Config/winsw-sam-att.template.xml']);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/application.config.example.json')), true);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/winsw-sam-att.template.xml')), true);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/.env')), false);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/secret.txt')), false);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/unknown.json')), false);
      assert.equal(fs.existsSync(path.join(tplDst, 'Config/nested')), false);
      assertNoUnauthorizedConfigFiles(tplDst);

      // 9b. collectDirectoryDigests opt-in includes approved templates & excludes Config secrets while preserving backend/src/config
      const tplDigests = collectDirectoryDigests(tplDst, undefined, {
        includeApprovedConfigTemplates: true,
        forbidExtraConfigFiles: true,
      });
      assert.equal(tplDigests.some((d) => d.relativePath === 'Config/application.config.example.json'), true);
      assert.equal(tplDigests.some((d) => d.relativePath === 'Config/winsw-sam-att.template.xml'), true);

      // Default collectDirectoryDigests (without opt-in) still excludes root Config completely while preserving backend/src/config
      const defaultDigests = collectDirectoryDigests(tplSrc);
      assert.equal(defaultDigests.some((d) => d.relativePath.startsWith('Config/')), false);
      assert.equal(defaultDigests.some((d) => d.relativePath === 'backend/src/config/env.ts'), true);

      // 9c. Missing mandatory template fails closed when requireAll=true
      const missingSrc = path.join(tmpDir, 'hf05_missing_src');
      fs.mkdirSync(path.join(missingSrc, 'Config'), { recursive: true });
      fs.copyFileSync(
        path.resolve(process.cwd(), 'Config/winsw-sam-att.template.xml'),
        path.join(missingSrc, 'Config/winsw-sam-att.template.xml')
      );
      assert.throws(
        () => copyApprovedConfigTemplates(missingSrc, path.join(tmpDir, 'hf05_missing_dst'), { requireAll: true }),
        (err: any) => err?.code === 'REQUIRED_CONFIG_TEMPLATE_MISSING'
      );

      // 9d. Positive & negative XML/JSON template validator parity matrix (SAM-DEV V1.4 MASTER HOTFIX #06)
      // Positive: actual repository templates + synthetic valid <service> containing <name> child element
      assert.doesNotThrow(() =>
        assertApprovedConfigTemplateSafe(
          path.resolve(process.cwd(), 'Config/winsw-sam-att.template.xml'),
          'Config/winsw-sam-att.template.xml'
        )
      );
      assert.doesNotThrow(() =>
        assertApprovedConfigTemplateSafe(
          path.resolve(process.cwd(), 'Config/application.config.example.json'),
          'Config/application.config.example.json'
        )
      );
      const validXmlWithNamePath = path.join(tmpDir, 'valid-with-name.xml');
      fs.writeFileSync(
        validXmlWithNamePath,
        '<?xml version="1.0" encoding="utf-8"?>\n<!-- valid comment -->\n<service><id>{{SERVICE_ID}}</id><name>Sam_Att V2 Standalone</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>\n',
        'utf8'
      );
      assert.doesNotThrow(() =>
        assertApprovedConfigTemplateSafe(validXmlWithNamePath, 'Config/winsw-sam-att.template.xml')
      );

      // Negative JSON cases (autoUpdate=true, non-boolean autoUpdate values, wrong architectureStandard, embedded secrets)
      const negativeJsonPayloads: Array<[string, string]> = [
        ['embedded_dbPassword', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: { autoUpdate: false }, dbPassword: 'LeakedPassword123' })],
        ['unicode_escaped_password', '{"architectureStandard":"SAM-DEV V1.4","update":{"autoUpdate":false},"nested":{"\\u0070assword":"LeakedSecret"}}'],
        ['autoUpdate_true', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: { autoUpdate: true } })],
        ['autoUpdate_zero', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: { autoUpdate: 0 } })],
        ['autoUpdate_string_false', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: { autoUpdate: 'false' } })],
        ['autoUpdate_null', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: { autoUpdate: null } })],
        ['autoUpdate_missing', JSON.stringify({ architectureStandard: 'SAM-DEV V1.4', update: {} })],
        ['wrong_arch_case', JSON.stringify({ architectureStandard: 'sam-dev v1.4', update: { autoUpdate: false } })],
      ];
      for (const [label, payload] of negativeJsonPayloads) {
        const badJsonPath = path.join(tmpDir, `bad-json-${label}.json`);
        fs.writeFileSync(badJsonPath, payload, 'utf8');
        assert.throws(
          () => assertApprovedConfigTemplateSafe(badJsonPath, 'Config/application.config.example.json'),
          (err: any) => err?.code === 'CONFIG_TEMPLATE_UNSAFE',
          `JSON negative case '${label}' must be rejected with CONFIG_TEMPLATE_UNSAFE`
        );
      }

      // Negative XML cases (wrong root, wrapped root, malformed XML, unexpected namespace, DTD/XXE, missing placeholder, secret env)
      const negativeXmlPayloads: Array<[string, string]> = [
        ['wrong_root', '<config><id>{{SERVICE_ID}}</id><name>Sam_Att</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></config>'],
        ['wrapped_service_root', '<wrapper><service><id>{{SERVICE_ID}}</id><name>Sam_Att</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service></wrapper>'],
        ['malformed_unclosed', '<service><id>{{SERVICE_ID}}</id><broken>{{APPLICATION_ROOT}}{{NODE_EXECUTABLE}}</service>'],
        ['duplicate_root', '<service><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service><extra />'],
        ['root_namespace', '<service xmlns="http://example.invalid/ns"><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>'],
        ['child_namespace', '<service><id xmlns="http://example.invalid/ns">{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>'],
        ['prefixed_element', '<ns:service xmlns:ns="http://example.invalid/ns"><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></ns:service>'],
        ['dtd_xxe', '<!DOCTYPE service [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><service><id>{{SERVICE_ID}}</id><name>&xxe;</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>'],
        ['undeclared_entity', '<service><id>{{SERVICE_ID}}</id><name>&customEntity;</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable></service>'],
        ['missing_placeholder', '<service><id>{{SERVICE_ID}}</id><name>Sam_Att</name><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory></service>'],
        ['secret_env_double_quote', '<service><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable><env name="SAM_ATT_DB_PASSWORD" value="secret" /></service>'],
        ['secret_env_single_quote_reordered', "<service><id>{{SERVICE_ID}}</id><workingdirectory>{{APPLICATION_ROOT}}</workingdirectory><executable>{{NODE_EXECUTABLE}}</executable><env value='secret' name='DB_PASSWORD' /></service>"],
      ];
      for (const [label, payload] of negativeXmlPayloads) {
        const badXmlPath = path.join(tmpDir, `bad-xml-${label}.xml`);
        fs.writeFileSync(badXmlPath, payload, 'utf8');
        assert.throws(
          () => assertApprovedConfigTemplateSafe(badXmlPath, 'Config/winsw-sam-att.template.xml'),
          (err: any) => err?.code === 'CONFIG_TEMPLATE_UNSAFE',
          `XML negative case '${label}' must be rejected with CONFIG_TEMPLATE_UNSAFE`
        );
      }

      // 9e. End-to-end stageAndVerifyRelease + verifyStagedReleaseIntegrity preserves templates, rejects post-stage tampering & rogue Config files
      const stageSrc = path.join(tmpDir, 'hf05_stage_src');
      const stageRoot = path.join(tmpDir, 'hf05_stage_root');
      const activeApp = path.join(tmpDir, 'hf05_active_app');
      const archiveFile = path.join(tmpDir, 'hf05_release.zip');
      fs.mkdirSync(path.join(stageSrc, 'Config'), { recursive: true });
      fs.mkdirSync(path.join(stageSrc, 'backend/src/config'), { recursive: true });
      fs.mkdirSync(path.join(stageSrc, 'backend/src/database'), { recursive: true });
      fs.mkdirSync(path.join(stageSrc, 'backend/src/modules/deployment'), { recursive: true });
      fs.mkdirSync(activeApp, { recursive: true });
      fs.writeFileSync(path.join(stageSrc, 'package.json'), '{"name":"sam-att","version":"2.0.0"}\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'package-lock.json'), '{}\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'tsconfig.json'), '{}\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'vite.config.ts'), 'export default {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'index.html'), '<html></html>\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'server.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/app.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/server.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/config/env.ts'), 'export const env = 1;\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/config/release.ts'), 'export const rel = 1;\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/database/adapter.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/database/cli-preflight.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/modules/deployment/cli-stage.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/modules/deployment/isolatedStaging.ts'), 'export {};\n', 'utf8');
      fs.writeFileSync(path.join(stageSrc, 'backend/src/modules/deployment/releasePolicy.ts'), 'export {};\n', 'utf8');
      fs.copyFileSync(
        path.resolve(process.cwd(), 'Config/application.config.example.json'),
        path.join(stageSrc, 'Config/application.config.example.json')
      );
      fs.copyFileSync(
        path.resolve(process.cwd(), 'Config/winsw-sam-att.template.xml'),
        path.join(stageSrc, 'Config/winsw-sam-att.template.xml')
      );
      fs.writeFileSync(path.join(stageSrc, 'Config/.env'), 'SAM_ATT_DB_PASSWORD=MustNotLeak\n', 'utf8');
      fs.writeFileSync(archiveFile, 'hf05-archive-bytes', 'utf8');

      const archiveSha = sha256File(archiveFile);
      const commitSha = 'a'.repeat(40);
      const policyFile = path.join(tmpDir, 'hf05-approved-releases.json');
      fs.writeFileSync(
        policyFile,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          approvedReleases: [
            {
              id: 'rel-hf05-test',
              version: '2.0.0',
              commitSha,
              artifactSha256: archiveSha,
              minSchemaVersion: '006',
              publishedAt: '2026-12-12T00:00:00.000Z',
              provenance: 'unit-test',
              rollbackAllowed: true,
            },
          ],
        }),
        'utf8'
      );
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyFile;
      const policyStatus = loadApprovedReleasePolicy();

      const staged = await stageAndVerifyRelease({
        policyStatus,
        approvedReleaseId: 'rel-hf05-test',
        stagingRootDir: stageRoot,
        activeAppDir: activeApp,
        sourceDirectory: stageSrc,
        artifactArchivePath: archiveFile,
        verifiedSourceCommitSha: commitSha,
        runCandidateDbPreflight: async () => ({
          ok: true,
          pendingMigrations: [],
          checksumMismatches: [],
          appliedVersions: ['006'],
          errors: [],
        }),
      });

      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'Config/application.config.example.json')), true);
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'Config/winsw-sam-att.template.xml')), true);
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'Config/.env')), false);
      assert.equal(
        staged.verification.files.some((f) => f.relativePath === 'Config/application.config.example.json'),
        true
      );
      assert.equal(
        staged.verification.files.some((f) => f.relativePath === 'Config/winsw-sam-att.template.xml'),
        true
      );

      // Tampering a staged template must fail closed in verifyStagedReleaseIntegrity
      const stagedTplPath = path.join(staged.stagedAppDir, 'Config/application.config.example.json');
      const origBytes = fs.readFileSync(stagedTplPath);
      fs.writeFileSync(stagedTplPath, '{"tampered":true}\n', 'utf8');
      assert.throws(
        () =>
          verifyStagedReleaseIntegrity({
            stagedReleaseDir: staged.stagedReleaseDir,
            policyStatus,
            approvedReleaseId: 'rel-hf05-test',
          }),
        (err: any) => err?.code === 'STAGED_FILE_TAMPERED'
      );
      fs.writeFileSync(stagedTplPath, origBytes);

      // Injecting an unauthorized file under staged/app/Config/ must fail closed
      const roguePath = path.join(staged.stagedAppDir, 'Config/secret.txt');
      fs.writeFileSync(roguePath, 'SECRET', 'utf8');
      assert.throws(
        () =>
          verifyStagedReleaseIntegrity({
            stagedReleaseDir: staged.stagedReleaseDir,
            policyStatus,
            approvedReleaseId: 'rel-hf05-test',
          }),
        (err: any) => err?.code === 'FORBIDDEN_CONFIG_FILE_IN_STAGING'
      );
      fs.rmSync(roguePath, { force: true });

      const cleanVerified = verifyStagedReleaseIntegrity({
        stagedReleaseDir: staged.stagedReleaseDir,
        policyStatus,
        approvedReleaseId: 'rel-hf05-test',
      });
      assert.equal(cleanVerified.approvedEntry.id, 'rel-hf05-test');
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
