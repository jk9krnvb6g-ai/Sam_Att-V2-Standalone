/**
 * ============================================================================
 * Central Automation Engine — SAM_ATT V2 Intelligent Workspace (Phase 3)
 * File: backend/src/modules/automation/engine.ts
 * ============================================================================
 * Design Principles (SAM-DEV V1.3):
 * - Lightweight internal orchestration inside existing Node.js Express backend
 *   (Zero Redis, Zero external message brokers, Zero duplicate schedulers)
 * - Strictly enforces 3 safety classifications:
 *     1. READ_ONLY_AUTOMATION
 *     2. CONTROLLED_AUTOMATION (explicit opt-in, disabled by default)
 *     3. HUMAN_APPROVAL_REQUIRED (NEVER auto-executed — blocked with 403)
 * - Supports all 8 job states:
 *   QUEUED | RUNNING | SUCCESS | FAILED | RETRYING | CANCELLED | SKIPPED | WAITING_APPROVAL
 * - Concurrency locks, idempotency deduplication, bounded retries, timeouts,
 *   safe cancellation, persistent atomic state, and crash/restart recovery.
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isAutomatedTestRuntime, loadConfig } from '../../config/env.ts';
import { dbQuery, inspectMigrationsDetailedReadOnly } from '../../database/adapter.ts';
import { nowBkkString, getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { writeAuditLog } from '../audit/service.ts';
import { getScannerSchedulerStatus } from '../scanners/scheduler.ts';
import { executeScannerReaderSync, isScannerSyncLocked } from '../scanners/routes.ts';
import { reprocessAttendanceRange } from '../attendance/processor.ts';
import { listAvailableAppSnapshots, readLastKnownGoodSnapshotInfo, resolveSnapshotRootDir } from '../deployment/jobStore.ts';
import { loadApprovedReleasePolicy } from '../deployment/releasePolicy.ts';
import { readPackageVersion } from '../deployment/githubUpdateCenter.ts';

export type AutomationJobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCESS'
  | 'FAILED'
  | 'RETRYING'
  | 'CANCELLED'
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

export type ConcurrencyLockGroup =
  | 'SCANNER_IO'
  | 'ATTENDANCE_CALC'
  | 'HOLIDAY_SYNC'
  | 'DIAGNOSTICS';

export interface AutomationRuleDefinition {
  ruleKey: ApprovedAutomationTaskKey;
  labelThai: string;
  descriptionThai: string;
  safetyClass: Exclude<AutomationSafetyClass, 'HUMAN_APPROVAL_REQUIRED'>;
  lockGroup: ConcurrencyLockGroup;
  enabled: boolean; // Default ALWAYS false for new rules (explicit opt-in)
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
  logs: AutomationJobLogEntry[];
}

interface PersistedAutomationState {
  schemaVersion: 1;
  savedAt: string;
  rules: AutomationRuleDefinition[];
  jobs: AutomationJobRecord[];
}

export interface AutomationTaskExecutionContext {
  job: AutomationJobRecord;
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

const MAX_RETAINED_JOBS = 80;
const MAX_LOGS_PER_JOB = 30;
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
      'ตรวจอายุ ความสมบูรณ์ และสถานะ Last Known Good ของ Snapshot และไฟล์สำรอง (ไม่ Restore อัตโนมัติ)',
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
      'ตรวจสอบสถานะการตั้งค่าแหล่งข้อมูลวันหยุดราชการและรายการรออนุมัติ (ไม่อนุมัติวันหยุดอัตโนมัติ)',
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
      'ดึงข้อมูลสแกนต้นฉบับผ่าน ScannerSyncCli.exe พร้อมป้องกันการชนกับรอบปรับเวลาและรอบซิงก์อื่น',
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
      'ประมวลผลข้อมูลสแกนที่จับคู่แล้วเข้าตาราง attendance โดยเคารพงวดปิดรอบและรายการที่ HR รับรองแล้ว',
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
const activeLockGroups = new Map<ConcurrencyLockGroup, string>(); // lockGroup -> jobId
const cancelledJobIds = new Set<string>();
const customHandlersForTests = new Map<ApprovedAutomationTaskKey, AutomationTaskHandler>();
let initialized = false;
let stateFilePathOverride: string | null = null;
let engineTicker: NodeJS.Timeout | null = null;

function resolveAutomationStateFilePath(): string {
  if (stateFilePathOverride) return stateFilePathOverride;
  if (process.env.SAM_ATT_AUTOMATION_STATE_PATH) {
    return path.resolve(process.env.SAM_ATT_AUTOMATION_STATE_PATH);
  }
  if (isAutomatedTestRuntime()) {
    return path.join(os.tmpdir(), `sam_att_automation_state_${process.pid}.json`);
  }
  const logsDir = path.resolve(process.cwd(), 'logs');
  return path.join(logsDir, 'automation_engine_state.json');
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

function persistStateToDisk(): void {
  try {
    const filePath = resolveAutomationStateFilePath();
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const payload: PersistedAutomationState = {
      schemaVersion: 1,
      savedAt: nowBkkString(),
      rules: Array.from(rulesMap.values()),
      jobs: jobsList.slice(0, MAX_RETAINED_JOBS),
    };
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    // Non-fatal persistence fallback if disk is read-only
  }
}

export function recoverAutomationEngineAfterRestart(): {
  recoveredInterruptedCount: number;
  loadedJobsCount: number;
} {
  rulesMap = cloneDefaultRules();
  jobsList = [];
  activeLockGroups.clear();
  cancelledJobIds.clear();

  const filePath = resolveAutomationStateFilePath();
  let recoveredInterruptedCount = 0;

  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedAutomationState>;
      if (Array.isArray(parsed.rules)) {
        for (const savedRule of parsed.rules) {
          if (savedRule && rulesMap.has(savedRule.ruleKey)) {
            const base = rulesMap.get(savedRule.ruleKey)!;
            rulesMap.set(savedRule.ruleKey, {
              ...base,
              enabled: Boolean(savedRule.enabled),
              intervalMinutes:
                Number.isInteger(savedRule.intervalMinutes) &&
                savedRule.intervalMinutes >= 15 &&
                savedRule.intervalMinutes <= 10080
                  ? savedRule.intervalMinutes
                  : base.intervalMinutes,
              maxRetries:
                Number.isInteger(savedRule.maxRetries) &&
                savedRule.maxRetries >= 0 &&
                savedRule.maxRetries <= 3
                  ? savedRule.maxRetries
                  : base.maxRetries,
              timeoutMs:
                Number.isInteger(savedRule.timeoutMs) &&
                savedRule.timeoutMs >= 5000 &&
                savedRule.timeoutMs <= 300_000
                  ? savedRule.timeoutMs
                  : base.timeoutMs,
              lastRunAt: savedRule.lastRunAt || null,
              lastSuccessAt: savedRule.lastSuccessAt || null,
              lastStatus: savedRule.lastStatus || null,
              nextRunAt: savedRule.enabled ? addMinutesBkk(savedRule.intervalMinutes || base.intervalMinutes) : null,
              updatedBy: savedRule.updatedBy || base.updatedBy,
              updatedAt: savedRule.updatedAt || null,
            });
          }
        }
      }

      if (Array.isArray(parsed.jobs)) {
        const now = nowBkkString();
        jobsList = parsed.jobs.slice(0, MAX_RETAINED_JOBS).map((job) => {
          if (job.status === 'RUNNING' || job.status === 'RETRYING' || job.status === 'QUEUED') {
            recoveredInterruptedCount++;
            return {
              ...job,
              status: 'FAILED',
              finishedAt: now,
              errorCode: 'INTERRUPTED_BY_RESTART',
              errorMessage:
                'งานหยุดชะงักเนื่องจากการรีสตาร์ทเซิร์ฟเวอร์ ระบบกู้คืนสถานะอย่างปลอดภัยแล้ว สามารถกดรันใหม่ได้',
              currentStep: 'หยุดชะงักหลังรีสตาร์ทระบบ (กู้คืนสถานะแล้ว)',
              logs: [
                ...(Array.isArray(job.logs) ? job.logs.slice(-(MAX_LOGS_PER_JOB - 1)) : []),
                {
                  timestamp: now,
                  level: 'WARN',
                  message: 'Recovery on startup: reconciled stale active job to FAILED.',
                },
              ],
            };
          }
          return job;
        });
      }
    }
  } catch {
    // Corrupted JSON falls back cleanly to defaults
    rulesMap = cloneDefaultRules();
    jobsList = [];
  }

  initialized = true;
  if (recoveredInterruptedCount > 0) {
    persistStateToDisk();
  }
  return {
    recoveredInterruptedCount,
    loadedJobsCount: jobsList.length,
  };
}

function ensureInitialized(): void {
  if (!initialized) {
    recoverAutomationEngineAfterRestart();
  }
}

export function assertAutomationActionAllowed(taskKey: string): {
  allowed: boolean;
  code?: string;
  message?: string;
} {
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
        "SELECT mapping_status, COUNT(*) AS cnt FROM personnel WHERE is_active = 1 GROUP BY mapping_status"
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
        webUpdateEnabled: false,
      },
      message: `ตรวจสุขภาพระบบสำเร็จ (DB ${dbLatencyMs} ms, Migration ${dbInspection.appliedMigrations.length} ฉบับ)`,
    };
  }

  if (taskKey === 'BACKUP_STATUS_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบ Application Snapshots และ Last Known Good', current: 1, total: 2 });
    const snapshotRoot = resolveSnapshotRootDir();
    const policyStatus = loadApprovedReleasePolicy();
    const dbInspection = await inspectMigrationsDetailedReadOnly();
    const appliedSchemaVersions = dbInspection.appliedMigrations.map((m) => m.version);
    const snapshots = listAvailableAppSnapshots(snapshotRoot, {
      policyStatus,
      appliedSchemaVersions,
    });
    const lastKnownGood = readLastKnownGoodSnapshotInfo(snapshotRoot);

    ctx.reportProgress({ step: 'ตรวจสอบโฟลเดอร์สำรองฐานข้อมูล (อ่านอย่างเดียว)', current: 2, total: 2 });
    const backupDir = process.env.SAM_ATT_BACKUP_DIR || 'C:\\SamAttBackups';
    const backupDirExists = fs.existsSync(backupDir);
    let sqlFileCount = 0;
    if (backupDirExists) {
      try {
        sqlFileCount = fs
          .readdirSync(backupDir)
          .filter((name) => name.toLowerCase().endsWith('.sql') || name.toLowerCase().endsWith('.gz'))
          .length;
      } catch {
        sqlFileCount = 0;
      }
    }

    return {
      status: 'SUCCESS',
      summary: {
        snapshotRoot,
        appSnapshotCount: snapshots.length,
        verifiedSnapshotCount: snapshots.filter((s) => s.integrityStatus === 'VERIFIED').length,
        lastKnownGoodPresent: Boolean(lastKnownGood?.snapshotName),
        dbBackupDir: backupDir,
        dbBackupDirExists: backupDirExists,
        dbBackupFileCount: sqlFileCount,
        dbRecoveryVerifiedByRestoreDrill: false,
        autoRestorePerformed: false,
      },
      message: `พบ App Snapshot ${snapshots.length} ชุด, โฟลเดอร์ DB Backup ${backupDirExists ? `พบไฟล์ ${sqlFileCount} รายการ (ต้องยืนยันความพร้อมด้วยการทดสอบ Restore แยก)` : 'ไม่พบในสภาพแวดล้อมปัจจุบัน'}`,
    };
  }

  if (taskKey === 'HOLIDAY_SOURCE_CHECK') {
    ctx.reportProgress({ step: 'ตรวจสอบการตั้งค่าแหล่งข้อมูลวันหยุดและรายการรออนุมัติ', current: 1, total: 2 });
    const [settingsRows, pendingBatches] = await Promise.all([
      dbQuery<{ official_source_url: string | null; is_enabled: number; last_status: string | null }>(
        'SELECT official_source_url, is_enabled, last_status FROM holiday_sync_settings WHERE id = 1 LIMIT 1'
      ),
      dbQuery<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM holiday_import_batches WHERE status = 'PENDING_APPROVAL'"
      ),
    ]);
    const pendingCount = Number(pendingBatches[0]?.cnt || 0);
    ctx.reportProgress({ step: 'สรุปสถานะวันหยุด (ไม่อนุมัติอัตโนมัติ)', current: 2, total: 2 });
    return {
      status: pendingCount > 0 ? 'WAITING_APPROVAL' : 'SUCCESS',
      summary: {
        sourceConfigured: Boolean(settingsRows[0]?.official_source_url),
        pendingApprovalBatches: pendingCount,
        autoApplied: false,
      },
      message:
        pendingCount > 0
          ? `พบชุดนำเข้าวันหยุดรอการตรวจสอบและอนุมัติจากเจ้าหน้าที่ HR จำนวน ${pendingCount} ชุด`
          : 'ไม่มีชุดวันหยุดค้างอนุมัติ (ระบบไม่อนุมัติวันหยุดอัตโนมัติ)',
    };
  }

  if (taskKey === 'SCANNER_SYNC') {
    if (isScannerSyncLocked()) {
      return {
        status: 'SKIPPED',
        summary: { reason: 'SCANNER_SYNC_ALREADY_LOCKED' },
        message: 'ข้ามรอบซิงก์เนื่องจากมีกระบวนการซิงก์เครื่องสแกนกำลังทำงานอยู่แล้ว',
      };
    }
    const cfg = loadConfig();
    if (!cfg.scanner.syncEnabled && !payload?.allowWhenDisabledInTest) {
      return {
        status: 'SKIPPED',
        summary: { reason: 'SCANNER_SYNC_DISABLED_BY_ENV' },
        message: 'ข้ามรอบซิงก์เนื่องจาก SCANNER_SYNC_ENABLED=false ในสภาพแวดล้อมปัจจุบัน',
      };
    }
    ctx.reportProgress({ step: 'กำลังดึงข้อมูลจากเครื่องสแกนลายนิ้วมือ (ScannerSyncCli)', current: null, total: null });
    const outcome = await executeScannerReaderSync({
      triggerMode: 'AUTOMATION_ENGINE',
      actorUsername: ctx.job.actorUsername,
      actorRole: ctx.job.actorRole,
      machineNo: typeof payload?.machineNo === 'number' ? payload.machineNo : null,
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
    const bkk = getCurrentBangkokDateParts();
    const dateFrom =
      typeof payload?.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.dateFrom)
        ? payload.dateFrom
        : bkk.todayYmd;
    const dateTo =
      typeof payload?.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.dateTo)
        ? payload.dateTo
        : bkk.todayYmd;

    ctx.reportProgress({ step: `กำลังประมวลผลเวลาปฏิบัติงานช่วง ${dateFrom} ถึง ${dateTo}`, current: null, total: null });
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

async function executeJobWithRetryAndTimeout(
  job: AutomationJobRecord,
  rule: AutomationRuleDefinition,
  payload?: Record<string, unknown>
): Promise<AutomationJobRecord> {
  const maxAttempts = Math.max(1, job.maxRetries + 1);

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

    const ctx: AutomationTaskExecutionContext = {
      job,
      isCancelled: () => cancelledJobIds.has(job.jobId),
      reportProgress: ({ step, current, total }) => {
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

    try {
      const result = await new Promise<{
        status?: 'SUCCESS' | 'SKIPPED' | 'WAITING_APPROVAL';
        summary: Record<string, unknown>;
        message?: string;
      }>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          const timeoutErr = new Error(
            `AUTOMATION_TIMEOUT: งานเกินเวลาที่กำหนด (${job.timeoutMs} ms)`
          ) as Error & { code?: string };
          timeoutErr.code = 'AUTOMATION_TIMEOUT';
          reject(timeoutErr);
        }, job.timeoutMs);

        runDefaultHandler(job.ruleKey, ctx, payload)
          .then((res) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(res);
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(err);
          });
      });

      if (cancelledJobIds.has(job.jobId)) {
        job.status = 'CANCELLED';
        job.finishedAt = nowBkkString();
        job.currentStep = 'ยกเลิกงานเรียบร้อยแล้ว';
        job.logs.push({ timestamp: job.finishedAt, level: 'WARN', message: 'Job cancelled.' });
        persistStateToDisk();
        return { ...job };
      }

      const finalStatus = result.status || 'SUCCESS';
      job.status = finalStatus;
      job.finishedAt = nowBkkString();
      job.progressPercent = finalStatus === 'SUCCESS' ? 100 : job.progressPercent;
      job.currentStep = result.message || 'ดำเนินการเสร็จสมบูรณ์';
      job.resultSummary = result.summary;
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
    } catch (err: unknown) {
      const errObj = err as Error & { code?: string };
      const errCode = errObj.code || 'AUTOMATION_EXECUTION_ERROR';
      const errMessage = errObj.message || 'เกิดข้อผิดพลาดระหว่างดำเนินงานอัตโนมัติ';
      job.errorCode = errCode;
      job.errorMessage = errMessage;
      job.logs.push({
        timestamp: nowBkkString(),
        level: 'ERROR',
        message: `Attempt ${attempt}/${maxAttempts} failed (${errCode}): ${errMessage}`,
      });

      const canRetry =
        attempt < maxAttempts && !cancelledJobIds.has(job.jobId) && errCode !== 'HUMAN_APPROVAL_REQUIRED';
      if (canRetry) {
        job.status = 'RETRYING';
        persistStateToDisk();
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
  payload?: Record<string, unknown>;
  awaitCompletion?: boolean;
}): Promise<{
  ok: true;
  job: AutomationJobRecord;
  deduplicated?: boolean;
} | {
  ok: false;
  statusCode: number;
  errorCode: string;
  message: string;
  activeJobId?: string;
}> {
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

  // Idempotency / duplicate prevention
  const idemKey = params.idempotencyKey ? String(params.idempotencyKey).trim() : null;
  if (idemKey) {
    const existing = jobsList.find(
      (j) =>
        j.ruleKey === ruleKey &&
        j.idempotencyKey === idemKey &&
        ['QUEUED', 'RUNNING', 'RETRYING', 'SUCCESS', 'WAITING_APPROVAL'].includes(j.status)
    );
    if (existing) {
      return { ok: true, job: { ...existing }, deduplicated: true };
    }
  }

  // Concurrency control for incompatible job groups
  const lockHolderJobId = activeLockGroups.get(rule.lockGroup);
  if (lockHolderJobId) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'AUTOMATION_CONCURRENCY_CONFLICT',
      message: `ไม่สามารถเริ่มงาน ${rule.labelThai} ได้ เนื่องจากมีงานกลุ่ม ${rule.lockGroup} กำลังทำงานอยู่ (${lockHolderJobId})`,
      activeJobId: lockHolderJobId,
    };
  }

  const jobId = `AUTO-${ruleKey.slice(0, 8)}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const now = nowBkkString();
  const job: AutomationJobRecord = {
    jobId,
    ruleKey,
    labelThai: rule.labelThai,
    safetyClass: rule.safetyClass,
    lockGroup: rule.lockGroup,
    status: 'QUEUED',
    triggerMode: params.triggerMode || 'MANUAL',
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
    logs: [{ timestamp: now, level: 'INFO', message: `Queued by ${params.actorUsername} (${params.triggerMode || 'MANUAL'}).` }],
  };

  jobsList.unshift(job);
  if (jobsList.length > MAX_RETAINED_JOBS) {
    jobsList = jobsList.slice(0, MAX_RETAINED_JOBS);
  }
  activeLockGroups.set(rule.lockGroup, jobId);
  persistStateToDisk();

  const runPromise = executeJobWithRetryAndTimeout(job, rule, params.payload).finally(() => {
    if (activeLockGroups.get(rule.lockGroup) === jobId) {
      activeLockGroups.delete(rule.lockGroup);
    }
    cancelledJobIds.delete(jobId);
  });

  if (params.awaitCompletion !== false) {
    const finalJob = await runPromise;
    return { ok: true, job: finalJob };
  }

  void runPromise;
  return { ok: true, job: { ...job } };
}

export async function cancelAutomationJob(params: {
  jobId: string;
  actorUsername: string;
  actorRole: string;
}): Promise<{ ok: true; job: AutomationJobRecord } | { ok: false; statusCode: number; errorCode: string; message: string }> {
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
  if (!['QUEUED', 'RUNNING', 'RETRYING'].includes(job.status)) {
    return {
      ok: false,
      statusCode: 409,
      errorCode: 'JOB_ALREADY_FINALIZED',
      message: `ไม่สามารถยกเลิกงานที่มีสถานะ ${job.status} แล้วได้`,
    };
  }

  cancelledJobIds.add(job.jobId);
  job.status = 'CANCELLED';
  job.finishedAt = nowBkkString();
  job.currentStep = `ยกเลิกโดย ${params.actorUsername}`;
  job.logs.push({
    timestamp: job.finishedAt,
    level: 'WARN',
    message: `Cancellation requested by ${params.actorUsername}.`,
  });
  if (activeLockGroups.get(job.lockGroup) === job.jobId) {
    activeLockGroups.delete(job.lockGroup);
  }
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
    detail: { jobId: job.jobId, ruleKey: job.ruleKey },
  });

  return { ok: true, job: { ...job } };
}

export async function updateAutomationRule(params: {
  ruleKey: string;
  enabled?: boolean;
  intervalMinutes?: number;
  maxRetries?: number;
  timeoutMs?: number;
  actorUsername: string;
  actorRole: string;
}): Promise<
  | { ok: true; rule: AutomationRuleDefinition }
  | { ok: false; statusCode: number; errorCode: string; message: string }
> {
  ensureInitialized();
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

  if (params.intervalMinutes !== undefined) {
    const iv = Number(params.intervalMinutes);
    if (!Number.isInteger(iv) || iv < 15 || iv > 10080) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_INTERVAL',
        message: 'รอบเวลาต้องเป็นจำนวนเต็มระหว่าง 15 ถึง 10080 นาที',
      };
    }
    rule.intervalMinutes = iv;
  }

  if (params.maxRetries !== undefined) {
    const mr = Number(params.maxRetries);
    if (!Number.isInteger(mr) || mr < 0 || mr > 3) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_MAX_RETRIES',
        message: 'จำนวนครั้งลองใหม่สูงสุดต้องอยู่ระหว่าง 0 ถึง 3 ครั้ง',
      };
    }
    rule.maxRetries = mr;
  }

  if (params.timeoutMs !== undefined) {
    const tm = Number(params.timeoutMs);
    if (!Number.isInteger(tm) || tm < 5000 || tm > 300_000) {
      return {
        ok: false,
        statusCode: 400,
        errorCode: 'INVALID_TIMEOUT',
        message: 'Timeout ต้องอยู่ระหว่าง 5,000 ถึง 300,000 มิลลิวินาที',
      };
    }
    rule.timeoutMs = tm;
  }

  if (params.enabled !== undefined) {
    rule.enabled = Boolean(params.enabled);
    rule.nextRunAt = rule.enabled ? addMinutesBkk(rule.intervalMinutes) : null;
  }

  rule.updatedBy = params.actorUsername;
  rule.updatedAt = nowBkkString();
  persistStateToDisk();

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
  return Array.from(rulesMap.values()).map((r) => ({ ...r }));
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
  return list.slice(0, lim).map((j) => ({ ...j, logs: [...j.logs] }));
}

export function getAutomationJobById(jobId: string): AutomationJobRecord | null {
  ensureInitialized();
  const found = jobsList.find((j) => j.jobId === jobId);
  return found ? { ...found, logs: [...found.logs] } : null;
}

export function getAutomationSummary(): {
  runningCount: number;
  queuedCount: number;
  failedCount: number;
  successCount: number;
  waitingApprovalCount: number;
  enabledRulesCount: number;
  totalRulesCount: number;
  activeLocks: Array<{ lockGroup: ConcurrencyLockGroup; jobId: string }>;
  scannerScheduler: ReturnType<typeof getScannerSchedulerStatus>;
  humanApprovalOnlyActions: string[];
  recentJobs: AutomationJobRecord[];
} {
  ensureInitialized();
  const rules = listAutomationRules();
  return {
    runningCount: jobsList.filter((j) => j.status === 'RUNNING' || j.status === 'RETRYING').length,
    queuedCount: jobsList.filter((j) => j.status === 'QUEUED').length,
    failedCount: jobsList.filter((j) => j.status === 'FAILED').length,
    successCount: jobsList.filter((j) => j.status === 'SUCCESS').length,
    waitingApprovalCount: jobsList.filter((j) => j.status === 'WAITING_APPROVAL').length,
    enabledRulesCount: rules.filter((r) => r.enabled).length,
    totalRulesCount: rules.length,
    activeLocks: Array.from(activeLockGroups.entries()).map(([lockGroup, jobId]) => ({
      lockGroup,
      jobId,
    })),
    scannerScheduler: getScannerSchedulerStatus(),
    humanApprovalOnlyActions: Array.from(HUMAN_APPROVAL_ONLY_ACTIONS),
    recentJobs: jobsList.slice(0, 8).map((j) => ({ ...j, logs: [...j.logs] })),
  };
}

export async function evaluateScheduledAutomationRules(): Promise<string[]> {
  ensureInitialized();
  const nowStr = nowBkkString();
  const triggered: string[] = [];

  for (const rule of rulesMap.values()) {
    if (!rule.enabled || !rule.nextRunAt) continue;
    if (rule.nextRunAt <= nowStr && !activeLockGroups.has(rule.lockGroup)) {
      rule.nextRunAt = addMinutesBkk(rule.intervalMinutes);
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

/* ---- Test Helpers ---- */
export function setAutomationHandlerForTests(
  ruleKey: ApprovedAutomationTaskKey,
  handler: AutomationTaskHandler | null
): void {
  if (handler) {
    customHandlersForTests.set(ruleKey, handler);
  } else {
    customHandlersForTests.delete(ruleKey);
  }
}

export function resetAutomationEngineForTests(customStateFilePath?: string | null): void {
  stopAutomationEngineTicker();
  customHandlersForTests.clear();
  activeLockGroups.clear();
  cancelledJobIds.clear();
  stateFilePathOverride = customStateFilePath ?? null;
  rulesMap = cloneDefaultRules();
  jobsList = [];
  initialized = true;
  if (customStateFilePath && fs.existsSync(customStateFilePath)) {
    try {
      fs.unlinkSync(customStateFilePath);
    } catch {
      // ignore
    }
  }
}
