/**
 * ============================================================================
 * SAM_ATT V2 Standalone — SAM-DEV V1.4 ARCHITECTURE VERIFICATION SUITE
 * File: backend/tests/sam-dev-v14-architecture.test.ts
 * ============================================================================
 * Verifies:
 * 1. Dynamic Unified <ApplicationRoot> (paths with spaces, traversal & symlink rejection)
 * 2. 17-Domain Central Config (zero secrets, autoUpdate: false locked)
 * 3. Private Runtime Inspector
 * 4. Universal 3-Mode Update Engine (21 steps, Mode B ZIP upload + Detached HMAC Trust,
 *    Mode C local packages, rejection of wrong app, tampered integrity, missing detached trust,
 *    ZIP-slip, and POSIX symlink entries)
 * 5. Encrypted Backup Engine (SAMATT_ENC_V1 AES-256-GCM roundtrip, tamper failure, anti-recursion filter,
 *    read-only verify & restore dry-run preview)
 * 6. Non-destructive Legacy Multi-Root Discovery & Migration Planning
 * 7. Express Management & Monitoring APIs (/monitoring/sam-monitor, /management/*)
 * 8. Static Root Scripts, Manifest, WinSW Template, Docs & Preserved Production Guardrails
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_ID = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
const TMP_BASE = path.join(os.tmpdir(), `sam_dev_v14_${TEST_ID}`);
const UNIFIED_ROOT_WITH_SPACES = path.join(TMP_BASE, 'Hospital Apps', 'Sam Att V2');
const TEST_DB_PATH = path.join(TMP_BASE, 'v14_arch.sqlite');
const TEST_STATE_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'State', 'automation');

fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'App', 'Backend'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'App', 'Frontend'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Config'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Certs'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups', 'Full'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups', 'Application'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups', 'Database'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Downloads'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Policy'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Requests'), { recursive: true });
fs.mkdirSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Runtime', 'Node'), { recursive: true });
fs.mkdirSync(TEST_STATE_DIR, { recursive: true });

const TRUST_KEY = 'sam_dev_v14_detached_trust_hmac_secret_2026_test';
const BACKUP_AES_KEY_HEX = crypto.randomBytes(32).toString('hex');
const MONITOR_TOKEN = 'sam_monitor_shared_token_v14_verification_2026';

fs.writeFileSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Policy', 'release-trust.key'), TRUST_KEY, 'utf8');
fs.writeFileSync(path.join(UNIFIED_ROOT_WITH_SPACES, 'Certs', 'backup-archive.key'), BACKUP_AES_KEY_HEX, 'utf8');
fs.writeFileSync(
  path.join(UNIFIED_ROOT_WITH_SPACES, 'application-manifest.json'),
  fs.readFileSync(path.resolve(process.cwd(), 'application-manifest.json'), 'utf8'),
  'utf8'
);

process.env.NODE_ENV = 'test';
process.env.SAM_ATT_TEST_ISOLATION = 'true';
process.env.SAM_ATT_DATA_MODE = 'REAL';
process.env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
process.env.SAM_ATT_SQLITE_PATH = TEST_DB_PATH;
process.env.SAM_ATT_ROOT = UNIFIED_ROOT_WITH_SPACES;
process.env.SAM_ATT_UNIFIED_ROOT = 'true';
process.env.SAM_ATT_CONFIG_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Config');
process.env.SAM_ATT_BACKUP_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups');
process.env.SAM_ATT_DEPLOYMENTS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Update');
process.env.SAM_ATT_CERTS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Certs');
process.env.SAM_ATT_LOGS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Logs');
process.env.SAM_ATT_STATE_DIR = TEST_STATE_DIR;
process.env.SAM_ATT_AUTOMATION_STATE_DIR = TEST_STATE_DIR;
process.env.SAM_ATT_DEPLOY_JOBS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'State', 'deploy_jobs');
process.env.SAM_ATT_WEB_SUBMISSIONS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'State', 'web_submissions');
process.env.SAM_ATT_DEPLOY_REQUESTS_DIR = path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Requests');
process.env.SAM_ATT_DEPLOY_LOCK_FILE = path.join(UNIFIED_ROOT_WITH_SPACES, 'State', 'deploy_active.lock');
process.env.JWT_SECRET = 'sam_dev_v14_jwt_secret_for_isolated_tests_min_32_chars_2026';
process.env.SCANNER_INGEST_SHARED_TOKEN = 'sam_dev_v14_ingest_shared_token_min_24_chars';
process.env.SAM_MONITOR_SHARED_TOKEN = MONITOR_TOKEN;

import {
  dbExecute,
  ensureBaselineSystemCatalog,
  resetSqliteInstanceForTests,
  runMigrations,
  seedDemoSyntheticData,
} from '../src/database/adapter.ts';
import { createExpressApp } from '../src/app.ts';
import { hashPassword } from '../src/utils/crypto.ts';
import {
  assertNoSymlinkOrReparsePoint,
  assertPathWithinBase,
  discoverLegacyMultiRoots,
  inspectPrivateRuntime,
  isCompatibleNodeVersion,
  resolveApplicationRoot,
  resolveUnifiedRootPaths,
} from '../src/config/rootResolver.ts';
import {
  loadCentralConfiguration,
  saveNonSecretCentralConfig,
} from '../src/config/centralConfig.ts';
import {
  createDeterministicZipBuffer,
  inspectZipBuffer,
  normalizeAndValidateZipEntryPath,
} from '../src/modules/deployment/zipUtil.ts';
import {
  CANONICAL_21_UPDATE_STEPS,
  computeDetachedPackageTrustHmac,
  enqueueUniversalPackageUpdate,
  inspectUpdatePackageFile,
  listLocalDownloadPackages,
  storeUploadedZipPackage,
} from '../src/modules/deployment/universalUpdateEngine.ts';
import {
  decryptBackupBufferWithKey,
  encryptBackupBufferWithKey,
  isExcludedFromFullBackupRelativePath,
  listUnifiedBackups,
  previewRestorePlan,
  verifyBackupArchiveFile,
} from '../src/modules/deployment/backupEngine.ts';
import { buildLegacyToUnifiedMigrationPlan } from '../src/modules/deployment/migrationEngine.ts';
import { resetAutomationEngineForTests } from '../src/modules/automation/engine.ts';
import { startIsolatedTestServer } from './helpers/httpTestServer.ts';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function createSignedPackageZip(options?: {
  applicationId?: string;
  serviceName?: string;
  version?: string;
  commitSha?: string;
  tamperFileManifest?: boolean;
}) {
  const applicationId = options?.applicationId ?? 'sam-att-v2-standalone';
  const serviceName = options?.serviceName ?? 'SamAttV2Standalone';
  const version = options?.version ?? '2.0.1';
  const commitSha = options?.commitSha ?? 'b'.repeat(40);

  const appContent = Buffer.from('console.log("sam_att_v2");\n', 'utf8');
  const appSha = crypto.createHash('sha256').update(appContent).digest('hex');

  const appManifestBuf = Buffer.from(
    JSON.stringify({
      schemaVersion: 1,
      architectureStandard: 'SAM-DEV V1.4',
      applicationId,
      applicationName: 'Sam_Att V2 Standalone',
      serviceName,
      version,
    }),
    'utf8'
  );

  const releaseManifestBuf = Buffer.from(
    JSON.stringify({
      applicationId,
      serviceName,
      version,
      releaseTag: `v${version}`,
      commitSha,
      minSchemaVersion: '006',
    }),
    'utf8'
  );

  const integrityManifestBuf = Buffer.from(
    JSON.stringify({
      files: {
        'App/Backend/index.js': options?.tamperFileManifest ? '0'.repeat(64) : appSha,
      },
    }),
    'utf8'
  );

  const zipBuffer = createDeterministicZipBuffer([
    { path: 'application-manifest.json', content: appManifestBuf },
    { path: 'release-manifest.json', content: releaseManifestBuf },
    { path: 'file-integrity-manifest.json', content: integrityManifestBuf },
    { path: 'App/Backend/index.js', content: appContent },
  ]);

  const archiveSha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
  return { zipBuffer, archiveSha256, applicationId, version, commitSha };
}

test('SAM-DEV V1.4 Unified Standalone Architecture Verification Suite', async (t) => {
  resetSqliteInstanceForTests(TEST_DB_PATH);
  await runMigrations();
  await ensureBaselineSystemCatalog();
  await seedDemoSyntheticData();
  resetAutomationEngineForTests();

  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (1, 'admin', ?, 'System Admin', 'ADMIN', NULL, 1)`,
    [hashPassword('Admin@1234')]
  );
  await dbExecute(
    `INSERT OR REPLACE INTO users (id, username, password_hash, display_name, role, approved_person_id, is_active)
     VALUES (2, 'staff', ?, 'HR Staff', 'RESPONSIBLE_STAFF', NULL, 1)`,
    [hashPassword('Staff@1234')]
  );

  const app = createExpressApp();
  const testServer = await startIsolatedTestServer(app);

  t.after(async () => {
    resetAutomationEngineForTests();
    await testServer.close();
    resetSqliteInstanceForTests();
    fs.rmSync(TMP_BASE, { recursive: true, force: true });
  });

  async function login(username: string, password: string): Promise<string> {
    const res = await testServer.request('/api/Sam_Att/auth/login', {
      method: 'POST',
      body: { username, password },
    });
    assert.equal(res.status, 200, `Login failed for ${username}`);
    return res.data.token as string;
  }

  const adminToken = await login('admin', 'Admin@1234');
  const staffToken = await login('staff', 'Staff@1234');

  // ==========================================================================
  // V14-01: Dynamic Unified Root Resolver, Traversal & Symlink Containment
  // ==========================================================================
  await t.test('V14-01: Resolves paths with spaces dynamically and blocks traversal / symlinks', () => {
    const resolved = resolveApplicationRoot({ explicitRoot: UNIFIED_ROOT_WITH_SPACES });
    assert.equal(resolved, UNIFIED_ROOT_WITH_SPACES);

    // Resolving when CWD is inside <ApplicationRoot>/App walks up to parent root
    const savedEnvRoot = process.env.SAM_ATT_ROOT;
    delete process.env.SAM_ATT_ROOT;
    try {
      const fromAppCwd = resolveApplicationRoot({ cwd: path.join(UNIFIED_ROOT_WITH_SPACES, 'App') });
      assert.equal(fromAppCwd, UNIFIED_ROOT_WITH_SPACES);
    } finally {
      if (savedEnvRoot) process.env.SAM_ATT_ROOT = savedEnvRoot;
    }

    const paths = resolveUnifiedRootPaths({ applicationRoot: UNIFIED_ROOT_WITH_SPACES, forceUnifiedMode: true });
    assert.equal(paths.layoutMode, 'SAM_DEV_V1_4_UNIFIED');
    assert.equal(paths.updateDownloadsDir, path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Downloads'));
    assert.equal(paths.backupsFullDir, path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups', 'Full'));

    // Safe boundary assertion
    const safeSub = assertPathWithinBase(paths.backupsDir, 'Full/test.zip.enc');
    assert.equal(safeSub, path.join(paths.backupsDir, 'Full', 'test.zip.enc'));

    // Traversal must be rejected
    assert.throws(
      () => assertPathWithinBase(paths.backupsDir, '../../Config/.env'),
      /PATH_TRAVERSAL_REJECTED/
    );
    assert.throws(
      () => assertPathWithinBase('D:\\Apps\\Sam Att V2\\Backups', 'C:\\Windows\\System32\\cmd.exe'),
      /PATH_TRAVERSAL_REJECTED/
    );

    // Symlink must be rejected
    const targetFile = path.join(TMP_BASE, 'outside_secret.txt');
    const symlinkPath = path.join(paths.configDir, 'linked_secret.txt');
    fs.writeFileSync(targetFile, 'secret', 'utf8');
    try {
      fs.symlinkSync(targetFile, symlinkPath);
      assert.throws(
        () => assertNoSymlinkOrReparsePoint(symlinkPath),
        /SYMLINK_OR_REPARSE_FORBIDDEN/
      );
    } finally {
      if (fs.existsSync(symlinkPath)) fs.unlinkSync(symlinkPath);
      if (fs.existsSync(targetFile)) fs.unlinkSync(targetFile);
    }
  });

  // ==========================================================================
  // V14-02: Central 17-Domain Config & Zero Secret Leakage
  // ==========================================================================
  await t.test('V14-02: Central config loads 17 domains without secrets and locks autoUpdate=false', () => {
    const paths = resolveUnifiedRootPaths({ applicationRoot: UNIFIED_ROOT_WITH_SPACES, forceUnifiedMode: true });
    const saved = saveNonSecretCentralConfig(paths.configDir, {
      backup: { retentionCount: 14, externalDestination: '', encryptionEnabled: true },
      monitoring: { samMonitorEnabled: true },
      logging: { level: 'info', retentionDays: 45 },
    });
    assert.equal(fs.existsSync(saved.configPath), true);

    const central = loadCentralConfiguration({ applicationRoot: UNIFIED_ROOT_WITH_SPACES, forceUnifiedMode: true });
    assert.equal(central.architectureStandard, 'SAM-DEV V1.4');
    assert.equal(central.domains.update.autoUpdate, false);
    assert.equal(central.domains.backup.retentionCount, 14);
    assert.equal(central.domains.logging.retentionDays, 45);
    assert.equal(central.domains.monitoring.endpointPath, '/api/Sam_Att/monitoring/sam-monitor');

    const serialized = JSON.stringify(central);
    assert.ok(!serialized.includes(process.env.JWT_SECRET!), 'JWT_SECRET must never serialize into central config');
    assert.ok(!serialized.includes(MONITOR_TOKEN), 'SAM_MONITOR_SHARED_TOKEN must never serialize into central config');
    assert.ok(!serialized.includes(BACKUP_AES_KEY_HEX), 'Backup AES key must never serialize into central config');
  });

  // ==========================================================================
  // V14-03: Private Runtime Inspection
  // ==========================================================================
  await t.test('V14-03: Inspects private runtime and compatible Node.js ranges cleanly', () => {
    assert.equal(isCompatibleNodeVersion('v22.14.0'), true);
    assert.equal(isCompatibleNodeVersion('v26.13.1'), true);
    assert.equal(isCompatibleNodeVersion('v20.11.0'), false);
    assert.equal(isCompatibleNodeVersion('v27.0.0'), false);

    const paths = resolveUnifiedRootPaths({ applicationRoot: UNIFIED_ROOT_WITH_SPACES, forceUnifiedMode: true });
    const status = inspectPrivateRuntime(paths);
    assert.equal(status.nodeVersionCompatible, true);
    assert.equal(status.productionDependenciesPresent, true);
    assert.equal(status.scannerSyncCliPresent, true);
  });

  // ==========================================================================
  // V14-04: Universal 3-Mode Update Engine & Hardened ZIP Security
  // ==========================================================================
  await t.test('V14-04: Enforces 21 canonical steps, ZIP-slip/symlink guards, wrong-app/tamper/trust-anchor rejection', () => {
    assert.equal(CANONICAL_21_UPDATE_STEPS.length, 21);

    // 1. ZIP-Slip path & POSIX symlink rejection
    assert.throws(() => normalizeAndValidateZipEntryPath('../Config/.env'), /ZIP_SLIP_REJECTED/);
    assert.throws(() => normalizeAndValidateZipEntryPath('C:\\Windows\\win.ini'), /ZIP_SLIP_REJECTED/);
    assert.throws(() => normalizeAndValidateZipEntryPath('/etc/passwd'), /ZIP_SLIP_REJECTED/);

    const cleanZipForSymlink = createDeterministicZipBuffer([
      { path: 'sym_entry', content: 'target', compress: false },
    ]);
    // Patch Central Directory external file attributes (offset PK0102 + 38) to POSIX symlink (0o120000 << 16)
    const patchedZip = Buffer.from(cleanZipForSymlink);
    const cdOffset = patchedZip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    assert.ok(cdOffset > 0);
    patchedZip.writeUInt32LE((0o120000 << 16) >>> 0, cdOffset + 38);
    assert.throws(() => inspectZipBuffer(patchedZip), /ZIP_SYMLINK_REJECTED/);

    // 2. Self-signed checksum inside ZIP WITHOUT detached external trust MUST FAIL
    const untrustedPkg = createSignedPackageZip({ version: '2.0.1' });
    const uploadUntrusted = storeUploadedZipPackage({
      originalFileName: 'sam-att-untrusted-2.0.1.zip',
      zipBuffer: untrustedPkg.zipBuffer,
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(uploadUntrusted.inspection.valid, false);
    assert.equal(uploadUntrusted.inspection.trustAnchorStatus, 'UNTRUSTED_PACKAGE_ANCHOR');
    assert.ok(uploadUntrusted.inspection.errors.some((e) => e.code === 'UNTRUSTED_PACKAGE_ANCHOR'));

    // 3. Wrong Application Identity rejected
    const wrongAppPkg = createSignedPackageZip({
      applicationId: 'other-hospital-app',
      serviceName: 'OtherService',
    });
    const wrongUpload = storeUploadedZipPackage({
      originalFileName: 'wrong-app-2.0.1.zip',
      zipBuffer: wrongAppPkg.zipBuffer,
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(wrongUpload.inspection.valid, false);
    assert.ok(wrongUpload.inspection.errors.some((e) => e.code === 'WRONG_APPLICATION_PACKAGE'));

    // 4. Tampered file-integrity-manifest rejected
    const tamperedPkg = createSignedPackageZip({ tamperFileManifest: true });
    const tamperedUpload = storeUploadedZipPackage({
      originalFileName: 'tampered-2.0.1.zip',
      zipBuffer: tamperedPkg.zipBuffer,
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(tamperedUpload.inspection.valid, false);
    assert.ok(tamperedUpload.inspection.errors.some((e) => e.code === 'TAMPERED_RELEASE_PACKAGE'));

    // 5. Valid package WITH detached trust anchor passes Mode B & Mode C + bounded queue
    const validPkg = createSignedPackageZip({ version: '2.0.1' });
    const hmac = computeDetachedPackageTrustHmac(
      {
        applicationId: validPkg.applicationId,
        version: validPkg.version,
        commitSha: validPkg.commitSha,
        archiveSha256: validPkg.archiveSha256,
      },
      TRUST_KEY
    );
    const trustSidecarPath = path.join(
      UNIFIED_ROOT_WITH_SPACES,
      'Update',
      'Policy',
      'sam-att-valid-2.0.1.zip.trust.json'
    );
    fs.writeFileSync(
      trustSidecarPath,
      JSON.stringify({
        schemaVersion: 1,
        applicationId: validPkg.applicationId,
        version: validPkg.version,
        commitSha: validPkg.commitSha,
        archiveSha256: validPkg.archiveSha256,
        signer: 'samchuk-qa-authority',
        hmacSha256: hmac,
      }),
      'utf8'
    );

    const validUpload = storeUploadedZipPackage({
      originalFileName: 'sam-att-valid-2.0.1.zip',
      zipBuffer: validPkg.zipBuffer,
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(validUpload.inspection.valid, true);
    assert.equal(validUpload.inspection.trustAnchorStatus, 'DETACHED_HMAC_TRUSTED');
    assert.equal(validUpload.inspection.integrityVerifiedFileCount, 1);

    // Local packages list sees the uploaded package and trust file
    const catalog = listLocalDownloadPackages(UNIFIED_ROOT_WITH_SPACES);
    const entry = catalog.packages.find((p) => p.fileName === 'sam-att-valid-2.0.1.zip');
    assert.ok(entry);
    assert.equal(entry.hasDetachedTrustFile, true);

    const localInspect = inspectUpdatePackageFile({
      packagePath: 'sam-att-valid-2.0.1.zip',
      mode: 'LOCAL_PACKAGE',
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(localInspect.valid, true);

    const queued = enqueueUniversalPackageUpdate({
      mode: 'LOCAL_PACKAGE',
      packageFileName: 'sam-att-valid-2.0.1.zip',
      requestedBy: 'admin',
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.ok(queued.jobId.startsWith('PKG_'));
    assert.equal(fs.existsSync(queued.queueFilePath), true);
  });

  // ==========================================================================
  // V14-05: Encrypted AES-256-GCM Backup, Anti-Recursion & Read-Only Preview
  // ==========================================================================
  await t.test('V14-05: Verifies SAMATT_ENC_V1 AES-256-GCM backups, tamper detection, anti-recursion, & dry-run restore preview', () => {
    assert.equal(isExcludedFromFullBackupRelativePath('Backups/Full/old.zip.enc'), true);
    assert.equal(isExcludedFromFullBackupRelativePath('Update/Downloads/pkg.zip'), true);
    assert.equal(isExcludedFromFullBackupRelativePath('Logs/Application/app.log'), true);
    assert.equal(isExcludedFromFullBackupRelativePath('Config/application.config.json'), false);

    const backupZip = createDeterministicZipBuffer([
      {
        path: 'backup-manifest.json',
        content: JSON.stringify({ backupType: 'Full', architectureStandard: 'SAM-DEV V1.4' }),
      },
      {
        path: 'Config/application.config.json',
        content: JSON.stringify({ architectureStandard: 'SAM-DEV V1.4' }),
      },
    ]);

    const encBuffer = encryptBackupBufferWithKey(backupZip, BACKUP_AES_KEY_HEX);
    const decBuffer = decryptBackupBufferWithKey(encBuffer, BACKUP_AES_KEY_HEX);
    assert.equal(Buffer.compare(backupZip, decBuffer), 0);

    // Tamper 1 byte in ciphertext -> must fail GCM authentication
    const tamperedEnc = Buffer.from(encBuffer);
    tamperedEnc[tamperedEnc.length - 1] ^= 0xff;
    assert.throws(
      () => decryptBackupBufferWithKey(tamperedEnc, BACKUP_AES_KEY_HEX),
      /BACKUP_INTEGRITY_TAMPERED/
    );

    const archiveName = 'SamAtt_Full_test_v14.zip.enc';
    const archivePath = path.join(UNIFIED_ROOT_WITH_SPACES, 'Backups', 'Full', archiveName);
    fs.writeFileSync(archivePath, encBuffer);
    const archiveSha = crypto.createHash('sha256').update(encBuffer).digest('hex');
    fs.writeFileSync(`${archivePath}.sha256`, `${archiveSha}  ${archiveName}\n`, 'utf8');

    const inventory = listUnifiedBackups({ applicationRoot: UNIFIED_ROOT_WITH_SPACES });
    assert.equal(inventory.counts.full, 1);
    assert.equal(inventory.encryptionKeyConfigured, true);

    const verifyReport = verifyBackupArchiveFile({
      archiveRelativePath: `Full/${archiveName}`,
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(verifyReport.verified, true);
    assert.equal(verifyReport.readOnly, true);
    assert.equal(verifyReport.liveSystemModified, false);
    assert.equal(verifyReport.decryptionVerified, true);
    assert.equal(verifyReport.zipValid, true);
    assert.equal(verifyReport.zipEntryCount, 2);

    const preview = previewRestorePlan({
      archiveRelativePath: `Full/${archiveName}`,
      mode: 'RestoreFull',
      applicationRoot: UNIFIED_ROOT_WITH_SPACES,
    });
    assert.equal(preview.readOnly, true);
    assert.equal(preview.dryRunOnly, true);
    assert.equal(preview.autoRestoreEnabled, false);
    assert.equal(preview.liveSystemModified, false);
    assert.ok(preview.manualCliCommand.includes('-ConfirmRestore'));
  });

  // ==========================================================================
  // V14-06: Non-Destructive Legacy Multi-Root Discovery & Migration Plan
  // ==========================================================================
  await t.test('V14-06: Discovers legacy multi-roots read-only and generates non-destructive migration plan', () => {
    const legacyFakeApp = path.join(TMP_BASE, 'LegacyWebApps');
    const legacyFakeDep = path.join(TMP_BASE, 'LegacyDeployments');
    fs.mkdirSync(legacyFakeApp, { recursive: true });
    fs.mkdirSync(legacyFakeDep, { recursive: true });

    const discovery = discoverLegacyMultiRoots({
      appRoot: legacyFakeApp,
      deploymentsDir: legacyFakeDep,
      backupsDir: path.join(TMP_BASE, 'NonExistentBackups'),
      installersDir: path.join(TMP_BASE, 'NonExistentInstallers'),
    });
    assert.equal(discovery.hasLegacyMultiRootArtifacts, true);

    const plan = buildLegacyToUnifiedMigrationPlan({
      targetRoot: UNIFIED_ROOT_WITH_SPACES,
      customLegacyCandidates: {
        appRoot: legacyFakeApp,
        deploymentsDir: legacyFakeDep,
      },
    });
    assert.equal(plan.readOnly, true);
    assert.equal(plan.dryRunOnly, true);
    assert.ok(plan.steps.length >= 6);
    assert.ok(plan.steps.every((s) => s.destructive === false));
    assert.ok(plan.singleInstanceWarningsThai.some((w) => w.includes('ห้ามรัน')));
  });

  // ==========================================================================
  // V14-07: Express HTTP API Integration (/monitoring/sam-monitor & /management/*)
  // ==========================================================================
  await t.test('V14-07: Secures /monitoring/sam-monitor and serves all /management/* endpoints', async () => {
    // 1. Unauthenticated /monitoring/sam-monitor -> 401; Staff -> 403; Bearer SAM_MONITOR_SHARED_TOKEN -> 200; Admin -> 200
    const noAuth = await testServer.request('/api/Sam_Att/monitoring/sam-monitor');
    assert.equal(noAuth.status, 401);

    const staffMonitor = await testServer.request('/api/Sam_Att/monitoring/sam-monitor', {
      token: staffToken,
    });
    assert.equal(staffMonitor.status, 403);

    const tokenMonitor = await testServer.request('/api/Sam_Att/monitoring/sam-monitor', {
      token: MONITOR_TOKEN,
    });
    assert.equal(tokenMonitor.status, 200);
    assert.equal(tokenMonitor.data.standard, 'SAM-DEV V1.4');
    assert.equal(tokenMonitor.data.applicationId, 'sam-att-v2-standalone');

    const adminMonitor = await testServer.request('/api/Sam_Att/monitoring/sam-monitor', {
      token: adminToken,
    });
    assert.equal(adminMonitor.status, 200);

    // 2. Staff rejected on /management/overview
    const staffMgmt = await testServer.request('/api/Sam_Att/management/overview', {
      token: staffToken,
    });
    assert.equal(staffMgmt.status, 403);

    // 3. Admin overview returns full SAM-DEV V1.4 inventory + 21 steps
    const overview = await testServer.request('/api/Sam_Att/management/overview', {
      token: adminToken,
    });
    assert.equal(overview.status, 200);
    assert.equal(overview.data.standard, 'SAM-DEV V1.4');
    assert.equal(overview.data.canonical21UpdateSteps.length, 21);

    // 4. PATCH /management/config rejects secret & autoUpdate=true mutations, allows non-secret updates
    const secretMutation = await testServer.request('/api/Sam_Att/management/config', {
      method: 'PATCH',
      token: adminToken,
      body: { JWT_SECRET: 'hacked', autoUpdate: true },
    });
    assert.equal(secretMutation.status, 403);
    assert.equal(secretMutation.data.error, 'SECRET_OR_POLICY_MUTATION_FORBIDDEN');

    const safePatch = await testServer.request('/api/Sam_Att/management/config', {
      method: 'PATCH',
      token: adminToken,
      body: { backup: { retentionCount: 15 }, logging: { level: 'warn' } },
    });
    assert.equal(safePatch.status, 200);
    assert.equal(safePatch.data.config.domains.backup.retentionCount, 15);
    assert.equal(safePatch.data.config.domains.update.autoUpdate, false);

    // 5. Upload Mode B ZIP via HTTP -> verifies detached trust & returns 201
    const pkgViaHttp = createSignedPackageZip({ version: '2.0.2' });
    const httpHmac = computeDetachedPackageTrustHmac(
      {
        applicationId: pkgViaHttp.applicationId,
        version: pkgViaHttp.version,
        commitSha: pkgViaHttp.commitSha,
        archiveSha256: pkgViaHttp.archiveSha256,
      },
      TRUST_KEY
    );
    fs.writeFileSync(
      path.join(UNIFIED_ROOT_WITH_SPACES, 'Update', 'Policy', 'sam-att-http-2.0.2.zip.trust.json'),
      JSON.stringify({
        schemaVersion: 1,
        applicationId: pkgViaHttp.applicationId,
        version: pkgViaHttp.version,
        commitSha: pkgViaHttp.commitSha,
        archiveSha256: pkgViaHttp.archiveSha256,
        hmacSha256: httpHmac,
      }),
      'utf8'
    );

    const uploadRes = await testServer.request('/api/Sam_Att/management/packages/upload', {
      method: 'POST',
      token: adminToken,
      body: {
        fileName: 'sam-att-http-2.0.2.zip',
        zipBase64: pkgViaHttp.zipBuffer.toString('base64'),
      },
    });
    assert.equal(uploadRes.status, 201);
    assert.equal(uploadRes.data.inspection.valid, true);

    // 6. Backup Verify & Restore Preview via HTTP
    const verifyHttp = await testServer.request('/api/Sam_Att/management/backup/verify', {
      method: 'POST',
      token: adminToken,
      body: { archiveRelativePath: 'Full/SamAtt_Full_test_v14.zip.enc' },
    });
    assert.equal(verifyHttp.status, 200);
    assert.equal(verifyHttp.data.verified, true);
    assert.equal(verifyHttp.data.liveSystemModified, false);

    const previewHttp = await testServer.request('/api/Sam_Att/management/restore/preview', {
      method: 'POST',
      token: adminToken,
      body: { archiveRelativePath: 'Full/SamAtt_Full_test_v14.zip.enc', mode: 'RestoreFull' },
    });
    assert.equal(previewHttp.status, 200);
    assert.equal(previewHttp.data.dryRunOnly, true);
    assert.equal(previewHttp.data.autoRestoreEnabled, false);

    // 7. Migration Status & Plan via HTTP
    const migStatus = await testServer.request('/api/Sam_Att/management/migration/status', {
      token: adminToken,
    });
    assert.equal(migStatus.status, 200);
    assert.equal(migStatus.data.standard, 'SAM-DEV V1.4');

    const migPlan = await testServer.request('/api/Sam_Att/management/migration/plan', {
      method: 'POST',
      token: adminToken,
      body: { targetRoot: UNIFIED_ROOT_WITH_SPACES },
    });
    assert.equal(migPlan.status, 200);
    assert.equal(migPlan.data.readOnly, true);
    assert.equal(migPlan.data.dryRunOnly, true);
  });

  // ==========================================================================
  // V14-08: Static Architecture Files, Scripts ASCII/Param & Invariants
  // ==========================================================================
  await t.test('V14-08: Verifies unified scripts/, manifest, config template, WinSW, docs & HF24.4 guardrails', () => {
    const requiredFiles = [
      'scripts/Install.ps1',
      'scripts/Configure.ps1',
      'scripts/Manage.ps1',
      'scripts/Update.ps1',
      'scripts/HealthCheck.ps1',
      'scripts/Backup.ps1',
      'scripts/Restore.ps1',
      'scripts/Migrate.ps1',
      'scripts/Uninstall.ps1',
      'scripts/RootResolver.ps1',
      'scripts/Master_Migrate_SamAtt.ps1',
      'scripts/Build_SamDev_V14_Package_CI.ps1',
      'scripts/Test_Live_Lifecycle_CI.ps1',
      'application-manifest.json',
      'Config/application.config.example.json',
      'Config/winsw-sam-att.template.xml',
      'docs/SAM-DEV-V1.4.md',
      'docs/ARCHITECTURE.md',
      'docs/INSTALLATION.md',
      'docs/CONFIGURATION.md',
      'docs/UPDATE.md',
      'docs/BACKUP-RESTORE.md',
      'docs/MIGRATION.md',
      'docs/SECURITY.md',
      'docs/TEST-REPORT.md',
      'docs/IMPLEMENTATION-STATUS.md',
      'docs/SCANNER_TIME_MANAGEMENT.md',
      'docs/CLEANUP-REPORT.md',
      'docs/HOTFIX-07-REPORT.md',
      'docs/api.openapi.yaml',
    ];

    for (const rel of requiredFiles) {
      assert.equal(fs.existsSync(path.resolve(process.cwd(), rel)), true, `Missing required SAM-DEV V1.4 file: ${rel}`);
    }

    const psScripts = [
      'scripts/Install.ps1',
      'scripts/Configure.ps1',
      'scripts/Manage.ps1',
      'scripts/Update.ps1',
      'scripts/HealthCheck.ps1',
      'scripts/Backup.ps1',
      'scripts/Restore.ps1',
      'scripts/Migrate.ps1',
      'scripts/Uninstall.ps1',
      'scripts/RootResolver.ps1',
      'scripts/Master_Migrate_SamAtt.ps1',
      'scripts/Build_SamDev_V14_Package_CI.ps1',
      'scripts/Test_Live_Lifecycle_CI.ps1',
      'scripts/UpdateWorker.ps1',
    ];
    for (const ps of psScripts) {
      const text = readRepoFile(ps);
      assert.ok(!/[^\x00-\x7f]/.test(text), `PowerShell script must stay 7-bit ASCII: ${ps}`);
      assert.ok(!text.includes('[System.Text.Encoding]::new('), `Forbidden Encoding::new in ${ps}`);
    }

    const pkgJson = JSON.parse(readRepoFile('package.json'));
    assert.equal(pkgJson.version, '2.0.0');

    const approved = JSON.parse(readRepoFile('approved-releases.json'));
    assert.equal(approved.autoUpdate, false);

    const serverTs = readRepoFile('backend/src/server.ts');
    assert.equal(
      /^\s*import\s+.*from\s+['"]vite['"]/m.test(serverTs),
      false,
      'backend/src/server.ts must not statically import dev-only vite at top level'
    );
    assert.ok(
      serverTs.includes("await import('vite')"),
      'backend/src/server.ts must lazily import vite only in non-production mode'
    );

    const scannerExeSha = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.resolve(process.cwd(), 'ScannerReader/ScannerSyncCli.exe')))
      .digest('hex');
    assert.equal(scannerExeSha, '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2');
  });

  await t.test('HOTFIX #07: ZIP util rejects Windows reserved names, streamed upload enforces size cap, and release promotion locks autoUpdate=false', async () => {
    const { Readable } = await import('stream');
    const {
      normalizeAndValidateZipEntryPath,
      createDeterministicZipBuffer,
    } = await import('../src/modules/deployment/zipUtil.ts');
    const {
      storeUploadedZipStream,
      promoteVerifiedReleaseToPolicy,
    } = await import('../src/modules/deployment/universalUpdateEngine.ts');

    // 1. Windows reserved device names rejected
    for (const badPath of ['App/CON', 'App/PRN.txt', 'App/AUX.json', 'App/NUL', 'App/COM1.log', 'App/LPT9.dat']) {
      assert.throws(
        () => normalizeAndValidateZipEntryPath(badPath),
        /ZIP_SLIP_REJECTED/,
        `Reserved Windows device name must be rejected: ${badPath}`
      );
    }

    // 2. Streamed upload enforces size limit and computes SHA-256 cleanly
    const isoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-hf07-stream-'));
    const prevDeploymentsDir = process.env.SAM_ATT_DEPLOYMENTS_DIR;
    const prevUpdatePolicyDir = process.env.SAM_ATT_UPDATE_POLICY_DIR;
    const prevApprovedFile = process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    delete process.env.SAM_ATT_DEPLOYMENTS_DIR;
    delete process.env.SAM_ATT_UPDATE_POLICY_DIR;
    delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
    try {
      const policyPath = path.join(isoRoot, 'Update', 'Policy', 'approved-releases.json');
      const pkg = createSignedPackageZip({ version: '2.0.2-hf07' });

      // Controlled promotion writes Update/Policy/approved-releases.json and strictly locks autoUpdate=false
      const promoted = promoteVerifiedReleaseToPolicy({
        releaseId: 'rel-2.0.2-hf07',
        version: pkg.version,
        commitSha: pkg.commitSha,
        artifactSha256: pkg.archiveSha256,
        provenance: 'GitHub Actions CI Verified Artifact',
        promotedBy: 'ci_admin',
        applicationRoot: isoRoot,
      });
      assert.equal(promoted.autoUpdate, false);
      assert.equal(promoted.policyPath, policyPath);
      const writtenPolicy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
      assert.strictEqual(writtenPolicy.autoUpdate, false);
      assert.equal(writtenPolicy.approvedReleases.length, 1);

      // Streamed upload succeeds and matches promoted trust anchor in unified Update/Policy
      const uploaded = await storeUploadedZipStream({
        originalFileName: 'sam-att-v2.0.2-hf07.zip',
        stream: Readable.from([pkg.zipBuffer.subarray(0, 64), pkg.zipBuffer.subarray(64)]),
        maxBytes: 10 * 1024 * 1024,
        applicationRoot: isoRoot,
      });
      assert.equal(uploaded.streamSha256, pkg.archiveSha256);
      assert.equal(uploaded.inspection.valid, true, JSON.stringify(uploaded.inspection.errors));
      assert.equal(uploaded.inspection.trustAnchorStatus, 'APPROVED_POLICY_MATCH');

      // Oversized stream rejected with ZIP_TOO_LARGE (HTTP 413)
      const hugeChunk = Buffer.alloc(2 * 1024 * 1024, 0x50);
      await assert.rejects(
        () =>
          storeUploadedZipStream({
            originalFileName: 'oversize.zip',
            stream: Readable.from([hugeChunk]),
            maxBytes: 1024 * 1024,
            applicationRoot: isoRoot,
          }),
        (err: unknown) => (err as { code?: string; statusCode?: number })?.code === 'ZIP_TOO_LARGE' && (err as { statusCode?: number })?.statusCode === 413
      );
    } finally {
      if (prevDeploymentsDir === undefined) delete process.env.SAM_ATT_DEPLOYMENTS_DIR;
      else process.env.SAM_ATT_DEPLOYMENTS_DIR = prevDeploymentsDir;
      if (prevUpdatePolicyDir === undefined) delete process.env.SAM_ATT_UPDATE_POLICY_DIR;
      else process.env.SAM_ATT_UPDATE_POLICY_DIR = prevUpdatePolicyDir;
      if (prevApprovedFile === undefined) delete process.env.SAM_ATT_APPROVED_RELEASES_FILE;
      else process.env.SAM_ATT_APPROVED_RELEASES_FILE = prevApprovedFile;
      fs.rmSync(isoRoot, { recursive: true, force: true });
    }
  });
});
