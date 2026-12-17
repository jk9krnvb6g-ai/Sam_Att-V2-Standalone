/**
 * ============================================================================
 * โมดูลตั้งค่าระบบ บันทึกความปลอดภัย และศูนย์ควบคุมการอัปเดต (Settings, Audit & Deployment Routes)
 * ไฟล์: backend/src/modules/settings/routes.ts
 * ============================================================================
 * หน้าที่หลัก:
 * 1. GET /system-logs: แสดงบันทึกความปลอดภัย (Audit Logs) เฉพาะผู้ดูแลระบบ (ADMIN)
 * 2. GET /settings/connections & /health: ตรวจสอบสถานะการเชื่อมต่อโดยไม่เปิดเผยรหัสผ่านหรือ Secret เด็ดขาด
 * 3. POST /deployment/approve & /deployment/rollback: เชื่อมต่อกับ `backend/src/modules/deployment/agent.ts`
 *    เพื่อตรวจ SHA-256 จริง, สำรองข้อมูลจริงลงดิสก์, รัน Health Check และบันทึกสถานะจริง (`PENDING` -> `RUNNING` -> `SUCCESS` / `FAILED`) (แก้ไข P1 ข้อ 10–11)
 */
import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import mysql from 'mysql2/promise';
import { Router, type Request, type Response } from 'express';
import {
  isWebUpdateEnabled,
  loadConfig,
  persistGitHubTokenToEnvFile,
  resolveDotEnvFilePath,
  validateProductionConfig,
} from '../../config/env.ts';
import {
  dbExecute,
  dbQuery,
  inspectDatabaseIntegrityReadOnly,
  inspectMigrationsDetailedReadOnly,
  type DetailedMigrationInspection,
} from '../../database/adapter.ts';
import { verifyPassword } from '../../utils/crypto.ts';
import { requireAuth, requireRoles } from '../../middleware/auth.ts';
import { writeAuditLog } from '../audit/service.ts';
import {
  executeStandaloneDeployment,
  executeStandaloneRollback,
  isDeploymentInProgress,
} from '../deployment/agent.ts';
import {
  getActiveJobByType,
  getLatestJobByType,
  getJobById,
  listRecentJobs,
  startCentralJob,
  updateCentralJobStep,
  completeCentralJob,
  failCentralJob,
  type CentralJobType,
} from '../jobs/tracker.ts';
import {
  getInstalledReleaseMetadata,
  inspectInstalledReleaseIdentity,
} from '../../config/release.ts';
import { verifyActorReauthentication } from '../auth/reauth.ts';
import {
  assertApprovedReleasePolicyReadOnlyForWeb,
  compareSchemaVersions,
  enqueueBoundedDeployRequest,
  getDeployQueueSummary,
  getUpdateWorkerHeartbeatStatus,
  loadApprovedReleasePolicy,
  verifyApprovedReleaseForUpdate,
  type ApprovedReleaseEntry,
} from '../deployment/releasePolicy.ts';
import {
  assertNoInfiniteUpdateRollbackLoop,
  verifyRollbackCandidateAgainstPolicy,
} from '../deployment/isolatedStaging.ts';
import {
  createBoundForwardAncestryProof,
  proveCommitAncestry,
  resolveCentralReleaseSelection,
} from '../deployment/releaseSelection.ts';
import {
  acquireDeployLock,
  CANONICAL_9_STAGES_THAI,
  createInitialSteps,
  createPersistentDeployJob,
  createWebSubmissionDeployJob,
  generateDeployJobId,
  getDeployJobsDir,
  getDeployLockFilePath,
  getDeployLockStatus,
  getJobFilePath,
  listAvailableAppSnapshots,
  mapJobToCanonical9Stages,
  readLastKnownGoodSnapshotInfo,
  readLatestPersistentDeployJob,
  readPersistentDeployJob,
  releaseDeployLock,
  resolveSnapshotRootDir,
  savePersistentDeployJob,
  syncFinishedDiskJobToHistory,
} from '../deployment/jobStore.ts';
import {
  buildDeploymentModeStatus,
  checkGitHubUpdates,
  clearGitHubUpdateCache,
  diagnoseDeploymentFailure,
  evaluateDeploymentReadiness,
  hasCustomGitHubFetcherForTests,
  readInstalledVersionInfo,
  readPackageVersion,
  sanitizeDeploymentLog,
  type GitHubVersionCheckResult,
} from '../deployment/githubUpdateCenter.ts';
import { getScannerSchedulerStatus } from '../scanners/scheduler.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import {
  getAutomationSummary,
  inspectAutomationStateCompatibilityReadOnly,
} from '../automation/engine.ts';
import { inspectBackupAndRecoveryStatus } from '../deployment/backupStatus.ts';
import {
  loadCentralConfiguration,
  saveNonSecretCentralConfig,
} from '../../config/centralConfig.ts';
import {
  discoverLegacyMultiRoots,
  resolveUnifiedRootPaths,
} from '../../config/rootResolver.ts';
import {
  CANONICAL_21_UPDATE_STEPS,
  enqueueUniversalPackageUpdate,
  inspectUpdatePackageFile,
  listLocalDownloadPackages,
  promoteVerifiedReleaseToPolicy,
  storeUploadedZipPackage,
  storeUploadedZipStream,
} from '../deployment/universalUpdateEngine.ts';
import {
  listUnifiedBackups,
  previewRestorePlan,
  verifyBackupArchiveFile,
} from '../deployment/backupEngine.ts';
import { buildLegacyToUnifiedMigrationPlan } from '../deployment/migrationEngine.ts';
import { appLogger } from '../../utils/logger.ts';
import crypto from 'crypto';

export const settingsRouter = Router();

export interface DeployBatResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  scriptPath: string;
  durationMs: number;
}

export interface DeploymentGitInspection {
  available: boolean;
  branch: string;
  currentCommit: string;
  targetCommit: string;
  hasUpdates: boolean;
  gitMigrationFiles: string[];
  warning?: string | null;
}

type DeployBatRunner = (scriptPath: string, args?: string[]) => Promise<DeployBatResult>;
type DeploymentGitInspector = () => Promise<DeploymentGitInspection>;
let customDeployBatRunner: DeployBatRunner | null = null;
let customDeployRollbackRunner: DeployBatRunner | null = null;
let customGitInspector: DeploymentGitInspector | null = null;
let batDeploymentRunning = false;

export function setDeployBatRunnerForTests(runner: DeployBatRunner | null): void {
  customDeployBatRunner = runner;
}

export function setDeployRollbackRunnerForTests(runner: DeployBatRunner | null): void {
  customDeployRollbackRunner = runner;
}

export function setDeploymentGitInspectorForTests(inspector: DeploymentGitInspector | null): void {
  customGitInspector = inspector;
}

export function sanitizeDeploymentOutput(text: string): string {
  return sanitizeDeploymentLog(text);
}

function parseDeployOutputMetadata(stdout: string): {
  backupDir: string | null;
  backupSqlPath: string | null;
  backupSqlSha256: string | null;
  commitBefore: string | null;
  commitAfter: string | null;
  targetCommit: string | null;
  migrationsApplied: string[];
  requiresAdminDatabaseRestore: boolean;
  migrationApprovalRequired: boolean;
} {
  const backupDirMatch = stdout.match(/(?:BackupDir|SnapshotDir)\s*:\s*(.+)/i);
  const backupSqlMatch = stdout.match(/BackupSql\s*:\s*(.+)/i);
  const backupSqlShaMatch = stdout.match(/BackupSqlSha\s*:\s*([a-f0-9]{16,64})/i);
  const commitMatch = stdout.match(/Commit\s*:\s*([a-zA-Z0-9_-]+)\s*->\s*([a-zA-Z0-9_-]+)/i);
  const commitBeforeLine = stdout.match(/CommitBefore\s*:\s*([a-f0-9]{7,40})/i);
  const commitAfterLine = stdout.match(/CommitAfter\s*:\s*([a-f0-9]{7,40})/i);
  const targetCommitLine = stdout.match(/TargetCommit\s*:\s*([a-f0-9]{7,40})/i);
  const migMatch = stdout.match(/Migrations\s*:\s*(.+)/i);
  const rawMig = migMatch ? migMatch[1].trim() : '';
  const migrationsApplied =
    rawMig && rawMig.toUpperCase() !== 'NONE'
      ? rawMig
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  return {
    backupDir: backupDirMatch ? backupDirMatch[1].trim() : null,
    backupSqlPath: backupSqlMatch ? backupSqlMatch[1].trim() : null,
    backupSqlSha256: backupSqlShaMatch ? backupSqlShaMatch[1].trim() : null,
    commitBefore: commitBeforeLine ? commitBeforeLine[1].trim() : commitMatch ? commitMatch[1].trim() : null,
    commitAfter: commitAfterLine ? commitAfterLine[1].trim() : commitMatch ? commitMatch[2].trim() : null,
    targetCommit: targetCommitLine ? targetCommitLine[1].trim() : null,
    migrationsApplied,
    requiresAdminDatabaseRestore:
      /ADMIN DB RESTORE REQUIRED|MANUAL_DB_RESTORE_REQUIRED/i.test(stdout),
    migrationApprovalRequired: /MIGRATION_APPROVAL_REQUIRED/i.test(stdout),
  };
}

function runGitReadOnly(args: string[], cwd: string): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 15000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}

function validateSameOriginForMutation(req: Request): {
  ok: boolean;
  errorCode?: string;
  message?: string;
} {
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer.trim() : '';
  const expectedHost = (
    (typeof req.headers['x-forwarded-host'] === 'string' ? req.headers['x-forwarded-host'] : '') ||
    req.get('host') ||
    ''
  )
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (!originHeader && !refererHeader) {
    return { ok: true };
  }
  if (!expectedHost) {
    return { ok: true };
  }
  const sourceHeader = originHeader || refererHeader;
  try {
    const parsedUrl = new URL(sourceHeader);
    if (parsedUrl.host.toLowerCase() !== expectedHost) {
      return {
        ok: false,
        errorCode: 'CSRF_ORIGIN_MISMATCH',
        message: 'คำขอไม่ผ่านการตรวจสอบแหล่งที่มา (Origin/CSRF Mismatch) ระบบระงับการดำเนินการเพื่อความปลอดภัย',
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      errorCode: 'CSRF_ORIGIN_MISMATCH',
      message: 'รูปแบบส่วนหัว Origin/Referer ไม่ถูกต้อง ระบบระงับการดำเนินการเพื่อความปลอดภัย',
    };
  }
}

function enforceWebUpdateEnabledGate(req: Request, res: Response): boolean {
  if (isWebUpdateEnabled()) {
    return true;
  }
  res.status(403).json({
    status: 'FAILED',
    error: 'WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE',
    diagnosticCode: 'WEB_UPDATE_DISABLED',
    webUpdateEnabled: false,
    manualUpdateCommand: '.\\Update.ps1',
    manualRollbackCommand: '.\\Update.ps1 -Rollback',
    message:
      'ระงับการสั่งอัปเดตและ Rollback ผ่านหน้าเว็บชั่วคราว (SAM_ATT_WEB_UPDATE_ENABLED=false) จนกว่าจะผ่านการตรวจรับ Security & Recovery Acceptance — กรุณาใช้ .\\Update.ps1 บนเซิร์ฟเวอร์แทน',
    requestId: req.requestId,
  });
  return false;
}

function triggerWindowsUpdateWorkerNonBlocking(): { triggered: boolean; method: 'schtasks' | 'queue-only' } {
  if (process.platform !== 'win32') {
    return { triggered: false, method: 'queue-only' };
  }
  try {
    const child = spawn('schtasks.exe', ['/Run', '/TN', 'SamAttUpdateWorker'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => {
      // Scheduled Task may not be registered yet; bounded request remains safely queued on disk
    });
    child.unref();
    return { triggered: true, method: 'schtasks' };
  } catch {
    return { triggered: false, method: 'queue-only' };
  }
}

async function inspectGitDeploymentState(fetchRemote = false): Promise<DeploymentGitInspection> {
  if (customGitInspector) {
    return customGitInspector();
  }

  const cwd = process.cwd();
  const inspectedIdentity = inspectInstalledReleaseIdentity(cwd);
  const branchRes = await runGitReadOnly(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  const headRes = await runGitReadOnly(['rev-parse', 'HEAD'], cwd);

  if (inspectedIdentity.manifestPresent) {
    if (!inspectedIdentity.identityValid) {
      return {
        available: false,
        branch: loadConfig().github.branch || 'main',
        currentCommit: 'unknown',
        targetCommit: 'unknown',
        hasUpdates: false,
        gitMigrationFiles: [],
        warning:
          inspectedIdentity.errorMessage ||
          'Invalid Installation Identity: ไฟล์ release-manifest.json เสียหายหรือสูญหาย',
      };
    }
    const branch = (branchRes.ok && branchRes.stdout) || loadConfig().github.branch || 'main';
    const currentCommit = inspectedIdentity.commitSha;
    let targetCommit = currentCommit;
    let warning: string | null = inspectedIdentity.staleGitHeadIgnored
      ? 'อ้างอิง Commit จาก release-manifest.json เป็นหลัก (เพิกเฉย .git/HEAD ที่ล้าสมัย)'
      : null;
    let gitMigrationFiles: string[] = [];

    if (branchRes.ok && headRes.ok) {
      if (fetchRemote) {
        const fetchRes = await runGitReadOnly(['fetch', 'origin', branch], cwd);
        if (!fetchRes.ok && !warning) {
          warning = 'ไม่สามารถเชื่อมต่อ GitHub เพื่อตรวจสอบ Commit ล่าสุดได้ในขณะนี้ (แสดงข้อมูล Local ล่าสุด)';
        }
      }
      const remoteRes = await runGitReadOnly(['rev-parse', `origin/${branch}`], cwd);
      if (remoteRes.ok && remoteRes.stdout) {
        targetCommit = remoteRes.stdout;
        if (targetCommit !== currentCommit) {
          const diffRes = await runGitReadOnly(
            ['diff', '--name-only', `${currentCommit}..${targetCommit}`, '--', 'database/migrations/'],
            cwd
          );
          if (diffRes.ok && diffRes.stdout) {
            gitMigrationFiles = diffRes.stdout
              .split(/\r?\n/)
              .map((l) => path.basename(l.trim()))
              .filter((f) => f.endsWith('.sql'));
          }
        }
      }
    }

    return {
      available: Boolean(branchRes.ok && headRes.ok),
      branch,
      currentCommit,
      targetCommit,
      hasUpdates: targetCommit !== currentCommit,
      gitMigrationFiles,
      warning,
    };
  }

  if (!branchRes.ok || !headRes.ok || !headRes.stdout) {
    const meta = getInstalledReleaseMetadata(cwd);
    const hasManifestCommit = meta.commitSha !== 'unknown';
    return {
      available: false,
      branch: loadConfig().github.branch || 'main',
      currentCommit: hasManifestCommit ? meta.commitSha : 'unknown',
      targetCommit: hasManifestCommit ? meta.commitSha : 'unknown',
      hasUpdates: false,
      gitMigrationFiles: [],
      warning: hasManifestCommit
        ? 'ไม่พบ .git ในเครื่องปัจจุบัน (แสดงข้อมูลรุ่นจาก release-manifest.json)'
        : 'ไม่พบข้อมูล Git Repository ในสภาพแวดล้อมปัจจุบัน',
    };
  }

  const branch = branchRes.stdout || 'main';
  const currentCommit = headRes.stdout;
  let targetCommit = currentCommit;
  let warning: string | null = null;
  let gitMigrationFiles: string[] = [];

  if (fetchRemote) {
    const fetchRes = await runGitReadOnly(['fetch', 'origin', branch], cwd);
    if (!fetchRes.ok) {
      warning = 'ไม่สามารถเชื่อมต่อ GitHub เพื่อตรวจสอบ Commit ล่าสุดได้ในขณะนี้ (แสดงข้อมูล Local ล่าสุด)';
    }
  }

  const remoteRes = await runGitReadOnly(['rev-parse', `origin/${branch}`], cwd);
  if (remoteRes.ok && remoteRes.stdout) {
    targetCommit = remoteRes.stdout;
    if (targetCommit !== currentCommit) {
      const diffRes = await runGitReadOnly(
        ['diff', '--name-only', `${currentCommit}..${targetCommit}`, '--', 'database/migrations/'],
        cwd
      );
      if (diffRes.ok && diffRes.stdout) {
        gitMigrationFiles = diffRes.stdout
          .split(/\r?\n/)
          .map((l) => path.basename(l.trim()))
          .filter((f) => f.endsWith('.sql'));
      }
    }
  }

  return {
    available: true,
    branch,
    currentCommit,
    targetCommit,
    hasUpdates: targetCommit !== currentCommit,
    gitMigrationFiles,
    warning,
  };
}

function mergePendingMigrations(
  dbInspection: DetailedMigrationInspection,
  gitState: DeploymentGitInspection
): string[] {
  const set = new Set<string>();
  for (const f of dbInspection.pendingFiles) {
    set.add(path.basename(f));
  }
  for (const f of gitState.gitMigrationFiles) {
    set.add(path.basename(f));
  }
  return Array.from(set).sort();
}

// B11.5 Central Job Progress Tracking (Recoverable on Page Refresh)
settingsRouter.get('/jobs/active', requireAuth, async (req, res, next) => {
  try {
    const jobType = String(req.query.type || '').trim() as CentralJobType;
    if (
      jobType === 'HOSOFFICE_PERSONNEL_SYNC' ||
      jobType === 'HOSOFFICE_LIVE_PUSH' ||
      jobType === 'SCANNER_MANUAL_SYNC' ||
      jobType === 'DEPLOYMENT_RUN'
    ) {
      const activeJob = getActiveJobByType(jobType);
      const latestJob = getLatestJobByType(jobType);
      res.json({
        jobType,
        inProgress: Boolean(activeJob),
        activeJob,
        latestJob,
      });
      return;
    }

    const activeMap = {
      HOSOFFICE_PERSONNEL_SYNC: getActiveJobByType('HOSOFFICE_PERSONNEL_SYNC'),
      HOSOFFICE_LIVE_PUSH: getActiveJobByType('HOSOFFICE_LIVE_PUSH'),
      SCANNER_MANUAL_SYNC: getActiveJobByType('SCANNER_MANUAL_SYNC'),
      DEPLOYMENT_RUN: getActiveJobByType('DEPLOYMENT_RUN'),
    };
    const activeItems = Object.values(activeMap).filter(Boolean);
    res.json({
      items: activeItems,
      activeJobs: activeMap,
      recentJobs: listRecentJobs(15),
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.get('/jobs/:jobId', requireAuth, async (req, res, next) => {
  try {
    const job = getJobById(String(req.params.jobId || ''));
    if (!job) {
      res.status(404).json({
        error: 'JOB_NOT_FOUND',
        message: 'ไม่พบรหัสงานประมวลผลที่ระบุ',
        requestId: req.requestId,
      });
      return;
    }
    res.json({ job });
  } catch (err) {
    next(err);
  }
});

// B12. System Logs (ADMIN Only — Zero Secrets)
settingsRouter.get('/system-logs', requireAuth, requireRoles('ADMIN'), async (req, res, next) => {
  try {
    const actionFilter = String(req.query.action || '').trim();
    const resultFilter = String(req.query.result || '').trim();
    const actorFilter = String(req.query.actor || '').trim();
    const dateFilter = String(req.query.date || '').trim();
    const search = String(req.query.search || '').trim();
    const rawLimit = Number(req.query.limit);
    const boundedLimit = Number.isFinite(rawLimit)
      ? Math.min(500, Math.max(25, Math.floor(rawLimit)))
      : 250;

    const conditions = ['1=1'];
    const params: unknown[] = [];

    if (actionFilter) {
      conditions.push('action LIKE ?');
      params.push(`%${actionFilter}%`);
    }
    if (resultFilter) {
      if (resultFilter.toUpperCase() === 'FAILED' || resultFilter.toUpperCase() === 'NON_SUCCESS') {
        conditions.push("result <> 'SUCCESS'");
      } else {
        conditions.push('result = ?');
        params.push(resultFilter);
      }
    }
    if (actorFilter) {
      conditions.push('actor_username LIKE ?');
      params.push(`%${actorFilter}%`);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
      conditions.push('created_at >= ? AND created_at <= ?');
      params.push(`${dateFilter} 00:00:00`, `${dateFilter} 23:59:59`);
    }
    if (search) {
      conditions.push('(actor_username LIKE ? OR target_id LIKE ? OR request_id LIKE ? OR action LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
    }

    const items = await dbQuery(
      `SELECT id, request_id, actor_username, actor_role, ip_address,
              action, target_type, target_id, result, error_code, detail_json, created_at
       FROM audit_logs
       WHERE ${conditions.join(' AND ')}
       ORDER BY id DESC
       LIMIT ${boundedLimit}`,
      params
    );

    res.json({ items });
  } catch (err) {
    next(err);
  }
});

// B13. Settings / Connections & Health (ADMIN Only — Never Return Passwords or Secrets)
settingsRouter.get(
  '/settings/connections',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const cfg = loadConfig();
      const certExists = fs.existsSync(cfg.tlsCertPath) && fs.existsSync(cfg.tlsKeyPath);

      res.json({
        system: {
          appName: 'Sam_Att V2 Standalone',
          version: getInstalledReleaseMetadata().version,
          dataMode: cfg.dataMode,
          targetNodeEngine: '26.13.1',
          runtimeNodeVersion: process.version,
          nodeEnv: cfg.nodeEnv,
          httpsPort: cfg.port,
          publicBasePath: cfg.publicBasePath,
          apiBasePath: cfg.apiBasePath,
          centralGatewayUsed: false,
        },
        tls: {
          certPath: cfg.tlsCertPath,
          keyPath: cfg.tlsKeyPath,
          certificateReady: certExists,
        },
        samAttDatabase: {
          engine: cfg.dbEngine,
          host: cfg.samAttDb.host,
          port: cfg.samAttDb.port,
          database: cfg.samAttDb.database,
          user: cfg.samAttDb.user,
          passwordConfigured: Boolean(cfg.samAttDb.password && cfg.samAttDb.password !== 'CHANGE_ME'),
        },
        hosofficeDatabase: {
          host: cfg.hosofficeDb.host,
          port: cfg.hosofficeDb.port,
          database: cfg.hosofficeDb.database,
          user: cfg.hosofficeDb.user,
          hrPersonTable: cfg.hosofficeDb.hrPersonTable,
          configured: Boolean(cfg.hosofficeDb.host && cfg.hosofficeDb.host !== 'CHANGE_ME'),
          livePushEnabled: cfg.hosofficePush.livePushEnabled,
          targetTable: cfg.hosofficePush.targetTable,
        },
        scannerIntegration: {
          syncEnabled: cfg.scanner.syncEnabled,
          autoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
          readerExePath: cfg.scanner.readerExePath,
          exeBinaryExists: fs.existsSync(cfg.scanner.readerExePath),
          timeoutMs: cfg.scanner.timeoutMs,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/settings/connections/health',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const cfg = loadConfig();
      const tableCheck = await dbQuery<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');

      const hosofficeReady =
        cfg.hosofficeDb.host !== 'CHANGE_ME' && Boolean(cfg.hosofficeDb.host);
      const scannerExeReady =
        cfg.scanner.syncEnabled && fs.existsSync(cfg.scanner.readerExePath);

      res.json({
        status: 'HEALTHY',
        dataMode: cfg.dataMode,
        samAttDb: {
          connected: true,
          engine: cfg.dbEngine,
          userCount: Number(tableCheck[0]?.cnt || 0),
        },
        hosofficeDb: {
          status: hosofficeReady ? 'CONFIGURED' : 'BLOCKED_BY_EXTERNAL_CONTRACT',
          detail: hosofficeReady
            ? 'ตั้งค่า Host สำหรับเชื่อมต่อ HOSOffice Read-only แล้ว'
            : 'รอข้อมูล HOSOFFICE_DB_HOST และบัญชี Read-only จากเจ้าของระบบ',
        },
        scannerExe: {
          status: scannerExeReady ? 'READY' : 'BLOCKED_BY_EXTERNAL_CONTRACT',
          detail: scannerExeReady
            ? 'พบไฟล์ ScannerReader.exe พร้อมซิงก์'
            : 'รอการติดตั้งร่วมกับไฟล์ ScannerReader.exe เดิมบน Windows Server',
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// B13.2 Read-Only Synthetic Data & Mojibake Inspector (Zero Automatic Deletion)
settingsRouter.get(
  '/settings/data-integrity-audit',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const report = await inspectDatabaseIntegrityReadOnly();
      res.json(report);
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.post(
  '/settings/connections/test',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const target = String(req.body?.target || 'sam_att_db').trim();
      const cfg = loadConfig();

      if (target === 'sam_att_db') {
        await dbQuery('SELECT 1 as ok');
        res.json({
          target,
          reachable: true,
          engine: cfg.dbEngine,
          message: `เชื่อมต่อฐานข้อมูล Sam_Att (${cfg.samAttDb.database}) สำเร็จ`,
        });
        return;
      }

      if (target === 'hosoffice_db') {
        if (!cfg.hosofficeDb.host || cfg.hosofficeDb.host === 'CHANGE_ME') {
          res.status(503).json({
            target,
            reachable: false,
            error: 'BLOCKED_BY_EXTERNAL_CONTRACT',
            message: 'ยังไม่ได้กำหนดค่า HOSOFFICE_DB_HOST ในไฟล์ .env (ห้ามจำลองผลสำเร็จ)',
          });
          return;
        }
        try {
          const conn = await mysql.createConnection({
            host: cfg.hosofficeDb.host,
            port: cfg.hosofficeDb.port,
            user: cfg.hosofficeDb.user,
            password: cfg.hosofficeDb.password,
            database: cfg.hosofficeDb.database,
            charset: 'utf8mb4',
            connectTimeout: 3000,
          });
          await conn.query('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci');
          await conn.query('SELECT 1');
          await conn.end();
          res.json({
            target,
            reachable: true,
            message: 'เชื่อมต่อฐานข้อมูล HOSOffice Read-only สำเร็จ (UTF-8 / utf8mb4)',
          });
        } catch (connErr: unknown) {
          console.error('[HOSOffice Connection Test Error]', connErr);
          res.status(503).json({
            target,
            reachable: false,
            error: 'HOSOFFICE_CONNECTION_FAILED',
            message: 'ไม่สามารถเชื่อมต่อฐานข้อมูล HOSOffice ได้ กรุณาตรวจสอบค่าตั้งค่าเครือข่ายและสิทธิ์ผู้ใช้',
          });
        }
        return;
      }

      if (target === 'scanner_exe') {
        const exists = fs.existsSync(cfg.scanner.readerExePath);
        if (!exists) {
          res.status(503).json({
            target,
            reachable: false,
            error: 'BLOCKED_BY_EXTERNAL_CONTRACT',
            message: `ไม่พบไฟล์ ${cfg.scanner.readerExePath} บนเครื่องเซิร์ฟเวอร์ปัจจุบัน`,
          });
          return;
        }
        res.json({
          target,
          reachable: true,
          message: `พบไฟล์ ScannerReader.exe ที่ ${cfg.scanner.readerExePath}`,
        });
        return;
      }

      res.status(400).json({
        error: 'INVALID_TARGET',
        message: 'ระบุ target เป็น sam_att_db, hosoffice_db หรือ scanner_exe',
      });
    } catch (err) {
      next(err);
    }
  }
);

// B14. Standalone Deployment / GitHub Update Center / Backup / Rollback (ADMIN Only)
settingsRouter.get(
  '/deployment/status',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const nonFatalWarnings: string[] = [];

      let syncedDiskJob: ReturnType<typeof readLatestPersistentDeployJob> = null;
      try {
        syncedDiskJob = await syncFinishedDiskJobToHistory(req.user?.username || 'admin');
      } catch (err) {
        appLogger.warn('DEPLOYMENT_STATUS_SYNC_JOB_DEGRADED', 'Degraded deployment status while syncing latest disk job', {
          error: err instanceof Error ? err.message : String(err),
        });
        nonFatalWarnings.push('ไม่สามารถอ่านสถานะ Deploy Job ล่าสุดบนดิสก์ได้');
      }

      let lockInfo: ReturnType<typeof getDeployLockStatus>;
      try {
        lockInfo = getDeployLockStatus();
      } catch (err) {
        appLogger.warn('DEPLOYMENT_STATUS_LOCK_READ_DEGRADED', 'Degraded deployment status while reading deploy lock', {
          error: err instanceof Error ? err.message : String(err),
        });
        nonFatalWarnings.push('ไม่สามารถตรวจสอบไฟล์ Lock ของการอัปเดตได้');
        lockInfo = {
          locked: false,
          staleCleaned: false,
          lockFilePath: '',
          jobId: null,
          pid: null,
          startedAt: null,
          actorUsername: null,
        };
      }

      const [history, installed, dbInspection] = await Promise.all([
        dbQuery('SELECT * FROM deployment_history ORDER BY id DESC LIMIT 20').catch((err) => {
          appLogger.warn('DEPLOYMENT_STATUS_HISTORY_READ_DEGRADED', 'Degraded deployment status while querying deployment_history', {
            error: err instanceof Error ? err.message : String(err),
          });
          nonFatalWarnings.push('ไม่สามารถอ่านตาราง deployment_history ได้');
          return [];
        }),
        readInstalledVersionInfo().catch((err) => {
          appLogger.warn('DEPLOYMENT_STATUS_VERSION_READ_DEGRADED', 'Degraded deployment status while reading installed version info', {
            error: err instanceof Error ? err.message : String(err),
          });
          nonFatalWarnings.push('ไม่สามารถอ่านข้อมูลเวอร์ชันที่ติดตั้งจาก Git/Manifest ได้');
          return {
            packageVersion: readPackageVersion(),
            installedReleaseTag: null,
            currentCommit: 'unknown',
            currentCommitShort: 'unknown',
            branch: cfg.github.branch,
            localGitAvailable: false,
            workingTreeClean: null,
            dirtyFiles: [],
            gitWarning: 'ไม่พบข้อมูล Git ในเครื่อง — ใช้ข้อมูล Release Manifest แทน',
          };
        }),
        inspectMigrationsDetailedReadOnly().catch((err): DetailedMigrationInspection => {
          const message = err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบสคีมาฐานข้อมูลได้';
          appLogger.warn('DEPLOYMENT_STATUS_MIGRATION_INSPECT_DEGRADED', 'Degraded deployment status while inspecting migrations', {
            error: message,
          });
          nonFatalWarnings.push('ไม่สามารถตรวจสอบสถานะ Schema Migration ได้ครบถ้วน');
          return {
            appliedVersions: [],
            pendingFiles: [],
            appliedMigrations: [],
            pendingDetails: [],
            checksumMismatches: [],
            schemaVerification: {
              ok: false,
              verifiedTables: [],
              missingTables: [],
              verifiedColumns: [],
              errors: [message],
            },
            schemaDrift: {
              detected: false,
              exactMatchFiles: [],
              candidates: [],
            },
            hasPendingMigrations: false,
            migrationApprovalRequired: false,
          };
        }),
      ]);

      const policyStatus = loadApprovedReleasePolicy();
      const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
      const snapshotRoot = (() => {
        try {
          return resolveSnapshotRootDir();
        } catch {
          return cfg.paths.backupDir;
        }
      })();
      const availableSnapshots = (() => {
        try {
          return listAvailableAppSnapshots(snapshotRoot, {
            policyStatus,
            appliedSchemaVersions,
          });
        } catch (err) {
          appLogger.warn('DEPLOYMENT_STATUS_SNAPSHOTS_DEGRADED', 'Degraded deployment status while listing snapshots', {
            error: err instanceof Error ? err.message : String(err),
          });
          nonFatalWarnings.push('ไม่สามารถตรวจสอบโฟลเดอร์ Snapshot สำหรับ Rollback ได้');
          return [];
        }
      })();
      const lastKnownGood = (() => {
        try {
          return readLastKnownGoodSnapshotInfo(snapshotRoot);
        } catch {
          return {
            present: false,
            snapshotName: null,
            snapshotDir: null,
            commitSha: null,
            version: null,
            releaseId: null,
            recordedAt: null,
            integrityVerified: false,
          };
        }
      })();
      const activeDiskJob =
        syncedDiskJob && (syncedDiskJob.status === 'PENDING' || syncedDiskJob.status === 'RUNNING')
          ? syncedDiskJob
          : null;
      const installedRelease = getInstalledReleaseMetadata();
      const installationIdentity = inspectInstalledReleaseIdentity();
      const updateWorkerQueue = (() => {
        try {
          return getDeployQueueSummary();
        } catch {
          return {
            baseDir: '',
            pendingCount: 0,
            processingCount: 0,
            processedCount: 0,
            rejectedCount: 0,
            pendingRequestIds: [],
          };
        }
      })();
      const workerHeartbeat = (() => {
        try {
          return getUpdateWorkerHeartbeatStatus();
        } catch (err) {
          appLogger.warn('DEPLOYMENT_STATUS_HEARTBEAT_DEGRADED', 'Degraded deployment status while reading worker heartbeat', {
            error: err instanceof Error ? err.message : String(err),
          });
          return {
            heartbeatPath: '',
            heartbeatPresent: false,
            workerOnline: false,
            workerStatus: 'OFFLINE' as const,
            lastHeartbeatAt: null,
            ageSeconds: null,
            activeJobId: null,
            activeRequestId: null,
            interruptedProcessingCount: 0,
            detail: 'ไม่สามารถอ่านสถานะ Heartbeat ของ SamAttUpdateWorker ได้ในขณะนี้',
            taskName: 'SamAttUpdateWorker',
            reasonCode: 'WORKER_STATUS_UNREADABLE',
            messageThai: 'ไม่สามารถอ่านสถานะ Heartbeat ของ SamAttUpdateWorker ได้ในขณะนี้',
            workerFilesPresent: false,
            workerScriptPath: '',
            taskRegistered: null,
            registrationStatePath: null,
            lastExecutionResult: null,
            securityBoundaryOk: null,
            policyValid: null,
            architectureStandard: 'SAM-DEV V1.4',
          };
        }
      })();
      const resolvedLatestJob = syncedDiskJob || getLatestJobByType('DEPLOYMENT_RUN');
      const canonical9Stages = mapJobToCanonical9Stages(syncedDiskJob);
      const releaseSelection = await resolveCentralReleaseSelection({
        policyStatus,
        installedIdentity: installationIdentity,
        appliedSchemaVersions,
        availableSnapshots,
        lastKnownGood,
        githubCheck: null,
        allowGitHubCompare: false,
      }).catch((err) => {
        appLogger.warn('DEPLOYMENT_STATUS_SELECTION_DEGRADED', 'Degraded deployment status while resolving release selection', {
          error: err instanceof Error ? err.message : String(err),
        });
        nonFatalWarnings.push('ไม่สามารถประเมิน Approved Release Policy ได้ครบถ้วน');
        return {
          installedRelease: {
            releaseId: installationIdentity.releaseId,
            version: installationIdentity.version,
            commitSha: installationIdentity.commitSha || 'unknown',
            commitShort:
              installationIdentity.commitSha && installationIdentity.commitSha !== 'unknown'
                ? installationIdentity.commitSha.slice(0, 8)
                : 'unknown',
            manifestStatus: installationIdentity.manifestStatus,
            identityValid: installationIdentity.identityValid,
            source: installationIdentity.source,
            capability: 'SCANNER_TIME_CAPABLE' as const,
          },
          installedReleaseApproval: {
            approved: false,
            matchedRelease: null,
            notesThai: 'ไม่สามารถประเมิน Approved Release ได้ชั่วคราว',
          },
          informationalLatest: {
            repository: cfg.github.repo,
            branch: cfg.github.branch,
            commitSha: 'unknown',
            commitShort: 'unknown',
            latestVersion: null,
            publishedAt: null,
            reachable: false,
            approved: false,
            informationalOnly: true as const,
            statusLabelThai: 'ยังไม่ได้ตรวจสอบข้อมูลล่าสุดจาก GitHub',
          },
          approvedUpdateCandidate: null,
          approvedUpdateAvailable: false,
          eligibleForwardCandidates: [],
          historicalApprovedReleases: [],
          rollbackCandidates: [],
          evaluatedReleases: [],
          lastKnownGood,
          selectionStatus: 'SELECTION_DEGRADED' as const,
          selectionReasonCode: 'SELECTION_DEGRADED',
          selectionNoticeThai: 'ไม่สามารถประเมิน Approved Release Selection ได้ชั่วคราว',
        };
      });
      const statusReadiness = evaluateDeploymentReadiness({
        actorRole: req.user!.role,
        githubCheck: null,
        dbInspection,
        combinedPendingMigrations: dbInspection.pendingFiles,
        hasCustomDeployRunner: Boolean(customDeployBatRunner),
        approvedUpdateAvailable: releaseSelection.approvedUpdateAvailable,
        selectionStatus: releaseSelection.selectionStatus,
      });
      const statusModeStatus =
        statusReadiness.modeStatus ||
        buildDeploymentModeStatus({
          checks: statusReadiness.checks,
          webUpdateEnabled: isWebUpdateEnabled(),
          approvedUpdateAvailable: releaseSelection.approvedUpdateAvailable,
          selectionStatus: releaseSelection.selectionStatus,
          pendingMigrationsCount: dbInspection.pendingFiles.length,
          checksumMismatchesCount: dbInspection.checksumMismatches.length,
        });

      res.json({
        serviceName: 'SamAttV2Standalone',
        serviceWrapper: 'WinSW (Windows Service Wrapper)',
        architecture: 'STANDALONE_SINGLE_PORT_HTTPS',
        appOnlyPolicy: true,
        httpsPort: cfg.port,
        currentVersion: installed.packageVersion,
        installedVersion: installed.packageVersion,
        installedReleaseTag: installed.installedReleaseTag,
        installedRelease,
        installationIdentity,
        manifestStatus: installationIdentity.manifestStatus,
        identityValid: installationIdentity.identityValid,
        currentCommit: installed.currentCommit || 'unknown',
        currentCommitShort: installed.currentCommitShort || 'unknown',
        localGitAvailable: installed.localGitAvailable,
        workingTreeClean: installed.workingTreeClean,
        dirtyFiles: installed.dirtyFiles,
        gitWarning: installed.gitWarning,
        repository: cfg.github.repo,
        repositoryUrl: `https://github.com/${cfg.github.repo}`,
        branch: cfg.github.branch,
        tokenConfigured: cfg.github.tokenConfigured,
        tokenMaskedHint: cfg.github.tokenMaskedHint,
        cacheTtlMinutes: Math.max(1, Math.round(cfg.github.cacheTtlMs / 60000)),
        envFileExists: fs.existsSync(resolveDotEnvFilePath()),
        platform: process.platform,
        targetNodeVersion: '>=22.0.0',
        runtimeNodeVersion: process.version,
        isolatedFromProcurementAndGateway: true,
        inProgress:
          isDeploymentInProgress() ||
          batDeploymentRunning ||
          lockInfo.locked ||
          Boolean(activeDiskJob),
        lock: lockInfo,
        activeJob: activeDiskJob || getActiveJobByType('DEPLOYMENT_RUN'),
        latestJob: resolvedLatestJob,
        canonical9Stages,
        canonical9StageDefinitions: CANONICAL_9_STAGES_THAI,
        uiLiveProductionDeployEnabled:
          isWebUpdateEnabled() &&
          installationIdentity.identityValid &&
          (process.platform === 'win32' || Boolean(customDeployBatRunner)),
        webUpdateEnabled: isWebUpdateEnabled(),
        manualUpdateCommand: '.\\Update.ps1',
        manualRollbackCommand: '.\\Update.ps1 -Rollback',
        workerIsolation: {
          queueCreateOnly: true,
          unprivilegedBuildTask: 'SamAttBuildStage',
          privilegedWorkerTask: 'SamAttUpdateWorker',
        },
        workerHeartbeat,
        snapshotRootPolicy: snapshotRoot,
        backupRootPolicy: `${snapshotRoot} (Application Snapshot นอก Git Repository)`,
        availableSnapshots,
        lastKnownGood,
        rollbackAvailable: availableSnapshots.some((s) => s.rollbackEligible !== false),
        approvedPolicy: {
          policyPresent: policyStatus.policyPresent,
          policyValid: policyStatus.policyValid,
          policyError: policyStatus.policyError,
          autoUpdate: policyStatus.policy.autoUpdate,
          allowedRepository: policyStatus.policy.allowedRepository,
          allowedBranch: policyStatus.policy.allowedBranch,
          approvedReleases: policyStatus.policy.approvedReleases,
        },
        approvedUpdateAvailable: releaseSelection.approvedUpdateAvailable,
        latestApprovedRelease: releaseSelection.approvedUpdateCandidate,
        approvedUpdateCandidate: releaseSelection.approvedUpdateCandidate,
        eligibleForwardCandidates: releaseSelection.eligibleForwardCandidates,
        historicalApprovedReleases: releaseSelection.historicalApprovedReleases,
        rollbackCandidates: releaseSelection.rollbackCandidates,
        installedReleaseApproval: releaseSelection.installedReleaseApproval,
        releaseSelection,
        readiness: statusReadiness,
        modeStatus: statusModeStatus,
        manualUpdateDisabledReasons: statusModeStatus.modeB_ManualWebUpdate.blockingReasons,
        artifactDelivery: statusModeStatus.artifactDelivery,
        updateWorker: updateWorkerQueue,
        uiDeployNotice:
          'Application-Only Deployment (Isolated Staging + Worker Isolation): ตรวจนโยบายรุ่นที่อนุมัติ & Schema -> Build/Test/Verify ใน Staging แยกอิสระโดยไม่ใช้ SYSTEM -> Worker สำรอง Snapshot & สลับเวอร์ชัน -> Health Check (ไม่แตะต้องฐานข้อมูลและ Procurement)',
        nonFatalWarnings,
        history,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/update-notification',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const forceRefresh = req.query.force === '1' || req.query.force === 'true';
      const gitState = customGitInspector ? await inspectGitDeploymentState(false) : null;
      const gh = await checkGitHubUpdates({
        forceRefresh,
        overrideGit: gitState
          ? {
              available: gitState.available,
              branch: gitState.branch,
              currentCommit: gitState.currentCommit,
              warning: gitState.warning,
            }
          : undefined,
      });

      res.json({
        hasUpdate: gh.hasUpdates,
        status: gh.status,
        statusLabelThai: gh.statusLabelThai,
        repository: gh.repository,
        branch: gh.branch,
        installedVersion: gh.installedVersion,
        installedReleaseTag: gh.installedReleaseTag,
        latestVersion: gh.latestVersion,
        currentCommit: gh.currentCommit,
        currentCommitShort: gh.currentCommitShort,
        targetCommit: gh.targetCommit,
        targetCommitShort: gh.targetCommitShort,
        commitsBehind: gh.commitsBehind,
        checkedAt: gh.checkedAt,
        githubReachable: gh.githubReachable,
        githubError: gh.githubError,
        githubErrorCode: gh.githubErrorCode,
        remediationThai: gh.remediationThai,
        tokenConfigured: gh.tokenConfigured,
        tokenMaskedHint: gh.tokenMaskedHint,
        fromCache: gh.fromCache,
        cacheExpiresAt: gh.cacheExpiresAt,
        cacheTtlMinutes: gh.cacheTtlMinutes,
        isStale: Boolean(gh.isStale),
        staleWarningThai: gh.staleWarningThai ?? null,
        lastSuccessfulCheckedAt: gh.lastSuccessfulCheckedAt ?? null,
        cooldownActive: Boolean(gh.cooldownActive),
        cooldownUntil: gh.cooldownUntil ?? null,
        cooldownUntilThai: gh.cooldownUntilThai ?? null,
        rateLimit: gh.rateLimit,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/readiness',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const [dbInspection, gitState] = await Promise.all([
        inspectMigrationsDetailedReadOnly().catch((err): DetailedMigrationInspection => {
          const message = err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบสคีมาได้';
          appLogger.warn('DEPLOYMENT_READINESS_MIGRATION_DEGRADED', 'Degraded deployment readiness while inspecting migrations', {
            error: message,
          });
          return {
            appliedVersions: [],
            pendingFiles: [],
            appliedMigrations: [],
            pendingDetails: [],
            checksumMismatches: [],
            schemaVerification: {
              ok: false,
              verifiedTables: [],
              missingTables: [],
              verifiedColumns: [],
              errors: [message],
            },
            schemaDrift: {
              detected: false,
              exactMatchFiles: [],
              candidates: [],
            },
            hasPendingMigrations: false,
            migrationApprovalRequired: false,
          };
        }),
        inspectGitDeploymentState(false).catch(
          (): DeploymentGitInspection => ({
            available: false,
            branch: cfg.github.branch,
            currentCommit: 'unknown',
            targetCommit: 'unknown',
            hasUpdates: false,
            gitMigrationFiles: [],
            warning: 'ไม่พบข้อมูล Git ในเครื่อง — ทำงานด้วยโหมด Release Manifest',
          })
        ),
      ]);

      let githubCheck: GitHubVersionCheckResult | null = null;
      if (!(process.env.NODE_ENV === 'test' && customGitInspector && !hasCustomGitHubFetcherForTests())) {
        try {
          githubCheck = await checkGitHubUpdates({
            forceRefresh: false,
            overrideGit: customGitInspector
              ? {
                  available: gitState.available,
                  branch: gitState.branch,
                  currentCommit: gitState.currentCommit,
                  warning: gitState.warning,
                }
              : undefined,
          });
        } catch (err) {
          appLogger.warn('DEPLOYMENT_READINESS_GITHUB_DEGRADED', 'Degraded deployment readiness while checking GitHub updates', {
            error: err instanceof Error ? err.message : String(err),
          });
          githubCheck = null;
        }
      }

      const mergedPending = Array.from(
        new Set([
          ...mergePendingMigrations(dbInspection, gitState),
          ...(githubCheck?.compareMigrationFiles || []),
        ])
      ).sort();

      const policyStatus = loadApprovedReleasePolicy();
      const installationIdentity = inspectInstalledReleaseIdentity();
      const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
      const snapshotRoot = (() => {
        try {
          return resolveSnapshotRootDir();
        } catch {
          return cfg.paths.backupDir;
        }
      })();
      const availableSnapshots = (() => {
        try {
          return listAvailableAppSnapshots(snapshotRoot, {
            policyStatus,
            appliedSchemaVersions,
          });
        } catch {
          return [];
        }
      })();
      const lastKnownGood = (() => {
        try {
          return readLastKnownGoodSnapshotInfo(snapshotRoot);
        } catch {
          return {
            present: false,
            snapshotName: null,
            snapshotDir: null,
            commitSha: null,
            version: null,
            releaseId: null,
            recordedAt: null,
            integrityVerified: false,
          };
        }
      })();
      const releaseSelection = await resolveCentralReleaseSelection({
        policyStatus,
        installedIdentity: installationIdentity,
        appliedSchemaVersions,
        availableSnapshots,
        lastKnownGood,
        githubCheck,
        allowGitHubCompare: false,
      }).catch(() => ({
        approvedUpdateAvailable: false,
        selectionStatus: 'SELECTION_DEGRADED' as const,
      }));

      const readiness = evaluateDeploymentReadiness({
        actorRole: req.user!.role,
        githubCheck,
        dbInspection,
        combinedPendingMigrations: mergedPending,
        hasCustomDeployRunner: Boolean(customDeployBatRunner),
        approvedUpdateAvailable: releaseSelection.approvedUpdateAvailable,
        selectionStatus: releaseSelection.selectionStatus,
      });

      res.json(readiness);
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/migrations',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const inspection = await inspectMigrationsDetailedReadOnly();
      const gitState = await inspectGitDeploymentState(false);
      const combinedPending = mergePendingMigrations(inspection, gitState);
      res.json({
        ...inspection,
        git: gitState,
        combinedPendingMigrations: combinedPending,
        migrationApprovalRequired: combinedPending.length > 0,
        backupPolicy: {
          backupBeforeGitPull: true,
          storedOutsideGitRepo: true,
          defaultBackupRoot: loadConfig().paths.backupDir,
          databaseTarget: loadConfig().samAttDb.database,
          forbidsHosOfficeAccess: true,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.post(
  '/deployment/check-updates',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const forceRefresh =
        req.query.force === '1' ||
        req.query.force === 'true' ||
        req.body?.force === true ||
        req.body?.force === 'true';

      const [dbInspection, gitState] = await Promise.all([
        inspectMigrationsDetailedReadOnly().catch((err): DetailedMigrationInspection => {
          const message = err instanceof Error ? err.message : 'ไม่สามารถตรวจสอบสคีมาฐานข้อมูลได้';
          appLogger.warn('DEPLOYMENT_CHECK_UPDATES_MIGRATION_DEGRADED', 'Degraded check-updates while inspecting migrations', {
            error: message,
          });
          return {
            appliedVersions: [],
            pendingFiles: [],
            appliedMigrations: [],
            pendingDetails: [],
            checksumMismatches: [],
            schemaVerification: {
              ok: false,
              verifiedTables: [],
              missingTables: [],
              verifiedColumns: [],
              errors: [message],
            },
            schemaDrift: {
              detected: false,
              exactMatchFiles: [],
              candidates: [],
            },
            hasPendingMigrations: false,
            migrationApprovalRequired: false,
          };
        }),
        inspectGitDeploymentState(forceRefresh).catch(
          (): DeploymentGitInspection => ({
            available: false,
            branch: cfg.github.branch,
            currentCommit: 'unknown',
            targetCommit: 'unknown',
            hasUpdates: false,
            gitMigrationFiles: [],
            warning: 'ไม่พบข้อมูล Git ในเครื่อง — ทำงานด้วยโหมด Release Manifest',
          })
        ),
      ]);

      const skipExternalGithubInLegacyMockTest =
        process.env.NODE_ENV === 'test' && Boolean(customGitInspector) && !hasCustomGitHubFetcherForTests();

      let githubCheck: GitHubVersionCheckResult | null = null;
      if (!skipExternalGithubInLegacyMockTest) {
        try {
          githubCheck = await checkGitHubUpdates({
            forceRefresh,
            overrideGit: customGitInspector
              ? {
                  available: gitState.available,
                  branch: gitState.branch,
                  currentCommit: gitState.currentCommit,
                  warning: gitState.warning,
                }
              : undefined,
          });
        } catch (err) {
          appLogger.warn('DEPLOYMENT_CHECK_UPDATES_GITHUB_DEGRADED', 'Degraded check-updates while checking GitHub updates', {
            error: err instanceof Error ? err.message : String(err),
          });
          githubCheck = null;
        }
      }

      const combinedPending = Array.from(
        new Set([
          ...mergePendingMigrations(dbInspection, gitState),
          ...(githubCheck?.compareMigrationFiles || []),
        ])
      ).sort();

      const resolvedCurrentCommit = githubCheck
        ? githubCheck.currentCommit
        : gitState.currentCommit;
      const resolvedTargetCommit =
        githubCheck && githubCheck.githubReachable && githubCheck.targetCommit !== 'unknown'
          ? githubCheck.targetCommit
          : gitState.targetCommit;
      const resolvedHasUpdates = githubCheck
        ? githubCheck.hasUpdates || combinedPending.length > 0
        : gitState.hasUpdates || combinedPending.length > 0;
      const installedVersion = githubCheck?.installedVersion || readPackageVersion();

      const installedRelease = getInstalledReleaseMetadata();
      const installationIdentity = inspectInstalledReleaseIdentity();
      const policyStatus = loadApprovedReleasePolicy();
      const approvedReleases = policyStatus.policy.approvedReleases;
      const snapshotRoot = (() => {
        try {
          return resolveSnapshotRootDir();
        } catch {
          return cfg.paths.backupDir;
        }
      })();
      const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
      const availableSnapshots = (() => {
        try {
          return listAvailableAppSnapshots(snapshotRoot, {
            policyStatus,
            appliedSchemaVersions,
          });
        } catch {
          return [];
        }
      })();
      const lastKnownGood = (() => {
        try {
          return readLastKnownGoodSnapshotInfo(snapshotRoot);
        } catch {
          return {
            present: false,
            snapshotName: null,
            snapshotDir: null,
            commitSha: null,
            version: null,
            releaseId: null,
            recordedAt: null,
            integrityVerified: false,
          };
        }
      })();
      const updateWorkerQueue = (() => {
        try {
          return getDeployQueueSummary();
        } catch {
          return {
            baseDir: '',
            pendingCount: 0,
            processingCount: 0,
            processedCount: 0,
            rejectedCount: 0,
            pendingRequestIds: [],
          };
        }
      })();
      const workerHeartbeat = (() => {
        try {
          return getUpdateWorkerHeartbeatStatus();
        } catch {
          return {
            heartbeatPath: '',
            heartbeatPresent: false,
            workerOnline: false,
            workerStatus: 'OFFLINE' as const,
            lastHeartbeatAt: null,
            ageSeconds: null,
            activeJobId: null,
            activeRequestId: null,
            interruptedProcessingCount: 0,
            detail: 'ไม่สามารถอ่านสถานะ Heartbeat ของ SamAttUpdateWorker ได้ในขณะนี้',
            taskName: 'SamAttUpdateWorker',
            reasonCode: 'WORKER_STATUS_UNREADABLE',
            messageThai: 'ไม่สามารถอ่านสถานะ Heartbeat ของ SamAttUpdateWorker ได้ในขณะนี้',
            workerFilesPresent: false,
            workerScriptPath: '',
            taskRegistered: null,
            registrationStatePath: null,
            lastExecutionResult: null,
            securityBoundaryOk: null,
            policyValid: null,
            architectureStandard: 'SAM-DEV V1.4',
          };
        }
      })();

      const releaseSelection = await resolveCentralReleaseSelection({
        policyStatus,
        installedIdentity: installationIdentity,
        appliedSchemaVersions,
        availableSnapshots,
        lastKnownGood,
        githubCheck,
        allowGitHubCompare: !skipExternalGithubInLegacyMockTest,
      }).catch(() => ({
        installedRelease: {
          releaseId: installationIdentity.releaseId,
          version: installationIdentity.version,
          commitSha: resolvedCurrentCommit || 'unknown',
          commitShort:
            resolvedCurrentCommit && resolvedCurrentCommit !== 'unknown'
              ? resolvedCurrentCommit.slice(0, 8)
              : 'unknown',
          manifestStatus: installationIdentity.manifestStatus,
          identityValid: installationIdentity.identityValid,
          source: installationIdentity.source,
          capability: 'SCANNER_TIME_CAPABLE' as const,
        },
        installedReleaseApproval: {
          approved: false,
          matchedRelease: null,
          notesThai: 'ไม่สามารถประเมิน Approved Release ได้ชั่วคราว',
        },
        informationalLatest: {
          repository: cfg.github.repo,
          branch: cfg.github.branch,
          commitSha: resolvedTargetCommit || 'unknown',
          commitShort:
            resolvedTargetCommit && resolvedTargetCommit !== 'unknown'
              ? resolvedTargetCommit.slice(0, 8)
              : 'unknown',
          latestVersion: githubCheck?.latestVersion || null,
          publishedAt: null,
          reachable: Boolean(githubCheck?.githubReachable),
          approved: false,
          informationalOnly: true as const,
          statusLabelThai: 'ไม่สามารถเปรียบเทียบข้อมูล Release Policy ได้ชั่วคราว',
        },
        approvedUpdateCandidate: null,
        approvedUpdateAvailable: false,
        eligibleForwardCandidates: [],
        historicalApprovedReleases: [],
        rollbackCandidates: [],
        evaluatedReleases: [],
        lastKnownGood,
        selectionStatus: 'SELECTION_DEGRADED' as const,
        selectionReasonCode: 'SELECTION_DEGRADED',
        selectionNoticeThai: 'ไม่สามารถประเมิน Approved Release Selection ได้ชั่วคราว',
      }));
      const latestApprovedRelease = releaseSelection.approvedUpdateCandidate;
      const approvedUpdateAvailable = releaseSelection.approvedUpdateAvailable;

      const readiness = evaluateDeploymentReadiness({
        actorRole: req.user!.role,
        githubCheck,
        dbInspection,
        combinedPendingMigrations: combinedPending,
        hasCustomDeployRunner: Boolean(customDeployBatRunner),
        approvedUpdateAvailable,
        selectionStatus: releaseSelection.selectionStatus,
      });
      const modeStatus =
        readiness.modeStatus ||
        buildDeploymentModeStatus({
          checks: readiness.checks,
          webUpdateEnabled: isWebUpdateEnabled(),
          approvedUpdateAvailable,
          selectionStatus: releaseSelection.selectionStatus,
          pendingMigrationsCount: combinedPending.length,
          checksumMismatchesCount: dbInspection.checksumMismatches.length,
        });

      const checkedAt = githubCheck?.checkedAt || new Date().toISOString();

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPLOYMENT_VERSION_CHECKED',
        targetType: 'DEPLOYMENT',
        targetId: resolvedTargetCommit,
        result: githubCheck && !githubCheck.githubReachable ? 'FAILURE' : 'SUCCESS',
        errorCode: githubCheck?.githubErrorCode || null,
        detail: {
          repository: cfg.github.repo,
          branch: cfg.github.branch,
          status: githubCheck?.status || (resolvedHasUpdates ? 'UPDATE_AVAILABLE' : 'UP_TO_DATE'),
          currentCommit: resolvedCurrentCommit,
          targetCommit: resolvedTargetCommit,
          commitsBehind: githubCheck?.commitsBehind || 0,
          pendingMigrations: combinedPending,
          canDeploy: readiness.canDeploy,
          forceRefresh,
          fromCache: Boolean(githubCheck?.fromCache),
        },
      });

      res.json({
        repository: cfg.github.repo,
        repositoryUrl: `https://github.com/${cfg.github.repo}`,
        checkedAt,
        webUpdateEnabled: isWebUpdateEnabled(),
        manualUpdateCommand: '.\\Update.ps1',
        manualRollbackCommand: '.\\Update.ps1 -Rollback',
        currentVersion: installedVersion,
        installedVersion,
        installedReleaseTag: githubCheck?.installedReleaseTag || null,
        installedRelease,
        installationIdentity,
        manifestStatus: installationIdentity.manifestStatus,
        identityValid: installationIdentity.identityValid,
        latestVersion: githubCheck?.latestVersion || null,
        latestRelease: githubCheck?.latestRelease || null,
        currentCommit: resolvedCurrentCommit,
        currentCommitShort:
          resolvedCurrentCommit && resolvedCurrentCommit !== 'unknown'
            ? resolvedCurrentCommit.slice(0, 8)
            : 'unknown',
        targetCommit: resolvedTargetCommit,
        targetCommitShort:
          resolvedTargetCommit && resolvedTargetCommit !== 'unknown'
            ? resolvedTargetCommit.slice(0, 8)
            : 'unknown',
        branch: githubCheck?.branch || gitState.branch,
        status: githubCheck?.status || (resolvedHasUpdates ? 'UPDATE_AVAILABLE' : 'UP_TO_DATE'),
        statusLabelThai:
          githubCheck?.statusLabelThai ||
          (resolvedHasUpdates ? 'พบการอัปเดตใหม่' : 'เป็นเวอร์ชันล่าสุดแล้ว'),
        hasUpdates: resolvedHasUpdates,
        githubReachable: githubCheck ? githubCheck.githubReachable : true,
        githubError: githubCheck?.githubError || null,
        githubErrorCode: githubCheck?.githubErrorCode || null,
        remediationThai: githubCheck?.remediationThai || null,
        tokenConfigured: githubCheck ? githubCheck.tokenConfigured : cfg.github.tokenConfigured,
        tokenMaskedHint: githubCheck ? githubCheck.tokenMaskedHint : cfg.github.tokenMaskedHint,
        fromCache: githubCheck ? githubCheck.fromCache : false,
        cacheExpiresAt: githubCheck?.cacheExpiresAt || null,
        cacheTtlMinutes:
          githubCheck?.cacheTtlMinutes || Math.max(1, Math.round(cfg.github.cacheTtlMs / 60000)),
        isStale: Boolean(githubCheck?.isStale),
        staleWarningThai: githubCheck?.staleWarningThai ?? null,
        lastSuccessfulCheckedAt: githubCheck?.lastSuccessfulCheckedAt ?? null,
        cooldownActive: Boolean(githubCheck?.cooldownActive),
        cooldownUntil: githubCheck?.cooldownUntil ?? null,
        cooldownUntilThai: githubCheck?.cooldownUntilThai ?? null,
        rateLimit: githubCheck?.rateLimit || null,
        commitsBehind: githubCheck?.commitsBehind || 0,
        commitsAhead: githubCheck?.commitsAhead || 0,
        latestCommitDate: githubCheck?.latestCommitDate || null,
        latestCommitMessage: githubCheck?.latestCommitMessage || null,
        latestCommitAuthor: githubCheck?.latestCommitAuthor || null,
        localGitAvailable: githubCheck ? githubCheck.localGitAvailable : gitState.available,
        workingTreeClean: githubCheck ? githubCheck.workingTreeClean : null,
        dirtyFiles: githubCheck?.dirtyFiles || [],
        gitWarning: gitState.warning || null,
        changelog: githubCheck?.changelog || null,
        readiness,
        modeStatus,
        manualUpdateDisabledReasons: modeStatus.modeB_ManualWebUpdate.blockingReasons,
        artifactDelivery: modeStatus.artifactDelivery,
        appliedMigrations: dbInspection.appliedMigrations,
        pendingMigrations: combinedPending,
        pendingMigrationDetails: dbInspection.pendingDetails,
        checksumMismatches: dbInspection.checksumMismatches,
        schemaVerification: dbInspection.schemaVerification,
        schemaDrift: dbInspection.schemaDrift,
        migrationApprovalRequired: combinedPending.length > 0,
        approvedPolicy: {
          policyPresent: policyStatus.policyPresent,
          policyValid: policyStatus.policyValid,
          policyError: policyStatus.policyError,
          autoUpdate: policyStatus.policy.autoUpdate,
          allowedRepository: policyStatus.policy.allowedRepository,
          allowedBranch: policyStatus.policy.allowedBranch,
          approvedReleases,
        },
        approvedUpdateAvailable,
        latestApprovedRelease,
        approvedUpdateCandidate: releaseSelection.approvedUpdateCandidate,
        eligibleForwardCandidates: releaseSelection.eligibleForwardCandidates,
        historicalApprovedReleases: releaseSelection.historicalApprovedReleases,
        rollbackCandidates: releaseSelection.rollbackCandidates,
        installedReleaseApproval: releaseSelection.installedReleaseApproval,
        releaseSelection,
        informationalLatest: releaseSelection.informationalLatest,
        releaseComparison: {
          githubLatest: {
            labelThai: 'GitHub Latest (สำหรับตรวจสอบข้อมูลเท่านั้น)',
            version: githubCheck?.latestVersion || null,
            releaseTag: githubCheck?.latestRelease?.tagName || null,
            commitSha: resolvedTargetCommit,
            commitShort:
              resolvedTargetCommit && resolvedTargetCommit !== 'unknown'
                ? resolvedTargetCommit.slice(0, 8)
                : 'unknown',
            publishedAt: githubCheck?.latestRelease?.publishedAt || githubCheck?.latestCommitDate || null,
            approved: releaseSelection.informationalLatest.approved,
            informationalOnly: true,
          },
          approvedRelease: latestApprovedRelease
            ? {
                labelThai: 'Approved Release (อนุญาตให้อัปเดตไปข้างหน้า)',
                releaseId: latestApprovedRelease.id,
                version: latestApprovedRelease.version,
                releaseTag: latestApprovedRelease.releaseTag,
                commitSha: latestApprovedRelease.commitSha,
                commitShort: latestApprovedRelease.commitSha.slice(0, 8),
                artifactSha256: latestApprovedRelease.artifactSha256,
                minSchemaVersion: latestApprovedRelease.minSchemaVersion,
                rollbackAllowed: latestApprovedRelease.rollbackAllowed,
                approvedAt: latestApprovedRelease.approvedAt,
                approvedBy: latestApprovedRelease.approvedBy,
              }
            : null,
          installedRelease: {
            labelThai: 'Installed Release (รุ่นที่ทำงานอยู่ปัจจุบัน)',
            releaseId: installedRelease.releaseId,
            version: installedRelease.version,
            commitSha: resolvedCurrentCommit,
            commitShort:
              resolvedCurrentCommit && resolvedCurrentCommit !== 'unknown'
                ? resolvedCurrentCommit.slice(0, 8)
                : 'unknown',
            builtAt: installedRelease.buildTimestamp,
            source: installedRelease.source,
            manifestStatus: installationIdentity.manifestStatus,
            identityValid: installationIdentity.identityValid,
            approved: releaseSelection.installedReleaseApproval.approved,
          },
          lastKnownGoodRelease: lastKnownGood.present
            ? {
                labelThai: 'Last Known Good Release (รุ่นเสถียรล่าสุดพร้อม Rollback)',
                snapshotName: lastKnownGood.snapshotName,
                snapshotDir: lastKnownGood.snapshotDir,
                releaseId: lastKnownGood.releaseId,
                version: lastKnownGood.version,
                commitSha: lastKnownGood.commitSha,
                commitShort: lastKnownGood.commitSha ? lastKnownGood.commitSha.slice(0, 8) : 'unknown',
                recordedAt: lastKnownGood.recordedAt,
                integrityVerified: lastKnownGood.integrityVerified,
                integrityError: lastKnownGood.integrityError,
              }
            : null,
        },
        availableSnapshots,
        lastKnownGood,
        workerHeartbeat,
        updateWorker: updateWorkerQueue,
        backupPolicy: {
          appOnly: true,
          backupBeforeGitPull: true,
          storedOutsideGitRepo: true,
          defaultBackupRoot: snapshotRoot,
          databaseTarget: cfg.samAttDb.database,
        },
        availableRelease: {
          version: githubCheck?.latestVersion || installedVersion,
          commitSha: resolvedTargetCommit,
          status:
            githubCheck && !githubCheck.githubReachable
              ? 'GITHUB_UNREACHABLE'
              : combinedPending.length > 0
                ? 'DB_SCHEMA_CHANGE_BLOCKED'
                : githubCheck?.status || (resolvedHasUpdates ? 'UPDATE_AVAILABLE' : 'UP_TO_DATE'),
          releaseNotes:
            githubCheck?.changelog?.noticeThai ||
            'ตรวจสอบข้อมูลจาก GitHub Repository โดยตรง',
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.all('/deployment/check-updates', (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    status: 'FAILED',
    error: 'METHOD_NOT_ALLOWED',
    allowedMethods: ['POST'],
    receivedMethod: req.method,
    message: `Endpoint /api/Sam_Att/deployment/check-updates รองรับเฉพาะคำสั่ง POST เท่านั้น (ได้รับ ${req.method}) — หากเกิดจาก Reverse Proxy/IIS Redirect 301/302 ให้ตรวจสอบให้ส่งตรงผ่าน HTTPS POST หรือใช้ 307/308`,
    requestId: req.requestId,
  });
});

settingsRouter.get(
  '/deployment/policy',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const policyStatus = loadApprovedReleasePolicy();
      res.json({
        policyPresent: policyStatus.policyPresent,
        policyPath: policyStatus.policyPath,
        policyValid: policyStatus.policyValid,
        policyError: policyStatus.policyError,
        readOnlyForWebApp: true,
        webUpdateEnabled: isWebUpdateEnabled(),
        manualUpdateCommand: '.\\Update.ps1',
        manualRollbackCommand: '.\\Update.ps1 -Rollback',
        policy: policyStatus.policy,
        installedRelease: getInstalledReleaseMetadata(),
        installationIdentity: inspectInstalledReleaseIdentity(),
        workerHeartbeat: getUpdateWorkerHeartbeatStatus(),
        updateWorker: getDeployQueueSummary(),
      });
    } catch (err) {
      next(err);
    }
  }
);

// HF23-08: Approved Release Policy is strictly read-only to Web Application
settingsRouter.all('/deployment/policy', requireAuth, requireRoles('ADMIN'), (req, res) => {
  try {
    assertApprovedReleasePolicyReadOnlyForWeb();
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || 'POLICY_MUTATION_FORBIDDEN';
    const statusCode = (err as { statusCode?: number })?.statusCode || 403;
    res.status(statusCode).json({
      status: 'FAILED',
      error: code,
      message: err instanceof Error ? err.message : String(err),
      requestId: req.requestId,
    });
  }
});

settingsRouter.post(
  '/deployment/github-token',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const isClear = req.body?.clear === true;
      const rawToken = typeof req.body?.token === 'string' ? req.body.token : '';

      if (!isClear && !rawToken.trim()) {
        res.status(400).json({
          error: 'INVALID_GITHUB_TOKEN_FORMAT',
          message: 'กรุณากรอก GITHUB_TOKEN ก่อนบันทึก',
        });
        return;
      }

      let persisted: {
        envFilePath: string;
        tokenConfigured: boolean;
        tokenMaskedHint: string | null;
      };
      try {
        persisted = persistGitHubTokenToEnvFile(isClear ? null : rawToken);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'INVALID_GITHUB_TOKEN_FORMAT';
        res.status(400).json({
          error: 'INVALID_GITHUB_TOKEN_FORMAT',
          message: sanitizeDeploymentLog(msg.replace(/^INVALID_GITHUB_TOKEN_FORMAT:\s*/i, ''), [rawToken]),
        });
        return;
      }

      // ล้าง In-memory Cache & ETag Cache ทันทีเพื่อให้ตรวจสอบใหม่ด้วย Token ล่าสุด
      clearGitHubUpdateCache();

      const [dbInspection, gitState] = await Promise.all([
        inspectMigrationsDetailedReadOnly(),
        inspectGitDeploymentState(true),
      ]);

      const skipExternalGithubInLegacyMockTest =
        process.env.NODE_ENV === 'test' && Boolean(customGitInspector) && !hasCustomGitHubFetcherForTests();

      let githubCheck: GitHubVersionCheckResult | null = null;
      if (!skipExternalGithubInLegacyMockTest) {
        githubCheck = await checkGitHubUpdates({
          forceRefresh: true,
          overrideGit: customGitInspector
            ? {
                available: gitState.available,
                branch: gitState.branch,
                currentCommit: gitState.currentCommit,
                warning: gitState.warning,
              }
            : undefined,
        });
      }

      const combinedPending = Array.from(
        new Set([
          ...mergePendingMigrations(dbInspection, gitState),
          ...(githubCheck?.compareMigrationFiles || []),
        ])
      ).sort();

      const readiness = evaluateDeploymentReadiness({
        actorRole: req.user!.role,
        githubCheck,
        dbInspection,
        combinedPendingMigrations: combinedPending,
        hasCustomDeployRunner: Boolean(customDeployBatRunner),
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: isClear ? 'GITHUB_TOKEN_CLEARED' : 'GITHUB_TOKEN_UPDATED',
        targetType: 'DEPLOYMENT',
        targetId: persisted.tokenMaskedHint || 'NONE',
        result: githubCheck && !githubCheck.githubReachable ? 'FAILURE' : 'SUCCESS',
        errorCode: githubCheck?.githubErrorCode || null,
        detail: {
          tokenConfigured: persisted.tokenConfigured,
          tokenMaskedHint: persisted.tokenMaskedHint,
          githubReachable: githubCheck ? githubCheck.githubReachable : null,
          githubErrorCode: githubCheck?.githubErrorCode || null,
        },
      });

      const cfg = loadConfig();
      res.json({
        success: true,
        cleared: isClear,
        tokenConfigured: persisted.tokenConfigured,
        tokenMaskedHint: persisted.tokenMaskedHint,
        message: isClear
          ? 'ล้างค่า GITHUB_TOKEN ในไฟล์ .env และรีโหลดค่าฝั่ง Server เรียบร้อยแล้ว'
          : githubCheck?.githubReachable
            ? 'บันทึก GITHUB_TOKEN ลงไฟล์ .env รีโหลดค่า และเชื่อมต่อ GitHub API สำเร็จแล้ว'
            : 'บันทึก GITHUB_TOKEN ลงไฟล์ .env และรีโหลดค่าแล้ว แต่การเชื่อมต่อ GitHub API ยังพบข้อผิดพลาด',
        checkResult: githubCheck
          ? {
              repository: cfg.github.repo,
              repositoryUrl: `https://github.com/${cfg.github.repo}`,
              checkedAt: githubCheck.checkedAt,
              currentVersion: githubCheck.installedVersion,
              installedVersion: githubCheck.installedVersion,
              installedReleaseTag: githubCheck.installedReleaseTag,
              latestVersion: githubCheck.latestVersion,
              latestRelease: githubCheck.latestRelease,
              currentCommit: githubCheck.currentCommit,
              currentCommitShort: githubCheck.currentCommitShort,
              targetCommit: githubCheck.targetCommit,
              targetCommitShort: githubCheck.targetCommitShort,
              branch: githubCheck.branch,
              status: githubCheck.status,
              statusLabelThai: githubCheck.statusLabelThai,
              hasUpdates: githubCheck.hasUpdates || combinedPending.length > 0,
              githubReachable: githubCheck.githubReachable,
              githubError: githubCheck.githubError,
              githubErrorCode: githubCheck.githubErrorCode,
              remediationThai: githubCheck.remediationThai,
              tokenConfigured: persisted.tokenConfigured,
              tokenMaskedHint: persisted.tokenMaskedHint,
              fromCache: githubCheck.fromCache,
              cacheExpiresAt: githubCheck.cacheExpiresAt,
              cacheTtlMinutes: githubCheck.cacheTtlMinutes,
              isStale: Boolean(githubCheck.isStale),
              staleWarningThai: githubCheck.staleWarningThai ?? null,
              lastSuccessfulCheckedAt: githubCheck.lastSuccessfulCheckedAt ?? null,
              cooldownActive: Boolean(githubCheck.cooldownActive),
              cooldownUntil: githubCheck.cooldownUntil ?? null,
              cooldownUntilThai: githubCheck.cooldownUntilThai ?? null,
              rateLimit: githubCheck.rateLimit,
              commitsBehind: githubCheck.commitsBehind,
              commitsAhead: githubCheck.commitsAhead,
              latestCommitDate: githubCheck.latestCommitDate,
              latestCommitMessage: githubCheck.latestCommitMessage,
              latestCommitAuthor: githubCheck.latestCommitAuthor,
              localGitAvailable: githubCheck.localGitAvailable,
              workingTreeClean: githubCheck.workingTreeClean,
              dirtyFiles: githubCheck.dirtyFiles,
              changelog: githubCheck.changelog,
              readiness,
              appliedMigrations: dbInspection.appliedMigrations,
              pendingMigrations: combinedPending,
              pendingMigrationDetails: dbInspection.pendingDetails,
              checksumMismatches: dbInspection.checksumMismatches,
              schemaVerification: dbInspection.schemaVerification,
              migrationApprovalRequired: combinedPending.length > 0,
              backupPolicy: {
                backupBeforeGitPull: true,
                storedOutsideGitRepo: true,
                defaultBackupRoot: cfg.paths.backupDir,
                databaseTarget: cfg.samAttDb.database,
              },
            }
          : null,
        readiness,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.post(
  '/deployment/preflight',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const certExists = fs.existsSync(cfg.tlsCertPath) && fs.existsSync(cfg.tlsKeyPath);
      const migrations = await dbQuery<{ version: string }>('SELECT version FROM schema_migrations');
      const scriptBaseRoot = fs.existsSync(path.resolve(cfg.paths.appDir, 'scripts', 'Install.ps1'))
        ? cfg.paths.appDir
        : process.cwd();
      const hasWinswTemplate =
        fs.existsSync(path.resolve(scriptBaseRoot, 'Config', 'winsw-sam-att.template.xml')) ||
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'winsw-sam-att.xml'));
      const scriptsReady =
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'Install.ps1')) &&
        hasWinswTemplate &&
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'Backup.ps1')) &&
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'Restore.ps1')) &&
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'Update.ps1')) &&
        fs.existsSync(path.resolve(scriptBaseRoot, 'scripts', 'HealthCheck.ps1'));

      const configValidation = validateProductionConfig(cfg);

      const checks = [
        {
          id: 'ISOLATION_POLICY',
          label: 'แยกอิสระจาก Procurement / Central API Gateway / FILESERVER',
          passed: true,
          detail: 'ไม่มีการอ้างอิงพอร์ตหรือเซอร์วิสของระบบอื่น',
        },
        {
          id: 'HTTPS_TLS_CERT',
          label: 'ใบรับรอง TLS สำหรับ HTTPS Port 4101',
          passed: certExists,
          detail: certExists ? `พบใบรับรองที่ ${cfg.tlsCertPath}` : 'ไม่พบไฟล์ใบรับรอง TLS',
        },
        {
          id: 'DB_MIGRATION_STATE',
          label: 'สถานะ Schema Migration (รวมตาราง raw_scan_mappings แบบ Immutable)',
          passed: migrations.length > 0,
          detail: `ใช้ Migration เวอร์ชัน ${migrations.map((m) => m.version).join(', ')}`,
        },
        {
          id: 'WINSW_AND_POWERSHELL_RUNBOOK',
          label: 'ไฟล์ WinSW Service Wrapper (winsw-sam-att.xml) และสคริปต์ PowerShell',
          passed: scriptsReady,
          detail: scriptsReady ? 'พบไฟล์ WinSW XML และสคริปต์ครบถ้วนในโฟลเดอร์ scripts/' : 'สคริปต์ไม่ครบ',
        },
        {
          id: 'CONFIG_SECURITY_VALIDATION',
          label: 'การตรวจสอบความปลอดภัยของค่าตั้งค่า (Port & Secrets)',
          passed: configValidation.valid,
          detail: configValidation.valid
            ? 'ค่าตั้งค่าผ่านเกณฑ์ความปลอดภัย'
            : configValidation.violations.join('; '),
        },
        (() => {
          const autoState = inspectAutomationStateCompatibilityReadOnly();
          const prodInsideApp = cfg.nodeEnv === 'production' && autoState.insideAppDirectory;
          const passed = autoState.healthy && !prodInsideApp;
          return {
            id: 'AUTOMATION_EXTERNAL_STATE',
            label: 'สถานะจัดเก็บ Automation State นอกโฟลเดอร์ App (SAM-DEV V1.4)',
            passed,
            detail: !autoState.healthy
              ? `สถานะ Automation State ไม่พร้อมใช้งาน (${autoState.lastLoadStatus}: ${autoState.lastPersistError || 'unconfirmed lock'})`
              : prodInsideApp
                ? `Automation State อยู่ในโฟลเดอร์ App (${autoState.stateFilePath}) — ต้องย้ายออกนอก App เพื่อคงอยู่ระหว่าง Update/Rollback`
                : `พร้อมใช้งาน (${autoState.storageMode}: ${autoState.stateFilePath})`,
          };
        })(),
      ];

      const allPassed = checks.every((c) => c.passed);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPLOYMENT_PREFLIGHT_CHECK',
        targetType: 'DEPLOYMENT',
        targetId: getInstalledReleaseMetadata().version,
        result: allPassed ? 'SUCCESS' : 'FAILURE',
        detail: { allPassed, checks },
      });

      res.json({
        preflightPassed: allPassed,
        checks,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/history',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const items = await dbQuery('SELECT * FROM deployment_history ORDER BY id DESC LIMIT 30');
      res.json({ items });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/backups',
  requireAuth,
  requireRoles('ADMIN'),
  async (_req, res, next) => {
    try {
      const items = await dbQuery(
        'SELECT id, release_version, commit_sha, artifact_sha256, status, backup_archive_path, executed_by, executed_at FROM deployment_history WHERE backup_archive_path IS NOT NULL ORDER BY id DESC'
      );
      res.json({ items });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/deployment/progress',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const requestedJobId = typeof req.query.jobId === 'string' ? req.query.jobId.trim() : '';
      const syncedLatest = await syncFinishedDiskJobToHistory(req.user?.username || 'admin');
      const diskJob = requestedJobId ? readPersistentDeployJob(requestedJobId) || syncedLatest : syncedLatest;
      const lockInfo = getDeployLockStatus();
      const latest = await dbQuery('SELECT * FROM deployment_history ORDER BY id DESC LIMIT 1');
      const diskActive =
        diskJob && (diskJob.status === 'PENDING' || diskJob.status === 'RUNNING') ? diskJob : null;

      const diskDiagnostic =
        diskJob && (diskJob.status === 'FAILED' || diskJob.status === 'ROLLED_BACK')
          ? diagnoseDeploymentFailure(
              1,
              Array.isArray(diskJob.logTail) ? diskJob.logTail.join('\n') : '',
              [diskJob.errorCode, diskJob.errorMessage].filter(Boolean).join(': ')
            )
          : null;

      res.json({
        inProgress:
          isDeploymentInProgress() ||
          batDeploymentRunning ||
          lockInfo.locked ||
          Boolean(diskActive),
        lock: lockInfo,
        job: diskJob,
        diagnostic: diskDiagnostic,
        canonical9Stages: mapJobToCanonical9Stages(diskJob),
        canonical9StageDefinitions: CANONICAL_9_STAGES_THAI,
        workerHeartbeat: getUpdateWorkerHeartbeatStatus(),
        activeJob: diskActive || getActiveJobByType('DEPLOYMENT_RUN'),
        latestJob: diskJob || getLatestJobByType('DEPLOYMENT_RUN'),
        latestOperation: latest[0] || null,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.post(
  '/deployment/approve',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const password = String(req.body?.adminPassword || '');
      const releaseVersion = String(req.body?.releaseVersion || getInstalledReleaseMetadata().version).trim();
      const commitSha = String(req.body?.commitSha || '').trim();
      const artifactSha256 = String(req.body?.artifactSha256 || '').trim();
      const artifactFilePath = String(req.body?.artifactFilePath || '').trim();

      if (!password || !commitSha || !artifactFilePath || !/^[a-f0-9]{64}$/i.test(artifactSha256)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message:
            'ต้องระบุรหัสผ่าน ADMIN, รหัส Commit SHA, พาธไฟล์ Artifact จริง (artifactFilePath) และค่า SHA-256 (64 hex chars)',
          requestId: req.requestId,
        });
        return;
      }

      const dbUsers = await dbQuery<{ password_hash: string }>(
        'SELECT password_hash FROM users WHERE id = ? LIMIT 1',
        [req.user!.id]
      );
      if (dbUsers.length === 0 || !verifyPassword(password, dbUsers[0].password_hash)) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_APPROVE_REAUTH_FAILED',
          targetType: 'DEPLOYMENT',
          targetId: releaseVersion,
          result: 'DENIED',
          errorCode: 'INVALID_ADMIN_PASSWORD',
        });
        res.status(401).json({
          error: 'INVALID_ADMIN_PASSWORD',
          message: 'รหัสผ่านยืนยันตัวตนของ ADMIN ไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }

      try {
        const outcome = await executeStandaloneDeployment({
          releaseVersion,
          commitSha,
          expectedArtifactSha256: artifactSha256,
          artifactFilePath,
          actorUsername: req.user!.username,
        });

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_EXECUTED_SUCCESS',
          targetType: 'DEPLOYMENT',
          targetId: String(outcome.deploymentId),
          result: 'SUCCESS',
          detail: outcome,
        });

        res.json({
          status: outcome.status,
          deploymentStatus: outcome.status,
          deploymentId: outcome.deploymentId,
          releaseVersion: outcome.releaseVersion,
          commitSha: outcome.commitSha,
          artifactSha256: outcome.artifactSha256,
          backupArchivePath: outcome.backupArchivePath,
          backupSha256: outcome.backupSha256,
          stagedFileCount: outcome.stagedFileCount,
          healthCheck: outcome.healthCheck,
        });
      } catch (deployErr: unknown) {
        const code = (deployErr as { code?: string })?.code || 'DEPLOYMENT_EXECUTION_FAILED';
        const statusCode = (deployErr as { statusCode?: number })?.statusCode || 422;
        const message = deployErr instanceof Error ? deployErr.message : String(deployErr);

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_EXECUTED_FAILED',
          targetType: 'DEPLOYMENT',
          targetId: releaseVersion,
          result: 'FAILURE',
          errorCode: code,
          detail: { message },
        });

        res.status(statusCode).json({
          status: 'FAILED',
          error: code,
          message,
          requestId: req.requestId,
        });
      }
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.post(
  '/deployment/rollback',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const targetBackupId = Number(req.body?.targetBackupId || 1);
      const reason = String(req.body?.reason || 'Rollback ไปยังเวอร์ชันเสถียรตามแผนฉุกเฉิน').trim();

      try {
        const outcome = await executeStandaloneRollback({
          targetBackupId,
          reason,
          actorUsername: req.user!.username,
        });

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_ROLLBACK_EXECUTED',
          targetType: 'DEPLOYMENT',
          targetId: String(outcome.rollbackEntryId),
          result: 'SUCCESS',
          detail: outcome,
        });

        res.json({
          status: outcome.status,
          rollbackEntryId: outcome.rollbackEntryId,
          targetVersion: outcome.targetVersion,
          backupArchivePath: outcome.restoredFromPath,
          restoredTablesCount: outcome.restoredTablesCount,
          healthCheck: outcome.healthCheck,
          healthCheckPassed: outcome.healthCheck.healthy,
        });
      } catch (rbErr: unknown) {
        const code = (rbErr as { code?: string })?.code || 'ROLLBACK_FAILED';
        const statusCode = (rbErr as { statusCode?: number })?.statusCode || 422;
        const message = rbErr instanceof Error ? rbErr.message : String(rbErr);

        res.status(statusCode).json({
          status: 'FAILED',
          error: code,
          message,
          requestId: req.requestId,
        });
      }
    } catch (err) {
      next(err);
    }
  }
);

// B14.5 SAM-DEV V1.2 Bounded Update / Rollback Request Queue Endpoints (ADMIN + Password Re-Auth + Release Allowlist)
settingsRouter.post(
  '/deployment/request-update',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      if (!enforceWebUpdateEnabledGate(req, res)) {
        return;
      }

      const originCheck = validateSameOriginForMutation(req);
      if (!originCheck.ok) {
        res.status(403).json({
          status: 'FAILED',
          error: originCheck.errorCode,
          message: originCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const forbiddenFreeformFields = ['repository', 'repoUrl', 'gitUrl', 'branch', 'args', 'cliArgs', 'scriptPath']
        .filter((k) => req.body && Object.prototype.hasOwnProperty.call(req.body, k) && req.body[k] !== undefined);
      if (forbiddenFreeformFields.length > 0) {
        res.status(400).json({
          status: 'FAILED',
          error: 'UNBOUNDED_DEPLOY_PARAMETERS_FORBIDDEN',
          forbiddenFields: forbiddenFreeformFields,
          message: 'ไม่อนุญาตให้ส่ง URL, Branch หรือพารามิเตอร์คำสั่งอิสระจากหน้าเว็บ — ระบบรองรับเฉพาะ approvedReleaseId ที่อนุมัติแล้วเท่านั้น',
          requestId: req.requestId,
        });
        return;
      }

      const approvedReleaseId = String(req.body?.approvedReleaseId || '').trim();
      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'DEPLOYMENT_REQUEST_UPDATE',
        targetType: 'DEPLOYMENT',
        targetId: approvedReleaseId || 'unknown',
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          status: 'FAILED',
          error: reauth.errorCode,
          message: reauth.message,
          lockedUntil: reauth.lockedUntil || null,
          requestId: req.requestId,
        });
        return;
      }

      const policyStatus = loadApprovedReleasePolicy();
      let approvedEntry: ApprovedReleaseEntry;
      try {
        approvedEntry = verifyApprovedReleaseForUpdate(policyStatus, approvedReleaseId);
      } catch (policyErr: unknown) {
        const errCode = (policyErr as { code?: string })?.code || 'RELEASE_NOT_APPROVED';
        const errStatus = (policyErr as { statusCode?: number })?.statusCode || 403;
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_UNAPPROVED_RELEASE_REJECTED',
          targetType: 'DEPLOYMENT',
          targetId: approvedReleaseId || 'missing',
          result: 'DENIED',
          errorCode: errCode,
        });
        res.status(errStatus).json({
          status: 'FAILED',
          error: errCode,
          message: policyErr instanceof Error ? policyErr.message : String(policyErr),
          requestId: req.requestId,
        });
        return;
      }

      const activeLock = getDeployLockStatus();
      const currentDiskJob = readLatestPersistentDeployJob();
      const diskRunning =
        currentDiskJob && (currentDiskJob.status === 'PENDING' || currentDiskJob.status === 'RUNNING');
      if (isDeploymentInProgress() || batDeploymentRunning || activeLock.locked || diskRunning) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DEPLOYMENT_ALREADY_IN_PROGRESS',
          message: 'กำลังมีการอัปเดตหรือคำขอคิวทำงานอยู่ กรุณารอให้เสร็จสิ้นก่อน',
          activeJob: currentDiskJob || getActiveJobByType('DEPLOYMENT_RUN'),
          requestId: req.requestId,
        });
        return;
      }

      const dbInspection = await inspectMigrationsDetailedReadOnly();
      if (dbInspection.checksumMismatches.length > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'MIGRATION_CHECKSUM_MISMATCH',
          checksumMismatches: dbInspection.checksumMismatches,
          message: 'ตรวจพบไฟล์ Migration ที่เคยรันแล้วถูกแก้ไขค่า Checksum ระบบระงับการอัปเดตทันที',
          requestId: req.requestId,
        });
        return;
      }
      if (dbInspection.pendingFiles.length > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DB_SCHEMA_CHANGE_BLOCKED',
          pendingMigrations: dbInspection.pendingFiles,
          message: 'ยังมี Database Migration ค้างอยู่ กรุณาให้ผู้ดูแลระบบดำเนินการฐานข้อมูลแยกต่างหากก่อนอัปเดต',
          requestId: req.requestId,
        });
        return;
      }
      const appliedVersions = dbInspection.appliedMigrations.map((m) => m.version);
      if (!compareSchemaVersions(appliedVersions, approvedEntry.minSchemaVersion)) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DB_SCHEMA_VERSION_TOO_LOW',
          requiredMinSchemaVersion: approvedEntry.minSchemaVersion,
          appliedVersions,
          message: `ฐานข้อมูลปัจจุบันยังไม่ถึง Schema ขั้นต่ำ (${approvedEntry.minSchemaVersion}) ที่รุ่น ${approvedEntry.version} ต้องการ`,
          requestId: req.requestId,
        });
        return;
      }

      const installationIdentity = inspectInstalledReleaseIdentity();
      if (!installationIdentity.identityValid) {
        res.status(409).json({
          status: 'FAILED',
          error: installationIdentity.errorCode || 'INVALID_INSTALLATION_IDENTITY',
          manifestStatus: installationIdentity.manifestStatus,
          message:
            installationIdentity.errorMessage ||
            'Invalid Installation Identity: ไฟล์ release-manifest.json เสียหายหรือสูญหาย ระบบระงับการอัปเดตผ่านหน้าเว็บ',
          requestId: req.requestId,
        });
        return;
      }

      try {
        assertNoInfiniteUpdateRollbackLoop(resolveSnapshotRootDir(), approvedEntry.commitSha);
      } catch (loopErr: unknown) {
        const loopCode = (loopErr as { code?: string })?.code || 'UPDATE_ROLLBACK_LOOP_BLOCKED';
        res.status(409).json({
          status: 'FAILED',
          error: loopCode,
          message: loopErr instanceof Error ? loopErr.message : String(loopErr),
          requestId: req.requestId,
        });
        return;
      }

      const installedIdentity = inspectInstalledReleaseIdentity();
      if (!installedIdentity.identityValid || !installedIdentity.commitSha) {
        res.status(409).json({
          status: 'FAILED',
          error: 'INVALID_INSTALLATION_IDENTITY',
          message:
            installedIdentity.errorMessage ||
            'ไม่สามารถยืนยันตัวตนรุ่นที่ติดตั้งปัจจุบันได้ (release-manifest.json ขาดหายหรือเสียหาย) — ระบบปฏิเสธการอัปเดตแบบ fail-closed',
          requestId: req.requestId,
        });
        return;
      }
      const installedMeta = getInstalledReleaseMetadata();
      if (installedIdentity.commitSha.toLowerCase() === approvedEntry.commitSha.toLowerCase()) {
        res.status(409).json({
          status: 'NO_CHANGES',
          error: 'NO_UPDATE_AVAILABLE',
          message: 'เครื่องเซิร์ฟเวอร์ทำงานบน Commit ของรุ่นที่เลือกอยู่แล้ว',
          currentCommit: installedIdentity.commitSha,
          requestId: req.requestId,
        });
        return;
      }

      if (approvedEntry.releaseCapability === 'LEGACY_PRE_SCANNER_TIME') {
        res.status(409).json({
          status: 'FAILED',
          error: 'DOWNGRADE_NOT_ALLOWED',
          message: `ไม่อนุญาตให้อัปเดตไปยังรุ่นเก่า (${approvedEntry.releaseTag}: LEGACY_PRE_SCANNER_TIME) ผ่านเส้นทาง Update กรุณาใช้ฟังก์ชัน Rollback แทน`,
          currentCommit: installedIdentity.commitSha,
          targetCommit: approvedEntry.commitSha,
          requestId: req.requestId,
        });
        return;
      }

      const orderingProof = await proveCommitAncestry({
        baseCommit: installedIdentity.commitSha,
        headCommit: approvedEntry.commitSha,
        allowGitHubCompare: true,
      });
      if (orderingProof.relation !== 'FORWARD_DESCENDANT') {
        const errCode =
          orderingProof.relation === 'ANCESTOR_OLDER'
            ? 'DOWNGRADE_NOT_ALLOWED'
            : orderingProof.relation === 'DIVERGED'
              ? 'HISTORY_DIVERGED'
              : orderingProof.reasonCode || 'ORDERING_UNPROVABLE';
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_NON_FORWARD_UPDATE_BLOCKED',
          targetType: 'DEPLOYMENT',
          targetId: approvedEntry.id,
          result: 'DENIED',
          errorCode: errCode,
          detail: {
            installedCommit: installedIdentity.commitSha,
            targetCommit: approvedEntry.commitSha,
            relation: orderingProof.relation,
            method: orderingProof.method,
          },
        });
        res.status(409).json({
          status: 'FAILED',
          error: errCode,
          orderingRelation: orderingProof.relation,
          orderingMethod: orderingProof.method,
          message:
            orderingProof.relation === 'ANCESTOR_OLDER'
              ? `ไม่อนุญาตให้ Downgrade ผ่านคำสั่ง Update: รุ่น '${approvedEntry.releaseTag}' เก่ากว่ารุ่นที่ติดตั้งปัจจุบัน (กรุณาใช้ฟังก์ชัน Rollback แทน)`
              : orderingProof.detailThai,
          currentCommit: installedIdentity.commitSha,
          targetCommit: approvedEntry.commitSha,
          requestId: req.requestId,
        });
        return;
      }

      let boundAncestryProof;
      if (orderingProof.method === 'GIT_MERGE_BASE' || orderingProof.method === 'GITHUB_COMPARE') {
        try {
          boundAncestryProof = createBoundForwardAncestryProof({
            repository: policyStatus.policy.allowedRepository,
            installedCommitSha: installedIdentity.commitSha,
            targetCommitSha: approvedEntry.commitSha,
            method: orderingProof.method,
          });
        } catch {
          // If secret cannot be resolved in an isolated unit test, worker will still re-verify ancestry directly.
          boundAncestryProof = undefined;
        }
      }

      const workerHb = getUpdateWorkerHeartbeatStatus();
      const requireOnlineWorker =
        process.platform === 'win32' ||
        loadConfig().nodeEnv === 'production' ||
        process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT === 'true' ||
        fs.existsSync(workerHb.heartbeatPath) ||
        workerHb.interruptedProcessingCount > 0;
      if (workerHb.interruptedProcessingCount > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'WORKER_INTERRUPTED_RECOVERY_REQUIRED',
          workerHeartbeat: workerHb,
          message: `ตรวจพบคำขอที่ถูกขัดจังหวะค้างอยู่ใน processing/ (${workerHb.interruptedProcessingCount} รายการ) กรุณาให้ Worker หรือผู้ดูแลระบบกู้คืนก่อน`,
          requestId: req.requestId,
        });
        return;
      }
      if (requireOnlineWorker && !workerHb.workerOnline) {
        res.status(409).json({
          status: 'FAILED',
          error: 'UPDATE_WORKER_OFFLINE',
          workerHeartbeat: workerHb,
          message: `Update Worker (SamAttUpdateWorker) ไม่พร้อมทำงาน (${workerHb.reasonCode}: ${workerHb.messageThai})`,
          requestId: req.requestId,
        });
        return;
      }

      const jobId = generateDeployJobId('worker_upd');
      const diskLogPath = path.join(getDeployJobsDir(), `${jobId}.log`);
      const enqueued = enqueueBoundedDeployRequest({
        requestId: typeof req.body?.queueRequestId === 'string' ? req.body.queueRequestId : undefined,
        nonce: typeof req.body?.nonce === 'string' ? req.body.nonce : undefined,
        jobId,
        operation: 'UPDATE',
        approvedRelease: approvedEntry,
        repository: policyStatus.policy.allowedRepository,
        branch: policyStatus.policy.allowedBranch,
        requestedBy: req.user!.username,
        ancestryProof: boundAncestryProof,
      });

      const initialJob = createWebSubmissionDeployJob({
        jobId,
        jobType: 'APP_UPDATE',
        actorUsername: req.user!.username,
        commitBefore: installedMeta.commitSha !== 'unknown' ? installedMeta.commitSha : null,
        targetCommit: approvedEntry.commitSha,
        logFilePath: diskLogPath,
      });

      const workerDispatch = triggerWindowsUpdateWorkerNonBlocking();

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPLOYMENT_BOUNDED_UPDATE_QUEUED',
        targetType: 'DEPLOYMENT',
        targetId: approvedEntry.id,
        result: 'SUCCESS',
        detail: {
          jobId,
          queueRequestId: enqueued.request.requestId,
          approvedReleaseId: approvedEntry.id,
          targetCommitSha: approvedEntry.commitSha,
          workerDispatch,
        },
      });

      res.status(202).json({
        status: 'PENDING',
        queued: true,
        detached: true,
        jobId,
        request: enqueued.request,
        job: initialJob,
        canonical9Stages: mapJobToCanonical9Stages(initialJob),
        workerDispatch,
        queue: getDeployQueueSummary(),
        message: `ส่งคำขออัปเดตไปยัง Update Worker (รุ่น ${approvedEntry.releaseTag}) เรียบร้อยแล้ว`,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const errStatusCode = (err as { statusCode?: number })?.statusCode;
      if (
        code === 'REPLAY_DETECTED' ||
        code === 'CORRUPT_REPLAY_LEDGER' ||
        code === 'INVALID_REQUEST_ID' ||
        code === 'INVALID_NONCE' ||
        code === 'PATH_TRAVERSAL_BLOCKED' ||
        code === 'SYMLINK_OR_JUNCTION_FORBIDDEN' ||
        code === 'QUEUE_FULL' ||
        code === 'REQUEST_PAYLOAD_TOO_LARGE' ||
        code === 'SHELL_INJECTION_REJECTED' ||
        code === 'REQUEST_EXPIRED' ||
        code === 'REQUEST_HASH_MISMATCH'
      ) {
        const status =
          errStatusCode ||
          (code === 'QUEUE_FULL'
            ? 429
            : code === 'REPLAY_DETECTED' || code === 'CORRUPT_REPLAY_LEDGER'
              ? 409
              : 400);
        res.status(status).json({
          status: 'FAILED',
          error: code,
          message: err instanceof Error ? err.message : String(err),
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.all('/deployment/request-update', (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    status: 'FAILED',
    error: 'METHOD_NOT_ALLOWED',
    allowedMethods: ['POST'],
    receivedMethod: req.method,
    message: `Endpoint /api/Sam_Att/deployment/request-update รองรับเฉพาะคำสั่ง POST เท่านั้น (ได้รับ ${req.method})`,
    requestId: req.requestId,
  });
});

settingsRouter.post(
  '/deployment/request-rollback',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      if (!enforceWebUpdateEnabledGate(req, res)) {
        return;
      }

      const originCheck = validateSameOriginForMutation(req);
      if (!originCheck.ok) {
        res.status(403).json({
          status: 'FAILED',
          error: originCheck.errorCode,
          message: originCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const requestedSnapshotDir = typeof req.body?.snapshotDir === 'string' ? req.body.snapshotDir.trim() : '';
      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'DEPLOYMENT_REQUEST_ROLLBACK',
        targetType: 'DEPLOYMENT',
        targetId: requestedSnapshotDir || 'latest-snapshot',
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          status: 'FAILED',
          error: reauth.errorCode,
          message: reauth.message,
          lockedUntil: reauth.lockedUntil || null,
          requestId: req.requestId,
        });
        return;
      }

      const installationIdentity = inspectInstalledReleaseIdentity();
      if (!installationIdentity.identityValid) {
        res.status(409).json({
          status: 'FAILED',
          error: installationIdentity.errorCode || 'INVALID_INSTALLATION_IDENTITY',
          manifestStatus: installationIdentity.manifestStatus,
          message:
            installationIdentity.errorMessage ||
            'Invalid Installation Identity: ไฟล์ release-manifest.json เสียหายหรือสูญหาย ระบบระงับการย้อนกลับผ่านหน้าเว็บ',
          requestId: req.requestId,
        });
        return;
      }

      const activeLock = getDeployLockStatus();
      const currentDiskJob = readLatestPersistentDeployJob();
      const diskRunning =
        currentDiskJob && (currentDiskJob.status === 'PENDING' || currentDiskJob.status === 'RUNNING');
      if (isDeploymentInProgress() || batDeploymentRunning || activeLock.locked || diskRunning) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DEPLOYMENT_ALREADY_IN_PROGRESS',
          message: 'กำลังมีการอัปเดตหรือย้อนกลับระบบทำงานอยู่ กรุณารอให้เสร็จสิ้นก่อน',
          requestId: req.requestId,
        });
        return;
      }

      const dbInspection = await inspectMigrationsDetailedReadOnly();
      const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
      const policyStatus = loadApprovedReleasePolicy();
      const snapshots = listAvailableAppSnapshots(resolveSnapshotRootDir(), {
        policyStatus,
        appliedSchemaVersions,
      });
      let chosenSnapshot = snapshots[0] || null;
      if (requestedSnapshotDir) {
        const resolvedReq = path.resolve(requestedSnapshotDir);
        const matched = snapshots.find((s) => path.resolve(s.snapshotDir) === resolvedReq);
        if (!matched) {
          res.status(400).json({
            status: 'FAILED',
            error: 'INVALID_SNAPSHOT_DIR',
            message: 'โฟลเดอร์ Snapshot ที่เลือกไม่อยู่ในรายการที่ตรวจสอบได้',
            requestId: req.requestId,
          });
          return;
        }
        chosenSnapshot = matched;
      }
      if (!chosenSnapshot) {
        res.status(404).json({
          status: 'FAILED',
          error: 'ROLLBACK_SNAPSHOT_NOT_FOUND',
          message: 'ไม่พบ Application Snapshot สำหรับย้อนกลับ',
          requestId: req.requestId,
        });
        return;
      }

      const requestedReleaseId =
        typeof req.body?.approvedReleaseId === 'string' ? req.body.approvedReleaseId.trim() : null;
      let approvedRelease: ApprovedReleaseEntry;
      try {
        const verifiedRb = verifyRollbackCandidateAgainstPolicy({
          policyStatus,
          snapshotDir: chosenSnapshot.snapshotDir,
          requestedReleaseId,
          appliedSchemaVersions,
        });
        approvedRelease = verifiedRb.approvedRelease;
      } catch (rbPolicyErr: unknown) {
        const errCode = (rbPolicyErr as { code?: string })?.code || 'ROLLBACK_NOT_APPROVED';
        const errStatus = (rbPolicyErr as { statusCode?: number })?.statusCode || 403;
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_UNAPPROVED_ROLLBACK_REJECTED',
          targetType: 'DEPLOYMENT',
          targetId: chosenSnapshot.snapshotName,
          result: 'DENIED',
          errorCode: errCode,
        });
        res.status(errStatus).json({
          status: 'FAILED',
          error: errCode,
          message: rbPolicyErr instanceof Error ? rbPolicyErr.message : String(rbPolicyErr),
          requestId: req.requestId,
        });
        return;
      }

      const workerHb = getUpdateWorkerHeartbeatStatus();
      const requireOnlineWorker =
        process.platform === 'win32' ||
        loadConfig().nodeEnv === 'production' ||
        process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT === 'true' ||
        fs.existsSync(workerHb.heartbeatPath) ||
        workerHb.interruptedProcessingCount > 0;
      if (workerHb.interruptedProcessingCount > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'WORKER_INTERRUPTED_RECOVERY_REQUIRED',
          workerHeartbeat: workerHb,
          message: `ตรวจพบคำขอที่ถูกขัดจังหวะค้างอยู่ใน processing/ (${workerHb.interruptedProcessingCount} รายการ) กรุณาให้ Worker หรือผู้ดูแลระบบกู้คืนก่อน`,
          requestId: req.requestId,
        });
        return;
      }
      if (requireOnlineWorker && !workerHb.workerOnline) {
        res.status(409).json({
          status: 'FAILED',
          error: 'UPDATE_WORKER_OFFLINE',
          workerHeartbeat: workerHb,
          message: `Update Worker (SamAttUpdateWorker) ไม่พร้อมทำงาน (${workerHb.reasonCode}: ${workerHb.messageThai})`,
          requestId: req.requestId,
        });
        return;
      }

      const installedMeta = getInstalledReleaseMetadata();
      const jobId = generateDeployJobId('worker_rb');
      const diskLogPath = path.join(getDeployJobsDir(), `${jobId}.log`);
      const enqueued = enqueueBoundedDeployRequest({
        requestId: typeof req.body?.queueRequestId === 'string' ? req.body.queueRequestId : undefined,
        nonce: typeof req.body?.nonce === 'string' ? req.body.nonce : undefined,
        jobId,
        operation: 'ROLLBACK',
        approvedRelease,
        repository: policyStatus.policy.allowedRepository,
        branch: policyStatus.policy.allowedBranch,
        snapshotDir: chosenSnapshot.snapshotDir,
        requestedBy: req.user!.username,
      });

      const initialJob = createWebSubmissionDeployJob({
        jobId,
        jobType: 'APP_ROLLBACK',
        actorUsername: req.user!.username,
        commitBefore: installedMeta.commitSha !== 'unknown' ? installedMeta.commitSha : null,
        targetCommit: chosenSnapshot.commitBefore || null,
        logFilePath: diskLogPath,
      });
      const updatedWebJob = { ...initialJob, rollbackSnapshotDir: chosenSnapshot.snapshotDir };

      const workerDispatch = triggerWindowsUpdateWorkerNonBlocking();

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'DEPLOYMENT_BOUNDED_ROLLBACK_QUEUED',
        targetType: 'DEPLOYMENT',
        targetId: chosenSnapshot.snapshotName,
        result: 'SUCCESS',
        detail: {
          jobId,
          queueRequestId: enqueued.request.requestId,
          approvedReleaseId: approvedRelease.id,
          snapshotDir: chosenSnapshot.snapshotDir,
          workerDispatch,
        },
      });

      res.status(202).json({
        status: 'PENDING',
        queued: true,
        detached: true,
        jobId,
        request: enqueued.request,
        job: updatedWebJob,
        canonical9Stages: mapJobToCanonical9Stages(updatedWebJob),
        workerDispatch,
        queue: getDeployQueueSummary(),
        message: 'ส่งคำขอย้อนกลับ Application ไปยัง Update Worker เรียบร้อยแล้ว (ไม่แตะต้องฐานข้อมูล)',
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const errStatusCode = (err as { statusCode?: number })?.statusCode;
      if (
        code === 'REPLAY_DETECTED' ||
        code === 'CORRUPT_REPLAY_LEDGER' ||
        code === 'INVALID_REQUEST_ID' ||
        code === 'INVALID_NONCE' ||
        code === 'PATH_TRAVERSAL_BLOCKED' ||
        code === 'SYMLINK_OR_JUNCTION_FORBIDDEN' ||
        code === 'QUEUE_FULL' ||
        code === 'REQUEST_PAYLOAD_TOO_LARGE' ||
        code === 'SHELL_INJECTION_REJECTED' ||
        code === 'REQUEST_EXPIRED' ||
        code === 'REQUEST_HASH_MISMATCH'
      ) {
        const status =
          errStatusCode ||
          (code === 'QUEUE_FULL'
            ? 429
            : code === 'REPLAY_DETECTED' || code === 'CORRUPT_REPLAY_LEDGER'
              ? 409
              : 400);
        res.status(status).json({
          status: 'FAILED',
          error: code,
          message: err instanceof Error ? err.message : String(err),
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.all('/deployment/request-rollback', (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    status: 'FAILED',
    error: 'METHOD_NOT_ALLOWED',
    allowedMethods: ['POST'],
    receivedMethod: req.method,
    message: `Endpoint /api/Sam_Att/deployment/request-rollback รองรับเฉพาะคำสั่ง POST เท่านั้น (ได้รับ ${req.method})`,
    requestId: req.requestId,
  });
});

// B15. Application-Only One-Button Deployment (8 Steps, Detached Survival & No DB Management — ADMIN Only)
settingsRouter.post(
  '/deployment/run-bat',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      if (!enforceWebUpdateEnabledGate(req, res)) {
        return;
      }
      const originCheck = validateSameOriginForMutation(req);
      if (!originCheck.ok) {
        res.status(403).json({
          status: 'FAILED',
          error: originCheck.errorCode,
          message: originCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      if (req.body?.confirmRun !== true) {
        res.status(400).json({
          status: 'FAILED',
          error: 'CONFIRMATION_REQUIRED',
          message: 'กรุณายืนยันการอัปเดตระบบก่อนดำเนินการ (confirmRun: true)',
          requestId: req.requestId,
        });
        return;
      }

      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'DEPLOYMENT_RUN_BAT',
        targetType: 'DEPLOYMENT',
        targetId: String(req.body?.approvedReleaseId || 'deploy-run-bat'),
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged === false ? false : true,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          status: 'FAILED',
          error: reauth.errorCode,
          message: reauth.message,
          lockedUntil: reauth.lockedUntil || null,
          requestId: req.requestId,
        });
        return;
      }

      const policyStatus = loadApprovedReleasePolicy();
      if (!policyStatus.policyValid) {
        res.status(409).json({
          status: 'FAILED',
          error: 'POLICY_INVALID',
          message: policyStatus.policyError || 'ไฟล์นโยบาย approved-releases.json ไม่ถูกต้อง',
          requestId: req.requestId,
        });
        return;
      }
      const requestedApprovedReleaseId =
        typeof req.body?.approvedReleaseId === 'string' ? req.body.approvedReleaseId.trim() : '';
      if (requestedApprovedReleaseId) {
        let matchedApproved: ApprovedReleaseEntry;
        try {
          matchedApproved = verifyApprovedReleaseForUpdate(policyStatus, requestedApprovedReleaseId);
        } catch (policyErr: unknown) {
          const errCode = (policyErr as { code?: string })?.code || 'RELEASE_NOT_APPROVED';
          const errStatus = (policyErr as { statusCode?: number })?.statusCode || 403;
          res.status(errStatus).json({
            status: 'FAILED',
            error: errCode,
            message: policyErr instanceof Error ? policyErr.message : String(policyErr),
            requestId: req.requestId,
          });
          return;
        }
        const installedIdentity = inspectInstalledReleaseIdentity();
        if (!installedIdentity.identityValid || !installedIdentity.commitSha) {
          res.status(409).json({
            status: 'FAILED',
            error: 'INVALID_INSTALLATION_IDENTITY',
            message:
              installedIdentity.errorMessage ||
              'ไม่สามารถยืนยันตัวตนรุ่นที่ติดตั้งปัจจุบันได้ (release-manifest.json ขาดหายหรือเสียหาย)',
            requestId: req.requestId,
          });
          return;
        }
        if (installedIdentity.commitSha.toLowerCase() === matchedApproved.commitSha.toLowerCase()) {
          res.status(409).json({
            status: 'NO_CHANGES',
            error: 'NO_UPDATE_AVAILABLE',
            message: 'เครื่องเซิร์ฟเวอร์ทำงานบน Commit ของรุ่นที่เลือกอยู่แล้ว',
            requestId: req.requestId,
          });
          return;
        }
        if (matchedApproved.releaseCapability === 'LEGACY_PRE_SCANNER_TIME') {
          res.status(409).json({
            status: 'FAILED',
            error: 'DOWNGRADE_NOT_ALLOWED',
            message: `ไม่อนุญาตให้อัปเดตไปยังรุ่นเก่า (${matchedApproved.releaseTag}: LEGACY_PRE_SCANNER_TIME) ผ่านเส้นทาง Update กรุณาใช้ฟังก์ชัน Rollback แทน`,
            requestId: req.requestId,
          });
          return;
        }
        const orderingProof = await proveCommitAncestry({
          baseCommit: installedIdentity.commitSha,
          headCommit: matchedApproved.commitSha,
          allowGitHubCompare: true,
        });
        if (orderingProof.relation !== 'FORWARD_DESCENDANT') {
          res.status(409).json({
            status: 'FAILED',
            error:
              orderingProof.relation === 'ANCESTOR_OLDER'
                ? 'DOWNGRADE_NOT_ALLOWED'
                : orderingProof.relation === 'DIVERGED'
                  ? 'HISTORY_DIVERGED'
                  : orderingProof.reasonCode || 'ORDERING_UNPROVABLE',
            message: orderingProof.detailThai,
            requestId: req.requestId,
          });
          return;
        }
      }

      const activeLock = getDeployLockStatus();
      const currentDiskJob = readLatestPersistentDeployJob();
      const diskRunning =
        currentDiskJob && (currentDiskJob.status === 'PENDING' || currentDiskJob.status === 'RUNNING');

      if (isDeploymentInProgress() || batDeploymentRunning || activeLock.locked || diskRunning) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DEPLOYMENT_ALREADY_IN_PROGRESS',
          message: 'กำลังมีการอัปเดตระบบทำงานอยู่ กรุณารอให้เสร็จสิ้นก่อนสั่งอัปเดตซ้ำ',
          activeJob: currentDiskJob || getActiveJobByType('DEPLOYMENT_RUN'),
          lock: activeLock,
          requestId: req.requestId,
        });
        return;
      }

      // 1. ตรวจสอบ Migration ที่ค้างอยู่และสถานะ Git (ป้องกันการอัปเดตซ้ำและป้องกัน DB Schema Change)
      const [dbInspection, gitState] = await Promise.all([
        inspectMigrationsDetailedReadOnly(),
        inspectGitDeploymentState(true),
      ]);

      if (dbInspection.checksumMismatches.length > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'MIGRATION_CHECKSUM_MISMATCH',
          checksumMismatches: dbInspection.checksumMismatches,
          message:
            'ตรวจพบไฟล์ Migration ที่เคยรันไปแล้วถูกแก้ไขค่า Checksum ระบบระงับการอัปเดตเพื่อความปลอดภัย กรุณาติดต่อผู้ดูแลระบบ/DBA ก่อนดำเนินการ',
          requestId: req.requestId,
        });
        return;
      }

      const combinedPending = mergePendingMigrations(dbInspection, gitState);
      const expectedTargetCommit = gitState.targetCommit || gitState.currentCommit;

      // 2. Database Non-Interference Block: ห้ามอัปเดตผ่านหน้าเว็บเมื่อมี Database Migration ค้างหรือเปลี่ยนแปลง (แม้ส่ง approveMigrations มา)
      if (combinedPending.length > 0) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_BLOCKED_DB_SCHEMA_CHANGE',
          targetType: 'DEPLOYMENT',
          targetId: expectedTargetCommit,
          result: 'BLOCKED',
          errorCode: 'DB_SCHEMA_CHANGE_BLOCKED',
          detail: {
            targetCommit: expectedTargetCommit,
            currentCommit: gitState.currentCommit,
            pendingMigrations: combinedPending,
          },
        });

        res.status(409).json({
          status: 'FAILED',
          error: 'DB_SCHEMA_CHANGE_BLOCKED',
          message: 'เวอร์ชันนี้ต้องมีการปรับปรุงโครงสร้างฐานข้อมูล กรุณาติดต่อผู้ดูแลระบบก่อนอัปเดต',
          targetCommit: expectedTargetCommit,
          currentCommit: gitState.currentCommit,
          pendingMigrations: combinedPending,
          requestId: req.requestId,
        });
        return;
      }

      // 3. No-Update Protection: ห้ามอัปเดตซ้ำเมื่อ Installed Commit == Target Commit
      const isSameCommitUpToDate =
        gitState.available &&
        gitState.currentCommit &&
        expectedTargetCommit &&
        gitState.currentCommit !== 'unknown' &&
        expectedTargetCommit !== 'unknown' &&
        gitState.currentCommit === expectedTargetCommit &&
        !gitState.hasUpdates;

      if (isSameCommitUpToDate) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_BLOCKED_NO_UPDATE_AVAILABLE',
          targetType: 'DEPLOYMENT',
          targetId: expectedTargetCommit,
          result: 'BLOCKED',
          errorCode: 'NO_UPDATE_AVAILABLE',
          detail: {
            currentCommit: gitState.currentCommit,
            targetCommit: expectedTargetCommit,
          },
        });

        res.status(409).json({
          status: 'NO_CHANGES',
          error: 'NO_UPDATE_AVAILABLE',
          message: 'เป็นเวอร์ชันล่าสุดแล้ว (Commit บนเครื่องตรงกับ GitHub) จึงไม่ต้องดำเนินการอัปเดตซ้ำ',
          currentCommit: gitState.currentCommit,
          targetCommit: expectedTargetCommit,
          requestId: req.requestId,
        });
        return;
      }

      const cfg = loadConfig();
      const primaryProdPs1Path = path.win32.join(cfg.paths.appDir, 'deployment', 'Deploy_Sam_Att.ps1');
      const legacyWindowsPs1Path = 'C:\\inetpub\\wwwroot\\Sam_Att\\deployment\\Deploy_Sam_Att.ps1';
      const localScriptPath = path.resolve(process.cwd(), 'deployment', 'Deploy_Sam_Att.ps1');
      const resolvedPs1Path = fs.existsSync(primaryProdPs1Path)
        ? primaryProdPs1Path
        : fs.existsSync(legacyWindowsPs1Path)
          ? legacyWindowsPs1Path
          : localScriptPath;
      const resolvedScriptPath = resolvedPs1Path;
      const resolvedAppDir = path.dirname(path.dirname(resolvedPs1Path));

      if (!fs.existsSync(resolvedPs1Path) && !customDeployBatRunner) {
        res.status(404).json({
          status: 'FAILED',
          error: 'DEPLOY_SCRIPT_NOT_FOUND',
          message: `ไม่พบไฟล์สคริปต์อัปเดตที่กำหนด (${primaryProdPs1Path})`,
          requestId: req.requestId,
        });
        return;
      }

      const jobId = generateDeployJobId('appdeploy');
      const jobStatusFile = getJobFilePath(jobId);
      const lockFile = getDeployLockFilePath();
      const diskLogPath = path.join(getDeployJobsDir(), `${jobId}.log`);
      const cliArgs: string[] = [
        '-NonInteractive',
        '-JobId',
        jobId,
        '-JobStatusFile',
        jobStatusFile,
        '-LockFile',
        lockFile,
      ];

      // On real Windows Server (without test runner), spawn detached so backend restart never kills caller!
      if (!customDeployBatRunner && process.platform === 'win32') {
        const useDirectPs1 = fs.existsSync(resolvedPs1Path);
        const exeName = useDirectPs1 ? 'powershell.exe' : 'cmd.exe';
        const exeArgs = useDirectPs1
          ? [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              resolvedPs1Path,
              '-AppDir',
              resolvedAppDir,
              '-LogFilePath',
              diskLogPath,
              ...cliArgs,
            ]
          : ['/c', resolvedScriptPath, ...cliArgs];

        const initialJob = createPersistentDeployJob({
          jobId,
          jobType: 'APP_UPDATE',
          actorUsername: req.user!.username,
          commitBefore: gitState.currentCommit,
          targetCommit: expectedTargetCommit,
          logFilePath: diskLogPath,
        });
        initialJob.status = 'RUNNING';
        initialJob.steps[0].status = 'RUNNING';
        initialJob.steps[0].startedAt = new Date().toISOString();
        savePersistentDeployJob(initialJob);
        acquireDeployLock({ jobId, pid: process.pid, actorUsername: req.user!.username });

        try {
          const child = spawn(exeName, exeArgs, {
            cwd: resolvedAppDir,
            env: {
              ...process.env,
              SAM_ATT_NO_PAUSE: '1',
            },
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          if (child.pid) {
            acquireDeployLock({ jobId, pid: child.pid, actorUsername: req.user!.username });
            savePersistentDeployJob({
              ...initialJob,
              pid: child.pid,
            });
          }
          child.unref();
        } catch (spawnErr: unknown) {
          releaseDeployLock(jobId);
          const msg = spawnErr instanceof Error ? spawnErr.message : String(spawnErr);
          const failedJob = savePersistentDeployJob({
            ...initialJob,
            status: 'FAILED',
            completedAt: new Date().toISOString(),
            errorCode: 'BACKEND_START_FAILED',
            errorMessage: sanitizeDeploymentOutput(msg),
          });
          res.status(500).json({
            status: 'FAILED',
            error: 'BACKEND_START_FAILED',
            jobId,
            job: failedJob,
            message: `ไม่สามารถเริ่มสคริปต์อัปเดตบน Windows ได้: ${sanitizeDeploymentOutput(msg)}`,
            requestId: req.requestId,
          });
          return;
        }

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_BAT_STARTED_DETACHED',
          targetType: 'DEPLOYMENT',
          targetId: expectedTargetCommit,
          result: 'SUCCESS',
          detail: {
            jobId,
            commitBefore: gitState.currentCommit,
            targetCommit: expectedTargetCommit,
            detached: true,
          },
        });

        res.status(202).json({
          status: 'RUNNING',
          detached: true,
          jobId,
          scriptPath: useDirectPs1 ? resolvedPs1Path : resolvedScriptPath,
          commitBefore: gitState.currentCommit,
          targetCommit: expectedTargetCommit,
          job: readPersistentDeployJob(jobId) || initialJob,
          message:
            'เริ่มกระบวนการอัปเดต Application 8 ขั้นตอนแล้ว (รองรับการรีสตาร์ท Sam_Att อัตโนมัติระหว่างอัปเดต)',
          requestId: req.requestId,
        });
        return;
      }

      if (!customDeployBatRunner) {
        const centralJob = startCentralJob({
          jobType: 'DEPLOYMENT_RUN',
          actorUsername: req.user!.username,
          initialStep: 'ไม่รองรับการรันสคริปต์ Windows ในสภาพแวดล้อมปัจจุบัน',
          stage: 'PREFLIGHT',
          totalCount: 8,
        });
        failCentralJob(centralJob.jobId, {
          errorCode: 'UNSUPPORTED_OS_ENVIRONMENT',
          errorMessage:
            'การรันสคริปต์อัปเดต Deploy_Sam_Att.ps1 รองรับเฉพาะบนเครื่อง Windows Server เท่านั้น (สภาพแวดล้อมปัจจุบันไม่สามารถเรียก PowerShell Windows Service ได้)',
          currentStep: 'ไม่รองรับการรันสคริปต์ Windows ในสภาพแวดล้อมปัจจุบัน',
        });
        res.status(501).json({
          status: 'FAILED',
          error: 'UNSUPPORTED_OS_ENVIRONMENT',
          jobId: centralJob.jobId,
          scriptPath: resolvedScriptPath,
          diagnostic: {
            exitCode: 1,
            failedStepNumber: 1,
            failedStepName: 'Preflight Check',
            errorCode: 'UNSUPPORTED_OS_ENVIRONMENT',
            detectedCause: `สภาพแวดล้อมเซิร์ฟเวอร์ปัจจุบันคือ ${process.platform} ไม่ใช่ Windows Server`,
            remediation: 'ดำเนินการอัปเดตจริงบนเครื่อง Windows Server ของโรงพยาบาลสามชุก (C:\\inetpub\\wwwroot\\Sam_Att)',
            rollbackStatus: 'NO_CHANGES_APPLIED',
            rollbackStatusThai: 'หยุดก่อนเปลี่ยนแปลงระบบ — โค้ดและฐานข้อมูลเดิมไม่ถูกกระทบ',
          },
          message:
            'การรันสคริปต์อัปเดต Deploy_Sam_Att.ps1 รองรับเฉพาะบนเครื่อง Windows Server เท่านั้น (สภาพแวดล้อมปัจจุบันไม่สามารถเรียก PowerShell Windows Service ได้)',
          requestId: req.requestId,
        });
        return;
      }

      // Test Runner path (synchronous test double execution with full persistent jobStore + lock coverage)
      batDeploymentRunning = true;
      const job = startCentralJob({
        jobType: 'DEPLOYMENT_RUN',
        actorUsername: req.user!.username,
        initialStep: 'ตรวจสอบความพร้อมระบบและเตรียมอัปเดต Application (8 ขั้นตอน)...',
        stage: 'PREFLIGHT',
        totalCount: 8,
      });

      const diskJob = createPersistentDeployJob({
        jobId,
        jobType: 'APP_UPDATE',
        actorUsername: req.user!.username,
        commitBefore: gitState.currentCommit,
        targetCommit: expectedTargetCommit,
        logFilePath: diskLogPath,
        pid: process.pid,
      });
      acquireDeployLock({ jobId, pid: process.pid, actorUsername: req.user!.username });

      try {
        updateCentralJobStep(job.jobId, {
          stage: 'BACKING_UP',
          currentStep: 'กำลังรันสคริปต์อัปเดต Application 8 ขั้นตอน Deploy_Sam_Att.ps1...',
          processedCount: 2,
          totalCount: 8,
        });

        const batResult = await customDeployBatRunner(resolvedScriptPath, cliArgs);
        const safeStdout = sanitizeDeploymentOutput(batResult.stdout);
        const safeStderr = sanitizeDeploymentOutput(batResult.stderr);
        const parsedMeta = parseDeployOutputMetadata(`${safeStdout}\n${safeStderr}`);
        const success = batResult.exitCode === 0;
        const releaseVersion = readPackageVersion();
        const statusText = success ? 'SUCCESS' : 'FAILED';
        const commitBeforeVal = parsedMeta.commitBefore || gitState.currentCommit || 'unknown';
        const recordedCommit = parsedMeta.commitAfter || expectedTargetCommit || 'unknown';
        const diagnostic = success
          ? null
          : diagnoseDeploymentFailure(batResult.exitCode, safeStdout, safeStderr);

        const isRolledBack = Boolean(
          !success &&
            (diagnostic?.rollbackStatus === 'ROLLED_BACK_CODE' ||
              /ROLLED BACK SAFELY TO PREVIOUS VERSION/i.test(safeStdout))
        );

        const updatedSteps = createInitialSteps('APP_UPDATE').map((step) => {
          if (success) {
            return {
              ...step,
              status: 'PASS' as const,
              startedAt: diskJob.startedAt,
              completedAt: new Date().toISOString(),
            };
          }
          const failNum = diagnostic?.failedStepNumber ?? 8;
          if (step.stepNumber < failNum) {
            return { ...step, status: 'PASS' as const };
          }
          if (step.stepNumber === failNum) {
            return {
              ...step,
              status: 'FAIL' as const,
              detail: diagnostic?.detectedCause || safeStderr || 'Deployment step failed',
            };
          }
          return { ...step, status: 'SKIP' as const };
        });

        const persistedFinal = savePersistentDeployJob({
          ...diskJob,
          status: success ? 'SUCCESS' : isRolledBack ? 'ROLLED_BACK' : 'FAILED',
          completedAt: new Date().toISOString(),
          currentStepNumber: success ? 8 : diagnostic?.failedStepNumber || 8,
          currentStepName: success ? 'Final Report' : diagnostic?.failedStepName || 'Deployment',
          currentStepLabelThai: success
            ? 'อัปเดต Application 8 ขั้นตอนสำเร็จ'
            : diagnostic?.failedStepName || 'Deployment Failed',
          progressPercent: 100,
          commitBefore: commitBeforeVal,
          commitAfter: recordedCommit,
          snapshotDir: parsedMeta.backupDir,
          rolledBack: isRolledBack,
          errorCode: success ? null : diagnostic?.errorCode || `EXIT_CODE_${batResult.exitCode}`,
          errorMessage: success ? null : diagnostic?.detectedCause || safeStderr || null,
          historyRecorded: true,
          logTail: `${safeStdout}\n${safeStderr}`.split(/\r?\n/).filter(Boolean).slice(-120),
          steps: updatedSteps,
        });

        const structuredNotes = success
          ? `[COMMIT ${commitBeforeVal.slice(0, 8)} -> ${recordedCommit.slice(0, 8)}]\n${safeStdout.slice(-900)}`
          : [
              `[FAIL Step ${diagnostic?.failedStepNumber ?? '?'}: ${diagnostic?.failedStepName} | ${diagnostic?.errorCode}]`,
              `สาเหตุ: ${diagnostic?.detectedCause}`,
              `Commit: ${commitBeforeVal.slice(0, 8)} -> ${recordedCommit.slice(0, 8)}`,
              safeStdout ? `STDOUT:\n${safeStdout.slice(-500)}` : '',
              safeStderr ? `STDERR:\n${safeStderr.slice(-300)}` : '',
            ]
              .filter(Boolean)
              .join('\n')
              .slice(0, 1800);

        const insertRes = await dbExecute(
          `INSERT INTO deployment_history
             (release_version, commit_sha, artifact_sha256, action_type, status, backup_archive_path, preflight_passed, notes, executed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            releaseVersion,
            recordedCommit.slice(0, 64),
            'app-only-verified',
            'DEPLOY_BAT',
            statusText,
            parsedMeta.backupDir ? parsedMeta.backupDir.slice(0, 255) : null,
            success ? 1 : 0,
            structuredNotes,
            req.user!.username,
          ]
        );

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_BAT_EXECUTED',
          targetType: 'DEPLOYMENT',
          targetId: String(insertRes.insertId),
          result: success ? 'SUCCESS' : 'FAILURE',
          errorCode: success ? null : diagnostic?.errorCode || `EXIT_CODE_${batResult.exitCode}`,
          detail: {
            jobId,
            scriptPath: batResult.scriptPath,
            exitCode: batResult.exitCode,
            durationMs: batResult.durationMs,
            commitBefore: commitBeforeVal,
            commitAfter: recordedCommit,
            snapshotDir: parsedMeta.backupDir,
            failedStepNumber: diagnostic?.failedStepNumber ?? null,
            failedStepName: diagnostic?.failedStepName ?? null,
            detectedErrorCode: diagnostic?.errorCode ?? null,
          },
        });

        if (!success) {
          const errCode = diagnostic?.errorCode || 'DEPLOYMENT_EXECUTION_FAILED';
          const errMsg = `การอัปเดตระบบไม่สำเร็จที่ขั้นตอน "${diagnostic?.failedStepName}" (${errCode}, Exit Code: ${batResult.exitCode}) — ${diagnostic?.detectedCause}`;

          failCentralJob(job.jobId, {
            errorCode: errCode,
            errorMessage: errMsg,
            currentStep: `ล้มเหลวที่ขั้นตอน ${diagnostic?.failedStepName || 'Deployment'}`,
            resultSummary: {
              deploymentId: insertRes.insertId,
              exitCode: batResult.exitCode,
              failedStepNumber: diagnostic?.failedStepNumber ?? null,
              failedStepName: diagnostic?.failedStepName ?? null,
              errorCode: errCode,
              snapshotDir: parsedMeta.backupDir,
            },
          });

          res.status(422).json({
            status: 'FAILED',
            error: errCode,
            jobId,
            job: persistedFinal,
            deploymentId: insertRes.insertId,
            exitCode: batResult.exitCode,
            scriptPath: batResult.scriptPath,
            commitBefore: commitBeforeVal,
            targetCommit: expectedTargetCommit,
            snapshotDir: parsedMeta.backupDir,
            backupDir: parsedMeta.backupDir,
            rolledBack: isRolledBack,
            diagnostic,
            output: safeStdout,
            errorOutput: safeStderr,
            message: errMsg,
            requestId: req.requestId,
          });
          return;
        }

        completeCentralJob(job.jobId, {
          status: 'SUCCESS',
          currentStep: 'อัปเดตระบบ Application 8 ขั้นตอนและตรวจสอบ Health Check สำเร็จ',
          processedCount: 8,
          totalCount: 8,
          resultSummary: {
            deploymentId: insertRes.insertId,
            commitBefore: commitBeforeVal,
            commitAfter: recordedCommit,
            snapshotDir: parsedMeta.backupDir,
          },
        });

        res.json({
          status: 'SUCCESS',
          jobId,
          job: persistedFinal,
          deploymentId: insertRes.insertId,
          releaseVersion,
          exitCode: 0,
          scriptPath: batResult.scriptPath,
          durationMs: batResult.durationMs,
          commitBefore: commitBeforeVal,
          commitAfter: recordedCommit,
          snapshotDir: parsedMeta.backupDir,
          backupDir: parsedMeta.backupDir,
          executedAt: new Date().toISOString(),
          executedBy: req.user!.username,
          output: safeStdout,
          message: 'อัปเดตระบบ Sam_Att V2 Standalone สำเร็จเรียบร้อยแล้ว',
        });
      } finally {
        releaseDeployLock(jobId);
        batDeploymentRunning = false;
      }
    } catch (err) {
      batDeploymentRunning = false;
      next(err);
    }
  }
);

// Explicit Method Guard for /deployment/run-bat (catches GET converted from POST by IIS 301/302 redirects or direct browser visits)
settingsRouter.all('/deployment/run-bat', (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    status: 'FAILED',
    error: 'METHOD_NOT_ALLOWED',
    allowedMethods: ['POST'],
    receivedMethod: req.method,
    message: `Endpoint /api/Sam_Att/deployment/run-bat รองรับเฉพาะคำสั่ง POST เท่านั้น (ได้รับ ${req.method}) — หากเกิดจาก Reverse Proxy/IIS Redirect 301/302 ให้ตรวจสอบให้ส่งตรงผ่าน HTTPS POST หรือใช้ 307/308`,
    requestId: req.requestId,
  });
});

// B16. Application-Only Safe Rollback (ADMIN Only — Restores Code & dist/ without touching Database or .env)
settingsRouter.post(
  '/deployment/rollback-app',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      if (!enforceWebUpdateEnabledGate(req, res)) {
        return;
      }
      const originCheck = validateSameOriginForMutation(req);
      if (!originCheck.ok) {
        res.status(403).json({
          status: 'FAILED',
          error: originCheck.errorCode,
          message: originCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      if (req.body?.confirmRollback !== true) {
        res.status(400).json({
          status: 'FAILED',
          error: 'CONFIRMATION_REQUIRED',
          message: 'กรุณายืนยันการย้อนกลับเวอร์ชัน Application ก่อนดำเนินการ (confirmRollback: true)',
          requestId: req.requestId,
        });
        return;
      }

      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'DEPLOYMENT_ROLLBACK_APP',
        targetType: 'DEPLOYMENT',
        targetId: String(req.body?.snapshotDir || 'latest-snapshot'),
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged === false ? false : true,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          status: 'FAILED',
          error: reauth.errorCode,
          message: reauth.message,
          lockedUntil: reauth.lockedUntil || null,
          requestId: req.requestId,
        });
        return;
      }

      const activeLock = getDeployLockStatus();
      const currentDiskJob = readLatestPersistentDeployJob();
      const diskRunning =
        currentDiskJob && (currentDiskJob.status === 'PENDING' || currentDiskJob.status === 'RUNNING');

      if (isDeploymentInProgress() || batDeploymentRunning || activeLock.locked || diskRunning) {
        res.status(409).json({
          status: 'FAILED',
          error: 'DEPLOYMENT_ALREADY_IN_PROGRESS',
          message: 'กำลังมีการอัปเดตหรือย้อนกลับระบบทำงานอยู่ กรุณารอให้เสร็จสิ้นก่อน',
          requestId: req.requestId,
        });
        return;
      }

      const snapshots = listAvailableAppSnapshots();
      const requestedSnapshotDir = typeof req.body?.snapshotDir === 'string' ? req.body.snapshotDir.trim() : '';
      let chosenSnapshot = snapshots[0] || null;
      if (requestedSnapshotDir) {
        const resolvedReq = path.resolve(requestedSnapshotDir);
        const matched = snapshots.find((s) => path.resolve(s.snapshotDir) === resolvedReq);
        if (!matched) {
          res.status(400).json({
            status: 'FAILED',
            error: 'INVALID_SNAPSHOT_DIR',
            message: 'โฟลเดอร์ Snapshot ที่เลือกไม่อยู่ในรายการที่ตรวจสอบได้หรืออยู่นอก C:\\SamAttDeploySnapshots',
            requestId: req.requestId,
          });
          return;
        }
        chosenSnapshot = matched;
      }

      if (!chosenSnapshot && !customDeployRollbackRunner) {
        res.status(404).json({
          status: 'FAILED',
          error: 'ROLLBACK_SNAPSHOT_NOT_FOUND',
          message: 'ไม่พบ Application Snapshot สำหรับย้อนกลับใน C:\\SamAttDeploySnapshots',
          requestId: req.requestId,
        });
        return;
      }

      if (chosenSnapshot) {
        const dbInspection = await inspectMigrationsDetailedReadOnly();
        const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
        const policyStatus = loadApprovedReleasePolicy();
        const requestedReleaseId =
          typeof req.body?.approvedReleaseId === 'string' ? req.body.approvedReleaseId.trim() : null;
        try {
          verifyRollbackCandidateAgainstPolicy({
            policyStatus,
            snapshotDir: chosenSnapshot.snapshotDir,
            requestedReleaseId,
            appliedSchemaVersions,
          });
        } catch (rbPolicyErr: unknown) {
          const errCode = (rbPolicyErr as { code?: string })?.code || 'ROLLBACK_NOT_APPROVED';
          const errStatus = (rbPolicyErr as { statusCode?: number })?.statusCode || 403;
          await writeAuditLog({
            requestId: req.requestId,
            actorUsername: req.user!.username,
            actorRole: req.user!.role,
            ipAddress: req.ip || '127.0.0.1',
            action: 'DEPLOYMENT_UNAPPROVED_ROLLBACK_REJECTED',
            targetType: 'DEPLOYMENT',
            targetId: chosenSnapshot.snapshotName,
            result: 'DENIED',
            errorCode: errCode,
          });
          res.status(errStatus).json({
            status: 'FAILED',
            error: errCode,
            message: rbPolicyErr instanceof Error ? rbPolicyErr.message : String(rbPolicyErr),
            requestId: req.requestId,
          });
          return;
        }
      }

      const cfg = loadConfig();
      const primaryProdPs1Path = path.win32.join(cfg.paths.appDir, 'deployment', 'Deploy_Sam_Att.ps1');
      const legacyWindowsPs1Path = 'C:\\inetpub\\wwwroot\\Sam_Att\\deployment\\Deploy_Sam_Att.ps1';
      const localPs1Path = path.resolve(process.cwd(), 'deployment', 'Deploy_Sam_Att.ps1');
      const resolvedPs1Path = fs.existsSync(primaryProdPs1Path)
        ? primaryProdPs1Path
        : fs.existsSync(legacyWindowsPs1Path)
          ? legacyWindowsPs1Path
          : localPs1Path;
      const resolvedAppDir = path.dirname(path.dirname(resolvedPs1Path));

      const jobId = generateDeployJobId('rollback');
      const jobStatusFile = getJobFilePath(jobId);
      const lockFile = getDeployLockFilePath();
      const diskLogPath = path.join(getDeployJobsDir(), `${jobId}.log`);
      const targetSnapshotPath = chosenSnapshot?.snapshotDir || requestedSnapshotDir || '';
      const rollbackArgs = [
        '-NonInteractive',
        '-RollbackOnly',
        '-JobId',
        jobId,
        '-JobStatusFile',
        jobStatusFile,
        '-LockFile',
        lockFile,
        ...(targetSnapshotPath ? ['-SnapshotDirToRestore', targetSnapshotPath] : []),
      ];

      if (!customDeployRollbackRunner && process.platform === 'win32') {
        const initialJob = createPersistentDeployJob({
          jobId,
          jobType: 'APP_ROLLBACK',
          actorUsername: req.user!.username,
          commitBefore: chosenSnapshot?.commitBefore || null,
          targetCommit: chosenSnapshot?.commitBefore || null,
          logFilePath: diskLogPath,
        });
        initialJob.status = 'RUNNING';
        initialJob.rollbackSnapshotDir = targetSnapshotPath;
        initialJob.steps[0].status = 'RUNNING';
        initialJob.steps[0].startedAt = new Date().toISOString();
        savePersistentDeployJob(initialJob);
        acquireDeployLock({ jobId, pid: process.pid, actorUsername: req.user!.username });

        const child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-File',
            resolvedPs1Path,
            '-AppDir',
            resolvedAppDir,
            '-LogFilePath',
            diskLogPath,
            ...rollbackArgs,
          ],
          {
            cwd: resolvedAppDir,
            env: { ...process.env, SAM_ATT_NO_PAUSE: '1' },
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }
        );
        if (child.pid) {
          acquireDeployLock({ jobId, pid: child.pid, actorUsername: req.user!.username });
          savePersistentDeployJob({ ...initialJob, pid: child.pid });
        }
        child.unref();

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_APP_ROLLBACK_STARTED',
          targetType: 'DEPLOYMENT',
          targetId: chosenSnapshot?.snapshotName || 'latest',
          result: 'SUCCESS',
          detail: {
            jobId,
            snapshotDir: targetSnapshotPath,
            commitBefore: chosenSnapshot?.commitBefore || null,
            databaseTouched: false,
          },
        });

        res.status(202).json({
          status: 'RUNNING',
          detached: true,
          jobId,
          snapshotDir: targetSnapshotPath,
          job: readPersistentDeployJob(jobId) || initialJob,
          message: 'เริ่มกระบวนการย้อนกลับ Application ไปยังเวอร์ชันก่อนหน้าแล้ว (ไม่แตะต้องฐานข้อมูลและ .env)',
          requestId: req.requestId,
        });
        return;
      }

      if (!customDeployRollbackRunner) {
        res.status(501).json({
          status: 'FAILED',
          error: 'UNSUPPORTED_OS_ENVIRONMENT',
          message: 'การสั่งย้อนกลับ Application อัตโนมัติรองรับเฉพาะบนเครื่อง Windows Server เท่านั้น',
          requestId: req.requestId,
        });
        return;
      }

      batDeploymentRunning = true;
      const diskJob = createPersistentDeployJob({
        jobId,
        jobType: 'APP_ROLLBACK',
        actorUsername: req.user!.username,
        commitBefore: chosenSnapshot?.commitBefore || null,
        targetCommit: chosenSnapshot?.commitBefore || null,
        logFilePath: diskLogPath,
        pid: process.pid,
      });
      acquireDeployLock({ jobId, pid: process.pid, actorUsername: req.user!.username });

      try {
        const rbResult = await customDeployRollbackRunner(resolvedPs1Path, rollbackArgs);
        const safeStdout = sanitizeDeploymentOutput(rbResult.stdout);
        const safeStderr = sanitizeDeploymentOutput(rbResult.stderr);
        const parsedMeta = parseDeployOutputMetadata(`${safeStdout}\n${safeStderr}`);
        const success = rbResult.exitCode === 0;
        const releaseVersion = readPackageVersion();
        const restoredCommit = parsedMeta.commitAfter || chosenSnapshot?.commitBefore || 'unknown';

        const persistedFinal = savePersistentDeployJob({
          ...diskJob,
          status: success ? 'SUCCESS' : 'FAILED',
          completedAt: new Date().toISOString(),
          currentStepNumber: 5,
          currentStepName: 'Health Check & Report',
          currentStepLabelThai: success ? 'ย้อนกลับ Application และ Health Check สำเร็จ' : 'การย้อนกลับ Application ล้มเหลว',
          progressPercent: 100,
          commitAfter: restoredCommit,
          rolledBack: success,
          rollbackSnapshotDir: parsedMeta.backupDir || targetSnapshotPath || null,
          errorCode: success ? null : 'ROLLBACK_FAILED',
          errorMessage: success ? null : safeStderr || 'Application rollback failed',
          historyRecorded: true,
          logTail: `${safeStdout}\n${safeStderr}`.split(/\r?\n/).filter(Boolean).slice(-120),
          steps: createInitialSteps('APP_ROLLBACK').map((s) => ({
            ...s,
            status: success ? ('PASS' as const) : ('FAIL' as const),
          })),
        });

        const insertRes = await dbExecute(
          `INSERT INTO deployment_history
             (release_version, commit_sha, artifact_sha256, action_type, status, backup_archive_path, preflight_passed, notes, executed_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            releaseVersion,
            restoredCommit.slice(0, 64),
            'app-only-rollback',
            'APP_ROLLBACK',
            success ? 'SUCCESS' : 'FAILED',
            (parsedMeta.backupDir || targetSnapshotPath || null)?.slice(0, 255) || null,
            success ? 1 : 0,
            sanitizeDeploymentOutput(safeStdout || safeStderr).slice(0, 1500),
            req.user!.username,
          ]
        );

        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'DEPLOYMENT_APP_ROLLBACK_COMPLETED',
          targetType: 'DEPLOYMENT',
          targetId: String(insertRes.insertId),
          result: success ? 'SUCCESS' : 'FAILURE',
          errorCode: success ? null : 'ROLLBACK_FAILED',
          detail: {
            jobId,
            snapshotDir: targetSnapshotPath || parsedMeta.backupDir,
            restoredCommit,
            databaseTouched: false,
          },
        });

        if (!success) {
          res.status(422).json({
            status: 'FAILED',
            error: 'ROLLBACK_FAILED',
            jobId,
            job: persistedFinal,
            output: safeStdout,
            errorOutput: safeStderr,
            message: 'การย้อนกลับ Application ไม่สำเร็จ กรุณาตรวจสอบ Log บนเซิร์ฟเวอร์',
            requestId: req.requestId,
          });
          return;
        }

        res.json({
          status: 'SUCCESS',
          jobId,
          job: persistedFinal,
          deploymentId: insertRes.insertId,
          restoredCommit,
          snapshotDir: targetSnapshotPath || parsedMeta.backupDir,
          databaseTouched: false,
          output: safeStdout,
          message: 'ย้อนกลับ Application ไปยังเวอร์ชันก่อนหน้าและตรวจสอบ Health Check สำเร็จแล้ว (ไม่แตะต้องฐานข้อมูล)',
        });
      } finally {
        releaseDeployLock(jobId);
        batDeploymentRunning = false;
      }
    } catch (err) {
      batDeploymentRunning = false;
      next(err);
    }
  }
);

settingsRouter.all('/deployment/rollback-app', (req, res) => {
  res.setHeader('Allow', 'POST');
  res.status(405).json({
    status: 'FAILED',
    error: 'METHOD_NOT_ALLOWED',
    allowedMethods: ['POST'],
    receivedMethod: req.method,
    message: `Endpoint /api/Sam_Att/deployment/rollback-app รองรับเฉพาะคำสั่ง POST เท่านั้น`,
    requestId: req.requestId,
  });
});

// ============================================================================
// B9. ศูนย์สุขภาพระบบ (System Health & Operations Monitoring Center — ADMIN Only)
// ============================================================================

type ComponentHealthState = 'HEALTHY' | 'WARNING' | 'CRITICAL' | 'UNKNOWN' | 'NOT_CONFIGURED';

settingsRouter.get(
  '/system/health-center',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const cfg = loadConfig();
      const bkk = getCurrentBangkokDateParts();
      const checkedAt = bkk.nowDateTimeBkk;

      // 1. Backend Application Health
      const backendHealth = {
        key: 'backend',
        labelThai: 'ระบบหลังบ้าน (Backend Application)',
        status: 'HEALTHY' as ComponentHealthState,
        detailThai: `ทำงานปกติ (Node ${process.version}, พอร์ต ${cfg.port})`,
        metrics: {
          version: readPackageVersion(),
          runtimeNodeVersion: process.version,
          uptimeSeconds: Math.round(process.uptime()),
          dataMode: cfg.dataMode,
          port: cfg.port,
        },
      };

      // 2. Database & Schema Health (Timed read-only SELECT 1 + migration inspection)
      let databaseHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const startMs = Date.now();
        await dbQuery<{ ok: number }>('SELECT 1 AS ok');
        const latencyMs = Date.now() - startMs;
        const dbInspection = await inspectMigrationsDetailedReadOnly();
        const hasPending = dbInspection.hasPendingMigrations;
        const hasMismatch = dbInspection.checksumMismatches.length > 0;
        const status: ComponentHealthState = hasMismatch
          ? 'CRITICAL'
          : hasPending
            ? 'WARNING'
            : 'HEALTHY';
        databaseHealth = {
          key: 'database',
          labelThai: 'ฐานข้อมูลหลัก (Database & Schema)',
          status,
          detailThai:
            status === 'HEALTHY'
              ? `เชื่อมต่อปกติ (${cfg.dbEngine}, ${latencyMs} ms, Migration ครบ ${dbInspection.appliedMigrations.length} ฉบับ)`
              : hasMismatch
                ? `พบ Checksum Migration ไม่ตรงกัน ${dbInspection.checksumMismatches.length} รายการ`
                : `มี Migration รอดำเนินการ ${dbInspection.pendingFiles.length} ฉบับ`,
          metrics: {
            engine: cfg.dbEngine,
            databaseName: cfg.samAttDb.database,
            latencyMs,
            appliedMigrationsCount: dbInspection.appliedMigrations.length,
            pendingMigrationsCount: dbInspection.pendingFiles.length,
            checksumMismatchesCount: dbInspection.checksumMismatches.length,
          },
        };
      } catch (dbErr) {
        databaseHealth = {
          key: 'database',
          labelThai: 'ฐานข้อมูลหลัก (Database & Schema)',
          status: 'CRITICAL',
          detailThai:
            dbErr instanceof Error
              ? `ไม่สามารถเชื่อมต่อฐานข้อมูลได้: ${dbErr.message}`
              : 'ไม่สามารถเชื่อมต่อฐานข้อมูลได้',
          metrics: { engine: cfg.dbEngine },
        };
      }

      // 3. Scanner Connection & Scheduler
      let scannerHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const [scannerCounts, lastSyncRows, scheduler] = await Promise.all([
          dbQuery<{ totalCount: number; activeCount: number }>(
            'SELECT COUNT(*) AS totalCount, SUM(CASE WHEN is_enabled = 1 THEN 1 ELSE 0 END) AS activeCount FROM scanner_devices'
          ),
          dbQuery<{
            id: number;
            status: string;
            sync_mode: string;
            started_at: string;
            finished_at: string | null;
            new_scans_inserted: number;
            error_code: string | null;
          }>(
            'SELECT id, status, sync_scope_mode AS sync_mode, started_at, finished_at, new_scans_inserted, error_code FROM sync_runs ORDER BY id DESC LIMIT 1'
          ),
          Promise.resolve(getScannerSchedulerStatus()),
        ]);
        const lastRun = lastSyncRows[0] || null;
        const activeCount = Number(scannerCounts[0]?.activeCount || 0);
        const totalCount = Number(scannerCounts[0]?.totalCount || 0);
        let status: ComponentHealthState = 'UNKNOWN';
        let detailThai = 'ยังไม่มีประวัติการซิงก์เครื่องสแกน';
        if (totalCount === 0) {
          status = 'NOT_CONFIGURED';
          detailThai = 'ยังไม่ได้ตั้งค่าเครื่องสแกนในระบบ';
        } else if (lastRun) {
          if (String(lastRun.status).toUpperCase() === 'FAILED') {
            status = 'WARNING';
            detailThai = `ซิงก์ล่าสุดไม่สำเร็จ (${lastRun.error_code || 'FAILED'}) — เปิดใช้งานเครื่องสแกน ${activeCount}/${totalCount} เครื่อง`;
          } else {
            status = 'HEALTHY';
            detailThai = `ซิงก์ล่าสุดสำเร็จ (${lastRun.finished_at || lastRun.started_at}) — เครื่องสแกนพร้อม ${activeCount}/${totalCount} เครื่อง`;
          }
        } else {
          status = 'UNKNOWN';
          detailThai = `ตั้งค่าไว้ ${activeCount}/${totalCount} เครื่อง แต่ยังไม่มีรอบซิงก์`;
        }
        scannerHealth = {
          key: 'scanner',
          labelThai: 'การเชื่อมต่อเครื่องสแกน (Scanner Sync)',
          status,
          detailThai,
          metrics: {
            totalScanners: totalCount,
            activeScanners: activeCount,
            lastSyncRun: lastRun,
            schedulerRunning: scheduler.timerActive,
            autoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
          },
        };
      } catch {
        scannerHealth = {
          key: 'scanner',
          labelThai: 'การเชื่อมต่อเครื่องสแกน (Scanner Sync)',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถอ่านสถานะเครื่องสแกนได้',
          metrics: {},
        };
      }

      // 4. Attendance Processing & Scan Backlog
      let backlogHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const [mapRows, unprocessedRows, lateClosedRows, lastProcessedRows] = await Promise.all([
          dbQuery<{ mapping_state: string; cnt: number }>(
            'SELECT mapping_state, COUNT(*) AS cnt FROM raw_scan_mappings GROUP BY mapping_state'
          ),
          dbQuery<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt
             FROM raw_scans rs
             INNER JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
             LEFT JOIN attendance_raw_scan_usage u ON u.raw_scan_id = rs.id
             WHERE rsm.mapping_state = 'MATCHED' AND u.raw_scan_id IS NULL`
          ),
          dbQuery<{ cnt: number }>(
            'SELECT COUNT(*) AS cnt FROM attendance WHERE COALESCE(late_scan_review_required, 0) = 1'
          ),
          dbQuery<{ last_processed_at: string | null }>(
            'SELECT MAX(processed_at) AS last_processed_at FROM attendance'
          ),
        ]);
        const unmatchedCount = Number(
          mapRows.find((r) => r.mapping_state === 'UNMATCHED')?.cnt || 0
        );
        const conflictCount = Number(
          mapRows.find((r) => r.mapping_state === 'CONFLICT')?.cnt || 0
        );
        const unprocessedCount = Number(unprocessedRows[0]?.cnt || 0);
        const lateClosedReviewCount = Number(lateClosedRows[0]?.cnt || 0);
        const status: ComponentHealthState =
          conflictCount > 0 || unmatchedCount > 0 || lateClosedReviewCount > 0
            ? 'WARNING'
            : 'HEALTHY';
        backlogHealth = {
          key: 'processingBacklog',
          labelThai: 'งานประมวลผลเวลาและสแกนค้าง (Backlog)',
          status,
          detailThai:
            status === 'HEALTHY'
              ? 'ไม่มีสแกนค้างผูกชื่อหรือขัดแย้ง'
              : `ไม่พบชื่อผูก ${unmatchedCount} | ขัดแย้ง ${conflictCount} | รอประมวลผล ${unprocessedCount} | สแกนเข้าเดือนปิดรอบ ${lateClosedReviewCount}`,
          metrics: {
            unmatchedRawScans: unmatchedCount,
            conflictRawScans: conflictCount,
            unprocessedMatchedScans: unprocessedCount,
            lateScanClosedReviewCount: lateClosedReviewCount,
            lastProcessedAt: lastProcessedRows[0]?.last_processed_at || null,
          },
        };
      } catch {
        backlogHealth = {
          key: 'processingBacklog',
          labelThai: 'งานประมวลผลเวลาและสแกนค้าง (Backlog)',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถตรวจสอบคิวประมวลผลเวลาได้',
          metrics: {},
        };
      }

      // 5. HOSOffice Read-Only Connection Check (never enables live push)
      let hosofficeHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      const hosHost = String(cfg.hosofficeDb.host || '').trim();
      const isHosConfigured =
        Boolean(hosHost) &&
        hosHost !== 'CHANGE_ME' &&
        hosHost.toLowerCase() !== 'disabled' &&
        cfg.dbEngine === 'mysql';
      if (!isHosConfigured) {
        hosofficeHealth = {
          key: 'hosoffice',
          labelThai: 'การเชื่อมต่อฐานข้อมูล HOSOffice (อ่านอย่างเดียว)',
          status: 'NOT_CONFIGURED',
          detailThai:
            cfg.dbEngine !== 'mysql'
              ? 'โหมดทดสอบ/ออฟไลน์ (ไม่ได้เชื่อมต่อฐาน HOSOffice ภายนอก)'
              : 'ยังไม่ได้ตั้งค่า Host ของ HOSOffice',
          metrics: {
            configured: false,
            livePushEnabled: cfg.hosofficePush.livePushEnabled,
          },
        };
      } else {
        let conn: mysql.Connection | null = null;
        try {
          const t0 = Date.now();
          conn = await mysql.createConnection({
            host: cfg.hosofficeDb.host,
            port: cfg.hosofficeDb.port,
            user: cfg.hosofficeDb.user,
            password: cfg.hosofficeDb.password,
            database: cfg.hosofficeDb.database,
            connectTimeout: 2000,
          });
          await conn.query('SELECT 1');
          const latencyMs = Date.now() - t0;
          hosofficeHealth = {
            key: 'hosoffice',
            labelThai: 'การเชื่อมต่อฐานข้อมูล HOSOffice (อ่านอย่างเดียว)',
            status: 'HEALTHY',
            detailThai: `เชื่อมต่ออ่านข้อมูล HOSOffice สำเร็จ (${latencyMs} ms, Live Push ปิดอยู่)`,
            metrics: {
              configured: true,
              latencyMs,
              livePushEnabled: cfg.hosofficePush.livePushEnabled,
            },
          };
        } catch (hosErr) {
          hosofficeHealth = {
            key: 'hosoffice',
            labelThai: 'การเชื่อมต่อฐานข้อมูล HOSOffice (อ่านอย่างเดียว)',
            status: 'WARNING',
            detailThai:
              hosErr instanceof Error
                ? `ไม่สามารถเชื่อมต่อ HOSOffice ได้ชั่วคราว: ${hosErr.message}`
                : 'ไม่สามารถเชื่อมต่อ HOSOffice ได้',
            metrics: {
              configured: true,
              livePushEnabled: cfg.hosofficePush.livePushEnabled,
            },
          };
        } finally {
          if (conn) {
            await conn.end().catch(() => undefined);
          }
        }
      }

      // 6. GitHub Updater Readiness (Cache/DB read-only — ZERO live GitHub polling loops)
      let githubHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const lastDeploys = await dbQuery<{
          id: number;
          status: string;
          target_version: string | null;
          finished_at: string | null;
        }>('SELECT id, status, release_version AS target_version, executed_at AS finished_at FROM deployment_history ORDER BY id DESC LIMIT 1');
        const tokenConfigured = cfg.github.tokenConfigured;
        const status: ComponentHealthState = tokenConfigured ? 'HEALTHY' : 'WARNING';
        githubHealth = {
          key: 'githubUpdater',
          labelThai: 'ระบบอัปเดต GitHub Update Center',
          status,
          detailThai: tokenConfigured
            ? `ตั้งค่า GITHUB_TOKEN พร้อมใช้งาน (${cfg.github.repo} / ${cfg.github.branch})`
            : `ยังไม่ได้ตั้งค่า GITHUB_TOKEN (จำกัด Rate Limit 60 ครั้ง/ชั่วโมง)`,
          metrics: {
            repo: cfg.github.repo,
            branch: cfg.github.branch,
            tokenConfigured,
            lastDeployment: lastDeploys[0] || null,
          },
        };
      } catch {
        githubHealth = {
          key: 'githubUpdater',
          labelThai: 'ระบบอัปเดต GitHub Update Center',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถอ่านประวัติศูนย์อัปเดตได้',
          metrics: {},
        };
      }

      // 7. Disk Space Check (Safe statfsSync with UNKNOWN fallback)
      let diskHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const stat = fs.statfsSync(process.cwd());
        const totalBytes = Number(stat.blocks) * Number(stat.bsize);
        const freeBytes = Number(stat.bavail) * Number(stat.bsize);
        const totalGb = Number((totalBytes / 1024 ** 3).toFixed(2));
        const freeGb = Number((freeBytes / 1024 ** 3).toFixed(2));
        const usedPercent = totalBytes > 0 ? Number((((totalBytes - freeBytes) / totalBytes) * 100).toFixed(1)) : 0;
        const status: ComponentHealthState =
          usedPercent >= 95 ? 'CRITICAL' : usedPercent >= 85 || freeGb < 2 ? 'WARNING' : 'HEALTHY';
        diskHealth = {
          key: 'diskSpace',
          labelThai: 'พื้นที่ดิสก์เซิร์ฟเวอร์ (Disk Space)',
          status,
          detailThai: `เหลือพื้นที่ว่าง ${freeGb} GB จาก ${totalGb} GB (ใช้งาน ${usedPercent}%)`,
          metrics: { freeGb, totalGb, usedPercent },
        };
      } catch {
        diskHealth = {
          key: 'diskSpace',
          labelThai: 'พื้นที่ดิสก์เซิร์ฟเวอร์ (Disk Space)',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถตรวจวัดพื้นที่ดิสก์ได้บนสภาพแวดล้อมปัจจุบัน',
          metrics: {},
        };
      }

      // 8. Backup Status Check (Unified IW-07 Inspector — No Hardcoded C:\SamAttBackups)
      let backupHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const backupReport = await inspectBackupAndRecoveryStatus();
        const dbBk = backupReport.databaseBackups;
        const status: ComponentHealthState =
          dbBk.recoveryReadiness === 'CHECKSUM_MISMATCH'
            ? 'CRITICAL'
            : dbBk.recoveryReadiness === 'INACCESSIBLE' ||
                dbBk.recoveryReadiness === 'OUTDATED_UNVERIFIED' ||
                dbBk.recoveryReadiness === 'NO_FILES_FOUND'
              ? 'WARNING'
              : dbBk.recoveryReadiness === 'NOT_CONFIGURED'
                ? 'UNKNOWN'
                : 'HEALTHY';
        backupHealth = {
          key: 'backup',
          labelThai: 'การสำรองข้อมูล (Backup Verification)',
          status,
          detailThai: dbBk.honestLimitationThai,
          metrics: {
            backupDir: dbBk.backupDir,
            configuredSource: dbBk.configuredSource,
            exists: dbBk.directoryExists,
            directoryAccessible: dbBk.directoryAccessible,
            fileCount: dbBk.fileCount,
            verifiedChecksumCount: dbBk.verifiedChecksumCount,
            checksumMismatchCount: dbBk.checksumMismatchCount,
            isOutdated: dbBk.isOutdated,
            latestFileAgeHours: dbBk.latestFileAgeHours,
            recoveryReadiness: dbBk.recoveryReadiness,
            recoveryVerified: false,
            autoRestoreEnabled: false,
            appSnapshotCount: backupReport.applicationSnapshots.totalCount,
          },
        };
      } catch {
        backupHealth = {
          key: 'backup',
          labelThai: 'การสำรองข้อมูล (Backup Verification)',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถอ่านสถานะโฟลเดอร์สำรองข้อมูลได้',
          metrics: { backupDir: cfg.paths.backupDir },
        };
      }

      // 9. Central Automation Engine Health Check (IW-03, IW-04, IW-11)
      let automationHealth: {
        key: string;
        labelThai: string;
        status: ComponentHealthState;
        detailThai: string;
        metrics: Record<string, unknown>;
      };
      try {
        const autoSummary = getAutomationSummary();
        const persist = autoSummary.persistenceHealth;
        const activeJobCount = autoSummary.runningCount + autoSummary.queuedCount;
        const hasPersistenceIssue = !persist.healthy;
        const hasUnconfirmed =
          autoSummary.terminationUnconfirmedCount > 0 || persist.unconfirmedLockCount > 0;

        const status: ComponentHealthState =
          hasPersistenceIssue || hasUnconfirmed
            ? 'CRITICAL'
            : autoSummary.failedCount > 0
              ? 'WARNING'
              : 'HEALTHY';
        automationHealth = {
          key: 'automationEngine',
          labelThai: 'เครื่องยนต์ระบบอัตโนมัติ (Central Automation Engine)',
          status,
          detailThai: hasPersistenceIssue
            ? `ระบบจัดเก็บสถานะ Automation ผิดพลาด (${persist.lastLoadStatus}: ${persist.lastPersistError || 'UNAVAILABLE'}) — ระงับงานอัตโนมัติแบบ Fail-Closed`
            : hasUnconfirmed
              ? `พบงานที่ไม่สามารถยืนยันการยุติได้ (${autoSummary.terminationUnconfirmedCount} งาน / ล็อกค้าง ${persist.unconfirmedLockCount}) — ต้องให้ ADMIN ตรวจสอบและปลดล็อก`
              : autoSummary.failedCount > 0
                ? `พบงานอัตโนมัติล้มเหลว ${autoSummary.failedCount} งาน (เปิดกฎ ${autoSummary.enabledRulesCount}/${autoSummary.totalRulesCount})`
                : `พร้อมทำงาน | เปิดกฎอัตโนมัติ ${autoSummary.enabledRulesCount}/${autoSummary.totalRulesCount} | กำลังทำงาน ${activeJobCount} งาน`,
          metrics: {
            enabledRulesCount: autoSummary.enabledRulesCount,
            totalRulesCount: autoSummary.totalRulesCount,
            runningCount: autoSummary.runningCount,
            queuedCount: autoSummary.queuedCount,
            failedCount: autoSummary.failedCount,
            successCount: autoSummary.successCount,
            waitingApprovalCount: autoSummary.waitingApprovalCount,
            terminationUnconfirmedCount: autoSummary.terminationUnconfirmedCount,
            activeLockCount: autoSummary.activeLocks.length,
            persistenceHealthy: persist.healthy,
            persistenceStorageMode: persist.storageMode,
            persistenceLastLoadStatus: persist.lastLoadStatus,
            persistenceLastError: persist.lastPersistError,
          },
        };
      } catch {
        automationHealth = {
          key: 'automationEngine',
          labelThai: 'เครื่องยนต์ระบบอัตโนมัติ (Central Automation Engine)',
          status: 'UNKNOWN',
          detailThai: 'ไม่สามารถอ่านสถานะเครื่องยนต์ระบบอัตโนมัติได้',
          metrics: {},
        };
      }

      const components = [
        backendHealth,
        databaseHealth,
        scannerHealth,
        backlogHealth,
        hosofficeHealth,
        githubHealth,
        diskHealth,
        backupHealth,
        automationHealth,
      ];

      const criticalCount = components.filter((c) => c.status === 'CRITICAL').length;
      const warningCount = components.filter((c) => c.status === 'WARNING').length;
      const overallStatus: ComponentHealthState =
        criticalCount > 0 ? 'CRITICAL' : warningCount > 0 ? 'WARNING' : 'HEALTHY';

      res.json({
        checkedAt,
        overallStatus,
        summary: {
          totalChecks: components.length,
          healthyCount: components.filter((c) => c.status === 'HEALTHY').length,
          warningCount,
          criticalCount,
          unknownCount: components.filter((c) => c.status === 'UNKNOWN').length,
          notConfiguredCount: components.filter((c) => c.status === 'NOT_CONFIGURED').length,
        },
        components,
        readOnly: true,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// Phase 5 & IW-07: Backup & Recovery Status Center (ADMIN Only — Read-Only, Honest Verification, Zero Auto-Restore)
settingsRouter.get(
  '/backup-recovery/status',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const report = await inspectBackupAndRecoveryStatus();
      res.json({
        ...report,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// SAM-DEV V1.4 — Independent SAM-MONITOR & Central System Management APIs
// ============================================================================

async function authorizeSamMonitorAccess(req: Request, res: Response, next: () => void): Promise<void> {
  const configuredToken = process.env.SAM_MONITOR_SHARED_TOKEN?.trim() || '';
  const xMonitorToken =
    typeof req.headers['x-sam-monitor-token'] === 'string'
      ? req.headers['x-sam-monitor-token'].trim()
      : '';
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
  const presentedMonitorToken = xMonitorToken || bearerToken;

  if (configuredToken.length >= 16 && presentedMonitorToken) {
    const expectedBuf = Buffer.from(configuredToken, 'utf8');
    const presentedBuf = Buffer.from(presentedMonitorToken, 'utf8');
    if (expectedBuf.length === presentedBuf.length && crypto.timingSafeEqual(expectedBuf, presentedBuf)) {
      next();
      return;
    }
    const looksLikeJwt = !xMonitorToken && bearerToken.split('.').length === 3;
    if (!looksLikeJwt) {
      res.status(401).json({
        error: 'INVALID_SAM_MONITOR_TOKEN',
        message: 'SAM_MONITOR_SHARED_TOKEN ไม่ถูกต้อง',
        requestId: req.requestId,
      });
      return;
    }
  }

  requireAuth(req, res, () => {
    requireRoles('ADMIN')(req, res, next);
  });
}

async function buildSamMonitorSnapshotPayload() {
  const checkedAt = new Date().toISOString();
  const central = loadCentralConfiguration();
  const cfg = loadConfig();
  const errors: string[] = [];

  // 1. Database Connectivity & Latency (Fail-Soft)
  let dbConnected = false;
  let dbLatencyMs: number | null = null;
  try {
    const startMs = Date.now();
    await dbQuery('SELECT 1 AS ok');
    dbLatencyMs = Date.now() - startMs;
    dbConnected = true;
  } catch (err: unknown) {
    errors.push(`DB_UNAVAILABLE: ${err instanceof Error ? err.message : 'Database connection failed'}`);
  }

  // 2. Worker Heartbeat & Queue
  let workerHeartbeat: ReturnType<typeof getUpdateWorkerHeartbeatStatus> | null = null;
  let updateQueue: ReturnType<typeof getDeployQueueSummary> | null = null;
  try {
    workerHeartbeat = getUpdateWorkerHeartbeatStatus();
    updateQueue = getDeployQueueSummary();
  } catch (err: unknown) {
    errors.push(`WORKER_STATUS_ERROR: ${err instanceof Error ? err.message : 'Unavailable'}`);
  }

  // 3. Installed Version & Latest Update History
  const installedRelease = getInstalledReleaseMetadata();
  let lastUpdateRecord: Record<string, unknown> | null = null;
  try {
    const rows = await dbQuery<Record<string, unknown>>(
      'SELECT id, status, release_version, commit_sha, action_type, executed_at FROM deployment_history ORDER BY id DESC LIMIT 1'
    );
    lastUpdateRecord = rows[0] || null;
  } catch {
    lastUpdateRecord = null;
  }

  // 4. Backup Status
  let backupInventory: ReturnType<typeof listUnifiedBackups> | null = null;
  let backupReadiness: Awaited<ReturnType<typeof inspectBackupAndRecoveryStatus>> | null = null;
  try {
    backupInventory = listUnifiedBackups();
    backupReadiness = await inspectBackupAndRecoveryStatus();
  } catch (err: unknown) {
    errors.push(`BACKUP_INSPECT_ERROR: ${err instanceof Error ? err.message : 'Unavailable'}`);
  }

  // 5. Disk Free Space
  let diskFreeBytes: number | null = null;
  let diskTotalBytes: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const targetDir = fs.existsSync(central.applicationRoot) ? central.applicationRoot : process.cwd();
      const statfs = fs.statfsSync(targetDir);
      diskFreeBytes = Number(statfs.bavail) * Number(statfs.bsize);
      diskTotalBytes = Number(statfs.blocks) * Number(statfs.bsize);
    }
  } catch {
    diskFreeBytes = null;
  }

  // 6. Scanner & Automation Summary
  const scannerScheduler = getScannerSchedulerStatus();
  let automationSummary: ReturnType<typeof getAutomationSummary> | null = null;
  try {
    automationSummary = getAutomationSummary();
  } catch {
    automationSummary = null;
  }

  // Health Score Calculation (0-100)
  let healthScore = 100;
  if (!dbConnected) healthScore -= 45;
  if (!central.validation.valid) healthScore -= 20;
  if (workerHeartbeat && !workerHeartbeat.workerOnline && workerHeartbeat.workerStatus !== 'STANDBY_ON_DEMAND') {
    healthScore -= 15;
  }
  if (backupReadiness?.databaseBackups.recoveryReadiness === 'CHECKSUM_MISMATCH') {
    healthScore -= 20;
  } else if (backupReadiness?.databaseBackups.isOutdated) {
    healthScore -= 10;
  }
  if (automationSummary && !automationSummary.persistenceHealth.healthy) {
    healthScore -= 15;
  }
  healthScore = Math.max(0, Math.min(100, healthScore));

  return {
    standard: 'SAM-DEV V1.4',
    applicationId: 'sam-att-v2-standalone',
    serviceName: central.domains.server.windowsServiceName,
    independentEndpoint: true,
    checkedAt,
    overallStatus: healthScore >= 80 ? 'HEALTHY' : healthScore >= 50 ? 'WARNING' : 'CRITICAL',
    healthScore,
    application: {
      name: central.applicationName,
      version: installedRelease.version,
      releaseId: installedRelease.releaseId,
      commitShort: installedRelease.commitShort,
      layoutMode: central.layoutMode,
      applicationRoot: central.applicationRoot,
      httpsPort: cfg.port,
      uptimeSeconds: Math.floor(process.uptime()),
    },
    runtime: {
      activeNodeVersion: central.privateRuntime.activeNodeVersion,
      nodeVersionCompatible: central.privateRuntime.nodeVersionCompatible,
      privateRuntimePresent: central.privateRuntime.privateRuntimePresent,
      privateNodePath: central.privateRuntime.privateNodePath,
      scannerSyncCliPresent: central.privateRuntime.scannerSyncCliPresent,
      scannerTimeCliPresent: central.privateRuntime.scannerTimeCliPresent,
    },
    database: {
      connected: dbConnected,
      engine: cfg.dbEngine,
      latencyMs: dbLatencyMs,
    },
    worker: {
      heartbeat: workerHeartbeat,
      queue: updateQueue,
    },
    storage: {
      diskFreeBytes,
      diskTotalBytes,
      diskFreeGb: diskFreeBytes !== null ? Number((diskFreeBytes / (1024 ** 3)).toFixed(2)) : null,
    },
    backup: {
      encryptionEnabled: central.domains.backup.encryptionEnabled,
      encryptionKeyConfigured: central.domains.backup.encryptionKeyConfigured,
      inventoryCounts: backupInventory?.counts ?? null,
      databaseReadiness: backupReadiness?.databaseBackups.recoveryReadiness ?? 'UNKNOWN',
      latestBackupAgeHours: backupReadiness?.databaseBackups.latestFileAgeHours ?? null,
    },
    scanner: {
      syncEnabled: cfg.scanner.syncEnabled,
      autoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
      schedulerRunning: scannerScheduler.syncCurrentlyRunning,
      lastRunAt: scannerScheduler.lastSyncAt,
    },
    automation: automationSummary
      ? {
          persistenceHealthy: automationSummary.persistenceHealth.healthy,
          enabledRulesCount: automationSummary.enabledRulesCount,
          runningCount: automationSummary.runningCount,
          failedCount: automationSummary.failedCount,
        }
      : null,
    lastUpdate: lastUpdateRecord,
    errorCount: errors.length,
    errors,
  };
}

settingsRouter.get(
  '/monitoring/sam-monitor',
  (req, res, next) => {
    void authorizeSamMonitorAccess(req, res, next);
  },
  async (req, res, next) => {
    try {
      const payload = await buildSamMonitorSnapshotPayload();
      res.json({
        ...payload,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/management/overview',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const central = loadCentralConfiguration();
      const samMonitor = await buildSamMonitorSnapshotPayload();
      const backups = listUnifiedBackups();
      const localPackages = listLocalDownloadPackages();
      const migrationPlan = buildLegacyToUnifiedMigrationPlan({
        targetRoot: central.applicationRoot,
      });

      res.json({
        standard: 'SAM-DEV V1.4',
        checkedAt: new Date().toISOString(),
        centralConfig: central,
        samMonitor,
        backups,
        localPackages,
        migration: migrationPlan,
        canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/management/config',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res) => {
    const central = loadCentralConfiguration();
    res.json({
      ...central,
      requestId: req.requestId,
    });
  }
);

settingsRouter.patch(
  '/management/config',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const csrfCheck = validateSameOriginForMutation(req);
      if (!csrfCheck.ok) {
        res.status(403).json({
          error: csrfCheck.errorCode,
          message: csrfCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      // Explicitly reject secret mutations or autoUpdate=true via web config endpoint
      for (const forbiddenKey of ['JWT_SECRET', 'DB_PASSWORD', 'GITHUB_TOKEN', 'password', 'secrets', 'autoUpdate']) {
        if (forbiddenKey in body) {
          res.status(403).json({
            error: 'SECRET_OR_POLICY_MUTATION_FORBIDDEN',
            message: `ไม่อนุญาตให้แก้ไขฟิลด์ '${forbiddenKey}' ผ่าน Management Config API`,
            requestId: req.requestId,
          });
          return;
        }
      }

      const patch: Parameters<typeof saveNonSecretCentralConfig>[1] = {};
      if (body.backup && typeof body.backup === 'object' && !Array.isArray(body.backup)) {
        const b = body.backup as Record<string, unknown>;
        patch.backup = {};
        if (typeof b.retentionCount === 'number' && Number.isFinite(b.retentionCount)) {
          patch.backup.retentionCount = Math.max(1, Math.min(365, Math.round(b.retentionCount)));
        }
        if (typeof b.externalDestination === 'string') {
          if (b.externalDestination.includes('..') || b.externalDestination.includes('\0')) {
            res.status(400).json({
              error: 'INVALID_EXTERNAL_BACKUP_PATH',
              message: 'เส้นทางปลายทางสำรองข้อมูลภายนอกไม่ถูกต้อง',
              requestId: req.requestId,
            });
            return;
          }
          patch.backup.externalDestination = b.externalDestination.trim();
        }
        if (typeof b.encryptionEnabled === 'boolean') {
          patch.backup.encryptionEnabled = b.encryptionEnabled;
        }
      }

      if (body.monitoring && typeof body.monitoring === 'object' && !Array.isArray(body.monitoring)) {
        const m = body.monitoring as Record<string, unknown>;
        if (typeof m.samMonitorEnabled === 'boolean') {
          patch.monitoring = { samMonitorEnabled: m.samMonitorEnabled };
        }
      }

      if (body.logging && typeof body.logging === 'object' && !Array.isArray(body.logging)) {
        const l = body.logging as Record<string, unknown>;
        patch.logging = {};
        if (l.level === 'info' || l.level === 'warn' || l.level === 'error' || l.level === 'debug') {
          patch.logging.level = l.level;
        }
        if (typeof l.retentionDays === 'number' && Number.isFinite(l.retentionDays)) {
          patch.logging.retentionDays = Math.max(7, Math.min(365, Math.round(l.retentionDays)));
        }
      }

      const paths = resolveUnifiedRootPaths();
      const saved = saveNonSecretCentralConfig(paths.configDir, patch);
      const updated = loadCentralConfiguration();

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'MANAGEMENT_CONFIG_UPDATED',
        targetType: 'CENTRAL_CONFIG',
        targetId: saved.configPath,
        result: 'SUCCESS',
        detail: { patch },
      });

      res.json({
        saved,
        config: updated,
        requestId: req.requestId,
      });
    } catch (err) {
      next(err);
    }
  }
);

settingsRouter.get(
  '/management/packages/local',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res) => {
    const catalog = listLocalDownloadPackages();
    res.json({
      ...catalog,
      canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
      requestId: req.requestId,
    });
  }
);

settingsRouter.post(
  '/management/packages/inspect',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res, next) => {
    try {
      const fileName = String(req.body?.fileName || '').trim();
      const mode = req.body?.mode === 'ZIP_UPLOAD' ? 'ZIP_UPLOAD' : 'LOCAL_PACKAGE';
      if (!fileName) {
        res.status(400).json({
          error: 'MISSING_PACKAGE_FILENAME',
          message: 'กรุณาระบุชื่อไฟล์แพ็กเกจ .zip ที่ต้องการตรวจสอบ',
          requestId: req.requestId,
        });
        return;
      }
      const inspection = inspectUpdatePackageFile({
        packagePath: fileName,
        mode,
      });
      res.json({
        inspection,
        canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/packages/upload',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const csrfCheck = validateSameOriginForMutation(req);
      if (!csrfCheck.ok) {
        res.status(403).json({
          error: csrfCheck.errorCode,
          message: csrfCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const fileName = String(req.body?.fileName || '').trim();
      const zipBase64 = String(req.body?.zipBase64 || '').trim();
      if (!fileName || !zipBase64) {
        res.status(400).json({
          error: 'MISSING_UPLOAD_PAYLOAD',
          message: 'กรุณาแนบ fileName และ zipBase64 ของไฟล์แพ็กเกจ .zip',
          requestId: req.requestId,
        });
        return;
      }

      const cleanB64 = zipBase64.replace(/^data:[^;]+;base64,/, '');
      const zipBuffer = Buffer.from(cleanB64, 'base64');
      if (zipBuffer.length < 22) {
        res.status(400).json({
          error: 'INVALID_ZIP_ARCHIVE',
          message: 'ไฟล์ที่อัปโหลดไม่ใช่ไฟล์ .zip ที่สมบูรณ์',
          requestId: req.requestId,
        });
        return;
      }

      const result = storeUploadedZipPackage({
        originalFileName: fileName,
        zipBuffer,
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'UPDATE_PACKAGE_UPLOADED',
        targetType: 'DEPLOYMENT_PACKAGE',
        targetId: result.fileName,
        result: result.inspection.valid ? 'SUCCESS' : 'FAILURE',
        errorCode: result.inspection.valid ? null : result.inspection.errors[0]?.code || 'PACKAGE_REJECTED',
        detail: {
          archiveSha256: result.inspection.archiveSha256,
          trustAnchorStatus: result.inspection.trustAnchorStatus,
          valid: result.inspection.valid,
        },
      });

      if (!result.inspection.valid) {
        res.status(400).json({
          error: result.inspection.errors[0]?.code || 'PACKAGE_VERIFICATION_FAILED',
          message: result.inspection.errors[0]?.messageThai || 'แพ็กเกจไม่ผ่านการตรวจสอบความปลอดภัย',
          inspection: result.inspection,
          requestId: req.requestId,
        });
        return;
      }

      res.status(201).json({
        fileName: result.fileName,
        inspection: result.inspection,
        canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/packages/upload-stream',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const csrfCheck = validateSameOriginForMutation(req);
      if (!csrfCheck.ok) {
        res.status(403).json({
          error: csrfCheck.errorCode,
          message: csrfCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const rawHeaderFileName = req.headers['x-package-filename'];
      const fileName = String(
        (Array.isArray(rawHeaderFileName) ? rawHeaderFileName[0] : rawHeaderFileName) ||
          req.query?.fileName ||
          ''
      ).trim();

      if (!fileName) {
        res.status(400).json({
          error: 'MISSING_UPLOAD_FILENAME',
          message: 'กรุณาระบุชื่อไฟล์แพ็กเกจผ่าน Header X-Package-Filename หรือ query fileName',
          requestId: req.requestId,
        });
        return;
      }

      const centralCfg = loadCentralConfiguration();
      const maxUploadBytes = centralCfg.domains.update.maxUploadMb * 1024 * 1024;
      const contentLenHeader = Number(req.headers['content-length'] || 0);
      if (Number.isFinite(contentLenHeader) && contentLenHeader > maxUploadBytes) {
        res.status(413).json({
          error: 'ZIP_TOO_LARGE',
          message: `ขนาดไฟล์เกินขีดจำกัดสูงสุด (${centralCfg.domains.update.maxUploadMb} MB)`,
          requestId: req.requestId,
        });
        return;
      }

      const result = await storeUploadedZipStream({
        originalFileName: fileName,
        stream: req,
        maxBytes: maxUploadBytes,
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'UPDATE_PACKAGE_STREAM_UPLOADED',
        targetType: 'DEPLOYMENT_PACKAGE',
        targetId: result.fileName,
        result: result.inspection.valid ? 'SUCCESS' : 'FAILURE',
        errorCode: result.inspection.valid ? null : result.inspection.errors[0]?.code || 'PACKAGE_REJECTED',
        detail: {
          bytesWritten: result.bytesWritten,
          archiveSha256: result.streamSha256,
          trustAnchorStatus: result.inspection.trustAnchorStatus,
          valid: result.inspection.valid,
        },
      });

      if (!result.inspection.valid) {
        res.status(400).json({
          error: result.inspection.errors[0]?.code || 'PACKAGE_VERIFICATION_FAILED',
          message: result.inspection.errors[0]?.messageThai || 'แพ็กเกจไม่ผ่านการตรวจสอบความปลอดภัย',
          inspection: result.inspection,
          requestId: req.requestId,
        });
        return;
      }

      res.status(201).json({
        fileName: result.fileName,
        bytesWritten: result.bytesWritten,
        streamSha256: result.streamSha256,
        inspection: result.inspection,
        canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/releases/promote',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const csrfCheck = validateSameOriginForMutation(req);
      if (!csrfCheck.ok) {
        res.status(403).json({
          error: csrfCheck.errorCode,
          message: csrfCheck.message,
          requestId: req.requestId,
        });
        return;
      }

      const releaseId = String(req.body?.releaseId || '').trim();
      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'PROMOTE_APPROVED_RELEASE',
        targetType: 'RELEASE_POLICY',
        targetId: releaseId || 'approved-releases',
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          error: reauth.errorCode,
          message: reauth.message,
          requestId: req.requestId,
        });
        return;
      }

      if (process.env.SAM_ATT_ENFORCE_POLICY_READONLY === 'true') {
        res.status(403).json({
          error: 'POLICY_READ_ONLY_FOR_WEB_SERVICE',
          message:
            'POLICY_READ_ONLY_FOR_WEB_SERVICE: บัญชีเว็บเซอร์วิสไม่มีสิทธิ์แก้ไข Update\\Policy\\approved-releases.json กรุณาอนุมัติรุ่นผ่านสิทธิ์ Administrator บนเซิร์ฟเวอร์',
          requestId: req.requestId,
        });
        return;
      }

      const promoted = promoteVerifiedReleaseToPolicy({
        releaseId,
        version: String(req.body?.version || '').trim(),
        releaseTag: req.body?.releaseTag ? String(req.body.releaseTag).trim() : undefined,
        commitSha: String(req.body?.commitSha || '').trim(),
        artifactSha256: String(req.body?.artifactSha256 || '').trim(),
        provenance: String(req.body?.provenance || '').trim(),
        notes: req.body?.notes ? String(req.body.notes).trim() : undefined,
        promotedBy: req.user!.username,
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'APPROVED_RELEASE_PROMOTED',
        targetType: 'RELEASE_POLICY',
        targetId: promoted.promotedEntry.id,
        result: 'SUCCESS',
        detail: {
          version: promoted.promotedEntry.version,
          commitSha: promoted.promotedEntry.commitSha,
          artifactSha256: promoted.promotedEntry.artifactSha256,
          provenance: promoted.promotedEntry.provenance,
          autoUpdate: false,
        },
      });

      res.status(200).json({
        promoted: promoted.promotedEntry,
        totalApprovedCount: promoted.totalApprovedCount,
        autoUpdate: false,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
        res.status(403).json({
          error: 'POLICY_READ_ONLY_FOR_WEB_SERVICE',
          message:
            'POLICY_READ_ONLY_FOR_WEB_SERVICE: ไฟล์ Update\\Policy\\approved-releases.json ถูกล็อกสิทธิ์อ่านอย่างเดียวสำหรับ Web Service ตามหลัก Least Privilege — กรุณาอัปเดตไฟล์ผ่านสิทธิ์ Administrator บนเซิร์ฟเวอร์',
          requestId: req.requestId,
        });
        return;
      }
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/packages/request-install',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const csrfCheck = validateSameOriginForMutation(req);
      if (!csrfCheck.ok) {
        res.status(403).json({
          error: csrfCheck.errorCode,
          message: csrfCheck.message,
          requestId: req.requestId,
        });
        return;
      }
      if (!enforceWebUpdateEnabledGate(req, res)) {
        return;
      }

      const fileNameForAudit = String(req.body?.fileName || '').trim() || 'package';
      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: 'UNIVERSAL_PACKAGE_INSTALL',
        targetType: 'DEPLOYMENT_PACKAGE',
        targetId: fileNameForAudit,
        confirmPassword: req.body?.confirmPassword ?? req.body?.adminPassword,
        impactAcknowledged: req.body?.impactAcknowledged,
      });
      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          error: reauth.errorCode,
          message: reauth.message,
          requestId: req.requestId,
        });
        return;
      }

      const fileName = String(req.body?.fileName || '').trim();
      const mode = req.body?.mode === 'ZIP_UPLOAD' ? 'ZIP_UPLOAD' : 'LOCAL_PACKAGE';
      if (!fileName) {
        res.status(400).json({
          error: 'MISSING_PACKAGE_FILENAME',
          message: 'กรุณาระบุชื่อไฟล์แพ็กเกจที่ผ่านการตรวจสอบแล้ว',
          requestId: req.requestId,
        });
        return;
      }

      // Verify package integrity and Detached Trust Anchor BEFORE worker readiness check
      // so untrusted/tampered packages always return explicit verification errors rather than being masked
      const preInspection = inspectUpdatePackageFile({
        packagePath: fileName,
        mode,
      });
      if (!preInspection.valid || !preInspection.approvedReleaseMatch) {
        const primaryErr = preInspection.errors[0] || {
          code: 'PACKAGE_VERIFICATION_FAILED',
          messageThai: 'แพ็กเกจไม่ผ่านการตรวจสอบความถูกต้องและความน่าเชื่อถือ',
        };
        res.status(403).json({
          error: primaryErr.code,
          message: primaryErr.messageThai,
          inspection: preInspection,
          requestId: req.requestId,
        });
        return;
      }

      const workerHb = getUpdateWorkerHeartbeatStatus();
      const requireOnlineWorker =
        process.platform === 'win32' ||
        loadConfig().nodeEnv === 'production' ||
        process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT === 'true' ||
        fs.existsSync(workerHb.heartbeatPath) ||
        workerHb.interruptedProcessingCount > 0;
      if (workerHb.interruptedProcessingCount > 0) {
        res.status(409).json({
          status: 'FAILED',
          error: 'WORKER_INTERRUPTED_RECOVERY_REQUIRED',
          workerHeartbeat: workerHb,
          message: `ตรวจพบคำขอที่ถูกขัดจังหวะค้างอยู่ใน processing/ (${workerHb.interruptedProcessingCount} รายการ) กรุณาให้ Worker หรือผู้ดูแลระบบกู้คืนก่อน`,
          requestId: req.requestId,
        });
        return;
      }
      if (requireOnlineWorker && !workerHb.workerOnline) {
        res.status(409).json({
          status: 'FAILED',
          error: 'UPDATE_WORKER_OFFLINE',
          workerHeartbeat: workerHb,
          message: `Update Worker (SamAttUpdateWorker) ไม่พร้อมทำงาน (${workerHb.reasonCode}: ${workerHb.messageThai})`,
          requestId: req.requestId,
        });
        return;
      }

      const queued = enqueueUniversalPackageUpdate({
        mode,
        packageFileName: fileName,
        requestedBy: req.user!.username,
      });

      const triggerResult = triggerWindowsUpdateWorkerNonBlocking();

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'UNIVERSAL_PACKAGE_UPDATE_QUEUED',
        targetType: 'DEPLOYMENT_PACKAGE',
        targetId: queued.requestId,
        result: 'SUCCESS',
        detail: {
          mode,
          fileName,
          jobId: queued.jobId,
          archiveSha256: queued.inspection.archiveSha256,
          trustAnchorStatus: queued.inspection.trustAnchorStatus,
          workerTrigger: triggerResult.method,
        },
      });

      res.status(202).json({
        status: 'PENDING',
        detached: true,
        mode,
        jobId: queued.jobId,
        requestId: queued.requestId,
        inspection: queued.inspection,
        workerTrigger: triggerResult,
        canonical21UpdateSteps: CANONICAL_21_UPDATE_STEPS,
        message: 'ส่งคำขอติดตั้งแพ็กเกจเข้าสู่คิว Update Worker เรียบร้อยแล้ว',
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/backup/verify',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res, next) => {
    try {
      const archiveRelativePath = String(req.body?.archiveRelativePath || '').trim();
      if (!archiveRelativePath) {
        res.status(400).json({
          error: 'MISSING_ARCHIVE_PATH',
          message: 'กรุณาระบุไฟล์สำรองที่ต้องการตรวจสอบ',
          requestId: req.requestId,
        });
        return;
      }
      const report = verifyBackupArchiveFile({ archiveRelativePath });
      res.json({
        ...report,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.post(
  '/management/restore/preview',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res, next) => {
    try {
      const archiveRelativePath = String(req.body?.archiveRelativePath || '').trim();
      const rawMode = String(req.body?.mode || 'RestoreFull').trim();
      const allowedModes = new Set([
        'RestoreApplication',
        'RestoreConfig',
        'RestoreDatabase',
        'RestoreFull',
        'Rollback',
      ]);
      const mode = (allowedModes.has(rawMode) ? rawMode : 'RestoreFull') as
        | 'RestoreApplication'
        | 'RestoreConfig'
        | 'RestoreDatabase'
        | 'RestoreFull'
        | 'Rollback';

      if (!archiveRelativePath) {
        res.status(400).json({
          error: 'MISSING_ARCHIVE_PATH',
          message: 'กรุณาระบุไฟล์สำรองสำหรับจำลองขั้นตอน Restore Preview',
          requestId: req.requestId,
        });
        return;
      }

      const preview = previewRestorePlan({ archiveRelativePath, mode });
      res.json({
        ...preview,
        requestId: req.requestId,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (code && statusCode) {
        res.status(statusCode).json({
          error: code,
          message: err instanceof Error ? err.message : code,
          requestId: req.requestId,
        });
        return;
      }
      next(err);
    }
  }
);

settingsRouter.get(
  '/management/migration/status',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res) => {
    const paths = resolveUnifiedRootPaths();
    const discovery = discoverLegacyMultiRoots();
    res.json({
      standard: 'SAM-DEV V1.4',
      layoutMode: paths.layoutMode,
      applicationRoot: paths.applicationRoot,
      discovery,
      requestId: req.requestId,
    });
  }
);

settingsRouter.post(
  '/management/migration/plan',
  requireAuth,
  requireRoles('ADMIN'),
  (req, res) => {
    const targetRoot =
      typeof req.body?.targetRoot === 'string' && req.body.targetRoot.trim()
        ? req.body.targetRoot.trim()
        : undefined;
    const plan = buildLegacyToUnifiedMigrationPlan({ targetRoot });
    res.json({
      ...plan,
      requestId: req.requestId,
    });
  }
);




