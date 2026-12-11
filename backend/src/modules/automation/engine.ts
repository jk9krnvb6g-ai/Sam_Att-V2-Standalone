/**
 * ============================================================================
 * Central Automation Engine — SAM_ATT V2 Intelligent Workspace
 * File: backend/src/modules/automation/engine.ts
 * ============================================================================
 * Master Hotfix #01 Hardening (IW-01..IW-07, IW-11..IW-13):
 * - IW-01: Unified concurrency coordination via `coordinator.ts` (shared across
 *          legacy scanner scheduler, manual scanner API, and automation engine)
 *          plus synchronous evaluation reentrancy guards.
 * - IW-02: Strict per-task payload schema allowlists, removal of
 *          `allowWhenDisabledInTest`, server-side role & scanner validation,
 *          and production test-hook guardrails.
 * - IW-03: Honest timeout/cancellation with `AbortSignal`, bounded grace window,
 *          `CANCELLATION_PENDING` / `TERMINATION_UNCONFIRMED` states, fail-closed
 *          lock retention, and ADMIN-only operator acknowledgement.
 * - IW-04 & IW-11: External state storage outside replaceable App directory,
 *          reparse-point/traversal checks, fsync + atomic rename, corruption
 *          quarantine, explicit persistence health, fail-closed execution gate,
 *          and safe restart reconciliation without auto-replay.
 * - IW-05: Immutable validated payload preservation & retry lineage tracking
 *          (`originalJobId`, `retriedFromJobId`, `retryChainDepth` <= 3).
 * - IW-06: Optional remote holiday source check with SSRF guard, honest HTML
 *          reporting, diff staging (`PENDING_APPROVAL`), zero auto-apply.
 * - IW-07: Unified backup inspector via `backupStatus.ts` (no hardcoded C:\ paths).
 * - IW-12: Strict atomic rule configuration validation (zero type coercion,
 *          zero partial mutation).
 * - IW-13: Strict calendar date, range window, Period Lock, and confirmation
 *          guardrails for `ATTENDANCE_PROCESS`.
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isAutomatedTestRuntime, loadConfig } from '../../config/env.ts';
import {
  dbQuery,
  dbTransaction,
  inspectMigrationsDetailedReadOnly,
  type DbTransactionContext,
} from '../../database/adapter.ts';
import { nowBkkString, getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { isValidCalendarYmd } from '../../utils/xlsx.ts';
import { writeAuditLog } from '../audit/service.ts';
import { getScannerSchedulerStatus } from '../scanners/scheduler.ts';
import { executeScannerReaderSync, isScannerSyncLocked } from '../scanners/routes.ts';
import { reprocessAttendanceRange } from '../attendance/processor.ts';
import { addDaysYmd } from '../attendance/matchingEngine.ts';
import { findClosedPeriodsInRange } from '../periods/lock.ts';
import {
  evaluateHolidayImportDiff,
  fetchOfficialHolidaySource,
} from '../holidays/syncService.ts';
import { inspectBackupAndRecoveryStatus } from '../deployment/backupStatus.ts';
import { assertNoReparsePoint } from '../deployment/releasePolicy.ts';
import { readPackageVersion } from '../deployment/githubUpdateCenter.ts';
import {
  endAutomationEvaluation,
  getSharedLockEntry,
  isSharedLockHeld,
  listActiveSharedLocks,
  markSharedLockCancellationRequested,
  markSharedLockTerminationUnconfirmed,
  markSharedLockUnderlyingSettled,
  releaseSharedLock,
  resetCoordinatorStateForTests,
  tryAcquireSharedLock,
  tryBeginAutomationEvaluation,
  type SharedLockEntry,
  type SharedLockGroup,
} from './coordinator.ts';

export type AutomationJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'RETRYING'
  | 'CANCELLED'
  | 'CANCELLATION_PENDING'
  | 'TERMINATION_UNCONFIRMED'
  | 'SKIPPED'
  | 'WAITING_APPROVAL';

export type AutomationSafetyClass =
  | 'READ_ONLY_AUTOMATION'
  | 'CONTROLLED_AUTOMATION'
  | 'HUMAN_APPROVAL_REQUIRED';

export type ApprovedAutomationTaskKey =
  | 'SCANNER_SYNC'
  | 'ATTENDANCE_PROCESS'
  | 'DATA_INTEGRITY_CHECK'
  | 'HOLIDAY_SOURCE_CHECK'
  | 'SYSTEM_HEALTH_CHECK'
  | 'BACKUP_STATUS_CHECK';

export const HUMAN_APPROVAL_ONLY_ACTIONS = new Set([
  'HR_ATTENDANCE_APPROVAL',
  'HISTORICAL_ATTENDANCE_CORRECTION',
  'HOLIDAY_APPROVAL_APPLY',
  'SCANNER_CLOCK_ADJUSTMENT',
  'PERIOD_CLOSE_REOPEN',
  'HOSOFFICE_LIVE_PUSH',
  'PRODUCTION_SYSTEM_UPDATE',
  'PRODUCTION_ROLLBACK',
  'DATABASE_MIGRATION_OR_RESTORE',
]);

export type ConcurrencyLockGroup = SharedLockGroup;

export interface AutomationRuleDefinition {
  ruleKey: ApprovedAutomationTaskKey;
  labelThai: string;
  descriptionThai: string;
  safetyClass: Exclude<AutomationSafetyClass, 'HUMAN_APPROVAL_REQUIRED'>;
  lockGroup: ConcurrencyLockGroup;
  enabled: boolean; // Default ALWAYS false for all rules (explicit opt-in)
  intervalMinutes: number;
  maxRetries: number;
  timeoutMs: number;
  allowedRolesToRun: Array<'ADMIN' | 'RESPONSIBLE_STAFF'>;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  lastStatus: AutomationJobStatus | null;
  nextRunAt: string | null;
  updatedBy: string;
  updatedAt: string | null;
}

export interface AutomationJobLogEntry {
  timestamp: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
}

export interface AutomationJobRecord {
  jobId: string;
  ruleKey: ApprovedAutomationTaskKey;
  labelThai: string;
  safetyClass: AutomationSafetyClass;
  lockGroup: ConcurrencyLockGroup;
  status: AutomationJobStatus;
  triggerMode: 'MANUAL' | 'SCHEDULED' | 'RETRY';
  idempotencyKey: string | null;
  actorUsername: string;
  actorRole: string;
  currentStep: string;
  progressCurrent: number | null;
  progressTotal: number | null;
  progressPercent: number | null; // null = indeterminate (never fabricated!)
  attemptCount: number;
  maxRetries: number;
  timeoutMs: number;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  resultSummary: Record<string, unknown> | null;
  validatedPayload: Record<string, unknown> | null;
  originalJobId: string | null;
  retriedFromJobId: string | null;
  retryChainDepth: number;
  uncertainWrite: boolean;
  terminationAcknowledgedBy: string | null;
  terminationAcknowledgedAt: string | null;
  logs: AutomationJobLogEntry[];
}

export interface AutomationPersistenceHealth {
  healthy: boolean;
  stateFilePath: string;
  storageMode: 'EXTERNAL_DEPLOYMENTS_STATE' | 'ENV_OVERRIDE' | 'TEST_TMPDIR' | 'LOCAL_DEV_LOGS';
  lastLoadStatus:
    | 'OK'
    | 'INITIALIZED_EMPTY'
    | 'MIGRATED_FROM_LEGACY'
    | 'CORRUPT_QUARANTINED'
    | 'LOAD_ERROR';
  lastPersistError: string | null;
  lastPersistErrorAt: string | null;
  quarantinedFilePath: string | null;
  lastSavedAt: string | null;
  unconfirmedLockCount: number;
}

interface PersistedAutomationState {
  schemaVersion: 1;
  savedAt: string;
  rules: AutomationRuleDefinition[];
  jobs: AutomationJobRecord[];
}

export interface AutomationTaskExecutionContext {
  job: AutomationJobRecord;
  signal: AbortSignal;
  isCancelled: () => boolean;
  reportProgress: (update: {
    step: string;
    current?: number | null;
    total?: number | null;
  }) => void;
  appendLog: (level: 'INFO' | 'WARN' | 'ERROR', message: string) => void;
}

export type AutomationTaskHandler = (
  ctx: AutomationTaskExecutionContext,
  payload?: Record<string, unknown>
) => Promise<{
  status?: 'SUCCESS' | 'SKIPPED' | 'WAITING_APPROVAL';
  summary: Record<string, unknown>;
  message?: string;
}>;

interface ActiveJobRuntimeControl {
  jobId: string;
  lockGroup: ConcurrencyLockGroup;
  controller: AbortController;
  underlyingPromise: Promise<unknown> | null;
  underlyingSettled: boolean;
  cancelRequested: boolean;
}

const MAX_RETAINED_JOBS = 80;
const MAX_LOGS_PER_JOB = 30;
const MAX_RETRY_CHAIN_DEPTH = 3;

const NON_RETRYABLE_ERROR_CODES = new Set([
  'HUMAN_APPROVAL_REQUIRED',
  'FORBIDDEN_ROLE',
  'INVALID_PAYLOAD_FIELDS',
  'INVALID_DATE_FORMAT',
  'INVALID_DATE_RANGE',
  'DATE_RANGE_TOO_LARGE',
  'CONFIRMATION_REQUIRED',
  'PERIOD_CLOSED',
  'INVALID_SCANNER_MACHINE',
  'SCANNER_MACHINE_DISABLED',
  'TERMINATION_UNCONFIRMED',
  'SCANNER_TERMINATION_UNCONFIRMED',
  'SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION',
  'AUTOMATION_STATE_UNAVAILABLE',
  'SYNC_ALREADY_RUNNING',
  'BLOCKED_BY_EXTERNAL_CONTRACT',
  'SSRF_BLOCKED',
  'SSRF_PRIVATE_IP_BLOCKED',
  'SSRF_DOMAIN_NOT_ALLOWED',
  'SSRF_PROTOCOL_NOT_ALLOWED',
  'INVALID_URL',
  'INVALID_HOMEPAGE_ENDPOINT',
]);

const DEFAULT_RULES: AutomationRuleDefinition[] = [
  {
    ruleKey: 'DATA_INTEGRITY_CHECK',
    labelThai: 'ตรวจความครบถ้วนและรหัสสแกนค้าง (Read-Only)',
    descriptionThai:
      'วิเคราะห์รายการสแกนที่ไม่พบชื่อผูก รหัสซ้ำซ้อน และงานค้างประมวลผลโดยไม่แก้ไขข้อมูล',
    safetyClass: 'READ_ONLY_AUTOMATION',
    lockGroup: 'DIAGNOSTICS',
    enabled: false,
    intervalMinutes: 120,
    maxRetries: 1,
    timeoutMs: 30_000,
    allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
  {
    ruleKey: 'SYSTEM_HEALTH_CHECK',
    labelThai: 'ตรวจสุขภาพระบบและบริการหลัก (Read-Only)',
    descriptionThai:
      'ตรวจสอบสถานะ Backend, ฐานข้อมูล, Migration, เครื่องสแกน, พื้นที่ดิสก์ และ Backup',
    safetyClass: 'READ_ONLY_AUTOMATION',
    lockGroup: 'DIAGNOSTICS',
    enabled: false,
    intervalMinutes: 60,
    maxRetries: 1,
    timeoutMs: 25_000,
    allowedRolesToRun: ['ADMIN'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
  {
    ruleKey: 'BACKUP_STATUS_CHECK',
    labelThai: 'ตรวจสอบความพร้อม Backup และ Snapshot (Read-Only)',
    descriptionThai:
      'ตรวจอายุ ความสมบูรณ์ของ Checksum และสถานะ Last Known Good ของ Snapshot และไฟล์สำรอง (ไม่ Restore อัตโนมัติ)',
    safetyClass: 'READ_ONLY_AUTOMATION',
    lockGroup: 'DIAGNOSTICS',
    enabled: false,
    intervalMinutes: 240,
    maxRetries: 1,
    timeoutMs: 20_000,
    allowedRolesToRun: ['ADMIN'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
  {
    ruleKey: 'HOLIDAY_SOURCE_CHECK',
    labelThai: 'ตรวจประกาศวันหยุดจากแหล่งข้อมูลที่อนุญาต (Read-Only)',
    descriptionThai:
      'ตรวจสอบแหล่งข้อมูลวันหยุดราชการที่ได้รับอนุญาตและรายการรออนุมัติ (สร้างชุดตรวจสอบเท่านั้น ไม่อนุมัติอัตโนมัติ)',
    safetyClass: 'READ_ONLY_AUTOMATION',
    lockGroup: 'HOLIDAY_SYNC',
    enabled: false,
    intervalMinutes: 1440,
    maxRetries: 1,
    timeoutMs: 20_000,
    allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
  {
    ruleKey: 'SCANNER_SYNC',
    labelThai: 'ซิงก์ข้อมูลจากเครื่องสแกนลายนิ้วมือ (Controlled)',
    descriptionThai:
      'ดึงข้อมูลสแกนต้นฉบับผ่าน ScannerSyncCli.exe พร้อมล็อกร่วม SCANNER_IO ป้องกันการชนกับรอบอื่น',
    safetyClass: 'CONTROLLED_AUTOMATION',
    lockGroup: 'SCANNER_IO',
    enabled: false,
    intervalMinutes: 60,
    maxRetries: 1,
    timeoutMs: 120_000,
    allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
  {
    ruleKey: 'ATTENDANCE_PROCESS',
    labelThai: 'ประมวลผลเวลาปฏิบัติงานสำหรับงวดที่เปิดอยู่ (Controlled)',
    descriptionThai:
      'ประมวลผลข้อมูลสแกนที่จับคู่แล้วเข้าตาราง attendance โดยเคารพงวดปิดรอบ ขอบเขตวันที่ และรายการที่ HR รับรองแล้ว',
    safetyClass: 'CONTROLLED_AUTOMATION',
    lockGroup: 'ATTENDANCE_CALC',
    enabled: false,
    intervalMinutes: 60,
    maxRetries: 1,
    timeoutMs: 90_000,
    allowedRolesToRun: ['ADMIN', 'RESPONSIBLE_STAFF'],
    lastRunAt: null,
    lastSuccessAt: null,
    lastStatus: null,
    nextRunAt: null,
    updatedBy: 'system',
    updatedAt: null,
  },
];

let rulesMap = new Map<ApprovedAutomationTaskKey, AutomationRuleDefinition>();
let jobsList: AutomationJobRecord[] = [];
const cancelledJobIds = new Set<string>();
const activeExecutionControls = new Map<string, ActiveJobRuntimeControl>();
const customHandlersForTests = new Map<ApprovedAutomationTaskKey, AutomationTaskHandler>();
let initialized = false;
let stateFilePathOverride: string | null = null;
let terminationGraceMsOverrideForTests: number | null = null;
let engineTicker: NodeJS.Timeout | null = null;

let persistenceHealth: AutomationPersistenceHealth = {
  healthy: true,
  stateFilePath: '',
  storageMode: 'LOCAL_DEV_LOGS',
  lastLoadStatus: 'INITIALIZED_EMPTY',
  lastPersistError: null,
  lastPersistErrorAt: null,
  quarantinedFilePath: null,
  lastSavedAt: null,
  unconfirmedLockCount: 0,
};

function isProductionGuardActive(): boolean {
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.SAM_ATT_PRODUCTION_RUNTIME === 'true' ||
    process.env.SAM_ATT_DISABLE_TEST_HOOKS === 'true'
  );
}

function getEffectiveTerminationGraceMs(explicitOverride?: number): number {
  if (typeof explicitOverride === 'number' && Number.isFinite(explicitOverride) && explicitOverride >= 10) {
    return Math.min(10_000, Math.floor(explicitOverride));
  }
  if (terminationGraceMsOverrideForTests !== null) {
    return terminationGraceMsOverrideForTests;
  }
  return isAutomatedTestRuntime() ? 500 : 3000;
}

function hasPathTraversalSegment(rawPath: string): boolean {
  const normalized = String(rawPath || '').replace(/\\/g, '/');
  return normalized.split('/').some((seg) => seg === '..');
}

export function resolveAutomationStateFileLocation(): {
  filePath: string;
  storageMode: AutomationPersistenceHealth['storageMode'];
} {
  if (stateFilePathOverride) {
    return { filePath: stateFilePathOverride, storageMode: 'ENV_OVERRIDE' };
  }
  const explicitFile = process.env.SAM_ATT_AUTOMATION_STATE_PATH?.trim();
  if (explicitFile) {
    if (hasPathTraversalSegment(explicitFile)) {
      throw new Error('AUTOMATION_STATE_PATH_TRAVERSAL_REJECTED');
    }
    return { filePath: path.resolve(explicitFile), storageMode: 'ENV_OVERRIDE' };
  }
  const explicitDir = process.env.SAM_ATT_AUTOMATION_STATE_DIR?.trim();
  if (explicitDir) {
    if (hasPathTraversalSegment(explicitDir)) {
      throw new Error('AUTOMATION_STATE_DIR_TRAVERSAL_REJECTED');
    }
    return {
      filePath: path.join(path.resolve(explicitDir), 'automation_engine_state.json'),
      storageMode: 'ENV_OVERRIDE',
    };
  }
  if (isAutomatedTestRuntime()) {
    return {
      filePath: path.join(os.tmpdir(), `sam_att_automation_state_${process.pid}.json`),
      storageMode: 'TEST_TMPDIR',
    };
  }

  const cfg = loadConfig();
  if (cfg.nodeEnv === 'production' || fs.existsSync(cfg.paths.deploymentsDir)) {
    return {
      filePath: path.join(
        cfg.paths.deploymentsDir,
        'state',
        'automation',
        'automation_engine_state.json'
      ),
      storageMode: 'EXTERNAL_DEPLOYMENTS_STATE',
    };
  }

  return {
    filePath: path.resolve(process.cwd(), 'logs', 'automation_engine_state.json'),
    storageMode: 'LOCAL_DEV_LOGS',
  };
}

function validateStatePathSafety(filePath: string): void {
  const dir = path.dirname(filePath);
  // Check existing ancestors for reparse points / symlinks
  if (fs.existsSync(dir)) {
    assertNoReparsePoint(dir, 'automationStateDir');
  }
  if (fs.existsSync(filePath)) {
    assertNoReparsePoint(filePath, 'automationStateFile');
  }
}

function cloneDefaultRules(): Map<ApprovedAutomationTaskKey, AutomationRuleDefinition> {
  const m = new Map<ApprovedAutomationTaskKey, AutomationRuleDefinition>();
  for (const r of DEFAULT_RULES) {
    m.set(r.ruleKey, { ...r, allowedRolesToRun: [...r.allowedRolesToRun] });
  }
  return m;
}

function addMinutesBkk(minutes: number): string {
  const bkkOffsetMs = 7 * 60 * 60 * 1000;
  const dt = new Date(Date.now() + minutes * 60_000 + bkkOffsetMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  const ss = String(dt.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

function writeAtomicJsonWithFsync(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  validateStatePathSafety(filePath);

  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  try {
    fs.writeSync(fd, content, 0, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  try {
    fs.renameSync(tmpPath, filePath);
  } catch (renameErr: unknown) {
    const code = String((renameErr as { code?: string })?.code || '');
    if (code === 'EPERM' || code === 'EEXIST' || code === 'EXDEV') {
      fs.copyFileSync(tmpPath, filePath);
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
    } else {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // best-effort cleanup
      }
      throw renameErr;
    }
  }
}

function persistStateToDisk(): boolean {
  try {
    const { filePath, storageMode } = resolveAutomationStateFileLocation();
    const savedAt = nowBkkString();
    const payload: PersistedAutomationState = {
      schemaVersion: 1,
      savedAt,
      rules: Array.from(rulesMap.values()),
      jobs: jobsList.slice(0, MAX_RETAINED_JOBS),
    };
    writeAtomicJsonWithFsync(filePath, JSON.stringify(payload, null, 2));
    persistenceHealth = {
      ...persistenceHealth,
      healthy: true,
      stateFilePath: filePath,
      storageMode,
      lastPersistError: null,
      lastPersistErrorAt: null,
      lastSavedAt: savedAt,
    };
    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const ts = nowBkkString();
    persistenceHealth = {
      ...persistenceHealth,
      healthy: false,
      lastPersistError: message,
      lastPersistErrorAt: ts,
    };
    console.error(`[AutomationEngine] CRITICAL: Failed to persist automation state: ${message}`);
    return false;
  }
}

function normalizePersistedJob(rawJob: Partial<AutomationJobRecord>): AutomationJobRecord {
  return {
    jobId: String(rawJob.jobId || `AUTO-LEGACY-${Date.now()}`),
    ruleKey: rawJob.ruleKey as ApprovedAutomationTaskKey,
    labelThai: String(rawJob.labelThai || rawJob.ruleKey || ''),
    safetyClass: (rawJob.safetyClass || 'READ_ONLY_AUTOMATION') as AutomationSafetyClass,
    lockGroup: (rawJob.lockGroup || 'DIAGNOSTICS') as ConcurrencyLockGroup,
    status: (rawJob.status || 'FAILED') as AutomationJobStatus,
    triggerMode: (rawJob.triggerMode || 'MANUAL') as 'MANUAL' | 'SCHEDULED' | 'RETRY',
    idempotencyKey: rawJob.idempotencyKey ?? null,
    actorUsername: String(rawJob.actorUsername || 'system'),
    actorRole: String(rawJob.actorRole || 'SYSTEM'),
    currentStep: String(rawJob.currentStep || ''),
    progressCurrent: rawJob.progressCurrent ?? null,
    progressTotal: rawJob.progressTotal ?? null,
    progressPercent: rawJob.progressPercent ?? null,
    attemptCount: Number(rawJob.attemptCount || 0),
    maxRetries: Number(rawJob.maxRetries ?? 1),
    timeoutMs: Number(rawJob.timeoutMs ?? 30_000),
    queuedAt: String(rawJob.queuedAt || nowBkkString()),
    startedAt: rawJob.startedAt ?? null,
    finishedAt: rawJob.finishedAt ?? null,
    errorCode: rawJob.errorCode ?? null,
    errorMessage: rawJob.errorMessage ?? null,
    resultSummary: rawJob.resultSummary ?? null,
    validatedPayload:
      rawJob.validatedPayload && typeof rawJob.validatedPayload === 'object'
        ? { ...rawJob.validatedPayload }
        : null,
    originalJobId: rawJob.originalJobId ?? null,
    retriedFromJobId: rawJob.retriedFromJobId ?? null,
    retryChainDepth: Number.isInteger(rawJob.retryChainDepth) ? Number(rawJob.retryChainDepth) : 0,
    uncertainWrite: Boolean(rawJob.uncertainWrite),
    terminationAcknowledgedBy: rawJob.terminationAcknowledgedBy ?? null,
    terminationAcknowledgedAt: rawJob.terminationAcknowledgedAt ?? null,
    logs: Array.isArray(rawJob.logs) ? rawJob.logs.slice(-MAX_LOGS_PER_JOB) : [],
  };
}

function tryMigrateLegacyStateIfNeeded(targetFilePath: string): boolean {
  if (fs.existsSync(targetFilePath)) return false;
  if (isAutomatedTestRuntime() || stateFilePathOverride) return false;
  const legacyPath = path.resolve(process.cwd(), 'logs', 'automation_engine_state.json');
  if (path.resolve(legacyPath) === path.resolve(targetFilePath)) return false;
  if (!fs.existsSync(legacyPath)) return false;

  try {
    assertNoReparsePoint(legacyPath, 'legacyAutomationStateFile');
    const raw = fs.readFileSync(legacyPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedAutomationState>;
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) {
      return false;
    }
    writeAtomicJsonWithFsync(targetFilePath, raw);
    console.info(
      `[AutomationEngine] Non-destructively migrated legacy automation state to external path: ${targetFilePath}`
    );
    return true;
  } catch {
    return false;
  }
}

export function recoverAutomationEngineAfterRestart(): {
  recoveredInterruptedCount: number;
  loadedJobsCount: number;
  persistenceHealthy: boolean;
  quarantinedFilePath: string | null;
} {
  rulesMap = cloneDefaultRules();
  jobsList = [];
  cancelledJobIds.clear();
  activeExecutionControls.clear();
  resetCoordinatorStateForTests();

  let recoveredInterruptedCount = 0;
  let filePath = '';
  let storageMode: AutomationPersistenceHealth['storageMode'] = 'LOCAL_DEV_LOGS';

  try {
    const loc = resolveAutomationStateFileLocation();
    filePath = loc.filePath;
    storageMode = loc.storageMode;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    persistenceHealth = {
      healthy: false,
      stateFilePath: '',
      storageMode: 'ENV_OVERRIDE',
      lastLoadStatus: 'LOAD_ERROR',
      lastPersistError: message,
      lastPersistErrorAt: nowBkkString(),
      quarantinedFilePath: null,
      lastSavedAt: null,
      unconfirmedLockCount: 0,
    };
    initialized = true;
    return {
      recoveredInterruptedCount: 0,
      loadedJobsCount: 0,
      persistenceHealthy: false,
      quarantinedFilePath: null,
    };
  }

  const migrated = tryMigrateLegacyStateIfNeeded(filePath);

  if (!fs.existsSync(filePath)) {
    persistenceHealth = {
      healthy: true,
      stateFilePath: filePath,
      storageMode,
      lastLoadStatus: 'INITIALIZED_EMPTY',
      lastPersistError: null,
      lastPersistErrorAt: null,
      quarantinedFilePath: null,
      lastSavedAt: null,
      unconfirmedLockCount: 0,
    };
    initialized = true;
    return {
      recoveredInterruptedCount: 0,
      loadedJobsCount: 0,
      persistenceHealthy: true,
      quarantinedFilePath: null,
    };
  }

  try {
    validateStatePathSafety(filePath);
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedAutomationState>;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.schemaVersion !== 1 ||
      !Array.isArray(parsed.rules) ||
      !Array.isArray(parsed.jobs)
    ) {
      throw new Error('INVALID_PERSISTED_AUTOMATION_STATE_SCHEMA');
    }

    for (const savedRule of parsed.rules) {
      if (savedRule && rulesMap.has(savedRule.ruleKey)) {
        const base = rulesMap.get(savedRule.ruleKey)!;
        const enabledVal = typeof savedRule.enabled === 'boolean' ? savedRule.enabled : false;
        const intervalVal =
          typeof savedRule.intervalMinutes === 'number' &&
          Number.isInteger(savedRule.intervalMinutes) &&
          savedRule.intervalMinutes >= 15 &&
          savedRule.intervalMinutes <= 10080
            ? savedRule.intervalMinutes
            : base.intervalMinutes;
        const maxRetriesVal =
          typeof savedRule.maxRetries === 'number' &&
          Number.isInteger(savedRule.maxRetries) &&
          savedRule.maxRetries >= 0 &&
          savedRule.maxRetries <= 3
            ? savedRule.maxRetries
            : base.maxRetries;
        const timeoutVal =
          typeof savedRule.timeoutMs === 'number' &&
          Number.isInteger(savedRule.timeoutMs) &&
          savedRule.timeoutMs >= 5000 &&
          savedRule.timeoutMs <= 300_000
            ? savedRule.timeoutMs
            : base.timeoutMs;

        rulesMap.set(savedRule.ruleKey, {
          ...base,
          enabled: enabledVal,
          intervalMinutes: intervalVal,
          maxRetries: maxRetriesVal,
          timeoutMs: timeoutVal,
          lastRunAt: savedRule.lastRunAt || null,
          lastSuccessAt: savedRule.lastSuccessAt || null,
          lastStatus: savedRule.lastStatus || null,
          nextRunAt: enabledVal ? addMinutesBkk(intervalVal) : null,
          updatedBy: savedRule.updatedBy || base.updatedBy,
          updatedAt: savedRule.updatedAt || null,
        });
      }
    }

    const now = nowBkkString();
    jobsList = parsed.jobs.slice(0, MAX_RETAINED_JOBS).map((rawJob) => {
      const job = normalizePersistedJob(rawJob);
      if (
        job.status === 'RUNNING' ||
        job.status === 'RETRYING' ||
        job.status === 'QUEUED' ||
        job.status === 'CANCELLATION_PENDING' ||
        job.status === 'TERMINATION_UNCONFIRMED'
      ) {
        recoveredInterruptedCount++;
        const wasControlled = job.safetyClass === 'CONTROLLED_AUTOMATION';
        return {
          ...job,
          status: 'FAILED',
          finishedAt: now,
          errorCode: 'INTERRUPTED_BY_RESTART',
          uncertainWrite: job.uncertainWrite || wasControlled,
          errorMessage: wasControlled
            ? 'งานประเภท Controlled หยุดชะงักหลังรีสตาร์ทเซิร์ฟเวอร์ ระบบไม่รันซ้ำอัตโนมัติ (uncertainWrite=true) กรุณาตรวจสอบผลก่อนสั่งรันใหม่ด้วยตนเอง'
            : 'งานหยุดชะงักเนื่องจากการรีสตาร์ทเซิร์ฟเวอร์ ระบบกู้คืนสถานะอย่างปลอดภัยแล้ว (ไม่รันซ้ำอัตโนมัติ)',
          currentStep: 'หยุดชะงักหลังรีสตาร์ทระบบ (กู้คืนสถานะแล้ว — ไม่รันซ้ำอัตโนมัติ)',
          logs: [
            ...job.logs.slice(-(MAX_LOGS_PER_JOB - 1)),
            {
              timestamp: now,
              level: 'WARN',
              message: `Recovery on startup: reconciled stale ${job.status} job to FAILED (INTERRUPTED_BY_RESTART, autoReplay=false).`,
            },
          ],
        };
      }
      return job;
    });

    persistenceHealth = {
      healthy: true,
      stateFilePath: filePath,
      storageMode,
      lastLoadStatus: migrated ? 'MIGRATED_FROM_LEGACY' : 'OK',
      lastPersistError: null,
      lastPersistErrorAt: null,
      quarantinedFilePath: null,
      lastSavedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : null,
      unconfirmedLockCount: 0,
    };

    initialized = true;
    if (recoveredInterruptedCount > 0) {
      persistStateToDisk();
    }
    return {
      recoveredInterruptedCount,
      loadedJobsCount: jobsList.length,
      persistenceHealthy: persistenceHealth.healthy,
      quarantinedFilePath: null,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const quarantinePath = `${filePath}.corrupt.${Date.now()}`;
    let actualQuarantinePath: string | null = null;
    try {
      if (fs.existsSync(filePath)) {
        fs.renameSync(filePath, quarantinePath);
        actualQuarantinePath = quarantinePath;
      }
    } catch {
      actualQuarantinePath = null;
    }

    rulesMap = cloneDefaultRules();
    jobsList = [];
    persistenceHealth = {
      healthy: false,
      stateFilePath: filePath,
      storageMode,
      lastLoadStatus: 'CORRUPT_QUARANTINED',
      lastPersistError: `CORRUPT_AUTOMATION_STATE: ${message}`,
      lastPersistErrorAt: nowBkkString(),
      quarantinedFilePath: actualQuarantinePath,
      lastSavedAt: null,
      unconfirmedLockCount: 0,
    };
    console.error(
      `[AutomationEngine] CRITICAL: Persisted state corrupt and quarantined (${actualQuarantinePath ?? 'rename failed'}): ${message}`
    );
    initialized = true;
    return {
      recoveredInterruptedCount: 0,
      loadedJobsCount: 0,
      persistenceHealthy: false,
      quarantinedFilePath: actualQuarantinePath,
    };
  }
}

function ensureInitialized(): void {
  if (!initialized) {
    recoverAutomationEngineAfterRestart();
  }
}

export function inspectAutomationStateCompatibilityReadOnly(): {
  healthy: boolean;
  storageMode: AutomationPersistenceHealth['storageMode'];
  stateFilePath: string;
  insideAppDirectory: boolean;
  lastLoadStatus: AutomationPersistenceHealth['lastLoadStatus'];
  lastPersistError: string | null;
  quarantinedFilePath: string | null;
  unconfirmedLocks: SharedLockEntry[];
} {
  ensureInitialized();
  const appRoot = path.resolve(process.cwd());
  const resolvedState = persistenceHealth.stateFilePath
    ? path.resolve(persistenceHealth.stateFilePath)
    : '';
  const insideAppDirectory = Boolean(
    resolvedState &&
      (resolvedState === appRoot || resolvedState.startsWith(`${appRoot}${path.sep}`))
  );
  const unconfirmedLocks = listActiveSharedLocks().filter((l) => l.terminationUnconfirmed);
  return {
    healthy: persistenceHealth.healthy && unconfirmedLocks.length === 0,
    storageMode: persistenceHealth.storageMode,
    stateFilePath: persistenceHealth.stateFilePath,
    insideAppDirectory,
    lastLoadStatus: persistenceHealth.lastLoadStatus,
    lastPersistError: persistenceHealth.lastPersistError,
    quarantinedFilePath: persistenceHealth.quarantinedFilePath,
    unconfirmedLocks,
  };
}

export function assertAutomationActionAllowed(taskKey: string): {
  allowed: boolean;
  code?: string;
  message?: string;
} {
  ensureInitialized();
  const normalized = String(taskKey || '').trim().toUpperCase();
  if (HUMAN_APPROVAL_ONLY_ACTIONS.has(normalized)) {
    return {
      allowed: false,
      code: 'HUMAN_APPROVAL_REQUIRED',
      message: `กิจกรรม "${normalized}" จัดอยู่ในกลุ่มต้องได้รับอนุมัติจากเจ้าหน้าที่โดยตรง (HUMAN_APPROVAL_REQUIRED) ไม่อนุญาตให้ทำงานอัตโนมัติ`,
    };
  }
  if (!rulesMap.has(normalized as ApprovedAutomationTaskKey)) {
    return {
      allowed: false,
      code: 'UNKNOWN_AUTOMATION_TASK',
      message: `ไม่พบรหัสงานอัตโนมัติ "${normalized}" ในรายการที่ระบบอนุญาต`,
    };
  }
  return { allowed: true };
}

function countInclusiveDays(dateFrom: string, dateTo: string): number {
  const start = Date.parse(`${dateFrom}T00:00:00Z`);
  const end = Date.parse(`${dateTo}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return -1;
  return Math.floor((end - start) / 86_400_000) + 1;
}

function getScheduledAttendanceWindowDays(): number {
  const parsed = Number(process.env.SAM_ATT_AUTOMATION_ATTENDANCE_WINDOW_DAYS);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 7) {
    return parsed;
  }
  return 2;
}

/**
 * IW-02 & IW-13: Strict per-task payload validation with explicit allowlists.
 * Rejects unknown fields (including legacy `allowWhenDisabledInTest`), invalid
 * calendar dates, oversized ranges, closed periods, and invalid scanner machines.
 */
async function validateAutomationPayload(params: {
  ruleKey: ApprovedAutomationTaskKey;
  rawPayload?: Record<string, unknown>;
  actorRole: string;
  triggerMode: 'MANUAL' | 'SCHEDULED' | 'RETRY';
}): Promise<
  | { ok: true; validatedPayload: Record<string, unknown> }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  const raw = params.rawPayload;
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
    return {
      ok: false,
      statusCode: 400,
      errorCode: 'INVALID_PAYLOAD_FIELDS',
      message: 'payload ต้องเป็น JSON Object ที่ถูกต้องเท่านั้น',
    };
  }
  const obj: Record<string, unknown> = raw ? { ...raw } : {};
  const keys = Object.keys(obj);

  const checkAllowedKeys = (allowed: readonly string[]) => {
    const allowedSet = new Set(allowed);
    const unknown = keys.filter((k) => !allowedSet.has(k));
    if (unknown.length > 0) {
      return {
        ok: false as const,
        statusCode: 400,
        errorCode: 'INVALID_PAYLOAD_FIELDS',
        message: `ไม่อนุญาตฟิลด์ที่ไม่รองรับใน payload ของงาน ${params.ruleKey}: ${unknown.join(', ')}`,
      };
    }
    return null;
  };

  if (
    params.ruleKey === 'DATA_INTEGRITY_CHECK' ||
    params.ruleKey === 'SYSTEM_HEALTH_CHECK' ||
    params.ruleKey === 'BACKUP_STATUS_CHECK'
  ) {
    const err = checkAllowedKeys([]);
    if (err) return err;
    return { ok: true, validatedPayload: {} };
  }

  if (params.ruleKey === 'HOLIDAY_SOURCE_CHECK') {
    const err = checkAllowedKeys(['checkRemoteSource', 'targetYearCe']);
    if (err) return err;
    const validated: Record<string, unknown> = {};
    if (obj.checkRemoteSource !== undefined) {
      if (typeof obj.checkRemoteSource !== 'boolean') {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_PAYLOAD_FIELDS',
          message: 'checkRemoteSource ต้องเป็น boolean (true/false) เท่านั้น',
        };
      }
      validated.checkRemoteSource = obj.checkRemoteSource;
    }
    if (obj.targetYearCe !== undefined) {
      if (
        typeof obj.targetYearCe !== 'number' ||
        !Number.isInteger(obj.targetYearCe) ||
        obj.targetYearCe < 2000 ||
        obj.targetYearCe > 2100
      ) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_PAYLOAD_FIELDS',
          message: 'targetYearCe ต้องเป็นปี ค.ศ. จำนวนเต็มระหว่าง 2000 ถึง 2100',
        };
      }
      validated.targetYearCe = obj.targetYearCe;
    }
    return { ok: true, validatedPayload: validated };
  }

  if (params.ruleKey === 'SCANNER_SYNC') {
    const err = checkAllowedKeys(['machineNo']);
    if (err) return err;
    const validated: Record<string, unknown> = {};
    if (obj.machineNo !== undefined && obj.machineNo !== null) {
      if (
        typeof obj.machineNo !== 'number' ||
        !Number.isInteger(obj.machineNo) ||
        obj.machineNo <= 0
      ) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_SCANNER_MACHINE',
          message: 'machineNo ต้องเป็นเลขเครื่องสแกนจำนวนเต็มบวกเท่านั้น',
        };
      }
      const rows = await dbQuery<{ machine_no: number; is_enabled: number }>(
        'SELECT machine_no, is_enabled FROM scanner_devices WHERE machine_no = ? LIMIT 1',
        [obj.machineNo]
      );
      if (rows.length === 0) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_SCANNER_MACHINE',
          message: `ไม่พบเครื่องสแกนหมายเลข #${obj.machineNo} ในทะเบียนระบบ`,
        };
      }
      if (Number(rows[0].is_enabled) !== 1) {
        return {
          ok: false,
          statusCode: 409,
          errorCode: 'SCANNER_MACHINE_DISABLED',
          message: `เครื่องสแกนหมายเลข #${obj.machineNo} ถูกปิดใช้งานอยู่ ไม่สามารถสั่งซิงก์ได้`,
        };
      }
      validated.machineNo = obj.machineNo;
    }
    return { ok: true, validatedPayload: validated };
  }

  if (params.ruleKey === 'ATTENDANCE_PROCESS') {
    const err = checkAllowedKeys(['dateFrom', 'dateTo', 'departmentName', 'confirmed']);
    if (err) return err;

    const bkk = getCurrentBangkokDateParts();
    const hasCustomDate = obj.dateFrom !== undefined || obj.dateTo !== undefined;
    let dateFrom: string;
    let dateTo: string;

    if (hasCustomDate) {
      if (typeof obj.dateFrom !== 'string' || typeof obj.dateTo !== 'string') {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_DATE_FORMAT',
          message: 'ต้องระบุทั้ง dateFrom และ dateTo ในรูปแบบ YYYY-MM-DD',
        };
      }
      dateFrom = obj.dateFrom.trim();
      dateTo = obj.dateTo.trim();
      if (!isValidCalendarYmd(dateFrom) || !isValidCalendarYmd(dateTo)) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_DATE_FORMAT',
          message: `วันที่ไม่ถูกต้องตามปฏิทิน (dateFrom=${dateFrom}, dateTo=${dateTo})`,
        };
      }
      if (dateFrom > dateTo) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_DATE_RANGE',
          message: `ช่วงวันที่ไม่ถูกต้อง: dateFrom (${dateFrom}) ต้องไม่มากกว่า dateTo (${dateTo})`,
        };
      }
      if (params.triggerMode === 'MANUAL' && obj.confirmed !== true) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'CONFIRMATION_REQUIRED',
          message:
            'การสั่งประมวลผลเวลาปฏิบัติงานแบบกำหนดช่วงวันที่เองต้องยืนยันคำสั่งอย่างชัดเจน (confirmed: true)',
        };
      }
      const span = countInclusiveDays(dateFrom, dateTo);
      const maxAllowedDays = params.actorRole === 'ADMIN' ? 31 : 7;
      if (span <= 0 || span > maxAllowedDays) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'DATE_RANGE_TOO_LARGE',
          message: `ช่วงวันที่ที่ขอ (${span} วัน) เกินขอบเขตที่อนุญาตสำหรับสิทธิ์ ${params.actorRole} (สูงสุด ${maxAllowedDays} วันต่อรอบ)`,
        };
      }
    } else if (params.triggerMode === 'SCHEDULED') {
      const windowDays = getScheduledAttendanceWindowDays();
      dateTo = bkk.todayYmd;
      dateFrom = addDaysYmd(dateTo, -(windowDays - 1));
    } else {
      dateFrom = bkk.todayYmd;
      dateTo = bkk.todayYmd;
    }

    let departmentName: string | null = null;
    if (obj.departmentName !== undefined && obj.departmentName !== null && obj.departmentName !== '') {
      if (typeof obj.departmentName !== 'string' || obj.departmentName.trim().length > 120) {
        return {
          ok: false,
          statusCode: 400,
          errorCode: 'INVALID_PAYLOAD_FIELDS',
          message: 'departmentName ต้องเป็นข้อความความยาวไม่เกิน 120 ตัวอักษร',
        };
      }
      departmentName = obj.departmentName.trim();
    }

    const closedPeriods = await findClosedPeriodsInRange(dateFrom, dateTo);
    if (closedPeriods.length > 0 && params.triggerMode !== 'SCHEDULED') {
      return {
        ok: false,
        statusCode: 409,
        errorCode: 'PERIOD_CLOSED',
        message: `ไม่สามารถประมวลผลช่วงวันที่ ${dateFrom} ถึง ${dateTo} ได้ เนื่องจากมีงวดที่ปิดรอบแล้ว (${closedPeriods.join(', ')})`,
      };
    }

    return {
      ok: true,
      validatedPayload: {
        dateFrom,
        dateTo,
        ...(departmentName ? { departmentName } : {}),
        ...(obj.confirmed === true ? { confirmed: true } : {}),
      },
    };
  }

  return {
    ok: false,
    statusCode: 400,
    errorCode: 'UNKNOWN_AUTOMATION_TASK',
    message: `ไม่รองรับงาน ${params.ruleKey}`,
  };
}

async function runDefaultHandler(
  taskKey: ApprovedAutomationTaskKey,
  ctx: AutomationTaskExecutionContext,
  payload?: Record<string, unknown>
): Promise<{
  status?: 'SUCCESS' | 'SKIPPED' | 'WAITING_APPROVAL';
  summary: Record<string, unknown>;
  message?: string;
}> {
  const override = customHandlersForTests.get(taskKey);
  if (override) {
    return override(ctx, payload);
  }

  if (taskKey === 'DATA_INTEGRITY_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบรหัสสแกนที่ยังไม่จับคู่และรหัสซ้ำซ้อน', current: 1, total: 3 });
    const [mapRows, unprocessedRows, mappingIssuesRows] = await Promise.all([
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
      dbQuery<{ mapping_status: string; cnt: number }>(
        'SELECT mapping_status, COUNT(*) AS cnt FROM personnel WHERE is_active = 1 GROUP BY mapping_status'
      ),
    ]);
    if (ctx.isCancelled()) {
      return { status: 'SKIPPED', summary: { cancelled: true } };
    }
    ctx.reportProgress({ step: 'ตรวจสอบรายการลงเวลาที่รอ HR ตรวจสอบ', current: 2, total: 3 });
    const pendingHrRows = await dbQuery<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM attendance WHERE review_status IN ('PENDING', 'NEEDS_RE_REVIEW') AND status <> 'NORMAL'"
    );
    const unmatchedScans = Number(mapRows.find((r) => r.mapping_state === 'UNMATCHED')?.cnt || 0);
    const conflictScans = Number(mapRows.find((r) => r.mapping_state === 'CONFLICT')?.cnt || 0);
    const unprocessedMatched = Number(unprocessedRows[0]?.cnt || 0);
    const missingMappings = Number(
      mappingIssuesRows.find((r) => r.mapping_status === 'MISSING_FINGLE_ID')?.cnt || 0
    );
    const duplicateMappings = Number(
      mappingIssuesRows.find((r) => r.mapping_status === 'DUPLICATE_FINGLE_ID')?.cnt || 0
    );
    const pendingHrReviews = Number(pendingHrRows[0]?.cnt || 0);
    ctx.reportProgress({ step: 'สรุปผลการตรวจสอบความครบถ้วนเรียบร้อย', current: 3, total: 3 });
    return {
      status: 'SUCCESS',
      summary: {
        unmatchedScans,
        conflictScans,
        unprocessedMatched,
        missingMappings,
        duplicateMappings,
        pendingHrReviews,
        readOnly: true,
      },
      message: `ตรวจครบถ้วน: สแกนไม่พบชื่อ ${unmatchedScans}, ขัดแย้ง ${conflictScans}, รอประมวลผล ${unprocessedMatched}, รอตรวจ HR ${pendingHrReviews}`,
    };
  }

  if (taskKey === 'SYSTEM_HEALTH_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบการเชื่อมต่อฐานข้อมูลและ Schema', current: 1, total: 3 });
    const t0 = Date.now();
    await dbQuery('SELECT 1 AS ok');
    const dbLatencyMs = Date.now() - t0;
    const dbInspection = await inspectMigrationsDetailedReadOnly();

    ctx.reportProgress({ step: 'ตรวจสอบสถานะเครื่องสแกนและ Scheduler', current: 2, total: 3 });
    const scheduler = getScannerSchedulerStatus();
    const scannerCounts = await dbQuery<{ total: number; enabled: number }>(
      'SELECT COUNT(*) AS total, SUM(CASE WHEN is_enabled = 1 THEN 1 ELSE 0 END) AS enabled FROM scanner_devices'
    );

    ctx.reportProgress({ step: 'สรุปผลตรวจสุขภาพระบบ', current: 3, total: 3 });
    const cfg = loadConfig();
    return {
      status: 'SUCCESS',
      summary: {
        appVersion: readPackageVersion(),
        dbEngine: cfg.dbEngine,
        dbLatencyMs,
        appliedMigrations: dbInspection.appliedMigrations.length,
        pendingMigrations: dbInspection.pendingFiles.length,
        checksumMismatches: dbInspection.checksumMismatches.length,
        scannersTotal: Number(scannerCounts[0]?.total || 0),
        scannersEnabled: Number(scannerCounts[0]?.enabled || 0),
        scannerSchedulerActive: scheduler.timerActive,
        automationPersistenceHealthy: persistenceHealth.healthy,
        webUpdateEnabled: false,
      },
      message: `ตรวจสุขภาพระบบสำเร็จ (DB ${dbLatencyMs} ms, Migration ${dbInspection.appliedMigrations.length} ฉบับ)`,
    };
  }

  if (taskKey === 'BACKUP_STATUS_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบ Application Snapshots และ Database Backups (Read-Only)', current: 1, total: 2 });
    const report = await inspectBackupAndRecoveryStatus();
    ctx.reportProgress({ step: 'สรุปผลตรวจสอบความพร้อมสำรองข้อมูล', current: 2, total: 2 });

    return {
      status: 'SUCCESS',
      summary: {
        snapshotRoot: report.applicationSnapshots.snapshotRoot,
        appSnapshotCount: report.applicationSnapshots.totalCount,
        verifiedSnapshotCount: report.applicationSnapshots.verifiedRollbackEligibleCount,
        lastKnownGoodPresent: Boolean(report.applicationSnapshots.lastKnownGood?.snapshotName),
        dbBackupDir: report.databaseBackups.backupDir,
        configuredSource: report.databaseBackups.configuredSource,
        dbBackupDirExists: report.databaseBackups.directoryExists,
        directoryAccessible: report.databaseBackups.directoryAccessible,
        dbBackupFileCount: report.databaseBackups.fileCount,
        verifiedChecksumCount: report.databaseBackups.verifiedChecksumCount,
        checksumMismatchCount: report.databaseBackups.checksumMismatchCount,
        isOutdated: report.databaseBackups.isOutdated,
        latestFileAgeHours: report.databaseBackups.latestFileAgeHours,
        recoveryReadiness: report.databaseBackups.recoveryReadiness,
        dbRecoveryVerifiedByRestoreDrill: false,
        autoRestorePerformed: false,
        honestLimitationThai: report.databaseBackups.honestLimitationThai,
      },
      message: `App Snapshot ${report.applicationSnapshots.totalCount} ชุด · DB Backup: ${report.databaseBackups.recoveryReadiness} (${report.databaseBackups.fileCount} ไฟล์, ตรง SHA-256 ${report.databaseBackups.verifiedChecksumCount}, ไม่ตรง ${report.databaseBackups.checksumMismatchCount})`,
    };
  }

  if (taskKey === 'HOLIDAY_SOURCE_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบการตั้งค่าแหล่งข้อมูลวันหยุดและรายการรออนุมัติ', current: 1, total: 3 });
    const [settingsRows, pendingBatches] = await Promise.all([
      dbQuery<{
        official_source_url: string | null;
        source_name: string | null;
        is_enabled: number;
        last_status: string | null;
      }>(
        'SELECT official_source_url, source_name, is_enabled, last_status FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
      ),
      dbQuery<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM holiday_import_batches WHERE status = 'PENDING_APPROVAL'"
      ),
    ]);
    const configuredUrl = settingsRows[0]?.official_source_url?.trim() || null;
    const sourceName = settingsRows[0]?.source_name?.trim() || 'แหล่งข้อมูลวันหยุดราชการที่ได้รับอนุญาต';
    const pendingCount = Number(pendingBatches[0]?.cnt || 0);
    const shouldCheckRemote = payload?.checkRemoteSource === true;

    if (!shouldCheckRemote) {
      ctx.reportProgress({ step: 'สรุปสถานะวันหยุด (ไม่อนุมัติอัตโนมัติ)', current: 3, total: 3 });
      return {
        status: pendingCount > 0 ? 'WAITING_APPROVAL' : 'SUCCESS',
        summary: {
          sourceConfigured: Boolean(configuredUrl),
          remoteCheckExecuted: false,
          pendingApprovalBatches: pendingCount,
          autoApplied: false,
          historicalAttendanceAutoRecalculated: false,
        },
        message:
          pendingCount > 0
            ? `พบชุดนำเข้าวันหยุดรอการตรวจสอบและอนุมัติจากเจ้าหน้าที่ HR จำนวน ${pendingCount} ชุด`
            : 'ไม่มีชุดวันหยุดค้างอนุมัติ (ระบบไม่อนุมัติวันหยุดอัตโนมัติ)',
      };
    }

    if (!configuredUrl) {
      return {
        status: 'SKIPPED',
        summary: {
          sourceConfigured: false,
          remoteCheckExecuted: false,
          reasonCode: 'SOURCE_NOT_CONFIGURED',
          pendingApprovalBatches: pendingCount,
          autoApplied: false,
        },
        message: 'ยังไม่ได้ตั้งค่า URL แหล่งข้อมูลวันหยุดราชการที่ได้รับอนุญาต',
      };
    }

    const targetYearCe =
      typeof payload?.targetYearCe === 'number'
        ? payload.targetYearCe
        : Number(getCurrentBangkokDateParts().todayYmd.slice(0, 4));

    ctx.reportProgress({ step: `ดึงและตรวจสอบข้อมูลวันหยุดปี ${targetYearCe} จากแหล่งข้อมูลที่อนุญาต`, current: 2, total: 3 });
    const fetchRes = await fetchOfficialHolidaySource({
      sourceUrl: configuredUrl,
      targetYearCe,
    });

    if (!fetchRes.ok) {
      if (fetchRes.reasonCode === 'HONEST_UPSTREAM_LIMITATION') {
        return {
          status: 'SKIPPED',
          summary: {
            sourceConfigured: true,
            remoteCheckExecuted: true,
            honestLimitation: true,
            reasonCode: fetchRes.reasonCode,
            httpStatus: fetchRes.httpStatus,
            pendingApprovalBatches: pendingCount,
            autoApplied: false,
          },
          message: fetchRes.message,
        };
      }
      const err = new Error(fetchRes.message) as Error & { code?: string };
      err.code = fetchRes.reasonCode;
      throw err;
    }

    const diffResult = await evaluateHolidayImportDiff(dbQuery, fetchRes.rows, { targetYearCe });
    const actionableCount = diffResult.summary.newCount + diffResult.summary.changedCount;

    let stagedBatchId: number | null = null;
    let duplicatePendingBatch = false;

    if (actionableCount > 0) {
      const existingPending = await dbQuery<{ id: number }>(
        "SELECT id FROM holiday_import_batches WHERE status = 'PENDING_APPROVAL' AND source_hash = ? LIMIT 1",
        [fetchRes.sourceHash]
      );
      if (existingPending.length > 0) {
        duplicatePendingBatch = true;
        stagedBatchId = Number(existingPending[0].id);
      } else {
        const retrievedDate = getCurrentBangkokDateParts().todayYmd;
        stagedBatchId = await dbTransaction(async (tx: DbTransactionContext) => {
          const ins = await tx.execute(
            `INSERT INTO holiday_import_batches (
              source_type, source_name, source_url, retrieved_date, target_year_ce,
              source_hash, status, total_items, new_count, changed_count, duplicate_count,
              conflict_count, invalid_count, created_by
            ) VALUES ('GOV_WEB_SYNC', ?, ?, ?, ?, ?, 'PENDING_APPROVAL', ?, ?, ?, ?, ?, ?, ?)`,
            [
              sourceName,
              configuredUrl,
              retrievedDate,
              targetYearCe,
              fetchRes.sourceHash,
              diffResult.summary.total,
              diffResult.summary.newCount,
              diffResult.summary.changedCount,
              diffResult.summary.duplicateCount,
              diffResult.summary.conflictCount,
              diffResult.summary.invalidCount,
              ctx.job.actorUsername,
            ]
          );
          const createdId = Number(ins.insertId);
          for (const item of diffResult.items) {
            await tx.execute(
              `INSERT INTO holiday_import_items (
                batch_id, holiday_date, holiday_name, category, scope_type,
                department_name, person_id, override_policy, announcement_ref, notes,
                diff_status, existing_holiday_id, has_shift_conflict, conflict_detail, approval_status
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')`,
              [
                createdId,
                item.holidayDate,
                item.holidayName,
                item.category,
                item.scopeType,
                item.departmentName,
                item.personId,
                item.overridePolicy,
                item.announcementRef,
                item.notes,
                item.diffStatus,
                item.existingHolidayId,
                item.hasShiftConflict ? 1 : 0,
                item.errorMessage,
              ]
            );
          }
          return createdId;
        });
      }
    }

    ctx.reportProgress({ step: 'สรุปผลตรวจสอบวันหยุด (ไม่นำเข้าหรืออนุมัติอัตโนมัติ)', current: 3, total: 3 });
    return {
      status: actionableCount > 0 || pendingCount > 0 ? 'WAITING_APPROVAL' : 'SUCCESS',
      summary: {
        sourceConfigured: true,
        remoteCheckExecuted: true,
        upstreamFormat: fetchRes.upstreamFormat,
        sourceHash: fetchRes.sourceHash,
        targetYearCe,
        diffSummary: diffResult.summary,
        stagedBatchId,
        duplicatePendingBatch,
        pendingApprovalBatches: pendingCount + (stagedBatchId && !duplicatePendingBatch ? 1 : 0),
        autoApplied: false,
        historicalAttendanceAutoRecalculated: false,
      },
      message:
        actionableCount > 0
          ? duplicatePendingBatch
            ? `พบชุดรออนุมัติที่ตรงกับประกาศล่าสุดอยู่แล้ว (Batch #${stagedBatchId}) รอเจ้าหน้าที่ HR ตรวจสอบและอนุมัติ`
            : `ตรวจพบประกาศวันหยุดใหม่/เปลี่ยนแปลง ${actionableCount} รายการ และสร้างชุดตรวจสอบ Batch #${stagedBatchId} รอ HR อนุมัติแล้ว (ไม่อนุมัติอัตโนมัติ)`
          : `ตรวจสอบแหล่งข้อมูลวันหยุดเรียบร้อย (${diffResult.summary.total} รายการ ซ้ำกับข้อมูลเดิมทั้งหมด ไม่มีรายการใหม่)`,
    };
  }

  if (taskKey === 'SCANNER_SYNC') {
    const cfg = loadConfig();
    if (!cfg.scanner.syncEnabled) {
      return {
        status: 'SKIPPED',
        summary: { reason: 'SCANNER_SYNC_DISABLED_BY_ENV' },
        message: 'ข้ามรอบซิงก์เนื่องจาก SCANNER_SYNC_ENABLED=false ในสภาพแวดล้อมปัจจุบัน',
      };
    }
    ctx.reportProgress({
      step: 'กำลังดึงข้อมูลจากเครื่องสแกนลายนิ้วมือ (ScannerSyncCli)',
      current: null,
      total: null,
    });
    const outcome = await executeScannerReaderSync({
      triggerMode: 'AUTOMATION_ENGINE',
      actorUsername: ctx.job.actorUsername,
      actorRole: ctx.job.actorRole,
      machineNo: typeof payload?.machineNo === 'number' ? payload.machineNo : null,
      requestId: ctx.job.jobId,
      jobId: ctx.job.jobId,
      signal: ctx.signal,
      heldSharedLockOwnerId: ctx.job.jobId,
    });
    return {
      status: 'SUCCESS',
      summary: {
        syncRunId: outcome.syncRunId,
        newScansInserted: outcome.newInserted,
        totalRead: outcome.totalRead,
      },
      message: `ซิงก์เครื่องสแกนสำเร็จ (เพิ่มสแกนใหม่ ${outcome.newInserted} รายการ)`,
    };
  }

  if (taskKey === 'ATTENDANCE_PROCESS') {
    const dateFrom = String(payload?.dateFrom || getCurrentBangkokDateParts().todayYmd);
    const dateTo = String(payload?.dateTo || dateFrom);
    const departmentName =
      typeof payload?.departmentName === 'string' && payload.departmentName.trim()
        ? payload.departmentName.trim()
        : undefined;

    const closedPeriods = await findClosedPeriodsInRange(dateFrom, dateTo);
    if (closedPeriods.length > 0) {
      if (ctx.job.triggerMode === 'SCHEDULED') {
        return {
          status: 'SKIPPED',
          summary: {
            reason: 'PERIOD_CLOSED',
            dateFrom,
            dateTo,
            closedPeriods,
          },
          message: `ข้ามการประมวลผลอัตโนมัติเนื่องจากช่วงวันที่ ${dateFrom} ถึง ${dateTo} อยู่ในงวดที่ปิดรอบแล้ว (${closedPeriods.join(', ')})`,
        };
      }
      const err = new Error(
        `ไม่สามารถประมวลผลช่วงวันที่ ${dateFrom} ถึง ${dateTo} ได้ เนื่องจากมีงวดที่ปิดรอบแล้ว (${closedPeriods.join(', ')})`
      ) as Error & { code?: string };
      err.code = 'PERIOD_CLOSED';
      throw err;
    }

    ctx.reportProgress({
      step: `กำลังประมวลผลเวลาปฏิบัติงานช่วง ${dateFrom} ถึง ${dateTo}`,
      current: null,
      total: null,
    });
    const res = await reprocessAttendanceRange({
      dateFrom,
      dateTo,
      actorUsername: ctx.job.actorUsername,
      actorRole: ctx.job.actorRole,
      requestId: ctx.job.jobId,
      ipAddress: '127.0.0.1',
    });
    return {
      status: 'SUCCESS',
      summary: {
        dateFrom,
        dateTo,
        departmentName: departmentName ?? null,
        totalProcessed: res.totalProcessed,
        changedCount: res.changedCount,
        unchangedCount: res.unchangedCount,
        reReviewFlaggedCount: res.reReviewFlaggedCount,
      },
      message: `ประมวลผลเวลาสำเร็จ ${res.totalProcessed} รายการ (เปลี่ยนแปลง ${res.changedCount} · รอตรวจสอบซ้ำ ${res.reReviewFlaggedCount} รายการ)`,
    };
  }

  throw new Error(`UNSUPPORTED_AUTOMATION_TASK: ${taskKey}`);
}

function waitForPromiseWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(false);
      }
    }, timeoutMs);
    promise.then(
      () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(true);
        }
      },
      () => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve(true);
        }
      }
    );
  });
}

async function finalizeJobAsTerminationUnconfirmed(
  job: AutomationJobRecord,
  rule: AutomationRuleDefinition,
  reason: string
): Promise<void> {
  const ts = nowBkkString();
  job.status = 'TERMINATION_UNCONFIRMED';
  job.finishedAt = ts;
  job.errorCode = 'TERMINATION_UNCONFIRMED';
  job.errorMessage = reason;
  job.uncertainWrite = true;
  job.currentStep = 'ไม่สามารถยืนยันการยุติงานได้ (คงสิทธิ์ล็อกไว้เพื่อความปลอดภัย)';
  job.logs.push({
    timestamp: ts,
    level: 'ERROR',
    message: `TERMINATION_UNCONFIRMED: ${reason}. Lock ${rule.lockGroup} retained fail-closed.`,
  });
  if (job.logs.length > MAX_LOGS_PER_JOB) {
    job.logs = job.logs.slice(-MAX_LOGS_PER_JOB);
  }
  rule.lastRunAt = ts;
  rule.lastStatus = 'TERMINATION_UNCONFIRMED';
  markSharedLockTerminationUnconfirmed(rule.lockGroup, job.jobId, reason);
  persistStateToDisk();

  await writeAuditLog({
    requestId: job.jobId,
    actorUsername: job.actorUsername,
    actorRole: job.actorRole,
    ipAddress: '127.0.0.1',
    action: 'AUTOMATION_JOB_TERMINATION_UNCONFIRMED',
    targetType: 'AUTOMATION_JOB',
    targetId: `${job.ruleKey}:${job.jobId}`,
    result: 'FAILURE',
    errorCode: 'TERMINATION_UNCONFIRMED',
    detail: {
      jobId: job.jobId,
      ruleKey: job.ruleKey,
      lockGroup: rule.lockGroup,
      reason,
      lockRetainedFailClosed: true,
    },
  });
}

async function executeJobWithRetryAndTimeout(
  job: AutomationJobRecord,
  rule: AutomationRuleDefinition,
  validatedPayload: Record<string, unknown>,
  options?: { terminationGraceMs?: number }
): Promise<AutomationJobRecord> {
  const maxAttempts = Math.max(1, job.maxRetries + 1);
  const graceMs = getEffectiveTerminationGraceMs(options?.terminationGraceMs);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (cancelledJobIds.has(job.jobId)) {
      job.status = 'CANCELLED';
      job.finishedAt = nowBkkString();
      job.currentStep = 'ถูกยกเลิกโดยผู้ใช้งาน';
      persistStateToDisk();
      return { ...job };
    }

    job.attemptCount = attempt;
    job.status = attempt === 1 ? 'RUNNING' : 'RETRYING';
    if (!job.startedAt) job.startedAt = nowBkkString();
    job.currentStep =
      attempt === 1
        ? `กำลังเริ่มดำเนินงาน: ${rule.labelThai}`
        : `กำลังลองใหม่ครั้งที่ ${attempt}/${maxAttempts}...`;
    job.logs.push({
      timestamp: nowBkkString(),
      level: 'INFO',
      message: `Attempt ${attempt}/${maxAttempts} started.`,
    });
    if (job.logs.length > MAX_LOGS_PER_JOB) {
      job.logs = job.logs.slice(-MAX_LOGS_PER_JOB);
    }
    persistStateToDisk();

    const controller = new AbortController();
    const control: ActiveJobRuntimeControl = {
      jobId: job.jobId,
      lockGroup: rule.lockGroup,
      controller,
      underlyingPromise: null,
      underlyingSettled: false,
      cancelRequested: false,
    };
    activeExecutionControls.set(job.jobId, control);

    const ctx: AutomationTaskExecutionContext = {
      job,
      signal: controller.signal,
      isCancelled: () => cancelledJobIds.has(job.jobId) || controller.signal.aborted,
      reportProgress: ({ step, current, total }) => {
        if (job.status === 'TERMINATION_UNCONFIRMED' || job.status === 'CANCELLED') return;
        job.currentStep = step;
        if (current !== undefined) job.progressCurrent = current;
        if (total !== undefined) job.progressTotal = total;
        if (
          typeof job.progressCurrent === 'number' &&
          typeof job.progressTotal === 'number' &&
          job.progressTotal > 0
        ) {
          job.progressPercent = Math.min(
            99,
            Math.max(0, Math.round((job.progressCurrent / job.progressTotal) * 100))
          );
        } else {
          job.progressPercent = null;
        }
      },
      appendLog: (level, message) => {
        job.logs.push({ timestamp: nowBkkString(), level, message });
        if (job.logs.length > MAX_LOGS_PER_JOB) {
          job.logs = job.logs.slice(-MAX_LOGS_PER_JOB);
        }
      },
    };

    const rawPromise = Promise.resolve().then(() =>
      runDefaultHandler(job.ruleKey, ctx, validatedPayload)
    );
    const trackedPromise = rawPromise.finally(() => {
      control.underlyingSettled = true;
      markSharedLockUnderlyingSettled(rule.lockGroup, job.jobId);
      if (job.status === 'TERMINATION_UNCONFIRMED') {
        job.logs.push({
          timestamp: nowBkkString(),
          level: 'INFO',
          message: 'Underlying execution finally settled in background; awaiting ADMIN acknowledgement to release lock.',
        });
        persistStateToDisk();
      }
    });
    // Prevent unhandled rejection warning if timed out before settling
    trackedPromise.catch(() => {});
    control.underlyingPromise = trackedPromise;

    let timedOut = false;
    const raceResult: {
      outcome: {
        status?: 'SUCCESS' | 'SKIPPED' | 'WAITING_APPROVAL';
        summary: Record<string, unknown>;
        message?: string;
      } | null;
      executionError: unknown;
    } = { outcome: null, executionError: null };

    await new Promise<void>((resolve) => {
      let raced = false;
      const timer = setTimeout(() => {
        if (raced) return;
        raced = true;
        timedOut = true;
        resolve();
      }, job.timeoutMs);

      trackedPromise.then(
        (res) => {
          if (raced) return;
          raced = true;
          clearTimeout(timer);
          raceResult.outcome = res;
          resolve();
        },
        (err) => {
          if (raced) return;
          raced = true;
          clearTimeout(timer);
          raceResult.executionError = err;
          resolve();
        }
      );
    });

    // Case A: Timed out -> abort signal and verify termination within bounded grace window
    if (timedOut) {
      if (!controller.signal.aborted) {
        controller.abort('AUTOMATION_TIMEOUT');
      }
      const settledWithinGrace = control.underlyingSettled
        ? true
        : await waitForPromiseWithTimeout(trackedPromise, graceMs);

      if (!settledWithinGrace) {
        await finalizeJobAsTerminationUnconfirmed(
          job,
          rule,
          `AUTOMATION_TIMEOUT (${job.timeoutMs} ms): งานไม่ตอบสนองต่อสัญญาณยุติภายใน ${graceMs} ms ระบบคงสิทธิ์ล็อก ${rule.lockGroup} ไว้และงดการรันซ้ำอัตโนมัติ`
        );
        return { ...job };
      }

      // Underlying execution genuinely stopped within grace window
      const timeoutErr = new Error(
        `AUTOMATION_TIMEOUT: งานเกินเวลาที่กำหนด (${job.timeoutMs} ms) และยืนยันการยุติการทำงานแล้ว`
      ) as Error & { code?: string };
      timeoutErr.code = 'AUTOMATION_TIMEOUT';
      raceResult.executionError = timeoutErr;
    }

    // Case B: Operator cancelled while running
    if (cancelledJobIds.has(job.jobId) || control.cancelRequested) {
      const currentStatus = job.status as AutomationJobStatus;
      if (!control.underlyingSettled) {
        // cancelAutomationJob already handles waiting & setting TERMINATION_UNCONFIRMED if unconfirmed
        if (currentStatus === 'TERMINATION_UNCONFIRMED') {
          return { ...job };
        }
        const settledOnCancel = await waitForPromiseWithTimeout(trackedPromise, graceMs);
        if (!settledOnCancel) {
          await finalizeJobAsTerminationUnconfirmed(
            job,
            rule,
            `CANCELLATION_UNCONFIRMED: งานไม่ยุติภายใน ${graceMs} ms หลังได้รับคำสั่งยกเลิก ระบบคงสิทธิ์ล็อก ${rule.lockGroup} ไว้`
          );
          return { ...job };
        }
      }
      if ((job.status as AutomationJobStatus) !== 'TERMINATION_UNCONFIRMED') {
        job.status = 'CANCELLED';
        job.finishedAt = nowBkkString();
        job.currentStep = 'ยกเลิกงานเรียบร้อยแล้ว (ยืนยันการยุติแล้ว)';
        job.logs.push({
          timestamp: job.finishedAt,
          level: 'WARN',
          message: 'Job cancellation confirmed after underlying execution settled.',
        });
        persistStateToDisk();
      }
      activeExecutionControls.delete(job.jobId);
      return { ...job };
    }

    // Case C: Handler succeeded
    const outcome = raceResult.outcome;
    const executionError = raceResult.executionError;
    if (!executionError && outcome) {
      activeExecutionControls.delete(job.jobId);
      const finalStatus = outcome.status || 'SUCCESS';
      job.status = finalStatus;
      job.finishedAt = nowBkkString();
      job.progressPercent = finalStatus === 'SUCCESS' ? 100 : job.progressPercent;
      job.currentStep = outcome.message || 'ดำเนินการเสร็จสมบูรณ์';
      job.resultSummary = outcome.summary;
      job.errorCode = null;
      job.errorMessage = null;
      job.logs.push({
        timestamp: job.finishedAt,
        level: 'INFO',
        message: `Completed with status ${finalStatus}: ${job.currentStep}`,
      });

      rule.lastRunAt = job.finishedAt;
      rule.lastStatus = finalStatus;
      if (finalStatus === 'SUCCESS') {
        rule.lastSuccessAt = job.finishedAt;
      }
      if (rule.enabled) {
        rule.nextRunAt = addMinutesBkk(rule.intervalMinutes);
      }

      persistStateToDisk();
      await writeAuditLog({
        requestId: job.jobId,
        actorUsername: job.actorUsername,
        actorRole: job.actorRole,
        ipAddress: '127.0.0.1',
        action: `AUTOMATION_JOB_${finalStatus}`,
        targetType: 'AUTOMATION_JOB',
        targetId: `${job.ruleKey}:${job.jobId}`,
        result: 'SUCCESS',
        detail: {
          jobId: job.jobId,
          ruleKey: job.ruleKey,
          safetyClass: job.safetyClass,
          triggerMode: job.triggerMode,
          attemptCount: job.attemptCount,
          summary: job.resultSummary,
        },
      });
      return { ...job };
    }

    // Case D: Handler threw an error
    const errObj = (executionError || new Error('UNKNOWN_AUTOMATION_ERROR')) as Error & {
      code?: string;
    };
    const errCode = errObj.code || 'AUTOMATION_EXECUTION_ERROR';
    const errMessage = errObj.message || 'เกิดข้อผิดพลาดระหว่างดำเนินงานอัตโนมัติ';

    if (
      errCode === 'SCANNER_TERMINATION_UNCONFIRMED' ||
      errCode === 'SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION' ||
      errCode === 'TERMINATION_UNCONFIRMED'
    ) {
      await finalizeJobAsTerminationUnconfirmed(job, rule, errMessage);
      return { ...job };
    }

    activeExecutionControls.delete(job.jobId);
    job.errorCode = errCode;
    job.errorMessage = errMessage;
    job.logs.push({
      timestamp: nowBkkString(),
      level: 'ERROR',
      message: `Attempt ${attempt}/${maxAttempts} failed (${errCode}): ${errMessage}`,
    });

    const canRetry =
      attempt < maxAttempts &&
      !cancelledJobIds.has(job.jobId) &&
      !NON_RETRYABLE_ERROR_CODES.has(errCode) &&
      !job.uncertainWrite;

    if (canRetry) {
      job.status = 'RETRYING';
      persistStateToDisk();
      const backoffMs = isAutomatedTestRuntime() ? 25 : Math.min(5000, 1000 * attempt);
      await new Promise((r) => setTimeout(r, backoffMs));
      continue;
    }

    job.status = cancelledJobIds.has(job.jobId) ? 'CANCELLED' : 'FAILED';
    job.finishedAt = nowBkkString();
    job.currentStep = job.status === 'CANCELLED' ? 'ยกเลิกงานแล้ว' : `ล้มเหลว (${errCode})`;
    rule.lastRunAt = job.finishedAt;
    rule.lastStatus = job.status;
    persistStateToDisk();

    await writeAuditLog({
      requestId: job.jobId,
      actorUsername: job.actorUsername,
      actorRole: job.actorRole,
      ipAddress: '127.0.0.1',
      action: `AUTOMATION_JOB_${job.status}`,
      targetType: 'AUTOMATION_JOB',
      targetId: `${job.ruleKey}:${job.jobId}`,
      result: 'FAILURE',
      errorCode: errCode,
      detail: {
        jobId: job.jobId,
        ruleKey: job.ruleKey,
        attemptCount: job.attemptCount,
        errorMessage: errMessage,
      },
    });
    return { ...job };
  }

  return { ...job };
}

export async function enqueueAndRunAutomationJob(params: {
  ruleKey: string;
  actorUsername: string;
  actorRole: string;
  triggerMode?: 'MANUAL' | 'SCHEDULED' | 'RETRY';
  idempotencyKey?: string | null;
  maxRetries?: number;
  timeoutMs?: number;
  terminationGraceMs?: number;
  payload?: Record<string, unknown>;
  awaitCompletion?: boolean;
  originalJobId?: string | null;
  retriedFromJobId?: string | null;
  retryChainDepth?: number;
}): Promise<
  | {
      ok: true;
      job: AutomationJobRecord;
      deduplicated?: boolean;
    }
  | {
      ok: false;
      statusCode: number;
      errorCode: string;
      message: string;
      activeJobId?: string;
    }
> {
  ensureInitialized();

  const check = assertAutomationActionAllowed(params.ruleKey);
  if (!check.allowed) {
    await writeAuditLog({
      requestId: `auto-blocked-${Date.now()}`,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      ipAddress: '127.0.0.1',
      action: 'AUTOMATION_JOB_BLOCKED',
      targetType: 'AUTOMATION_RULE',
      targetId: String(params.ruleKey || ''),
      result: 'BLOCKED',
      errorCode: check.code || 'HUMAN_APPROVAL_REQUIRED',
      detail: { reason: check.message },
    });
    return {
      ok: false,
      statusCode: check.code === 'HUMAN_APPROVAL_REQUIRED' ? 403 : 400,
      errorCode: check.code || 'INVALID_AUTOMATION_TASK',
      message: check.message || 'ไม่อนุญาตให้สั่งงานอัตโนมัติรายการนี้',
    };
  }

  const ruleKey = params.ruleKey.trim().toUpperCase() as ApprovedAutomationTaskKey;
  const rule = rulesMap.get(ruleKey)!;
  const triggerMode = params.triggerMode || 'MANUAL';

  // IW-02: Enforce role authorization inside engine (not just HTTP layer)
  if (params.actorRole !== 'SYSTEM' && params.actorRole !== 'ADMIN') {
    if (
      !rule.allowedRolesToRun.includes(params.actorRole as 'ADMIN' | 'RESPONSIBLE_STAFF')
    ) {
      await writeAuditLog({
        requestId: `auto-role-denied-${Date.now()}`,
        actorUsername: params.actorUsername,
        actorRole: params.actorRole,
        ipAddress: '127.0.0.1',
        action: 'AUTOMATION_JOB_FORBIDDEN',
        targetType: 'AUTOMATION_RULE',
        targetId: ruleKey,
        result: 'BLOCKED',
        errorCode: 'FORBIDDEN_ROLE',
        detail: { actorRole: params.actorRole, allowedRolesToRun: rule.allowedRolesToRun },
      });
      return {
        ok: false,
        statusCode: 403,
        errorCode: 'FORBIDDEN_ROLE',
        message: `สิทธิ์ ${params.actorRole} ไม่ได้รับอนุญาตให้สั่งทำงาน "${rule.labelThai}"`,
      };
    }
  }

  // IW-04: Fail-closed if state persistence is unhealthy for scheduled or controlled tasks
  if (
    !persistenceHealth.healthy &&
    (triggerMode === 'SCHEDULED' || rule.safetyClass === 'CONTROLLED_AUTOMATION')
  ) {
    return {
      ok: false,
      statusCode: 503,
      errorCode: 'AUTOMATION_STATE_UNAVAILABLE',
      message:
        'ระบบจัดเก็บสถานะ Automation ไม่พร้อมใช้งานหรือเสียหาย จึงระงับการรันอัตโนมัติและงานประเภท Controlled แบบ Fail-Closed จนกว่าจะแก้ไขแล้วเสร็จ',
    };
  }

  // IW-02 & IW-13: Strict per-task payload validation
  const payloadValidation = await validateAutomationPayload({
    ruleKey,
    rawPayload: params.payload,
    actorRole: params.actorRole,
    triggerMode,
  });
  if (!payloadValidation.ok) {
    return payloadValidation;
  }

  // Idempotency / duplicate prevention
  const idemKey = params.idempotencyKey ? String(params.idempotencyKey).trim() : null;
  if (idemKey) {
    const existing = jobsList.find(
      (j) =>
        j.ruleKey === ruleKey &&
        j.idempotencyKey === idemKey &&
        ['QUEUED', 'RUNNING', 'RETRYING', 'CANCELLATION_PENDING', 'SUCCESS', 'WAITING_APPROVAL'].includes(
          j.status
        )
    );
    if (existing) {
      return { ok: true, job: { ...existing }, deduplicated: true };
    }
  }

  const jobId = `AUTO-${ruleKey.slice(0, 8)}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  // IW-01: Unified shared lock check (also prevents SCANNER_SYNC colliding with legacy scanner sync/time op)
  if (rule.lockGroup === 'SCANNER_IO' && isScannerSyncLocked()) {
    const existingLock = getSharedLockEntry('SCANNER_IO');
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'AUTOMATION_CONCURRENCY_CONFLICT',
      message: existingLock?.terminationUnconfirmed
        ? `ล็อก SCANNER_IO ถูกกักไว้ในสถานะ TERMINATION_UNCONFIRMED (${existingLock.ownerId}) ต้องให้ ADMIN ตรวจสอบและยืนยันการปลดล็อกก่อน`
        : `ไม่สามารถเริ่มงาน ${rule.labelThai} ได้ เนื่องจากมีกระบวนการสแกนลายนิ้วมือกำลังทำงานอยู่`,
      activeJobId: existingLock?.ownerId,
    };
  }

  const lockAcquisition = tryAcquireSharedLock({
    lockGroup: rule.lockGroup,
    ownerId: jobId,
    ownerSource: 'AUTOMATION_ENGINE',
    description: `${rule.ruleKey} (${triggerMode})`,
  });
  if (!lockAcquisition.acquired) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'AUTOMATION_CONCURRENCY_CONFLICT',
      message: lockAcquisition.existing.terminationUnconfirmed
        ? `ไม่สามารถเริ่มงาน ${rule.labelThai} ได้ เนื่องจากล็อกกลุ่ม ${rule.lockGroup} อยู่ในสถานะ TERMINATION_UNCONFIRMED (${lockAcquisition.existing.ownerId}) ต้องให้ ADMIN ตรวจสอบก่อน`
        : `ไม่สามารถเริ่มงาน ${rule.labelThai} ได้ เนื่องจากมีงานกลุ่ม ${rule.lockGroup} กำลังทำงานอยู่ (${lockAcquisition.existing.ownerId})`,
      activeJobId: lockAcquisition.existing.ownerId,
    };
  }

  const now = nowBkkString();
  const job: AutomationJobRecord = {
    jobId,
    ruleKey,
    labelThai: rule.labelThai,
    safetyClass: rule.safetyClass,
    lockGroup: rule.lockGroup,
    status: 'QUEUED',
    triggerMode,
    idempotencyKey: idemKey,
    actorUsername: params.actorUsername || 'system',
    actorRole: params.actorRole || 'SYSTEM',
    currentStep: 'รอเข้าคิวประมวลผล (QUEUED)',
    progressCurrent: null,
    progressTotal: null,
    progressPercent: null,
    attemptCount: 0,
    maxRetries:
      typeof params.maxRetries === 'number' && params.maxRetries >= 0 && params.maxRetries <= 3
        ? params.maxRetries
        : rule.maxRetries,
    timeoutMs:
      typeof params.timeoutMs === 'number' && params.timeoutMs >= 50 && params.timeoutMs <= 300_000
        ? params.timeoutMs
        : rule.timeoutMs,
    queuedAt: now,
    startedAt: null,
    finishedAt: null,
    errorCode: null,
    errorMessage: null,
    resultSummary: null,
    validatedPayload: { ...payloadValidation.validatedPayload },
    originalJobId: params.originalJobId ?? null,
    retriedFromJobId: params.retriedFromJobId ?? null,
    retryChainDepth: params.retryChainDepth ?? 0,
    uncertainWrite: false,
    terminationAcknowledgedBy: null,
    terminationAcknowledgedAt: null,
    logs: [
      {
        timestamp: now,
        level: 'INFO',
        message: `Queued by ${params.actorUsername} (${triggerMode}).`,
      },
    ],
  };

  jobsList.unshift(job);
  if (jobsList.length > MAX_RETAINED_JOBS) {
    jobsList = jobsList.slice(0, MAX_RETAINED_JOBS);
  }
  const persisted = persistStateToDisk();
  if (!persisted && (triggerMode === 'SCHEDULED' || rule.safetyClass === 'CONTROLLED_AUTOMATION')) {
    jobsList = jobsList.filter((j) => j.jobId !== jobId);
    releaseSharedLock(rule.lockGroup, jobId);
    return {
      ok: false,
      statusCode: 503,
      errorCode: 'AUTOMATION_STATE_UNAVAILABLE',
      message:
        'ไม่สามารถบันทึกสถานะเริ่มต้นของงานลงดิสก์ได้ จึงระงับการทำงานแบบ Fail-Closed เพื่อป้องกันงานที่ติดตามสถานะไม่ได้',
    };
  }

  const runPromise = executeJobWithRetryAndTimeout(
    job,
    rule,
    payloadValidation.validatedPayload,
    { terminationGraceMs: params.terminationGraceMs }
  ).finally(() => {
    // Fail-closed: releaseSharedLock refuses release if terminationUnconfirmed === true
    releaseSharedLock(rule.lockGroup, jobId);
    cancelledJobIds.delete(jobId);
  });

  if (params.awaitCompletion !== false) {
    const finalJob = await runPromise;
    return { ok: true, job: finalJob };
  }

  void runPromise;
  return { ok: true, job: { ...job } };
}

export async function retryAutomationJob(params: {
  jobId: string;
  actorUsername: string;
  actorRole: string;
  idempotencyKey?: string | null;
  awaitCompletion?: boolean;
}): Promise<
  | { ok: true; job: AutomationJobRecord; retriedFromJobId: string; deduplicated?: boolean }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  ensureInitialized();
  const prev = getAutomationJobById(params.jobId);
  if (!prev) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'JOB_NOT_FOUND',
      message: 'ไม่พบรหัสงานเดิมที่ต้องการรันซ้ำ',
    };
  }

  if (
    prev.status === 'QUEUED' ||
    prev.status === 'RUNNING' ||
    prev.status === 'RETRYING' ||
    prev.status === 'CANCELLATION_PENDING'
  ) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'JOB_STILL_ACTIVE',
      message: 'งานนี้กำลังดำเนินการหรือรอการยกเลิกอยู่ ไม่สามารถรันซ้ำพร้อมกันได้',
    };
  }

  if (prev.status === 'TERMINATION_UNCONFIRMED') {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'TERMINATION_UNCONFIRMED_RETRY_BLOCKED',
      message:
        'งานเดิมอยู่ในสถานะ TERMINATION_UNCONFIRMED ห้ามรันซ้ำจนกว่า ADMIN จะตรวจสอบและยืนยันการยุติงานแล้ว',
    };
  }

  const nextDepth = (prev.retryChainDepth || 0) + 1;
  if (nextDepth > MAX_RETRY_CHAIN_DEPTH) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'RETRY_CHAIN_LIMIT_EXCEEDED',
      message: `เกินขีดจำกัดการสั่งรันซ้ำต่อเนื่องสูงสุด (${MAX_RETRY_CHAIN_DEPTH} ครั้ง) กรุณาตรวจสอบสาเหตุและสั่งงานใหม่พร้อมยืนยันพารามิเตอร์`,
    };
  }

  const preservedPayload = prev.validatedPayload ? { ...prev.validatedPayload } : {};
  const result = await enqueueAndRunAutomationJob({
    ruleKey: prev.ruleKey,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    triggerMode: 'RETRY',
    idempotencyKey: params.idempotencyKey ?? null,
    payload: preservedPayload,
    awaitCompletion: params.awaitCompletion !== false,
    originalJobId: prev.originalJobId || prev.jobId,
    retriedFromJobId: prev.jobId,
    retryChainDepth: nextDepth,
  });

  if (!result.ok) {
    return result;
  }
  return {
    ok: true,
    job: result.job,
    retriedFromJobId: prev.jobId,
    deduplicated: result.deduplicated,
  };
}

export async function cancelAutomationJob(params: {
  jobId: string;
  actorUsername: string;
  actorRole: string;
  graceMs?: number;
}): Promise<
  | { ok: true; job: AutomationJobRecord }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  ensureInitialized();
  const job = jobsList.find((j) => j.jobId === params.jobId);
  if (!job) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'JOB_NOT_FOUND',
      message: 'ไม่พบรหัสงานอัตโนมัติที่ต้องการยกเลิก',
    };
  }
  if (!['QUEUED', 'RUNNING', 'RETRYING', 'CANCELLATION_PENDING'].includes(job.status)) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'JOB_ALREADY_FINALIZED',
      message: `ไม่สามารถยกเลิกงานที่มีสถานะ ${job.status} แล้วได้`,
    };
  }

  const rule = rulesMap.get(job.ruleKey)!;
  cancelledJobIds.add(job.jobId);
  const control = activeExecutionControls.get(job.jobId);

  // If still queued before starting handler, cancel immediately and release lock safely
  if (job.status === 'QUEUED' && !control) {
    const ts = nowBkkString();
    job.status = 'CANCELLED';
    job.finishedAt = ts;
    job.currentStep = `ยกเลิกก่อนเริ่มทำงานโดย ${params.actorUsername}`;
    job.logs.push({
      timestamp: ts,
      level: 'WARN',
      message: `Cancelled before start by ${params.actorUsername}.`,
    });
    releaseSharedLock(job.lockGroup, job.jobId);
    persistStateToDisk();
    await writeAuditLog({
      requestId: job.jobId,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      ipAddress: '127.0.0.1',
      action: 'AUTOMATION_JOB_CANCELLED',
      targetType: 'AUTOMATION_JOB',
      targetId: `${job.ruleKey}:${job.jobId}`,
      result: 'SUCCESS',
      detail: { jobId: job.jobId, ruleKey: job.ruleKey, confirmedBeforeStart: true },
    });
    return { ok: true, job: { ...job } };
  }

  // Active job: signal abort, transition to CANCELLATION_PENDING, and wait bounded grace for real termination
  const reqTs = nowBkkString();
  job.status = 'CANCELLATION_PENDING';
  job.currentStep = `กำลังส่งสัญญาณยุติงาน (ร้องขอโดย ${params.actorUsername})...`;
  job.logs.push({
    timestamp: reqTs,
    level: 'WARN',
    message: `Cancellation requested by ${params.actorUsername}; waiting for confirmed termination.`,
  });
  markSharedLockCancellationRequested(job.lockGroup, job.jobId);
  persistStateToDisk();

  if (control) {
    control.cancelRequested = true;
    if (!control.controller.signal.aborted) {
      control.controller.abort('CANCELLED_BY_OPERATOR');
    }
    const effectiveGraceMs = getEffectiveTerminationGraceMs(params.graceMs);
    const settled = control.underlyingSettled
      ? true
      : control.underlyingPromise
        ? await waitForPromiseWithTimeout(control.underlyingPromise, effectiveGraceMs)
        : true;

    if (!settled) {
      await finalizeJobAsTerminationUnconfirmed(
        job,
        rule,
        `คำสั่งยกเลิกโดย ${params.actorUsername} ไม่สามารถยืนยันการยุติงานภายใน ${effectiveGraceMs} ms ได้ ระบบคงสิทธิ์ล็อก ${job.lockGroup} ไว้แบบ Fail-Closed`
      );
      return { ok: true, job: { ...job } };
    }
  }

  // Confirmed settled -> safely mark CANCELLED and release lock
  const doneTs = nowBkkString();
  job.status = 'CANCELLED';
  job.finishedAt = doneTs;
  job.currentStep = `ยกเลิกโดย ${params.actorUsername} (ยืนยันการยุติแล้ว)`;
  job.logs.push({
    timestamp: doneTs,
    level: 'WARN',
    message: `Cancellation confirmed by ${params.actorUsername}.`,
  });
  activeExecutionControls.delete(job.jobId);
  releaseSharedLock(job.lockGroup, job.jobId);
  persistStateToDisk();

  await writeAuditLog({
    requestId: job.jobId,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    ipAddress: '127.0.0.1',
    action: 'AUTOMATION_JOB_CANCELLED',
    targetType: 'AUTOMATION_JOB',
    targetId: `${job.ruleKey}:${job.jobId}`,
    result: 'SUCCESS',
    detail: { jobId: job.jobId, ruleKey: job.ruleKey, terminationConfirmed: true },
  });

  return { ok: true, job: { ...job } };
}

export async function acknowledgeAutomationJobTermination(params: {
  jobId: string;
  actorUsername: string;
  actorRole: string;
}): Promise<
  | { ok: true; job: AutomationJobRecord; lockReleased: boolean }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  ensureInitialized();
  if (params.actorRole !== 'ADMIN') {
    return {
      ok: false,
      statusCode: 403,
      errorCode: 'FORBIDDEN_ROLE',
      message: 'การยืนยันการยุติงานและปลดล็อกสงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น',
    };
  }

  const job = jobsList.find((j) => j.jobId === params.jobId);
  if (!job) {
    return {
      ok: false,
      statusCode: 404,
      errorCode: 'JOB_NOT_FOUND',
      message: 'ไม่พบรหัสงานอัตโนมัติที่ระบุ',
    };
  }

  if (job.status !== 'TERMINATION_UNCONFIRMED') {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'JOB_NOT_TERMINATION_UNCONFIRMED',
      message: `งานนี้อยู่ในสถานะ ${job.status} ไม่ใช่ TERMINATION_UNCONFIRMED`,
    };
  }

  const releaseRes = releaseSharedLock(job.lockGroup, job.jobId, {
    forceOperatorAcknowledge: true,
  });
  if (!releaseRes.released && releaseRes.reason === 'UNDERLYING_EXECUTION_STILL_ACTIVE') {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'UNDERLYING_EXECUTION_STILL_ACTIVE',
      message:
        'กระบวนการเบื้องหลังของงานนี้ยังไม่ยุติจริง ไม่สามารถปลดล็อกได้ กรุณารอให้กระบวนการสิ้นสุดหรือรีสตาร์ทบริการอย่างปลอดภัย',
    };
  }

  const ts = nowBkkString();
  job.terminationAcknowledgedBy = params.actorUsername;
  job.terminationAcknowledgedAt = ts;
  job.currentStep = `ADMIN (${params.actorUsername}) ยืนยันการยุติงานและปลดล็อก ${job.lockGroup} แล้ว`;
  job.logs.push({
    timestamp: ts,
    level: 'INFO',
    message: `Operator ${params.actorUsername} acknowledged termination and released lock ${job.lockGroup}.`,
  });
  activeExecutionControls.delete(job.jobId);
  persistStateToDisk();

  await writeAuditLog({
    requestId: job.jobId,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    ipAddress: '127.0.0.1',
    action: 'AUTOMATION_JOB_TERMINATION_ACKNOWLEDGED',
    targetType: 'AUTOMATION_JOB',
    targetId: `${job.ruleKey}:${job.jobId}`,
    result: 'SUCCESS',
    detail: {
      jobId: job.jobId,
      ruleKey: job.ruleKey,
      lockGroup: job.lockGroup,
      lockReleased: releaseRes.released,
    },
  });

  return { ok: true, job: { ...job }, lockReleased: releaseRes.released };
}

const ALLOWED_RULE_UPDATE_FIELDS = new Set([
  'enabled',
  'intervalMinutes',
  'maxRetries',
  'timeoutMs',
]);

/**
 * IW-12: Strict atomic validation of automation rule updates.
 * - Rejects unknown fields
 * - Rejects non-boolean `enabled` (e.g. `"false"`, `1`, `null`)
 * - Rejects non-integer / string / float / null numeric fields
 * - Validates ALL fields BEFORE mutating ANY field (zero partial mutation)
 */
export async function updateAutomationRule(params: {
  ruleKey: string;
  enabled?: unknown;
  intervalMinutes?: unknown;
  maxRetries?: unknown;
  timeoutMs?: unknown;
  rawBody?: Record<string, unknown>;
  actorUsername: string;
  actorRole: string;
}): Promise<
  | { ok: true; rule: AutomationRuleDefinition }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  ensureInitialized();

  if (params.rawBody !== undefined) {
    if (!params.rawBody || typeof params.rawBody !== 'object' || Array.isArray(params.rawBody)) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_RULE_FIELDS',
        message: 'คำขออัปเดตกฎต้องเป็น JSON Object ที่ถูกต้อง',
      };
    }
    const unknownKeys = Object.keys(params.rawBody).filter(
      (k) => !ALLOWED_RULE_UPDATE_FIELDS.has(k)
    );
    if (unknownKeys.length > 0) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_RULE_FIELDS',
        message: `พบฟิลด์ที่ไม่อนุญาตในการตั้งค่ากฎอัตโนมัติ: ${unknownKeys.join(', ')}`,
      };
    }
  }

  const check = assertAutomationActionAllowed(params.ruleKey);
  if (!check.allowed) {
    return {
      ok: false,
      statusCode: check.code === 'HUMAN_APPROVAL_REQUIRED' ? 403 : 400,
      errorCode: check.code || 'INVALID_AUTOMATION_TASK',
      message: check.message || 'ไม่พบกฎอัตโนมัติที่ระบุ',
    };
  }

  const ruleKey = params.ruleKey.trim().toUpperCase() as ApprovedAutomationTaskKey;
  const rule = rulesMap.get(ruleKey)!;

  // Stage validated values first (atomic — zero mutation on error!)
  let nextEnabled: boolean | undefined;
  let nextIntervalMinutes: number | undefined;
  let nextMaxRetries: number | undefined;
  let nextTimeoutMs: number | undefined;

  if (params.enabled !== undefined) {
    if (typeof params.enabled !== 'boolean') {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_ENABLED_TYPE',
        message: 'ฟิลด์ enabled ต้องเป็นค่า boolean (true หรือ false) เท่านั้น ห้ามส่งข้อความหรือตัวเลข',
      };
    }
    nextEnabled = params.enabled;
  }

  if (params.intervalMinutes !== undefined) {
    if (
      typeof params.intervalMinutes !== 'number' ||
      !Number.isInteger(params.intervalMinutes) ||
      params.intervalMinutes < 15 ||
      params.intervalMinutes > 10080
    ) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_INTERVAL',
        message: 'รอบเวลา (intervalMinutes) ต้องเป็นตัวเลขจำนวนเต็มระหว่าง 15 ถึง 10080 นาที',
      };
    }
    nextIntervalMinutes = params.intervalMinutes;
  }

  if (params.maxRetries !== undefined) {
    if (
      typeof params.maxRetries !== 'number' ||
      !Number.isInteger(params.maxRetries) ||
      params.maxRetries < 0 ||
      params.maxRetries > 3
    ) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_MAX_RETRIES',
        message: 'จำนวนครั้งลองใหม่สูงสุด (maxRetries) ต้องเป็นตัวเลขจำนวนเต็มระหว่าง 0 ถึง 3 ครั้ง',
      };
    }
    nextMaxRetries = params.maxRetries;
  }

  if (params.timeoutMs !== undefined) {
    if (
      typeof params.timeoutMs !== 'number' ||
      !Number.isInteger(params.timeoutMs) ||
      params.timeoutMs < 5000 ||
      params.timeoutMs > 300_000
    ) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_TIMEOUT',
        message: 'Timeout (timeoutMs) ต้องเป็นตัวเลขจำนวนเต็มระหว่าง 5,000 ถึง 300,000 มิลลิวินาที',
      };
    }
    nextTimeoutMs = params.timeoutMs;
  }

  // All validations passed -> commit atomically
  if (nextIntervalMinutes !== undefined) rule.intervalMinutes = nextIntervalMinutes;
  if (nextMaxRetries !== undefined) rule.maxRetries = nextMaxRetries;
  if (nextTimeoutMs !== undefined) rule.timeoutMs = nextTimeoutMs;
  if (nextEnabled !== undefined) {
    rule.enabled = nextEnabled;
    rule.nextRunAt = rule.enabled ? addMinutesBkk(rule.intervalMinutes) : null;
  } else if (nextIntervalMinutes !== undefined && rule.enabled) {
    rule.nextRunAt = addMinutesBkk(rule.intervalMinutes);
  }

  rule.updatedBy = params.actorUsername;
  rule.updatedAt = nowBkkString();
  const persisted = persistStateToDisk();
  if (!persisted) {
    return {
      ok: false,
      statusCode: 503,
      errorCode: 'AUTOMATION_STATE_UNAVAILABLE',
      message: 'ไม่สามารถบันทึกการตั้งค่ากฎลงดิสก์ได้ กรุณาตรวจสอบสิทธิ์โฟลเดอร์จัดเก็บสถานะ Automation',
    };
  }

  await writeAuditLog({
    requestId: `auto-rule-${Date.now()}`,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    ipAddress: '127.0.0.1',
    action: 'AUTOMATION_RULE_UPDATED',
    targetType: 'AUTOMATION_RULE',
    targetId: rule.ruleKey,
    result: 'SUCCESS',
    detail: {
      enabled: rule.enabled,
      intervalMinutes: rule.intervalMinutes,
      maxRetries: rule.maxRetries,
      timeoutMs: rule.timeoutMs,
      safetyClass: rule.safetyClass,
    },
  });

  return { ok: true, rule: { ...rule } };
}

export function listAutomationRules(): AutomationRuleDefinition[] {
  ensureInitialized();
  return Array.from(rulesMap.values()).map((r) => ({
    ...r,
    allowedRolesToRun: [...r.allowedRolesToRun],
  }));
}

export function listAutomationJobs(filters?: {
  status?: string;
  ruleKey?: string;
  limit?: number;
}): AutomationJobRecord[] {
  ensureInitialized();
  let list = jobsList;
  if (filters?.status) {
    const st = filters.status.trim().toUpperCase();
    list = list.filter((j) => j.status === st);
  }
  if (filters?.ruleKey) {
    const rk = filters.ruleKey.trim().toUpperCase();
    list = list.filter((j) => j.ruleKey === rk);
  }
  const lim = Math.max(1, Math.min(80, Number(filters?.limit || 40)));
  return list.slice(0, lim).map((j) => ({
    ...j,
    validatedPayload: j.validatedPayload ? { ...j.validatedPayload } : null,
    logs: [...j.logs],
  }));
}

export function getAutomationJobById(jobId: string): AutomationJobRecord | null {
  ensureInitialized();
  const found = jobsList.find((j) => j.jobId === jobId);
  return found
    ? {
        ...found,
        validatedPayload: found.validatedPayload ? { ...found.validatedPayload } : null,
        logs: [...found.logs],
      }
    : null;
}

export function getAutomationSummary(): {
  runningCount: number;
  queuedCount: number;
  failedCount: number;
  successCount: number;
  waitingApprovalCount: number;
  terminationUnconfirmedCount: number;
  enabledRulesCount: number;
  totalRulesCount: number;
  persistenceHealth: AutomationPersistenceHealth;
  activeLocks: Array<{
    lockGroup: ConcurrencyLockGroup;
    jobId: string;
    ownerSource: string;
    terminationUnconfirmed: boolean;
    underlyingSettled: boolean;
    blockedReason: string | null;
  }>;
  scannerScheduler: ReturnType<typeof getScannerSchedulerStatus>;
  humanApprovalOnlyActions: string[];
  recentJobs: AutomationJobRecord[];
} {
  ensureInitialized();
  const rules = listAutomationRules();
  const sharedLocks = listActiveSharedLocks();
  const unconfirmedLockCount = sharedLocks.filter((l) => l.terminationUnconfirmed).length;

  return {
    runningCount: jobsList.filter(
      (j) =>
        j.status === 'RUNNING' ||
        j.status === 'RETRYING' ||
        j.status === 'CANCELLATION_PENDING'
    ).length,
    queuedCount: jobsList.filter((j) => j.status === 'QUEUED').length,
    failedCount: jobsList.filter((j) => j.status === 'FAILED').length,
    successCount: jobsList.filter((j) => j.status === 'SUCCESS').length,
    waitingApprovalCount: jobsList.filter((j) => j.status === 'WAITING_APPROVAL').length,
    terminationUnconfirmedCount: jobsList.filter((j) => j.status === 'TERMINATION_UNCONFIRMED')
      .length,
    enabledRulesCount: rules.filter((r) => r.enabled).length,
    totalRulesCount: rules.length,
    persistenceHealth: {
      ...persistenceHealth,
      unconfirmedLockCount,
    },
    activeLocks: sharedLocks.map((entry) => ({
      lockGroup: entry.lockGroup,
      jobId: entry.ownerId,
      ownerSource: entry.ownerSource,
      terminationUnconfirmed: entry.terminationUnconfirmed,
      underlyingSettled: entry.underlyingSettled,
      blockedReason: entry.blockedReason,
    })),
    scannerScheduler: getScannerSchedulerStatus(),
    humanApprovalOnlyActions: Array.from(HUMAN_APPROVAL_ONLY_ACTIONS),
    recentJobs: jobsList.slice(0, 8).map((j) => ({
      ...j,
      validatedPayload: j.validatedPayload ? { ...j.validatedPayload } : null,
      logs: [...j.logs],
    })),
  };
}

export async function evaluateScheduledAutomationRules(): Promise<string[]> {
  ensureInitialized();
  if (!persistenceHealth.healthy) {
    return [];
  }
  // Synchronous reentrancy guard (IW-01)
  if (!tryBeginAutomationEvaluation()) {
    return [];
  }

  try {
    const nowStr = nowBkkString();
    const triggered: string[] = [];
    const legacyScheduler = getScannerSchedulerStatus();

    for (const rule of rulesMap.values()) {
      if (!rule.enabled || !rule.nextRunAt) continue;
      if (rule.nextRunAt <= nowStr && !isSharedLockHeld(rule.lockGroup)) {
        rule.nextRunAt = addMinutesBkk(rule.intervalMinutes);
        // IW-01: Prevent dual scheduled scanner sync when legacy scheduler is authoritative & enabled
        if (rule.ruleKey === 'SCANNER_SYNC' && legacyScheduler.enabled) {
          continue;
        }
        const res = await enqueueAndRunAutomationJob({
          ruleKey: rule.ruleKey,
          actorUsername: 'automation_scheduler',
          actorRole: 'SYSTEM',
          triggerMode: 'SCHEDULED',
          awaitCompletion: true,
        });
        if (res.ok) {
          triggered.push(res.job.jobId);
        }
      }
    }
    return triggered;
  } finally {
    endAutomationEvaluation();
  }
}

export function startAutomationEngineTicker(intervalMs = 60_000): void {
  ensureInitialized();
  if (isAutomatedTestRuntime() || engineTicker) return;
  engineTicker = setInterval(() => {
    void evaluateScheduledAutomationRules().catch(() => {});
  }, intervalMs);
  if (typeof engineTicker.unref === 'function') {
    engineTicker.unref();
  }
}

export function stopAutomationEngineTicker(): void {
  if (engineTicker) {
    clearInterval(engineTicker);
    engineTicker = null;
  }
}

/* ---- Test Helpers (Strictly blocked in production runtime — IW-02) ---- */
export function setAutomationHandlerForTests(
  ruleKey: ApprovedAutomationTaskKey,
  handler: AutomationTaskHandler | null
): void {
  if (handler !== null && isProductionGuardActive()) {
    const err = new Error(
      'AUTOMATION_TEST_HOOK_FORBIDDEN_IN_PRODUCTION: ห้ามเปิดใช้ setAutomationHandlerForTests ในสภาพแวดล้อม Production'
    ) as Error & { code?: string; statusCode?: number };
    err.code = 'AUTOMATION_TEST_HOOK_FORBIDDEN_IN_PRODUCTION';
    err.statusCode = 403;
    throw err;
  }
  if (handler) {
    customHandlersForTests.set(ruleKey, handler);
  } else {
    customHandlersForTests.delete(ruleKey);
  }
}

export function setAutomationTerminationGraceMsForTests(graceMs: number | null): void {
  if (graceMs !== null && isProductionGuardActive()) {
    throw new Error('AUTOMATION_TEST_HOOK_FORBIDDEN_IN_PRODUCTION');
  }
  terminationGraceMsOverrideForTests = graceMs;
}

export function resetAutomationEngineForTests(customStateFilePath?: string | null): void {
  stopAutomationEngineTicker();
  customHandlersForTests.clear();
  cancelledJobIds.clear();
  activeExecutionControls.clear();
  terminationGraceMsOverrideForTests = null;
  resetCoordinatorStateForTests();
  stateFilePathOverride = customStateFilePath ?? null;
  rulesMap = cloneDefaultRules();
  jobsList = [];
  initialized = true;

  let resolvedPath = '';
  let resolvedMode: AutomationPersistenceHealth['storageMode'] = 'TEST_TMPDIR';
  try {
    const loc = resolveAutomationStateFileLocation();
    resolvedPath = loc.filePath;
    resolvedMode = loc.storageMode;
  } catch {
    resolvedPath = customStateFilePath || '';
  }

  persistenceHealth = {
    healthy: true,
    stateFilePath: resolvedPath,
    storageMode: resolvedMode,
    lastLoadStatus: 'INITIALIZED_EMPTY',
    lastPersistError: null,
    lastPersistErrorAt: null,
    quarantinedFilePath: null,
    lastSavedAt: null,
    unconfirmedLockCount: 0,
  };

  if (customStateFilePath && fs.existsSync(customStateFilePath)) {
    try {
      fs.unlinkSync(customStateFilePath);
    } catch {
      // ignore
    }
  }
}
