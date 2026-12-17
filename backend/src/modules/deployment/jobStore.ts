/**
 * ============================================================================
 * Persistent Disk Job Store & Lock Manager สำหรับ Application-Only Updater
 * ไฟล์: backend/src/modules/deployment/jobStore.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - จัดเก็บสถานะงานอัปเดต/ย้อนกลับ Application ลงดิสก์ (logs/deploy_jobs/job_<id>.json และ latest_job.json)
 *   เพื่อให้สถานะ 8 ขั้นตอนรอดชีวิตข้ามการรีสตาร์ทโปรเซส Sam_Att (Node.js / WinSW)
 * - จัดการไฟล์ Lock (deploy_active.lock) พร้อมตรวจ PID liveness และ stale timeout ป้องกันการกดซ้อนและการค้างถาวร
 * - ปกปิด Token/Password/Secret ทุกครั้งก่อนคืนค่า Log Tail หรือบันทึกลงฐานข้อมูล
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { isAutomatedTestRuntime, loadConfig } from '../../config/env.ts';
import { dbExecute } from '../../database/adapter.ts';
import { writeAuditLog } from '../audit/service.ts';
import { sanitizeDeploymentLog } from './githubUpdateCenter.ts';
import {
  assertNoReparsePoint,
  assertPathConfinedInside,
  compareSchemaVersions,
  loadApprovedReleasePolicy,
  type ApprovedReleasePolicyStatus,
} from './releasePolicy.ts';
import { verifyBackupSnapshotIntegrity } from './isolatedStaging.ts';

export type PersistentDeployJobType = 'APP_UPDATE' | 'APP_ROLLBACK';
export type PersistentDeployJobStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'ROLLED_BACK'
  | 'NO_CHANGES';
export type PersistentStepStatus = 'PENDING' | 'RUNNING' | 'PASS' | 'FAIL' | 'SKIP';

export interface PersistentDeployStep {
  stepNumber: number;
  key: string;
  name: string;
  labelThai: string;
  status: PersistentStepStatus;
  detail: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface PersistentDeployJob {
  jobId: string;
  jobType: PersistentDeployJobType;
  status: PersistentDeployJobStatus;
  actorUsername: string;
  startedAt: string;
  updatedAt: string;
  completedAt: string | null;
  pid: number | null;
  currentStepNumber: number;
  currentStepName: string;
  currentStepLabelThai: string;
  progressPercent: number;
  commitBefore: string | null;
  targetCommit: string | null;
  commitAfter: string | null;
  snapshotDir: string | null;
  npmCiExecuted: boolean | null;
  npmCiReason: string | null;
  rolledBack: boolean;
  rollbackSnapshotDir: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  historyRecorded: boolean;
  logFilePath: string | null;
  logTail: string[];
  steps: PersistentDeployStep[];
}

export interface DeployLockInfo {
  locked: boolean;
  acquired?: boolean;
  staleCleaned: boolean;
  lockFilePath: string;
  jobId: string | null;
  pid: number | null;
  startedAt: string | null;
  actorUsername: string | null;
}

export interface AppSnapshotSummary {
  snapshotName: string;
  snapshotDir: string;
  commitBefore: string | null;
  commitSha?: string | null;
  version?: string | null;
  releaseId?: string | null;
  createdAt: string | null;
  hasDist: boolean;
  lockfileHash: string | null;
  fileCount?: number;
  integrityStatus?: 'VERIFIED' | 'INVALID';
  integrityError?: string | null;
  isLastKnownGood?: boolean;
  rollbackApproved?: boolean;
  minSchemaVersion?: string | null;
  dbCompatible?: boolean;
  rollbackEligible?: boolean;
  ineligibleReason?: string | null;
}

export interface Canonical9StageItem {
  stageNumber: number;
  key: string;
  labelThai: string;
  status: PersistentStepStatus;
}

const DEFAULT_LOCK_STALE_MS = 30 * 60 * 1000;

export const CANONICAL_9_STAGES_THAI: Array<{ stageNumber: number; key: string; labelThai: string }> = [
  { stageNumber: 1, key: 'READINESS_CHECK', labelThai: 'ตรวจสอบความพร้อมก่อนอัปเดต' },
  { stageNumber: 2, key: 'DOWNLOAD_VERIFY', labelThai: 'ดาวน์โหลดและตรวจสอบความถูกต้องของชุดติดตั้ง' },
  { stageNumber: 3, key: 'ISOLATED_STAGE', labelThai: 'เตรียมไฟล์ในพื้นที่ Staging แยกส่วน' },
  { stageNumber: 4, key: 'DB_COMPATIBILITY', labelThai: 'ตรวจสอบความเข้ากันได้ของฐานข้อมูล' },
  { stageNumber: 5, key: 'BACKUP_VERIFY', labelThai: 'สำรองข้อมูลและตรวจสอบความสมบูรณ์ของ Backup' },
  { stageNumber: 6, key: 'STOP_SERVICE', labelThai: 'หยุดบริการ Sam_Att ชั่วคราว' },
  { stageNumber: 7, key: 'ACTIVATE_START', labelThai: 'ติดตั้งเวอร์ชันใหม่และเริ่มบริการ' },
  { stageNumber: 8, key: 'HEALTH_VERIFICATION', labelThai: 'ตรวจสอบสุขภาพระบบหลังอัปเดต' },
  { stageNumber: 9, key: 'FINALIZE', labelThai: 'เสร็จสมบูรณ์ หรือย้อนกลับอัตโนมัติหากไม่ผ่านการตรวจสอบ' },
];

export function mapJobToCanonical9Stages(job: PersistentDeployJob | null): Canonical9StageItem[] {
  if (!job) {
    return CANONICAL_9_STAGES_THAI.map((s) => ({ ...s, status: 'PENDING' }));
  }
  const stepTo9Map: Record<number, number> = {
    1: 1,
    2: 2,
    3: 5,
    4: 3,
    5: 4,
    6: 7,
    7: 8,
    8: 9,
  };
  const currentStage9 =
    job.status === 'SUCCESS' || job.status === 'NO_CHANGES'
      ? 9
      : stepTo9Map[job.currentStepNumber] || Math.min(9, Math.max(1, job.currentStepNumber));

  return CANONICAL_9_STAGES_THAI.map((stage) => {
    if (job.status === 'SUCCESS' || job.status === 'NO_CHANGES') {
      return { ...stage, status: 'PASS' };
    }
    if (job.status === 'FAILED' || job.status === 'ROLLED_BACK') {
      if (stage.stageNumber < currentStage9) return { ...stage, status: 'PASS' };
      if (stage.stageNumber === currentStage9) return { ...stage, status: 'FAIL' };
      return { ...stage, status: 'SKIP' };
    }
    if (stage.stageNumber < currentStage9) return { ...stage, status: 'PASS' };
    if (stage.stageNumber === currentStage9) {
      return { ...stage, status: job.status === 'RUNNING' ? 'RUNNING' : 'PENDING' };
    }
    return { ...stage, status: 'PENDING' };
  });
}

export const CANONICAL_8_STEPS: Array<{ stepNumber: number; key: string; name: string; labelThai: string }> = [
  { stepNumber: 1, key: 'PREFLIGHT', name: 'Preflight Check', labelThai: 'ตรวจสอบความพร้อมก่อนอัปเดต' },
  { stepNumber: 2, key: 'VERSION_CHECK', name: 'Version Check', labelThai: 'ตรวจสอบเวอร์ชันจาก GitHub' },
  { stepNumber: 3, key: 'PREPARE_SNAPSHOT', name: 'Prepare Snapshot', labelThai: 'เตรียมสำรองสถานะ Application นอก Git Repo' },
  { stepNumber: 4, key: 'UPDATE_SOURCE_DEPS', name: 'Update Source & Deps', labelThai: 'ดึงซอร์สโค้ดและจัดการ Dependencies' },
  { stepNumber: 5, key: 'CHECK_BUILD', name: 'Check & Build', labelThai: 'ตรวจสอบ TypeScript และ Build' },
  { stepNumber: 6, key: 'RESTART_APP', name: 'Restart Application', labelThai: 'รีสตาร์ทบริการ Sam_Att บนพอร์ต 4101' },
  { stepNumber: 7, key: 'HEALTH_CHECK', name: 'Health Check', labelThai: 'ตรวจสอบความพร้อม Frontend / API / MySQL' },
  { stepNumber: 8, key: 'FINAL_REPORT', name: 'Final Report', labelThai: 'สรุปผลการอัปเดต' },
];

export const CANONICAL_ROLLBACK_STEPS: Array<{ stepNumber: number; key: string; name: string; labelThai: string }> = [
  { stepNumber: 1, key: 'ROLLBACK_VALIDATE', name: 'Validate Snapshot', labelThai: 'ตรวจสอบ Snapshot และสิทธิ์ Application Rollback' },
  { stepNumber: 2, key: 'ROLLBACK_STOP', name: 'Stop Sam_Att Process', labelThai: 'หยุดโปรเซส Sam_Att เดิมอย่างปลอดภัย' },
  { stepNumber: 3, key: 'ROLLBACK_RESTORE', name: 'Restore Source & Dist', labelThai: 'ย้อนซอร์สโค้ด (git reset --keep) และไฟล์ Build เดิม' },
  { stepNumber: 4, key: 'ROLLBACK_RESTART', name: 'Restart Sam_Att Process', labelThai: 'เริ่มต้นบริการ Sam_Att บนพอร์ต 4101 ใหม่' },
  { stepNumber: 5, key: 'ROLLBACK_HEALTH', name: 'Health Check & Report', labelThai: 'ตรวจสอบ Health Check หลังย้อนกลับ' },
];

export function createInitialSteps(jobType: PersistentDeployJobType = 'APP_UPDATE'): PersistentDeployStep[] {
  const template = jobType === 'APP_ROLLBACK' ? CANONICAL_ROLLBACK_STEPS : CANONICAL_8_STEPS;
  return template.map((s) => ({
    stepNumber: s.stepNumber,
    key: s.key,
    name: s.name,
    labelThai: s.labelThai,
    status: 'PENDING',
    detail: null,
    startedAt: null,
    completedAt: null,
  }));
}

function resolveDeployJobsDirPath(): string {
  const custom = process.env.SAM_ATT_DEPLOY_JOBS_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  const cfg = loadConfig();
  if (!isAutomatedTestRuntime() && (cfg.nodeEnv === 'production' || fs.existsSync(cfg.paths.deploymentsDir))) {
    const joinFn = /^[A-Za-z]:\\/.test(cfg.paths.deploymentsDir) ? path.win32.join : path.join;
    return joinFn(cfg.paths.deploymentsDir, 'state', 'deploy_jobs');
  }
  return path.resolve(process.cwd(), 'logs', 'deploy_jobs');
}

export function getDeployJobsDir(): string {
  const dir = resolveDeployJobsDirPath();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  assertNoReparsePoint(dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  return dir;
}

function resolveWebSubmissionsDirPath(): string {
  const custom = process.env.SAM_ATT_WEB_SUBMISSIONS_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  const jobsDir = process.env.SAM_ATT_DEPLOY_JOBS_DIR?.trim();
  if (jobsDir) {
    return path.join(path.dirname(path.resolve(jobsDir)), 'web_submissions');
  }
  const cfg = loadConfig();
  if (!isAutomatedTestRuntime() && (cfg.nodeEnv === 'production' || fs.existsSync(cfg.paths.deploymentsDir))) {
    const joinFn = /^[A-Za-z]:\\/.test(cfg.paths.deploymentsDir) ? path.win32.join : path.join;
    return joinFn(cfg.paths.deploymentsDir, 'state', 'web_submissions');
  }
  return path.resolve(process.cwd(), 'logs', 'web_submissions');
}

export function resolveWebSubmissionsDir(): string {
  const dir = resolveWebSubmissionsDirPath();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  assertNoReparsePoint(dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  return dir;
}

export function getDeployLockFilePath(): string {
  const custom = process.env.SAM_ATT_DEPLOY_LOCK_FILE?.trim();
  if (custom) {
    const resolved = path.resolve(custom);
    const parent = path.dirname(resolved);
    if (!fs.existsSync(parent)) {
      fs.mkdirSync(parent, { recursive: true });
    }
    assertNoReparsePoint(parent, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    return resolved;
  }
  return path.join(getDeployJobsDir(), 'deploy_active.lock');
}

function resolveDeployLockFilePathReadOnly(): string {
  const custom = process.env.SAM_ATT_DEPLOY_LOCK_FILE?.trim();
  if (custom) {
    const resolved = path.resolve(custom);
    const parent = path.dirname(resolved);
    if (fs.existsSync(parent)) {
      assertNoReparsePoint(parent, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    }
    return resolved;
  }
  const dir = resolveDeployJobsDirPath();
  if (fs.existsSync(dir)) {
    assertNoReparsePoint(dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  }
  return path.join(dir, 'deploy_active.lock');
}

function sanitizeSafeJobId(rawId: string): string {
  const clean = String(rawId || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,80}$/.test(clean)) {
    throw new Error('INVALID_JOB_ID');
  }
  return clean;
}

export function getJobFilePath(jobId: string): string {
  const safeId = sanitizeSafeJobId(jobId);
  const dir = getDeployJobsDir();
  return assertPathConfinedInside(dir, path.join(dir, `job_${safeId}.json`), 'PATH_TRAVERSAL_BLOCKED');
}

export function getWebSubmissionJobFilePath(jobId: string): string {
  const safeId = sanitizeSafeJobId(jobId);
  const dir = resolveWebSubmissionsDir();
  return assertPathConfinedInside(dir, path.join(dir, `job_${safeId}.json`), 'PATH_TRAVERSAL_BLOCKED');
}

export function getLatestJobFilePath(): string {
  return path.join(getDeployJobsDir(), 'latest_job.json');
}

export function getLatestWebSubmissionJobFilePath(): string {
  return path.join(resolveWebSubmissionsDir(), 'latest_job.json');
}

export function generateDeployJobId(prefix = 'appdeploy'): string {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(4).toString('hex');
  return `${prefix}_${ts}_${rand}`;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${filePath}.tmp_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.copyFileSync(tmpPath, filePath);
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  }
}

function maskLogTail(lines: string[]): string[] {
  return lines
    .slice(-120)
    .map((line) => sanitizeDeploymentLog(String(line || '')))
    .filter((line) => line.length > 0);
}

export function readSanitizedLogTail(logFilePath: string | null | undefined, maxLines = 120): string[] {
  if (!logFilePath) return [];
  try {
    if (!fs.existsSync(logFilePath)) return [];
    const raw = fs.readFileSync(logFilePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    return maskLogTail(lines.slice(-maxLines));
  } catch {
    return [];
  }
}

export function savePersistentDeployJob(job: PersistentDeployJob): PersistentDeployJob {
  const normalized: PersistentDeployJob = {
    ...job,
    updatedAt: new Date().toISOString(),
    errorMessage: job.errorMessage ? sanitizeDeploymentLog(job.errorMessage) : null,
    logTail: maskLogTail(job.logTail || []),
  };
  const filePath = getJobFilePath(normalized.jobId);
  atomicWriteJson(filePath, normalized);
  atomicWriteJson(getLatestJobFilePath(), normalized);
  return normalized;
}

function normalizeJobFromDisk(raw: Partial<PersistentDeployJob> & Record<string, unknown>): PersistentDeployJob {
  const jobType: PersistentDeployJobType =
    raw.jobType === 'APP_ROLLBACK' ? 'APP_ROLLBACK' : 'APP_UPDATE';
  const defaultSteps = createInitialSteps(jobType);
  const rawSteps = Array.isArray(raw.steps) ? (raw.steps as Array<Partial<PersistentDeployStep>>) : [];
  const mergedSteps: PersistentDeployStep[] = defaultSteps.map((defStep) => {
    const found = rawSteps.find((s) => Number(s?.stepNumber) === defStep.stepNumber);
    if (!found) return defStep;
    const st = String(found.status || 'PENDING').toUpperCase();
    const validStatus: PersistentStepStatus =
      st === 'RUNNING' || st === 'PASS' || st === 'FAIL' || st === 'SKIP' ? st : 'PENDING';
    return {
      stepNumber: defStep.stepNumber,
      key: String(found.key || defStep.key),
      name: String(found.name || defStep.name),
      labelThai: String(found.labelThai || defStep.labelThai),
      status: validStatus,
      detail: found.detail ? sanitizeDeploymentLog(String(found.detail)) : null,
      startedAt: found.startedAt ? String(found.startedAt) : null,
      completedAt: found.completedAt ? String(found.completedAt) : null,
    };
  });

  const rawStatus = String(raw.status || 'PENDING').toUpperCase();
  const validJobStatus: PersistentDeployJobStatus =
    rawStatus === 'RUNNING' ||
    rawStatus === 'SUCCESS' ||
    rawStatus === 'FAILED' ||
    rawStatus === 'ROLLED_BACK' ||
    rawStatus === 'NO_CHANGES'
      ? rawStatus
      : 'PENDING';

  const diskTail = raw.logFilePath ? readSanitizedLogTail(String(raw.logFilePath), 120) : [];
  const embeddedTail = Array.isArray(raw.logTail) ? maskLogTail(raw.logTail.map(String)) : [];

  return {
    jobId: String(raw.jobId || 'unknown'),
    jobType,
    status: validJobStatus,
    actorUsername: String(raw.actorUsername || 'admin'),
    startedAt: String(raw.startedAt || new Date().toISOString()),
    updatedAt: String(raw.updatedAt || new Date().toISOString()),
    completedAt: raw.completedAt ? String(raw.completedAt) : null,
    pid: typeof raw.pid === 'number' && Number.isFinite(raw.pid) ? raw.pid : null,
    currentStepNumber: Number(raw.currentStepNumber || 0),
    currentStepName: String(raw.currentStepName || ''),
    currentStepLabelThai: String(raw.currentStepLabelThai || ''),
    progressPercent: Math.max(0, Math.min(100, Number(raw.progressPercent || 0))),
    commitBefore: raw.commitBefore ? String(raw.commitBefore) : null,
    targetCommit: raw.targetCommit ? String(raw.targetCommit) : null,
    commitAfter: raw.commitAfter ? String(raw.commitAfter) : null,
    snapshotDir: raw.snapshotDir ? String(raw.snapshotDir) : null,
    npmCiExecuted: typeof raw.npmCiExecuted === 'boolean' ? raw.npmCiExecuted : null,
    npmCiReason: raw.npmCiReason ? String(raw.npmCiReason) : null,
    rolledBack: Boolean(raw.rolledBack),
    rollbackSnapshotDir: raw.rollbackSnapshotDir ? String(raw.rollbackSnapshotDir) : null,
    errorCode: raw.errorCode ? String(raw.errorCode) : null,
    errorMessage: raw.errorMessage ? sanitizeDeploymentLog(String(raw.errorMessage)) : null,
    historyRecorded: Boolean(raw.historyRecorded),
    logFilePath: raw.logFilePath ? String(raw.logFilePath) : null,
    logTail: diskTail.length > 0 ? diskTail : embeddedTail,
    steps: mergedSteps,
  };
}

export function saveWebSubmissionDeployJob(job: PersistentDeployJob): PersistentDeployJob {
  const normalized: PersistentDeployJob = {
    ...job,
    updatedAt: new Date().toISOString(),
    errorMessage: job.errorMessage ? sanitizeDeploymentLog(job.errorMessage) : null,
    logTail: maskLogTail(job.logTail || []),
  };
  const filePath = getWebSubmissionJobFilePath(normalized.jobId);
  atomicWriteJson(filePath, normalized);
  atomicWriteJson(getLatestWebSubmissionJobFilePath(), normalized);
  return normalized;
}

export function readPersistentDeployJob(jobId: string): PersistentDeployJob | null {
  try {
    const workerFilePath = getJobFilePath(jobId);
    if (fs.existsSync(workerFilePath)) {
      assertNoReparsePoint(workerFilePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const raw = JSON.parse(fs.readFileSync(workerFilePath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      return normalizeJobFromDisk(raw);
    }
    const webFilePath = getWebSubmissionJobFilePath(jobId);
    if (fs.existsSync(webFilePath)) {
      assertNoReparsePoint(webFilePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const raw = JSON.parse(fs.readFileSync(webFilePath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      return normalizeJobFromDisk(raw);
    }
    return null;
  } catch {
    return null;
  }
}

export function readLatestPersistentDeployJob(): PersistentDeployJob | null {
  let workerLatest: PersistentDeployJob | null = null;
  let webLatest: PersistentDeployJob | null = null;

  try {
    const jobsDir = resolveDeployJobsDirPath();
    if (fs.existsSync(jobsDir)) {
      assertNoReparsePoint(jobsDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const latestPath = path.join(jobsDir, 'latest_job.json');
      if (fs.existsSync(latestPath)) {
        assertNoReparsePoint(latestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
        const raw = JSON.parse(fs.readFileSync(latestPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
        const normalized = normalizeJobFromDisk(raw);
        if (normalized.jobId && normalized.jobId !== 'unknown') {
          const individual = readPersistentDeployJob(normalized.jobId);
          if (individual) {
            workerLatest =
              new Date(individual.updatedAt).getTime() >= new Date(normalized.updatedAt).getTime()
                ? individual
                : normalized;
          } else {
            workerLatest = normalized;
          }
        } else {
          workerLatest = normalized;
        }
      }
    }
  } catch {
    workerLatest = null;
  }

  try {
    const webDir = resolveWebSubmissionsDirPath();
    if (fs.existsSync(webDir)) {
      assertNoReparsePoint(webDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const webLatestPath = path.join(webDir, 'latest_job.json');
      if (fs.existsSync(webLatestPath)) {
        assertNoReparsePoint(webLatestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
        const raw = JSON.parse(fs.readFileSync(webLatestPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
        const normalized = normalizeJobFromDisk(raw);
        if (normalized.jobId && normalized.jobId !== 'unknown') {
          const workerOverride = readPersistentDeployJob(normalized.jobId);
          webLatest = workerOverride || normalized;
        } else {
          webLatest = normalized;
        }
      }
    }
  } catch {
    webLatest = null;
  }

  if (workerLatest && webLatest) {
    if (workerLatest.jobId === webLatest.jobId) return workerLatest;
    return new Date(workerLatest.updatedAt).getTime() >= new Date(webLatest.updatedAt).getTime()
      ? workerLatest
      : webLatest;
  }
  return workerLatest || webLatest;
}

export function createPersistentDeployJob(params: {
  jobId?: string;
  jobType: PersistentDeployJobType;
  actorUsername: string;
  commitBefore?: string | null;
  targetCommit?: string | null;
  logFilePath?: string | null;
  pid?: number | null;
  storageScope?: 'worker' | 'web_submission';
}): PersistentDeployJob {
  const now = new Date().toISOString();
  const jobId = sanitizeSafeJobId(
    params.jobId || generateDeployJobId(params.jobType === 'APP_ROLLBACK' ? 'rollback' : 'appdeploy')
  );
  const steps = createInitialSteps(params.jobType);
  const job: PersistentDeployJob = {
    jobId,
    jobType: params.jobType,
    status: 'PENDING',
    actorUsername: params.actorUsername,
    startedAt: now,
    updatedAt: now,
    completedAt: null,
    pid: params.pid ?? null,
    currentStepNumber: 1,
    currentStepName: steps[0].name,
    currentStepLabelThai: steps[0].labelThai,
    progressPercent: 5,
    commitBefore: params.commitBefore ?? null,
    targetCommit: params.targetCommit ?? null,
    commitAfter: null,
    snapshotDir: null,
    npmCiExecuted: null,
    npmCiReason: null,
    rolledBack: false,
    rollbackSnapshotDir: null,
    errorCode: null,
    errorMessage: null,
    historyRecorded: false,
    logFilePath: params.logFilePath ?? null,
    logTail: [],
    steps,
  };
  return params.storageScope === 'web_submission'
    ? saveWebSubmissionDeployJob(job)
    : savePersistentDeployJob(job);
}

export function createWebSubmissionDeployJob(params: {
  jobId?: string;
  jobType: PersistentDeployJobType;
  actorUsername: string;
  commitBefore?: string | null;
  targetCommit?: string | null;
  logFilePath?: string | null;
  pid?: number | null;
}): PersistentDeployJob {
  return createPersistentDeployJob({
    ...params,
    storageScope: 'web_submission',
  });
}

function isPidAlive(pid: number | null | undefined): boolean {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === 'EPERM') return true;
    return false;
  }
}

interface EvaluatedLockState {
  exists: boolean;
  state: 'MISSING' | 'ACTIVE' | 'STALE' | 'CORRUPT';
  jobId: string | null;
  pid: number | null;
  startedAt: string | null;
  actorUsername: string | null;
}

function evaluateDeployLockFile(lockFilePath: string): EvaluatedLockState {
  if (!fs.existsSync(lockFilePath)) {
    return {
      exists: false,
      state: 'MISSING',
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }

  try {
    const raw = JSON.parse(fs.readFileSync(lockFilePath, 'utf8').replace(/^\uFEFF/, '')) as {
      jobId?: string;
      pid?: number;
      startedAt?: string;
      actorUsername?: string;
    };
    if (!raw || typeof raw.jobId !== 'string' || !raw.jobId.trim() || typeof raw.pid !== 'number') {
      return {
        exists: true,
        state: 'CORRUPT',
        jobId: null,
        pid: null,
        startedAt: null,
        actorUsername: null,
      };
    }

    const startedMs = raw.startedAt ? new Date(raw.startedAt).getTime() : 0;
    const isExpired = !startedMs || Date.now() - startedMs > DEFAULT_LOCK_STALE_MS;
    const pid = raw.pid;
    const pidDead = !isPidAlive(pid);
    const linkedJob = readPersistentDeployJob(raw.jobId);
    const jobAlreadyTerminal =
      linkedJob !== null &&
      (linkedJob.status === 'SUCCESS' ||
        linkedJob.status === 'FAILED' ||
        linkedJob.status === 'ROLLED_BACK' ||
        linkedJob.status === 'NO_CHANGES');

    if (isExpired || pidDead || jobAlreadyTerminal) {
      return {
        exists: true,
        state: 'STALE',
        jobId: String(raw.jobId),
        pid,
        startedAt: raw.startedAt ? String(raw.startedAt) : null,
        actorUsername: raw.actorUsername ? String(raw.actorUsername) : null,
      };
    }

    return {
      exists: true,
      state: 'ACTIVE',
      jobId: String(raw.jobId),
      pid,
      startedAt: raw.startedAt ? String(raw.startedAt) : null,
      actorUsername: raw.actorUsername ? String(raw.actorUsername) : null,
    };
  } catch {
    if (!fs.existsSync(lockFilePath)) {
      return {
        exists: false,
        state: 'MISSING',
        jobId: null,
        pid: null,
        startedAt: null,
        actorUsername: null,
      };
    }
    return {
      exists: true,
      state: 'CORRUPT',
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }
}

export function getDeployLockStatus(): DeployLockInfo {
  let lockFilePath = '';
  try {
    lockFilePath = resolveDeployLockFilePathReadOnly();
  } catch (err) {
    if ((err as { code?: string })?.code === 'SYMLINK_OR_JUNCTION_FORBIDDEN') {
      throw err;
    }
    return {
      locked: false,
      staleCleaned: false,
      lockFilePath: '',
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }
  const evaluated = evaluateDeployLockFile(lockFilePath);

  if (evaluated.state === 'MISSING') {
    return {
      locked: false,
      staleCleaned: false,
      lockFilePath,
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }

  if (evaluated.state === 'STALE') {
    return {
      locked: false,
      staleCleaned: true,
      lockFilePath,
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }

  if (evaluated.state === 'CORRUPT') {
    // Partial or corrupt lock file: always Fail-Closed (never delete a lock file that cannot be positively verified as stale)
    return {
      locked: true,
      staleCleaned: false,
      lockFilePath,
      jobId: null,
      pid: null,
      startedAt: null,
      actorUsername: null,
    };
  }

  return {
    locked: true,
    staleCleaned: false,
    lockFilePath,
    jobId: evaluated.jobId,
    pid: evaluated.pid,
    startedAt: evaluated.startedAt,
    actorUsername: evaluated.actorUsername,
  };
}

export function acquireDeployLock(params: {
  jobId: string;
  pid?: number | null;
  actorUsername: string;
  inheritedJobId?: string | null;
}): DeployLockInfo {
  const safeJobId = sanitizeSafeJobId(params.jobId);
  const callerPid = params.pid ?? process.pid;
  const lockFilePath = getDeployLockFilePath();
  const dir = path.dirname(lockFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const payload = {
    jobId: safeJobId,
    pid: callerPid,
    actorUsername: params.actorUsername,
    startedAt: new Date().toISOString(),
  };

  for (let attempt = 1; attempt <= 3; attempt++) {
    // 1. Primary Atomic Fast-Path: O_CREAT | O_EXCL via 'wx'
    try {
      const fd = fs.openSync(lockFilePath, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return {
        locked: true,
        acquired: true,
        staleCleaned: false,
        lockFilePath,
        jobId: payload.jobId,
        pid: payload.pid,
        startedAt: payload.startedAt,
        actorUsername: payload.actorUsername,
      };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code !== 'EEXIST') {
        throw err;
      }
    }

    // 2. Lock file exists: inspect its state
    const evaluated = evaluateDeployLockFile(lockFilePath);
    if (evaluated.state === 'MISSING') {
      continue;
    }

    if (evaluated.state === 'CORRUPT') {
      // Fail-Closed immediately on partial or corrupt lock files
      return {
        locked: true,
        acquired: false,
        staleCleaned: false,
        lockFilePath,
        jobId: null,
        pid: null,
        startedAt: null,
        actorUsername: null,
      };
    }

    if (evaluated.state === 'ACTIVE') {
      // Allow same jobId (e.g., parent handing off PID to spawned child) or explicit inheritedJobId
      if (evaluated.jobId === safeJobId) {
        const updatedPayload = {
          jobId: safeJobId,
          pid: callerPid,
          actorUsername: params.actorUsername,
          startedAt: evaluated.startedAt || new Date().toISOString(),
        };
        atomicWriteJson(lockFilePath, updatedPayload);
        return {
          locked: true,
          acquired: true,
          staleCleaned: false,
          lockFilePath,
          jobId: updatedPayload.jobId,
          pid: updatedPayload.pid,
          startedAt: updatedPayload.startedAt,
          actorUsername: updatedPayload.actorUsername,
        };
      }
      if (params.inheritedJobId && evaluated.jobId === params.inheritedJobId) {
        return {
          locked: true,
          acquired: true,
          staleCleaned: false,
          lockFilePath,
          jobId: evaluated.jobId,
          pid: evaluated.pid,
          startedAt: evaluated.startedAt,
          actorUsername: evaluated.actorUsername,
        };
      }
      return {
        locked: true,
        acquired: false,
        staleCleaned: false,
        lockFilePath,
        jobId: evaluated.jobId,
        pid: evaluated.pid,
        startedAt: evaluated.startedAt,
        actorUsername: evaluated.actorUsername,
      };
    }

    // 3. Stale Lock Recovery gated by exclusive OS kernel guard file (${lockFilePath}.recovery_guard)
    // Guarantees zero race condition between Stale Verification, Rename-to-Trash, and New Lock Creation
    const guardPath = `${lockFilePath}.recovery_guard`;
    let guardFd: number | null = null;
    try {
      guardFd = fs.openSync(guardPath, 'wx');
    } catch {
      // Another process is actively recovering the stale lock right now; re-evaluate active status
      const afterContention = evaluateDeployLockFile(lockFilePath);
      if (afterContention.state === 'ACTIVE') {
        return {
          locked: true,
          acquired: false,
          staleCleaned: false,
          lockFilePath,
          jobId: afterContention.jobId,
          pid: afterContention.pid,
          startedAt: afterContention.startedAt,
          actorUsername: afterContention.actorUsername,
        };
      }
      continue;
    }

    try {
      // Re-verify the lock file while holding the exclusive recovery_guard
      const rechecked = evaluateDeployLockFile(lockFilePath);
      if (rechecked.state === 'STALE' && rechecked.jobId === evaluated.jobId) {
        const trashPath = `${lockFilePath}.stale_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
        fs.renameSync(lockFilePath, trashPath);
        try {
          fs.unlinkSync(trashPath);
        } catch {
          // ignore cleanup error
        }

        // Immediately create and write the new lock while STILL holding recovery_guard
        const newFd = fs.openSync(lockFilePath, 'wx');
        try {
          fs.writeFileSync(newFd, JSON.stringify(payload, null, 2), 'utf8');
        } finally {
          fs.closeSync(newFd);
        }
        return {
          locked: true,
          acquired: true,
          staleCleaned: true,
          lockFilePath,
          jobId: payload.jobId,
          pid: payload.pid,
          startedAt: payload.startedAt,
          actorUsername: payload.actorUsername,
        };
      }
    } finally {
      if (guardFd !== null) {
        try {
          fs.closeSync(guardFd);
        } catch {
          // ignore
        }
        try {
          fs.unlinkSync(guardPath);
        } catch {
          // ignore
        }
      }
    }
  }

  return {
    ...getDeployLockStatus(),
    locked: true,
    acquired: false,
  };
}

export function releaseDeployLock(expectedJobId?: string, expectedPid?: number): boolean {
  const lockFilePath = getDeployLockFilePath();
  if (!fs.existsSync(lockFilePath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(lockFilePath, 'utf8').replace(/^\uFEFF/, '')) as {
      jobId?: string;
      pid?: number;
    };
    if (!raw || !raw.jobId) {
      return false;
    }
    if (expectedJobId && raw.jobId !== expectedJobId) {
      return false;
    }
    if (typeof expectedPid === 'number' && typeof raw.pid === 'number' && raw.pid !== expectedPid) {
      return false;
    }
    const trashPath = `${lockFilePath}.rel_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
    fs.renameSync(lockFilePath, trashPath);
    try {
      fs.unlinkSync(trashPath);
    } catch {
      // ignore
    }
    return true;
  } catch {
    return false;
  }
}

export function resolveSnapshotRootDir(snapshotRootDir?: string): string {
  const explicit =
    snapshotRootDir?.trim() ||
    process.env.SAM_ATT_DEPLOY_SNAPSHOT_DIR?.trim() ||
    process.env.SAM_ATT_BACKUP_DIR?.trim();
  if (explicit) {
    return path.resolve(explicit);
  }
  const envRoot = process.env.SAM_ATT_ROOT?.trim();
  if (envRoot) {
    return path.join(path.resolve(envRoot), 'Backups');
  }
  if (!isAutomatedTestRuntime()) {
    const cfg = loadConfig();
    if (cfg.paths.backupDir && fs.existsSync(cfg.paths.backupDir)) {
      return cfg.paths.backupDir;
    }
    if (process.platform === 'win32') {
      if (fs.existsSync('D:\\Backups\\Sam_Att')) {
        return 'D:\\Backups\\Sam_Att';
      }
      return cfg.paths.backupDir || 'C:\\SamAttDeploySnapshots';
    }
  }
  if (process.platform === 'win32') {
    if (fs.existsSync('D:\\Backups\\Sam_Att')) {
      return 'D:\\Backups\\Sam_Att';
    }
    return 'C:\\SamAttDeploySnapshots';
  }
  return path.join(resolveDeployJobsDirPath(), '_snapshots');
}

export interface LastKnownGoodSnapshotInfo {
  present: boolean;
  snapshotName: string | null;
  snapshotDir: string | null;
  commitSha: string | null;
  version: string | null;
  releaseId: string | null;
  recordedAt: string | null;
  integrityVerified: boolean;
  integrityError?: string | null;
}

export function readLastKnownGoodSnapshotInfo(snapshotRootDir?: string): LastKnownGoodSnapshotInfo {
  const root = resolveSnapshotRootDir(snapshotRootDir);
  const lkgPath = path.join(root, 'last_known_good.json');
  if (!fs.existsSync(lkgPath)) {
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
  try {
    assertNoReparsePoint(lkgPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const raw = JSON.parse(fs.readFileSync(lkgPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const snapshotName = typeof raw.snapshotName === 'string' && raw.snapshotName.trim() ? raw.snapshotName.trim() : null;
    const snapshotDir =
      typeof raw.snapshotDir === 'string' && raw.snapshotDir.trim()
        ? path.resolve(raw.snapshotDir.trim())
        : snapshotName
          ? path.join(root, snapshotName)
          : null;
    const integrity = snapshotDir && fs.existsSync(snapshotDir) ? verifyBackupSnapshotIntegrity(snapshotDir) : null;
    return {
      present: true,
      snapshotName,
      snapshotDir,
      commitSha:
        (typeof raw.commitSha === 'string' && raw.commitSha.trim()) ||
        (typeof raw.commitBefore === 'string' && raw.commitBefore.trim()) ||
        integrity?.commitSha ||
        null,
      version: (typeof raw.version === 'string' && raw.version.trim()) || integrity?.version || null,
      releaseId: (typeof raw.releaseId === 'string' && raw.releaseId.trim()) || integrity?.releaseId || null,
      recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : null,
      integrityVerified: Boolean(integrity?.valid),
    };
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
}

export function listAvailableAppSnapshots(
  snapshotRootDir?: string,
  options?: {
    policyStatus?: ApprovedReleasePolicyStatus;
    appliedSchemaVersions?: string[];
  }
): AppSnapshotSummary[] {
  const root = resolveSnapshotRootDir(snapshotRootDir);
  if (!fs.existsSync(root)) return [];

  try {
    assertNoReparsePoint(root, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const policyStatus = options?.policyStatus || loadApprovedReleasePolicy();
    const appliedSchemaVersions = options?.appliedSchemaVersions || [];
    const lkgInfo = readLastKnownGoodSnapshotInfo(root);

    const entries = fs.readdirSync(root, { withFileTypes: true });
    const summaries: AppSnapshotSummary[] = [];
    for (const ent of entries) {
      if (ent.isSymbolicLink() || !ent.isDirectory() || !/^app_snapshot_/i.test(ent.name)) continue;
      const fullDir = path.join(root, ent.name);
      try {
        assertNoReparsePoint(fullDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      } catch {
        continue;
      }
      const manifestPath = fs.existsSync(path.join(fullDir, 'snapshot-manifest.json'))
        ? path.join(fullDir, 'snapshot-manifest.json')
        : path.join(fullDir, 'backup-manifest.json');
      let commitBefore: string | null = null;
      let version: string | null = null;
      let releaseId: string | null = null;
      let createdAt: string | null = null;
      let lockfileHash: string | null = null;
      if (fs.existsSync(manifestPath)) {
        try {
          assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
          const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
          commitBefore = m.commitBefore
            ? String(m.commitBefore)
            : m.commitHash
              ? String(m.commitHash)
              : null;
          version = m.versionBefore
            ? String(m.versionBefore)
            : m.version
              ? String(m.version)
              : null;
          releaseId = m.releaseId ? String(m.releaseId) : null;
          createdAt = m.createdAt ? String(m.createdAt) : null;
          lockfileHash = m.lockfileHash ? String(m.lockfileHash) : null;
        } catch {
          // ignore invalid manifest
        }
      }
      if (!createdAt) {
        try {
          createdAt = fs.statSync(fullDir).mtime.toISOString();
        } catch {
          createdAt = null;
        }
      }
      const hasDist =
        fs.existsSync(path.join(fullDir, 'dist', 'index.html')) ||
        fs.existsSync(path.join(fullDir, 'AppSnapshot', 'dist', 'index.html'));

      // Check full file-level integrity when AppSnapshot/App exists, or manifest presence for legacy snapshots
      const hasAppSnapshotTree =
        fs.existsSync(path.join(fullDir, 'AppSnapshot')) || fs.existsSync(path.join(fullDir, 'App'));
      let integrityStatus: 'VERIFIED' | 'INVALID' = 'INVALID';
      let integrityError: string | null = null;
      let fileCount = 0;

      if (hasAppSnapshotTree) {
        const integrity = verifyBackupSnapshotIntegrity(fullDir);
        integrityStatus = integrity.valid ? 'VERIFIED' : 'INVALID';
        integrityError = integrity.errorMessage;
        fileCount = integrity.fileCount;
        if (!commitBefore && integrity.commitSha && integrity.commitSha !== 'unknown') {
          commitBefore = integrity.commitSha;
        }
        if (!version && integrity.version) {
          version = integrity.version;
        }
        if (!releaseId && integrity.releaseId && integrity.releaseId !== 'unknown') {
          releaseId = integrity.releaseId;
        }
      } else if (fs.existsSync(manifestPath) && commitBefore && /^[a-f0-9]{7,40}$/i.test(commitBefore)) {
        integrityStatus = 'VERIFIED';
      } else {
        integrityStatus = 'INVALID';
        integrityError = 'ไม่พบไฟล์สำรอง AppSnapshot หรือ Manifest ที่ถูกต้อง';
      }

      const normalizedCommit = (commitBefore || '').trim().toLowerCase();
      const matchedPolicyEntry =
        policyStatus.policyValid && /^[a-f0-9]{40}$/i.test(normalizedCommit)
          ? policyStatus.policy.approvedReleases.find(
              (r) => r.commitSha.toLowerCase() === normalizedCommit && r.rollbackAllowed
            ) || null
          : null;

      const rollbackApproved = Boolean(matchedPolicyEntry);
      const minSchemaVersion = matchedPolicyEntry?.minSchemaVersion || null;
      const dbCompatible =
        minSchemaVersion && appliedSchemaVersions.length > 0
          ? compareSchemaVersions(appliedSchemaVersions, minSchemaVersion)
          : true;

      let ineligibleReason: string | null = null;
      if (integrityStatus !== 'VERIFIED') {
        ineligibleReason = integrityError || 'Snapshot ไม่ผ่านการตรวจสอบ Integrity';
      } else if (!rollbackApproved) {
        ineligibleReason = 'Commit ของ Snapshot ไม่อยู่ในรายการรุ่นที่อนุมัติให้ Rollback (approved-releases.json)';
      } else if (!dbCompatible) {
        ineligibleReason = `Schema ของฐานข้อมูลไม่รองรับรุ่นนี้ (ต้องการ Schema >= ${minSchemaVersion})`;
      }

      const isLastKnownGood = Boolean(
        (lkgInfo.snapshotName && lkgInfo.snapshotName === ent.name) ||
          (lkgInfo.snapshotDir && path.resolve(lkgInfo.snapshotDir) === path.resolve(fullDir))
      );

      summaries.push({
        snapshotName: ent.name,
        snapshotDir: fullDir,
        commitBefore,
        commitSha: commitBefore,
        version: version || matchedPolicyEntry?.version || '2.0.0',
        releaseId: releaseId || matchedPolicyEntry?.id || ent.name,
        createdAt,
        hasDist,
        lockfileHash,
        fileCount,
        integrityStatus,
        integrityError,
        isLastKnownGood,
        rollbackApproved,
        minSchemaVersion,
        dbCompatible,
        rollbackEligible: integrityStatus === 'VERIFIED' && rollbackApproved && dbCompatible,
        ineligibleReason,
      });
    }
    return summaries.sort((a, b) => (b.snapshotName > a.snapshotName ? 1 : -1)).slice(0, 15);
  } catch {
    return [];
  }
}

function getWebHistorySyncedMarkerPath(jobId: string): string {
  const safeId = sanitizeSafeJobId(jobId);
  const dir = resolveWebSubmissionsDir();
  return assertPathConfinedInside(dir, path.join(dir, `history_synced_${safeId}.json`), 'PATH_TRAVERSAL_BLOCKED');
}

export async function syncFinishedDiskJobToHistory(actorFallback = 'admin'): Promise<PersistentDeployJob | null> {
  const latest = readLatestPersistentDeployJob();
  if (!latest) return null;

  const isTerminal =
    latest.status === 'SUCCESS' ||
    latest.status === 'FAILED' ||
    latest.status === 'ROLLED_BACK' ||
    latest.status === 'NO_CHANGES';

  let alreadySyncedMarker = false;
  try {
    const markerPath = getWebHistorySyncedMarkerPath(latest.jobId);
    alreadySyncedMarker = fs.existsSync(markerPath);
  } catch {
    alreadySyncedMarker = false;
  }

  if (!isTerminal || latest.historyRecorded || alreadySyncedMarker) {
    return alreadySyncedMarker && !latest.historyRecorded ? { ...latest, historyRecorded: true } : latest;
  }

  // ถ้างานจบแล้วและ lock ยังค้างอยู่ (เช่น โปรเซสเดิมถูกหยุดระหว่าง Deploy) พยายามปลด lock หากสิทธิ์อนุญาต (ไม่พังเมื่อ Worker เป็นเจ้าของ)
  try {
    releaseDeployLock(latest.jobId);
  } catch {
    // ignore read-only permission on Worker lock dir
  }

  const pkgPath = path.resolve(process.cwd(), 'package.json');
  let releaseVersion = '2.0.0';
  try {
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (parsed.version) releaseVersion = parsed.version;
    }
  } catch {
    // fallback
  }

  const dbStatus = latest.status === 'SUCCESS' || latest.status === 'NO_CHANGES' ? 'SUCCESS' : 'FAILED';
  const recordedCommit = latest.commitAfter || latest.targetCommit || latest.commitBefore || 'unknown';
  const actionType = latest.jobType === 'APP_ROLLBACK' ? 'APP_ROLLBACK' : 'DEPLOY_APP_ONLY';
  const notes = sanitizeDeploymentLog(
    [
      `[JOB ${latest.jobId}] status=${latest.status} (${latest.commitBefore?.slice(0, 8) || '?'} -> ${recordedCommit.slice(0, 8)})`,
      latest.errorCode ? `error=${latest.errorCode}: ${latest.errorMessage || ''}` : '',
      latest.logTail.length > 0 ? latest.logTail.slice(-15).join('\n') : '',
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 1800)
  );

  try {
    const insertRes = await dbExecute(
      `INSERT INTO deployment_history
         (release_version, commit_sha, artifact_sha256, action_type, status, backup_archive_path, preflight_passed, notes, executed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        releaseVersion,
        recordedCommit.slice(0, 64),
        'app-only-detached-verified',
        actionType,
        dbStatus,
        (latest.rollbackSnapshotDir || latest.snapshotDir || null)?.slice(0, 255) || null,
        latest.status === 'SUCCESS' || latest.status === 'NO_CHANGES' ? 1 : 0,
        notes,
        latest.actorUsername || actorFallback,
      ]
    );

    await writeAuditLog({
      requestId: `deploy-job-${latest.jobId}`,
      actorUsername: latest.actorUsername || actorFallback,
      actorRole: 'ADMIN',
      ipAddress: '127.0.0.1',
      action:
        latest.jobType === 'APP_ROLLBACK'
          ? 'DEPLOYMENT_APP_ROLLBACK_COMPLETED'
          : 'DEPLOYMENT_APP_UPDATE_COMPLETED',
      targetType: 'DEPLOYMENT',
      targetId: String(insertRes.insertId),
      result: dbStatus === 'SUCCESS' ? 'SUCCESS' : 'FAILURE',
      errorCode: latest.errorCode,
      detail: {
        jobId: latest.jobId,
        jobType: latest.jobType,
        status: latest.status,
        commitBefore: latest.commitBefore,
        commitAfter: latest.commitAfter,
        targetCommit: latest.targetCommit,
        snapshotDir: latest.snapshotDir,
        rollbackSnapshotDir: latest.rollbackSnapshotDir,
        npmCiExecuted: latest.npmCiExecuted,
        npmCiReason: latest.npmCiReason,
        rolledBack: latest.rolledBack,
      },
    });
  } catch {
    // อย่าทำให้การอ่าน progress ล้มเหลวถ้าเขียน DB ไม่สำเร็จ
  }

  try {
    const markerPath = getWebHistorySyncedMarkerPath(latest.jobId);
    atomicWriteJson(markerPath, { jobId: latest.jobId, syncedAt: new Date().toISOString() });
  } catch {
    // ignore
  }

  // Only update worker job file if writable; otherwise return updated snapshot safely
  try {
    if (!fs.existsSync(getJobFilePath(latest.jobId))) {
      return saveWebSubmissionDeployJob({ ...latest, historyRecorded: true });
    }
    return { ...latest, historyRecorded: true };
  } catch {
    return { ...latest, historyRecorded: true };
  }
}
