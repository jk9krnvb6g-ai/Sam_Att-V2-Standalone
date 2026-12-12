/**
 * ============================================================================
 * SAM-DEV V1.3 FINAL EDITION Adaptation Test Suite
 * ไฟล์: backend/tests/sam-dev-v13-adaptation.test.ts
 * ============================================================================
 * Covers:
 * 1. Easy Deployment Kit: 6 BAT Launchers in BAT/ and root (7-bit ASCII, Admin check, exit codes)
 * 2. Organized PowerShell/ directory & zero duplicate business logic
 * 3. Update & Rollback V1.3 invariants:
 *    - Exact Approved 40-char Git Commit SHA only (rejects main/master/latest/HEAD)
 *    - Displays Current Commit & Target Commit
 *    - Working tree cleanliness check & pre-update readiness
 *    - Pre-update Backup + SHA-256 manifest verification
 *    - Low-privilege build staging & SamAttV2Standalone-only service control
 *    - Post-update HTTPS/DB/Actual Commit check & automatic Application-Only Rollback
 *    - Zero automatic database restore or migration
 * 4. Shared Atomic Operation Lock across Update, Rollback, Backup, and Restart
 * 5. Read-Only Check_Sam_Att.ps1 verification
 * 6. File & Folder Organization (BAT/, PowerShell/, Docs/), bilingual UTF-8 README.txt
 *    with all 6 required fields, and Production Tools/ directory OS Administrators-only ACLs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'node:test';

import {
  collectDirectoryDigests,
  DEFAULT_EXCLUDED_STAGE_TOP_DIRS,
  stageAndVerifyRelease,
} from '../src/modules/deployment/isolatedStaging.ts';
import {
  loadApprovedReleasePolicy,
  verifyApprovedReleaseForUpdate,
} from '../src/modules/deployment/releasePolicy.ts';

const CANONICAL_V14_SCRIPTS = [
  'Install.ps1',
  'Configure.ps1',
  'Manage.ps1',
  'Update.ps1',
  'Backup.ps1',
  'Restore.ps1',
  'Migrate.ps1',
  'HealthCheck.ps1',
  'Uninstall.ps1',
] as const;

const MIGRATION_COMPAT_SCRIPTS = [
  'Install_Sam_Att.ps1',
  'Update_Sam_Att.ps1',
  'Deploy_Sam_Att.ps1',
  'Rollback_Sam_Att.ps1',
  'Backup_Sam_Att.ps1',
  'Reconcile_BackupMetadata_Sam_Att.ps1',
  'Check_Sam_Att.ps1',
  'HealthCheck_Sam_Att.ps1',
  'Preflight_Sam_Att.ps1',
] as const;

function stripPowerShellComments(src: string): string {
  return src
    .replace(/<#[\s\S]*?#>/g, '')
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');
}

test('SAM-DEV V1.3 FINAL EDITION Adaptation Suite', async (t) => {
  await t.test('1. Single Lifecycle Interface: Legacy BAT wrappers removed and all 9 canonical scripts/*.ps1 enforce 7-bit ASCII, CmdletBinding, and safe service isolation', () => {
    const rootEntries = fs.readdirSync(process.cwd(), { withFileTypes: true });
    const rootEntryNamesLower = new Set(rootEntries.map((entry) => entry.name.toLowerCase()));
    assert.equal(rootEntryNamesLower.has('bat'), false, 'Legacy BAT/ directory must be removed');
    for (const legacyBat of [
      'Install_Sam_Att.bat',
      'Update_Sam_Att.bat',
      'Rollback_Sam_Att.bat',
      'Backup_Sam_Att.bat',
      'Check_Sam_Att.bat',
      'Restart_Sam_Att.bat',
      'Deploy_Sam_Att.bat',
    ]) {
      assert.equal(rootEntryNamesLower.has(legacyBat.toLowerCase()), false, `Legacy root BAT wrapper ${legacyBat} must be removed`);
    }

    for (const psName of CANONICAL_V14_SCRIPTS) {
      const fullPath = path.resolve(process.cwd(), 'scripts', psName);
      assert.equal(fs.existsSync(fullPath), true, `Missing canonical lifecycle script: scripts/${psName}`);
      const rawBuf = fs.readFileSync(fullPath);
      assert.equal(rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf, false, `scripts/${psName} must not have UTF-8 BOM`);
      const content = rawBuf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(content), false, `scripts/${psName} must be 100% 7-bit ASCII`);
      assert.ok(content.includes('[CmdletBinding(') && content.includes('param('), `scripts/${psName} must declare [CmdletBinding] and param(...)`);

      const codeOnly = stripPowerShellComments(content);
      assert.equal(/taskkill\s+\/F\s+\/IM\s+node\.exe/i.test(codeOnly), false, `scripts/${psName} must never kill all node.exe processes`);
      assert.equal(/Stop-Process\s+-Name\s+node\b/i.test(codeOnly), false, `scripts/${psName} must never Stop-Process -Name node`);
      assert.equal(/\biisreset\b/i.test(codeOnly), false, `scripts/${psName} must never run iisreset`);
      assert.equal(/\bRestart-Computer\b/i.test(codeOnly), false, `scripts/${psName} must never restart Windows Server`);
    }
  });

  await t.test('2. Zero Duplicate PowerShell/ Wrappers: Legacy PowerShell/ directory removed and all 9 migration/recovery scripts reside strictly in scripts/migration/', () => {
    const rootEntries = fs.readdirSync(process.cwd(), { withFileTypes: true });
    const rootEntryNamesLower = new Set(rootEntries.map((entry) => entry.name.toLowerCase()));
    assert.equal(rootEntryNamesLower.has('powershell'), false, 'Legacy duplicate PowerShell/ wrapper directory must be removed');
    for (const psName of MIGRATION_COMPAT_SCRIPTS) {
      assert.equal(rootEntryNamesLower.has(psName.toLowerCase()), false, `Root legacy script ${psName} must be moved out of root`);
      const migPath = path.resolve(process.cwd(), 'scripts', 'migration', psName);
      assert.equal(fs.existsSync(migPath), true, `Missing migration script: scripts/migration/${psName}`);

      const content = fs.readFileSync(migPath, 'utf8');
      assert.equal(/[^\x00-\x7F]/.test(content), false, `scripts/migration/${psName} must be 100% 7-bit ASCII`);
      assert.ok(content.includes('[CmdletBinding(') && content.includes('param('), `scripts/migration/${psName} must declare [CmdletBinding] and param(...)`);

      // Verify zero forbidden global process kill / server reboot commands
      const codeOnly = stripPowerShellComments(content);
      assert.equal(/taskkill\s+\/F\s+\/IM\s+node\.exe/i.test(codeOnly), false, `scripts/migration/${psName} must never kill all node.exe processes`);
      assert.equal(/Stop-Process\s+-Name\s+node\b/i.test(codeOnly), false, `scripts/migration/${psName} must never Stop-Process -Name node`);
      assert.equal(/\biisreset\b/i.test(codeOnly), false, `scripts/migration/${psName} must never run iisreset`);
      assert.equal(/\bRestart-Computer\b/i.test(codeOnly), false, `scripts/migration/${psName} must never restart Windows Server`);
    }
  });

  await t.test('3. Update_Sam_Att.ps1 enforces Exact Approved Git Commit, rejects main/latest floating refs, displays Current & Target Commit, checks working tree, and delegates to scripts/Update.ps1', () => {
    const updateSamAttSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Update_Sam_Att.ps1'), 'utf8');
    const deploySrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Deploy_Sam_Att.ps1'), 'utf8');
    const rollbackSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Rollback_Sam_Att.ps1'), 'utf8');

    // 1. Rejects main, master, latest, HEAD floating references immediately
    assert.ok(updateSamAttSrc.includes('FLOATING_REF_FORBIDDEN'), 'Update_Sam_Att.ps1 must reject floating refs with FLOATING_REF_FORBIDDEN');
    assert.ok(updateSamAttSrc.includes('main|master|latest|head'), 'Update_Sam_Att.ps1 must block main, master, latest, and head');
    assert.ok(updateSamAttSrc.includes('INVALID_TARGET_COMMIT_FORMAT'), 'Update_Sam_Att.ps1 must validate 40-char hex commit format');
    assert.ok(updateSamAttSrc.includes('UNAPPROVED_TARGET_COMMIT'), 'Update_Sam_Att.ps1 must reject commits not in approved-releases.json');
    assert.ok(updateSamAttSrc.includes('AUTO_UPDATE_POLICY_FORBIDDEN'), 'Update_Sam_Att.ps1 must reject autoUpdate=true');

    // 2. Displays Current Commit and Target Commit
    assert.ok(updateSamAttSrc.includes('Current Commit') && updateSamAttSrc.includes('Target Commit'));

    // 3. Checks Git Working Tree cleanliness before update
    assert.ok(
      (updateSamAttSrc.includes('status --porcelain') ||
        (updateSamAttSrc.includes('"status"') && updateSamAttSrc.includes('"--porcelain"'))) &&
        updateSamAttSrc.includes('DIRTY_WORKING_TREE_REJECTED'),
      'Update_Sam_Att.ps1 must verify working tree cleanliness before updating'
    );

    // 4. Reuses scripts/Update.ps1 -> Stage_Build_Sam_Att.ps1 + Deploy_Sam_Att.ps1 without duplicating logic
    assert.ok(updateSamAttSrc.includes('Join-Path $toolkitRoot "Update.ps1"') && updateSamAttSrc.includes('& $updateEngineScript @forwardArgs'));

    // 5. Deploy_Sam_Att.ps1 backs up before stopping service, stops ONLY SamAttV2Standalone, verifies HealthCheck & Commit, and auto-rollbacks app-only on failure
    assert.ok(deploySrc.includes('Backup_Sam_Att.ps1'), 'Deploy_Sam_Att.ps1 must invoke Backup_Sam_Att.ps1 before deployment');
    assert.ok(deploySrc.includes('[string]$ServiceName = "SamAttV2Standalone"'), 'Deploy_Sam_Att.ps1 must target only SamAttV2Standalone');
    assert.ok(deploySrc.includes('HealthCheck_Sam_Att.ps1'), 'Deploy_Sam_Att.ps1 must verify HTTPS Health, DB, and Actual Commit');
    assert.ok(deploySrc.includes('Rollback_Sam_Att.ps1'), 'Deploy_Sam_Att.ps1 must automatically rollback Application-only on failure');
    const backupSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Backup_Sam_Att.ps1'), 'utf8');
    assert.ok(rollbackSrc.includes('Test-SnapshotIntegrityBeforeStop'), 'Rollback_Sam_Att.ps1 must verify backup-manifest.json and SHA-256 hashes before service stop');
    assert.ok(
      rollbackSrc.includes('NEVER restores or modifies any database') &&
        /databaseTouched\s*=\s*\$false/i.test(backupSrc),
      'Rollback_Sam_Att.ps1 and Backup_Sam_Att.ps1 must never restore or mutate the database'
    );

    // 6. Verify releasePolicy.ts rejects floating refs and unapproved commits in code
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_v13_pol_'));
    const prevPolicyEnv = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    try {
      const policyFile = path.join(tmpDir, 'approved-releases.json');
      const approvedSha = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';
      fs.writeFileSync(
        policyFile,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: '2026-12-02T00:00:00.000Z',
          approvedReleases: [
            {
              id: 'rel-v2.1.0',
              version: '2.1.0',
              releaseTag: 'v2.1.0',
              commitSha: approvedSha,
              artifactSha256: 'e'.repeat(64),
              minSchemaVersion: '006',
              publishedAt: '2026-12-02T00:00:00.000Z',
              provenance: 'github:release',
              notesThai: 'Approved V1.3 release',
              rollbackAllowed: true,
            },
          ],
        }),
        'utf8'
      );
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyFile;
      const status = loadApprovedReleasePolicy();
      assert.equal(status.policyValid, true);
      assert.equal(status.policy.autoUpdate, false);

      assert.throws(
        () => verifyApprovedReleaseForUpdate(status, 'main'),
        (err: any) => err?.code === 'RELEASE_NOT_APPROVED',
        'Floating ref main must be rejected with RELEASE_NOT_APPROVED'
      );
      assert.throws(
        () => verifyApprovedReleaseForUpdate(status, 'latest'),
        (err: any) => err?.code === 'RELEASE_NOT_APPROVED',
        'Floating ref latest must be rejected with RELEASE_NOT_APPROVED'
      );
      assert.throws(
        () => verifyApprovedReleaseForUpdate(status, 'unapproved-release-id'),
        (err: any) => err?.code === 'RELEASE_NOT_APPROVED',
        'Unapproved release ID must be rejected with RELEASE_NOT_APPROVED'
      );

      const matched = verifyApprovedReleaseForUpdate(status, 'rel-v2.1.0');
      assert.ok(matched, 'Exact approved release entry must match');
      assert.equal(matched.commitSha, approvedSha);
    } finally {
      if (prevPolicyEnv === undefined) delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      else process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicyEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('4. Shared Atomic Operation Lock prevents Update, Rollback, Backup, Manage, and Uninstall from running concurrently', () => {
    const lockProtectedScripts: Array<[string, string]> = [
      ['scripts/migration/Deploy_Sam_Att.ps1', 'DEPLOY'],
      ['scripts/migration/Rollback_Sam_Att.ps1', 'ROLLBACK'],
      ['scripts/migration/Backup_Sam_Att.ps1', 'BACKUP'],
      ['scripts/Manage.ps1', 'MANAGE_'],
      ['scripts/migration/Install_Sam_Att.ps1', 'INSTALL_'],
      ['scripts/Uninstall.ps1', 'UNINSTALL'],
    ];

    for (const [scriptName, expectedOp] of lockProtectedScripts) {
      const content = fs.readFileSync(path.resolve(process.cwd(), scriptName), 'utf8');
      assert.ok(
        content.includes('LifecycleLock.ps1') &&
          content.includes('Acquire-AtomicLifecycleLock') &&
          content.includes(`-Operation "${expectedOp}`) &&
          content.includes('Release-AtomicLifecycleLock'),
        `${scriptName} must acquire and release Shared Atomic Lifecycle Lock with Operation '${expectedOp}'`
      );
    }

    const manageSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/Manage.ps1'), 'utf8');
    assert.ok(manageSrc.includes('[string]$ServiceName = "SamAttV2Standalone"'), 'scripts/Manage.ps1 must default strictly to SamAttV2Standalone');
    assert.ok(manageSrc.includes('Stop-Service -Name $ServiceName'), 'scripts/Manage.ps1 must stop only $ServiceName');
    assert.ok(manageSrc.includes('Start-Service -Name $ServiceName'), 'scripts/Manage.ps1 must start only $ServiceName');
  });

  await t.test('5. Check_Sam_Att.ps1 is strictly Read-Only and verifies Current Commit, Policy, Working Tree, Lock, Backup, Preflight, and HealthCheck', () => {
    const checkSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Check_Sam_Att.ps1'), 'utf8');
    assert.ok(checkSrc.includes('readOnlyMode         = $true'), 'Check_Sam_Att.ps1 must enforce readOnlyMode = $true');
    assert.ok(checkSrc.includes('databaseTouched      = $false'), 'Check_Sam_Att.ps1 must report databaseTouched = $false');
    assert.ok(checkSrc.includes('FLOATING_REF_FORBIDDEN'), 'Check_Sam_Att.ps1 must reject floating refs when verifying -TargetCommit');
    assert.ok(checkSrc.includes('Preflight_Sam_Att.ps1'), 'Check_Sam_Att.ps1 must run Preflight_Sam_Att.ps1');
    assert.ok(checkSrc.includes('HealthCheck_Sam_Att.ps1'), 'Check_Sam_Att.ps1 must run HealthCheck_Sam_Att.ps1');
    assert.equal(/Acquire-AtomicLifecycleLock|Stop-Service|Start-Service|Remove-Item/i.test(stripPowerShellComments(checkSrc)), false, 'Check_Sam_Att.ps1 must never acquire locks, stop/start services, or delete files');
  });

  await t.test('6. Consolidated Source Tree (single lowercase docs/, zero duplicate BAT/PowerShell/Service/Docs) and Production Tools/ OS Administrators-only ACLs', () => {
    const rootEntries = fs.readdirSync(process.cwd(), { withFileTypes: true });
    const docsEntries = rootEntries.filter((entry) => entry.name.toLowerCase() === 'docs');
    assert.equal(docsEntries.length, 1, 'Expected exactly one docs/ directory at repository root');
    assert.equal(docsEntries[0].name, 'docs', 'Canonical documentation directory must be lowercase docs/');
    assert.equal(docsEntries[0].isDirectory(), true, 'docs must be a directory');

    for (const removedDir of ['BAT', 'PowerShell', 'Service']) {
      const duplicateEntries = rootEntries.filter((entry) => entry.name.toLowerCase() === removedDir.toLowerCase());
      assert.equal(duplicateEntries.length, 0, `Duplicate ${removedDir}/ directory must not exist`);
    }

    const configEntries = fs.readdirSync(path.resolve(process.cwd(), 'Config'), { withFileTypes: true });
    const winswTemplateEntry = configEntries.find((entry) => entry.name === 'winsw-sam-att.template.xml');
    assert.equal(Boolean(winswTemplateEntry && winswTemplateEntry.isFile()), true, 'Canonical Config/winsw-sam-att.template.xml must exist');

    const docsFileEntries = new Map(
      fs
        .readdirSync(path.resolve(process.cwd(), 'docs'), { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => [entry.name, entry])
    );
    const requiredDocs = [
      'ARCHITECTURE.md',
      'BACKUP-RESTORE.md',
      'CLEANUP-REPORT.md',
      'CONFIGURATION.md',
      'IMPLEMENTATION-STATUS.md',
      'INSTALLATION.md',
      'MIGRATION.md',
      'SAM-DEV-V1.4.md',
      'SCANNER_TIME_MANAGEMENT.md',
      'SECURITY.md',
      'TEST-REPORT.md',
      'UPDATE.md',
      'api.openapi.yaml',
    ];
    for (const docName of requiredDocs) {
      assert.equal(docsFileEntries.has(docName), true, `Missing canonical docs/${docName}`);
      const docPath = path.resolve(process.cwd(), 'docs', docName);
      const buf = fs.readFileSync(docPath);
      assert.equal(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `docs/${docName} must be UTF-8 without BOM`);
      assert.equal(buf.includes(0x0d), false, `docs/${docName} must use LF-only line endings`);
    }

    // Verify Production Tools/ directory creation & OS Administrators-only Modify ACL in Install_Sam_Att.ps1
    const installerSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
    const bootstrapSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/BootstrapRuntime.ps1'), 'utf8');

    assert.ok(
      installerSrc.includes('$ToolsDir   = Join-Path $SamAttRoot "Tools"') &&
        installerSrc.includes('$DeployToolsDir         = Join-Path $DeploymentsDir "Tools"') &&
        installerSrc.includes('Set-RestrictedFileAcl -TargetPath $ToolsDir -ExtraAccount $ServiceAccount -IsDirectory -AccessLevel "Read"') &&
        installerSrc.includes('Set-RestrictedFileAcl -TargetPath $DeployToolsDir -ExtraAccount "" -IsDirectory -AccessLevel "Read"') &&
        installerSrc.includes('"*S-1-5-18:${grantSuffix}" "*S-1-5-32-544:${grantSuffix}"'),
      'Install_Sam_Att.ps1 must create Tools/ directories outside App and restrict modify/write permissions strictly to OS Administrators (*S-1-5-32-544) and SYSTEM (*S-1-5-18)'
    );

    assert.ok(
      bootstrapSrc.includes('@(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")'),
      'Invoke-SamAttRobocopyMirror in scripts/BootstrapRuntime.ps1 must exclude root .git, .github, Config, Certs, Logs, Tools, and CI tests directories from production copies'
    );
  });

  await t.test('7. Windows PowerShell 5.1 Parameter Contract & Forwarding Integrity (BAT -> PowerShell/Wrapper -> Update_Sam_Att.ps1 -> Update.ps1 -> Deploy_Sam_Att.ps1 -> Stage_Build_Sam_Att.ps1)', () => {
    function extractDeclaredParams(scriptRelPath: string): { names: Set<string>; aliases: Set<string>; allAccepted: Set<string> } {
      const fullPath = path.resolve(process.cwd(), scriptRelPath);
      const raw = stripPowerShellComments(fs.readFileSync(fullPath, 'utf8'));
      const paramBlockMatch = raw.match(/param\s*\(([\s\S]*?)\n\)/);
      assert.ok(paramBlockMatch, `Missing param(...) block in ${scriptRelPath}`);
      const block = paramBlockMatch[1];

      const names = new Set<string>();
      const aliases = new Set<string>();
      for (const m of block.matchAll(/\[(?:string|int|switch|string\[\])\]\s*\$([A-Za-z0-9_]+)/g)) {
        names.add(m[1]);
      }
      for (const m of block.matchAll(/\[Alias\(([^)]+)\)\]/g)) {
        for (const q of m[1].matchAll(/"([^"]+)"/g)) {
          aliases.add(q[1]);
        }
      }
      return {
        names,
        aliases,
        allAccepted: new Set<string>([...names, ...aliases]),
      };
    }

    function extractForwardedKeys(scriptRelPath: string, hashVarName: string): Set<string> {
      const fullPath = path.resolve(process.cwd(), scriptRelPath);
      const raw = stripPowerShellComments(fs.readFileSync(fullPath, 'utf8'));
      const keys = new Set<string>();

      const initRegex = new RegExp(`\\$${hashVarName}\\s*=\\s*@\\{([\\s\\S]*?)\\}`, 'm');
      const initMatch = raw.match(initRegex);
      if (initMatch) {
        for (const m of initMatch[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*=/gm)) {
          keys.add(m[1]);
        }
      }

      const indexRegex = new RegExp(`\\$${hashVarName}\\[["']([A-Za-z0-9_]+)["']\\]\\s*=`, 'g');
      for (const m of raw.matchAll(indexRegex)) {
        keys.add(m[1]);
      }
      return keys;
    }

    // 1. Verify scripts/migration/Update_Sam_Att.ps1 -> scripts/Update.ps1 -> scripts/migration/Deploy_Sam_Att.ps1 -> scripts/Stage_Build_Sam_Att.ps1 parameter contracts
    const updateSamAttParams = extractDeclaredParams('scripts/migration/Update_Sam_Att.ps1');
    const updateEngineParams = extractDeclaredParams('scripts/Update.ps1');
    const deployParams = extractDeclaredParams('scripts/migration/Deploy_Sam_Att.ps1');
    const stageParams = extractDeclaredParams('scripts/Stage_Build_Sam_Att.ps1');
    const rollbackParams = extractDeclaredParams('scripts/migration/Rollback_Sam_Att.ps1');
    const healthCheckParams = extractDeclaredParams('scripts/migration/HealthCheck_Sam_Att.ps1');
    const manageParams = extractDeclaredParams('scripts/Manage.ps1');
    const checkParams = extractDeclaredParams('scripts/migration/Check_Sam_Att.ps1');

    // Supported core update parameters & aliases must be present across Update_Sam_Att.ps1, scripts/Update.ps1, Deploy_Sam_Att.ps1, and Stage_Build_Sam_Att.ps1
    for (const requiredKey of ['DryRun', 'TargetCommit', 'ApprovedReleaseId', 'ReleaseId', 'SourceArchivePath', 'ArtifactArchivePath']) {
      assert.equal(updateSamAttParams.allAccepted.has(requiredKey), true, `Update_Sam_Att.ps1 must support -${requiredKey}`);
      assert.equal(updateEngineParams.allAccepted.has(requiredKey), true, `scripts/Update.ps1 must support -${requiredKey}`);
      assert.equal(deployParams.allAccepted.has(requiredKey), true, `Deploy_Sam_Att.ps1 must support -${requiredKey}`);
      assert.equal(stageParams.allAccepted.has(requiredKey), true, `scripts/Stage_Build_Sam_Att.ps1 must support -${requiredKey}`);
    }

    // 2. Forbidden unsafe skip parameters must NOT exist in Update_Sam_Att.ps1, scripts/Update.ps1, Deploy_Sam_Att.ps1, Manage.ps1, or Check_Sam_Att.ps1
    const forbiddenUpdateSkipFlags = ['SkipServiceRestart', 'SkipHealthCheck', 'SkipTests', 'AllowDirtyWorkingTree'];
    for (const flag of forbiddenUpdateSkipFlags) {
      assert.equal(updateSamAttParams.allAccepted.has(flag), false, `Update_Sam_Att.ps1 must NOT accept unsafe skip flag -${flag}`);
      assert.equal(updateEngineParams.allAccepted.has(flag), false, `scripts/Update.ps1 must NOT accept unsafe skip flag -${flag}`);
      assert.equal(deployParams.allAccepted.has(flag), false, `Deploy_Sam_Att.ps1 must NOT accept unsafe skip flag -${flag}`);
      assert.equal(manageParams.allAccepted.has(flag), false, `scripts/Manage.ps1 must NOT accept unsafe skip flag -${flag}`);
      assert.equal(checkParams.allAccepted.has(flag), false, `Check_Sam_Att.ps1 must NOT accept unsafe skip flag -${flag}`);
    }

    // 3. Every key placed into $forwardArgs in Update_Sam_Att.ps1 MUST be a valid parameter in scripts/Update.ps1
    const updateSamAttForwardKeys = extractForwardedKeys('scripts/migration/Update_Sam_Att.ps1', 'forwardArgs');
    assert.ok(updateSamAttForwardKeys.size > 0, 'Update_Sam_Att.ps1 must construct $forwardArgs');
    for (const key of updateSamAttForwardKeys) {
      assert.equal(
        updateEngineParams.allAccepted.has(key),
        true,
        `Update_Sam_Att.ps1 forwards -$forwardArgs[${key}] to scripts/Update.ps1, which does not accept -${key}`
      );
    }

    // 4. Every key placed into $deployArgs in scripts/Update.ps1 MUST be a valid parameter in Deploy_Sam_Att.ps1
    const updateToDeployKeys = extractForwardedKeys('scripts/Update.ps1', 'deployArgs');
    assert.ok(updateToDeployKeys.size > 0, 'scripts/Update.ps1 must construct $deployArgs');
    for (const key of updateToDeployKeys) {
      assert.equal(
        deployParams.allAccepted.has(key),
        true,
        `scripts/Update.ps1 forwards -$deployArgs[${key}] to Deploy_Sam_Att.ps1, which does not accept -${key}`
      );
    }

    // 5. Every key placed into $rbArgs in scripts/Update.ps1 MUST be a valid parameter in Rollback_Sam_Att.ps1
    const updateToRollbackKeys = extractForwardedKeys('scripts/Update.ps1', 'rbArgs');
    for (const key of updateToRollbackKeys) {
      assert.equal(
        rollbackParams.allAccepted.has(key),
        true,
        `scripts/Update.ps1 forwards -$rbArgs[${key}] to Rollback_Sam_Att.ps1, which does not accept -${key}`
      );
    }

    // 6. Every key placed into $stageArgs and $hcParams in Deploy_Sam_Att.ps1 MUST exist in Stage_Build_Sam_Att.ps1 and HealthCheck_Sam_Att.ps1
    const deployToStageKeys = extractForwardedKeys('scripts/migration/Deploy_Sam_Att.ps1', 'stageArgs');
    for (const key of deployToStageKeys) {
      assert.equal(
        stageParams.allAccepted.has(key),
        true,
        `Deploy_Sam_Att.ps1 forwards -$stageArgs[${key}] to Stage_Build_Sam_Att.ps1, which does not accept -${key}`
      );
    }
    const deployToHcKeys = extractForwardedKeys('scripts/migration/Deploy_Sam_Att.ps1', 'hcParams');
    for (const key of deployToHcKeys) {
      assert.equal(
        healthCheckParams.allAccepted.has(key),
        true,
        `Deploy_Sam_Att.ps1 forwards -$hcParams[${key}] to HealthCheck_Sam_Att.ps1, which does not accept -${key}`
      );
    }
  });

  await t.test('8. Production approved-releases.json is isolated from CI Fixtures and Scripts Enforce Strict Policy Security Guards', () => {
    const prodPolicyPath = path.resolve(process.cwd(), 'approved-releases.json');
    assert.equal(fs.existsSync(prodPolicyPath), true, 'Missing root approved-releases.json');
    const prodPolicy = JSON.parse(fs.readFileSync(prodPolicyPath, 'utf8'));
    assert.equal(prodPolicy.schemaVersion, 1, 'Production approved-releases.json must have schemaVersion = 1');
    assert.equal(prodPolicy.autoUpdate, false, 'Production approved-releases.json must have autoUpdate = false');
    assert.equal(
      Array.isArray(prodPolicy.approvedReleases),
      true,
      'Production approved-releases.json must have an approvedReleases array'
    );

    const forbiddenCiFixtureIds = new Set(['rel-v2.0.0-phase-b', 'rel-ci-fixture-v2.1.1', 'rel-ci-upgrade']);
    const forbiddenCiCommits = new Set([
      '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
      'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    ]);
    for (const entry of prodPolicy.approvedReleases) {
      assert.equal(
        forbiddenCiFixtureIds.has(String(entry.id || '')),
        false,
        `Production approved-releases.json must NOT contain CI/test fixture release id '${entry.id}'`
      );
      assert.equal(
        forbiddenCiCommits.has(String(entry.commitSha || '').toLowerCase()),
        false,
        `Production approved-releases.json must NOT contain CI/test fixture commit '${entry.commitSha}'`
      );
    }

    const updateSamAttSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Update_Sam_Att.ps1'), 'utf8');
    const checkSamAttSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Check_Sam_Att.ps1'), 'utf8');
    assert.ok(
      updateSamAttSrc.includes('INVALID_POLICY_SCHEMA') &&
        updateSamAttSrc.includes('INVALID_APPROVED_POLICY_JSON') &&
        updateSamAttSrc.includes('POLICY_MISSING') &&
        updateSamAttSrc.includes('TARGET_COMMIT_RELEASE_MISMATCH'),
      'Update_Sam_Att.ps1 must fail closed on invalid policy JSON/schema, missing explicit policy path, and commit/release mismatch'
    );
    assert.ok(
      checkSamAttSrc.includes('APPROVED_POLICY_SCHEMA_INVALID') &&
        checkSamAttSrc.includes('AUTO_UPDATE_POLICY_FORBIDDEN') &&
        checkSamAttSrc.includes('TARGET_COMMIT_RELEASE_MISMATCH'),
      'Check_Sam_Att.ps1 must fail closed on invalid policy schema, autoUpdate=true, and commit/release mismatch'
    );
  });

  await t.test('9. HOTFIX #12-#18: Authoritative Backup Release Identity, Canonical LKG Compatibility, Safe Metadata Reconciliation & PS 5.1 Production Safety', () => {
    const releaseIdHelperPath = path.resolve(process.cwd(), 'scripts/ReleaseIdentity.ps1');
    const backupSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Backup_Sam_Att.ps1'), 'utf8');
    const checkSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Check_Sam_Att.ps1'), 'utf8');
    const rollbackSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Rollback_Sam_Att.ps1'), 'utf8');
    const reconcileSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Reconcile_BackupMetadata_Sam_Att.ps1'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/Install_Sam_Att.ps1'), 'utf8');
    const healthSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts/migration/HealthCheck_Sam_Att.ps1'), 'utf8');

    assert.equal(fs.existsSync(releaseIdHelperPath), true, 'Missing scripts/ReleaseIdentity.ps1');
    const helperSrc = fs.readFileSync(releaseIdHelperPath, 'utf8');
    assert.equal(/[^\x00-\x7F]/.test(helperSrc), false, 'scripts/ReleaseIdentity.ps1 must be 100% 7-bit ASCII');
    assert.equal(/[^\x00-\x7F]/.test(reconcileSrc), false, 'Reconcile_BackupMetadata_Sam_Att.ps1 must be 100% 7-bit ASCII');

    // Read-only helper must never touch locks, services, or files
    const helperCode = stripPowerShellComments(helperSrc);
    assert.equal(
      /Acquire-AtomicLifecycleLock|Stop-Service|Start-Service|Remove-Item/i.test(helperCode),
      false,
      'scripts/ReleaseIdentity.ps1 must be strictly read-only so Check_Sam_Att.ps1 remains read-only'
    );

    // BUG A: Authoritative release-manifest.json priority & canonical v2 schema
    assert.ok(
      helperSrc.includes('Resolve-SamAttInstalledReleaseIdentity') &&
        helperSrc.includes('INVALID_RELEASE_MANIFEST') &&
        helperSrc.includes('RELEASE_IDENTITY_UNESTABLISHED') &&
        helperSrc.includes('staleGitHeadIgnored'),
      'ReleaseIdentity.ps1 must prioritize release-manifest.json, reject stale .git overrides, and fail closed when unestablished'
    );
    assert.ok(
      backupSrc.includes('Resolve-SamAttInstalledReleaseIdentity') &&
        backupSrc.includes('schemaVersion         = 2') &&
        backupSrc.includes('commitSha             = $commitSha') &&
        backupSrc.includes('commitHash            = $commitSha') &&
        backupSrc.includes('last_known_good.json.sha256') || backupSrc.includes('"$lkgPath.sha256"'),
      'Backup_Sam_Att.ps1 must write canonical v2 commitSha + commitHash and LKG sha256 sidecar'
    );
    assert.ok(
      installSrc.includes('Preserving existing valid release-manifest.json') &&
        healthSrc.includes('INVALID_RELEASE_MANIFEST'),
      'Install_Sam_Att.ps1 must preserve valid installed manifest and HealthCheck_Sam_Att.ps1 must fail closed on invalid manifest'
    );

    // BUG B: LKG Schema Compatibility, Conflict Rejection & Readiness Gating
    assert.ok(
      helperSrc.includes('Resolve-SamAttMetadataCommitIdentity') &&
        helperSrc.includes('CONFLICTING_COMMIT_METADATA') &&
        helperSrc.includes('Test-SamAttBackupAndLkgIntegrity') &&
        helperSrc.includes('PRODUCTION_ARTIFACT') &&
        helperSrc.includes('DEV_CLEAN_GIT_WORKTREE') &&
        helperSrc.includes('DEV_DIRTY_GIT_WORKTREE'),
      'ReleaseIdentity.ps1 must handle canonical/legacy commit metadata, reject conflicts, and distinguish production artifacts from dev git worktrees'
    );
    assert.ok(
      checkSrc.includes('Test-SamAttBackupAndLkgIntegrity') &&
        checkSrc.includes('$overallOk = $preflightPassed -and $healthPassed -and $identityValid -and $backupIdentityValid'),
      'Check_Sam_Att.ps1 must gate readiness PASS on backup & release identity validation'
    );
    assert.ok(
      rollbackSrc.includes('Test-SamAttSnapshotDirectorySafety') &&
        rollbackSrc.includes('LKG_SNAPSHOT_COMMIT_MISMATCH') &&
        helperSrc.includes('SNAPSHOT_IDENTITY_MISMATCH'),
      'Rollback_Sam_Att.ps1 must reject snapshot and LKG commit identity mismatches BEFORE stopping SamAttV2Standalone'
    );

    // Safe Backup Metadata Reconciliation Guards
    assert.ok(
      reconcileSrc.includes('$isDryRunMode = (-not $Apply) -or $DryRun -or $WhatIfPreference') &&
        reconcileSrc.includes('-VerifyFileHashes') &&
        reconcileSrc.includes('-VerifyExactFileSet') &&
        reconcileSrc.includes('ADMINISTRATOR_REQUIRED') &&
        reconcileSrc.includes('CONFIRMATION_REQUIRED') &&
        reconcileSrc.includes('RECONCILE_BACKUP_METADATA') &&
        reconcileSrc.includes('INDEPENDENT_EVIDENCE_REQUIRED') &&
        reconcileSrc.includes('INDEPENDENT_EVIDENCE_CONFLICT') &&
        reconcileSrc.includes('reconciliation_originals_') &&
        reconcileSrc.includes('backup_reconciliation_audit.log') &&
        reconcileSrc.includes('databaseTouched     = $false') &&
        reconcileSrc.includes('serviceStopped      = $false'),
      'Reconcile_BackupMetadata_Sam_Att.ps1 must enforce DryRun by default, admin + explicit confirmation, full snapshot/policy/evidence verification, original backup preservation, and audit logging'
    );

    // HOTFIX #12 Final Completion FIX B + HOTFIX #15: PS 5.1 Atomic Replacement + SID-Based NTFS ACL Preservation + Verified Recovery
    assert.equal(
      /\[System\.IO\.File\]::Replace\s*\([^,]+,[^,]+,\s*\$null/i.test(reconcileSrc),
      false,
      'Reconcile_BackupMetadata_Sam_Att.ps1 must never pass $null to [System.IO.File]::Replace on Windows PowerShell 5.1'
    );
    assert.equal(
      /\[System\.IO\.File\]::Replace\s*\([^,]+,[^,]+,[^,]+,\s*\$true\s*\)/i.test(reconcileSrc),
      false,
      'Reconcile_BackupMetadata_Sam_Att.ps1 must set ignoreMetadataErrors=$false in [System.IO.File]::Replace'
    );
    assert.equal(
      /(?:Get-Acl|Set-Acl|GetAccessControl|SetAccessControl|CreationTimeUtc)[^\n\r]*catch\s*\{\s*\}/i.test(reconcileSrc),
      false,
      'Reconcile_BackupMetadata_Sam_Att.ps1 must never silently swallow ACL or timestamp errors in empty catch blocks'
    );

    assert.ok(
      reconcileSrc.includes('.atomicbak_') &&
        reconcileSrc.includes('Get-SamAttFileSecuritySnapshot') &&
        reconcileSrc.includes('Set-SamAttFileSecuritySnapshot') &&
        reconcileSrc.includes('Assert-SamAttFileSecuritySnapshotEqual') &&
        reconcileSrc.includes('[System.IO.File]::GetAccessControl') &&
        reconcileSrc.includes('[System.IO.File]::SetAccessControl') &&
        reconcileSrc.includes('[System.Security.Principal.SecurityIdentifier]') &&
        reconcileSrc.includes('[System.IO.File]::Replace($tmpPath, $DestinationPath, $atomicBackupPath, $false)') &&
        reconcileSrc.includes('CreationTimeUtc') &&
        reconcileSrc.includes('[System.IO.File]::Delete($atomicBackupPath)') &&
        reconcileSrc.includes('ATOMIC_RECOVERY_FAILED') &&
        reconcileSrc.includes('retainRecoveryArtifacts') &&
        reconcileSrc.includes('RECONCILIATION_WRITE_FAILED') &&
        reconcileSrc.includes('RECONCILIATION_ROLLBACK_FAILED'),
      'Reconcile_BackupMetadata_Sam_Att.ps1 must enforce SID-based NTFS ACL/owner/CreationTimeUtc preservation, temp pre-ACL hardening, ignoreMetadataErrors=$false, verified recovery, and artifact retention on recovery failure'
    );
    const lockAcquirePos = reconcileSrc.indexOf('Acquire-AtomicLifecycleLock');
    const postLockRevalPos = reconcileSrc.indexOf('$lockedState = Invoke-SamAttReconciliationVerification', lockAcquirePos);
    const origBackupPos = reconcileSrc.indexOf('reconciliation_originals_$stamp', lockAcquirePos);
    assert.ok(
      lockAcquirePos > 0 && postLockRevalPos > lockAcquirePos && origBackupPos > postLockRevalPos,
      'Reconcile_BackupMetadata_Sam_Att.ps1 must revalidate full snapshot/policy/evidence/LKG state AFTER acquiring lifecycle lock and BEFORE modifying metadata'
    );

    // HOTFIX #14/#16: Windows PowerShell 5.1 Encoding & .NET Constructor Compatibility Guard across Production PS1 Files
    const repoRoot = process.cwd();
    const prodPs1Files: string[] = [];
    for (const dirPath of [
      repoRoot,
      path.join(repoRoot, 'scripts'),
      path.join(repoRoot, 'scripts', 'migration'),
      path.join(repoRoot, 'deployment'),
    ]) {
      assert.equal(fs.existsSync(dirPath), true, `Expected staged directory missing: ${dirPath}`);
      for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.ps1')) {
          prodPs1Files.push(path.join(dirPath, entry.name));
        }
      }
    }
    for (const targetFile of prodPs1Files) {
      const content = fs.readFileSync(targetFile, 'utf8');
      assert.equal(
        /\[System\.Text\.Encoding\]::new\s*\(/i.test(content),
        false,
        `${path.relative(repoRoot, targetFile)} must never invoke abstract [System.Text.Encoding]::new(...) in Windows PowerShell 5.1 — use [System.Text.UTF8Encoding]::new($false)`
      );
      assert.equal(
        /\$(?:sec|acl|dacl|curOwnerSec|ownerSec|groupSec|aclInit|afterSuccessAcl|afterRecoverAcl|inhExpAcl|unrecAcl|manSecAcl)\.AreAccessRuleProtected\b/.test(content),
        false,
        `${path.relative(repoRoot, targetFile)} must never access singular .AreAccessRuleProtected on native .NET ObjectSecurity/FileSecurity — use .AreAccessRulesProtected`
      );
      assert.equal(
        /[^\x00-\x7F]/.test(content),
        false,
        `${path.relative(repoRoot, targetFile)} must remain 100% 7-bit ASCII`
      );
    }
    assert.ok(
      reconcileSrc.includes('AreAccessRuleProtected = [bool]$sec.AreAccessRulesProtected'),
      'HOTFIX #16: Reconcile_BackupMetadata_Sam_Att.ps1 must use native $sec.AreAccessRulesProtected while preserving snapshot property contract'
    );

    // HOTFIX #17/#18: Transaction Recovery Audit, StrictMode Collection Safety & Production Fault-Injection Isolation
    const stageBuildSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
    const updateWorkerSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'UpdateWorker.ps1'), 'utf8');

    assert.ok(
      reconcileSrc.includes('Assert-SamAttIsolatedCiHookTarget') &&
        reconcileSrc.includes('SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY') &&
        reconcileSrc.includes('ReparsePoint') &&
        reconcileSrc.includes('FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION') &&
        reconcileSrc.includes('ORIGINALS_PRESERVATION_FAILED') &&
        reconcileSrc.includes('RECONCILIATION_POST_VERIFY_FAILED') &&
        reconcileSrc.includes('RECONCILIATION_AUDIT_LOG_FAILED') &&
        reconcileSrc.includes('RECOVERY_FAILED_ARTIFACTS_RETAINED') &&
        reconcileSrc.includes('ExistedOriginally') &&
        reconcileSrc.includes('Attempted'),
      'HOTFIX #17/#18: Reconcile_BackupMetadata_Sam_Att.ps1 must enforce canonical/temp/marker/reparse/drive-agnostic isolation gate, per-file transaction ledger, absent-sidecar cleanup, post-verify/audit rollback, and artifact retention'
    );

    for (const forbiddenCliHook of [
      'TestFaultInjectionPhase',
      'SAM_ATT_CI_FAULT_INJECTION',
      'SimulateFailureAfterBackup',
      'SimulateAclRestorationFailure',
      'SimulateRecoveryFailure',
      'SimulatePreReplaceFailure',
    ]) {
      assert.equal(
        reconcileSrc.includes(forbiddenCliHook),
        false,
        `Production reconciliation scripts must NEVER expose fault-injection flag/env '${forbiddenCliHook}'`
      );
    }

    assert.ok(
      backupSrc.includes('$allSnapshots = @(Get-ChildItem -Path $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending)') &&
        backupSrc.includes('$toRemove = @($allSnapshots | Select-Object -Skip $RetentionCount)') &&
        installSrc.includes('$remoteAddresses = @(($FirewallRemoteAddress -split ",")') &&
        stageBuildSrc.includes('@($preflightObj.pendingMigrations).Count') &&
        updateWorkerSrc.includes('$entries = @($entries | Select-Object -Last 500)') &&
        updateWorkerSrc.includes('@($preflightObj.pendingMigrations).Count'),
      'HOTFIX #18: PowerShell scripts must wrap dynamic collections in @(...) to stay safe for 0, 1, and N elements under Set-StrictMode -Version Latest'
    );

    // Ensure test fault-injection hooks are NEVER exposed in backend web endpoints or runtime configuration
    const backendSrcDir = path.join(repoRoot, 'backend', 'src');
    const walkTsFiles = (dir: string): string[] => {
      const results: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...walkTsFiles(full));
        } else if (entry.isFile() && /\.(ts|tsx|js|mjs)$/i.test(entry.name)) {
          results.push(full);
        }
      }
      return results;
    };
    for (const srcFile of walkTsFiles(backendSrcDir)) {
      const srcContent = fs.readFileSync(srcFile, 'utf8');
      assert.equal(
        srcContent.includes('TestFaultInjectionPhase') ||
          srcContent.includes('SAM_ATT_CI_FAULT_INJECTION') ||
          srcContent.includes('CiCheckpointHook'),
        false,
        `${path.relative(repoRoot, srcFile)} must never reference test fault-injection hooks`
      );
    }
  });

  await t.test('10. HOTFIX #20: Production Staging Excludes CI-Only Harness & Workflow Files and Staged Tests Have Zero Repo-Only Dependencies', async () => {
    const repoRoot = process.cwd();
    const bootstrapSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'BootstrapRuntime.ps1'), 'utf8');
    const stageSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'Stage_Build_Sam_Att.ps1'), 'utf8');
    const deploySrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'migration', 'Deploy_Sam_Att.ps1'), 'utf8');
    const installSrc = fs.readFileSync(path.resolve(repoRoot, 'scripts', 'migration', 'Install_Sam_Att.ps1'), 'utf8');

    // 1. PowerShell & Node staging layers must consistently exclude repo/CI-only root directories
    for (const reqDir of ['.git', '.github', 'Config', 'Certs', 'Logs', 'Tools', 'tests']) {
      assert.equal(
        DEFAULT_EXCLUDED_STAGE_TOP_DIRS.includes(reqDir as any),
        true,
        `DEFAULT_EXCLUDED_STAGE_TOP_DIRS in isolatedStaging.ts must exclude '${reqDir}'`
      );
    }
    assert.ok(
      bootstrapSrc.includes('function Assert-SamAttNoForbiddenRepoArtifacts') &&
        stageSrc.includes('Assert-SamAttNoForbiddenRepoArtifacts') &&
        deploySrc.includes('Assert-SamAttNoForbiddenRepoArtifacts') &&
        installSrc.includes('Assert-SamAttNoForbiddenRepoArtifacts'),
      'BootstrapRuntime.ps1, Stage_Build_Sam_Att.ps1, Deploy_Sam_Att.ps1, and Install_Sam_Att.ps1 must fail closed if CI-only artifacts enter staging or production'
    );

    // 2. Stage-from-source simulation proves tests/ci/, .github/, .git/, and Tools/ are never copied into stagedAppDir or manifest
    const tmpIso = fs.mkdtempSync(path.join(os.tmpdir(), 'sam_att_hf20_stage_iso_'));
    const prevPolicy = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    try {
      const srcRepo = path.join(tmpIso, 'repo_src');
      const activeApp = path.join(tmpIso, 'active_app');
      const stagingRoot = path.join(tmpIso, 'staging');
      const archivePath = path.join(tmpIso, 'rel.zip');
      const policyPath = path.join(tmpIso, 'approved-releases.json');
      const commitSha = 'f'.repeat(40);

      fs.mkdirSync(path.join(srcRepo, 'backend', 'src', 'config'), { recursive: true });
      fs.mkdirSync(path.join(srcRepo, 'tests', 'ci'), { recursive: true });
      fs.mkdirSync(path.join(srcRepo, '.github', 'workflows'), { recursive: true });
      fs.mkdirSync(path.join(srcRepo, '.git'), { recursive: true });
      fs.mkdirSync(path.join(srcRepo, 'Tools'), { recursive: true });
      fs.mkdirSync(activeApp, { recursive: true });

      fs.writeFileSync(path.join(srcRepo, 'package.json'), '{"name":"sam-att","version":"2.0.0"}', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'server.ts'), 'export const srv = true;', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'backend', 'src', 'config', 'env.ts'), 'export const envOk = true;', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'backend', 'src', 'config', 'release.ts'), 'export const relOk = true;', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'tests', 'ci', 'Test_Reconcile_Recovery_CI.ps1'), '# CI ONLY HARNESS', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'tests', 'ci', 'repository-ci-compliance.test.ts'), '// CI ONLY TEST', 'utf8');
      fs.writeFileSync(path.join(srcRepo, '.github', 'workflows', 'ci.yml'), 'name: CI', 'utf8');
      fs.writeFileSync(path.join(srcRepo, '.git', 'HEAD'), 'ref: refs/heads/main', 'utf8');
      fs.writeFileSync(path.join(srcRepo, 'Tools', 'Check_Sam_Att.bat'), '@echo off', 'utf8');

      const digests = collectDirectoryDigests(srcRepo);
      assert.equal(digests.some((d) => d.relativePath.startsWith('tests/')), false, 'collectDirectoryDigests must exclude tests/');
      assert.equal(digests.some((d) => d.relativePath.startsWith('.github/')), false, 'collectDirectoryDigests must exclude .github/');
      assert.equal(digests.some((d) => d.relativePath.startsWith('.git/')), false, 'collectDirectoryDigests must exclude .git/');
      assert.equal(digests.some((d) => d.relativePath.startsWith('Tools/')), false, 'collectDirectoryDigests must exclude Tools/');
      assert.equal(digests.some((d) => d.relativePath === 'backend/src/config/env.ts'), true, 'collectDirectoryDigests must preserve backend/src/config/env.ts');

      fs.writeFileSync(archivePath, 'VERIFIED_ARCHIVE_FOR_ISO_TEST', 'utf8');
      const archiveSha = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex').toLowerCase();
      fs.writeFileSync(
        policyPath,
        JSON.stringify({
          schemaVersion: 1,
          autoUpdate: false,
          allowedRepository: 'jk9krnvb6g-ai/Sam_Att-V2-Standalone',
          allowedBranch: 'main',
          updatedAt: '2026-12-03T00:00:00.000Z',
          approvedReleases: [
            {
              id: 'rel-hf20-iso',
              version: '2.0.0',
              releaseTag: 'v2.0.0-hf20',
              commitSha,
              artifactSha256: archiveSha,
              minSchemaVersion: '006',
              publishedAt: '2026-12-03T00:00:00.000Z',
              provenance: 'ci:hf20',
              notesThai: 'HF20 Isolation Test',
              rollbackAllowed: true,
            },
          ],
        }),
        'utf8'
      );
      process.env.SAM_ATT_APPROVED_RELEASES_FILE = policyPath;
      const policyStatus = loadApprovedReleasePolicy();

      const staged = await stageAndVerifyRelease({
        releaseId: 'stage_hf20_iso',
        policyStatus,
        approvedReleaseId: 'rel-hf20-iso',
        stagingRootDir: stagingRoot,
        activeAppDir: activeApp,
        sourceDirectory: srcRepo,
        artifactArchivePath: archivePath,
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

      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'tests')), false, 'stagedAppDir must NOT contain tests/');
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, '.github')), false, 'stagedAppDir must NOT contain .github/');
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, '.git')), false, 'stagedAppDir must NOT contain .git/');
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'Tools')), false, 'stagedAppDir must NOT contain Tools/');
      assert.equal(fs.existsSync(path.join(staged.stagedAppDir, 'backend', 'src', 'config', 'env.ts')), true);
    } finally {
      if (prevPolicy === undefined) delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      else process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevPolicy;
      fs.rmSync(tmpIso, { recursive: true, force: true });
    }

    // 3. Every staged test file under backend/tests/ must be 100% independent of repo-only .github/workflows/ and tests/ci/
    const backendTestsDir = path.join(repoRoot, 'backend', 'tests');
    const ciDirToken = ['tests', 'ci'].join('/');
    const ghDirToken = ['.github', 'workflows'].join('/');
    const ciHarnessName = ['Test_Reconcile', '_Recovery_CI.ps1'].join('');
    const ciSuiteName = ['repository-ci-', 'compliance.test.ts'].join('');
    const forbiddenRepoTargets = [ciHarnessName, ciSuiteName, ciDirToken, ghDirToken];

    for (const entry of fs.readdirSync(backendTestsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.test.ts')) continue;
      const lines = fs.readFileSync(path.join(backendTestsDir, entry.name), 'utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) {
          continue;
        }
        // Ignore temp-dir fixture creation (srcRepo) and negative assertion checking stagedAppDir lacks excluded dirs
        if (line.includes('srcRepo') || line.includes('staged.stagedAppDir') || line.includes('collectDirectoryDigests')) {
          continue;
        }
        const touchesRepoOnlyName =
          forbiddenRepoTargets.some((tok) => line.includes(tok)) ||
          /(?:path\.(?:resolve|join)|readFileSync|existsSync|statSync|accessSync|require|import)\s*\([^)]*(?:\.github|workflows|['"]tests['"]\s*,\s*['"]ci['"])/.test(
            line
          );
        assert.equal(
          touchesRepoOnlyName,
          false,
          `Staged test backend/tests/${entry.name}:${i + 1} must NOT depend on repository-only CI workflow or CI harness files`
        );
      }
    }
  });
});
