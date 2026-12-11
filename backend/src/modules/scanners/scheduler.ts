/**
 * ============================================================================
 * โมดูลตั้งเวลาดึงข้อมูลสแกนนิ้วอัตโนมัติ (Automatic Scanner Sync Scheduler)
 * ไฟล์: backend/src/modules/scanners/scheduler.ts
 * ============================================================================
 * หน้าที่หลัก (PHASE 4 & 5 — Automatic Scanner Synchronization & Processing):
 * 1. รองรับการซิงก์อัตโนมัติตามช่วงเวลา (Interval-Based Auto-Sync) ค่าเริ่มต้นทุก 60 นาที
 *    (ปรับได้ 30, 60, 120, 240 นาที และเปิด/ปิดได้ผ่าน `attendance_settings`)
 *    ควบคู่กับรอบเวลาคงที่ในตาราง `sync_schedules` (`is_enabled = 1`)
 * 2. ป้องกันการทำงานซ้อนกัน (Concurrency Mutex Lock) ระหว่างรอบอัตโนมัติและการกดซิงก์ด้วยมือ
 * 3. เรียกใช้งาน `ScannerReader.exe` / `ScannerSyncCli.exe` บันทึกประวัติลง `sync_runs`
 *    จับคู่รหัสสแกน (`resolveRawScanPersonnelMappings`) และคำนวณเวลาปฏิบัติงานเฉพาะวันที่ได้รับผลกระทบ
 *    (`reprocessAttendanceRange`) โดยอัตโนมัติ
 */
import { dbExecute, dbQuery } from '../../database/adapter.ts';
import { loadConfig } from '../../config/env.ts';
import { getBangkokNowString } from '../attendance/processor.ts';
import { executeScannerReaderSync, isScannerSyncLocked } from './routes.ts';
import {
  endScannerSchedulerEvaluation,
  isSharedLockHeld,
  tryBeginScannerSchedulerEvaluation,
} from '../automation/coordinator.ts';

let schedulerTimer: NodeJS.Timeout | null = null;
const executedScheduleKeys = new Set<string>(); // รูปแบบ: YYYY-MM-DD|HH:mm|scheduleId

export const ALLOWED_AUTO_SYNC_INTERVALS = [30, 60, 120, 240] as const;
export type AllowedAutoSyncInterval = (typeof ALLOWED_AUTO_SYNC_INTERVALS)[number];

let autoSyncEnabledState = true;
let autoSyncIntervalMinutesState: number = 60;
let lastIntervalSyncEpochMs: number | null = null;
let lastSyncAtBkk: string | null = null;
let lastSuccessAtBkk: string | null = null;
let nextSyncAtBkk: string | null = null;

export interface SchedulerStatus {
  enabled: boolean;
  autoSyncEnabled: boolean;
  intervalMinutes: number;
  allowedIntervals: number[];
  timerActive: boolean;
  syncCurrentlyRunning: boolean;
  lastCheckedBkkTime: string | null;
  lastTriggeredKey: string | null;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  nextSyncAt: string | null;
  executedCount: number;
}

let lastCheckedBkkTime: string | null = null;
let lastTriggeredKey: string | null = null;
let executedCount = 0;

function parseBkkToEpochMs(bkkDateTimeStr: string | null | undefined): number | null {
  if (!bkkDateTimeStr) return null;
  const trimmed = String(bkkDateTimeStr).trim();
  if (!trimmed) return null;
  const isoCandidate = trimmed.includes('T')
    ? trimmed
    : `${trimmed.slice(0, 10)}T${trimmed.slice(11, 19) || '00:00:00'}+07:00`;
  const ms = Date.parse(isoCandidate);
  return Number.isNaN(ms) ? null : ms;
}

function formatEpochMsToBkkString(epochMs: number): string {
  const bkkOffsetMs = 7 * 60 * 60 * 1000;
  const dt = new Date(epochMs + bkkOffsetMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  const hh = String(dt.getUTCHours()).padStart(2, '0');
  const mm = String(dt.getUTCMinutes()).padStart(2, '0');
  const ss = String(dt.getUTCSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

function recomputeNextSyncAt(referenceBkkNow?: string): void {
  if (!autoSyncEnabledState || autoSyncIntervalMinutesState <= 0) {
    nextSyncAtBkk = null;
    return;
  }
  const baseEpoch =
    lastIntervalSyncEpochMs ??
    parseBkkToEpochMs(lastSyncAtBkk) ??
    parseBkkToEpochMs(referenceBkkNow || getBangkokNowString()) ??
    Date.now();
  nextSyncAtBkk = formatEpochMsToBkkString(baseEpoch + autoSyncIntervalMinutesState * 60 * 1000);
}

/**
 * โหลดค่าตั้งค่า Auto-Sync Interval จาก `attendance_settings` และประวัติ `sync_runs` ล่าสุด
 */
export async function refreshScannerAutoSyncConfigFromDb(): Promise<{
  autoSyncEnabled: boolean;
  intervalMinutes: number;
  lastSyncAt: string | null;
  lastSuccessAt: string | null;
  nextSyncAt: string | null;
}> {
  try {
    const settingRows = await dbQuery<{ setting_key: string; setting_value: string }>(
      `SELECT setting_key, setting_value
       FROM attendance_settings
       WHERE setting_key IN ('scanner_auto_sync_enabled', 'scanner_auto_sync_interval_minutes')`
    );
    for (const r of settingRows) {
      if (r.setting_key === 'scanner_auto_sync_enabled') {
        autoSyncEnabledState =
          r.setting_value !== '0' && r.setting_value.toLowerCase() !== 'false';
      } else if (r.setting_key === 'scanner_auto_sync_interval_minutes') {
        const parsed = Number(r.setting_value);
        if (Number.isInteger(parsed) && parsed >= 15 && parsed <= 1440) {
          autoSyncIntervalMinutesState = parsed;
        }
      }
    }

    const latestRunRows = await dbQuery<{ started_at: string; finished_at: string | null; status: string }>(
      'SELECT started_at, finished_at, status FROM sync_runs ORDER BY id DESC LIMIT 1'
    );
    if (latestRunRows[0]) {
      const ts = latestRunRows[0].finished_at || latestRunRows[0].started_at;
      lastSyncAtBkk = ts;
      const ms = parseBkkToEpochMs(ts);
      if (ms !== null && lastIntervalSyncEpochMs === null) {
        lastIntervalSyncEpochMs = ms;
      }
    }

    const latestSuccessRows = await dbQuery<{ finished_at: string | null; started_at: string }>(
      "SELECT finished_at, started_at FROM sync_runs WHERE status IN ('SUCCESS', 'PARTIAL_SUCCESS') ORDER BY id DESC LIMIT 1"
    );
    if (latestSuccessRows[0]) {
      lastSuccessAtBkk = latestSuccessRows[0].finished_at || latestSuccessRows[0].started_at;
    }

    recomputeNextSyncAt();
  } catch {
    // Fallback to in-memory defaults if DB not yet initialized
  }

  return {
    autoSyncEnabled: autoSyncEnabledState,
    intervalMinutes: autoSyncIntervalMinutesState,
    lastSyncAt: lastSyncAtBkk,
    lastSuccessAt: lastSuccessAtBkk,
    nextSyncAt: nextSyncAtBkk,
  };
}

/**
 * บันทึกการตั้งค่า Auto-Sync Interval (30, 60, 120, 240 นาที) และสถานะเปิด/ปิดลง `attendance_settings`
 */
export async function updateScannerAutoSyncConfig(params: {
  autoSyncEnabled: boolean;
  intervalMinutes: number;
  actorUsername: string;
}): Promise<SchedulerStatus> {
  const interval = Number(params.intervalMinutes);
  if (!ALLOWED_AUTO_SYNC_INTERVALS.includes(interval as AllowedAutoSyncInterval)) {
    throw new Error('INVALID_AUTO_SYNC_INTERVAL');
  }

  const upsertSetting = async (key: string, value: string, description: string) => {
    const existing = await dbQuery<{ setting_key: string }>(
      'SELECT setting_key FROM attendance_settings WHERE setting_key = ? LIMIT 1',
      [key]
    );
    if (existing.length === 0) {
      await dbExecute(
        `INSERT INTO attendance_settings (setting_key, setting_value, description, updated_by)
         VALUES (?, ?, ?, ?)`,
        [key, value, description, params.actorUsername]
      );
    } else {
      await dbExecute(
        `UPDATE attendance_settings
         SET setting_value = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP
         WHERE setting_key = ?`,
        [value, params.actorUsername, key]
      );
    }
  };

  await upsertSetting(
    'scanner_auto_sync_enabled',
    params.autoSyncEnabled ? '1' : '0',
    'เปิด/ปิดการดึงข้อมูลจากเครื่องสแกนลายนิ้วมืออัตโนมัติตามรอบเวลา'
  );
  await upsertSetting(
    'scanner_auto_sync_interval_minutes',
    String(interval),
    'รอบเวลาดึงข้อมูลจากเครื่องสแกนลายนิ้วมืออัตโนมัติ (นาที: 30, 60, 120, 240)'
  );

  autoSyncEnabledState = Boolean(params.autoSyncEnabled);
  autoSyncIntervalMinutesState = interval;
  recomputeNextSyncAt();

  return getScannerSchedulerStatus();
}

/**
 * อัปเดตเวลาซิงก์ล่าสุดเมื่อมีการซิงก์สำเร็จ (ทั้งแบบ Manual และ Scheduled)
 */
export function recordScannerSyncCompletionForScheduler(params: {
  finishedAtBkk: string;
  success: boolean;
}): void {
  lastSyncAtBkk = params.finishedAtBkk;
  const epochMs = parseBkkToEpochMs(params.finishedAtBkk) ?? Date.now();
  lastIntervalSyncEpochMs = epochMs;
  if (params.success) {
    lastSuccessAtBkk = params.finishedAtBkk;
  }
  recomputeNextSyncAt(params.finishedAtBkk);
}

/**
 * ตรวจสอบว่าถึงเวลาซิงก์ตามตาราง `sync_schedules` หรือครบกำหนดรอบ Interval (เช่น ทุก 60 นาที) หรือไม่
 * @param customBkkNow เวลาอ้างอิงในรูปแบบ 'YYYY-MM-DD HH:mm:ss' (ใช้สำหรับการทดสอบอัตโนมัติ หรือปล่อยว่างเพื่อใช้เวลาจริง Asia/Bangkok)
 */
export async function evaluateDueSyncSchedules(
  customBkkNow?: string,
  options?: { checkInterval?: boolean }
): Promise<{
  checkedAtBkk: string;
  intervalMinutes: number;
  autoSyncEnabled: boolean;
  nextSyncAt: string | null;
  triggeredSchedules: Array<{
    scheduleId: number;
    scheduleLabel: string;
    cronTime: string;
    status: string;
    syncRunId?: number;
    error?: string;
  }>;
  skippedReason?: string;
}> {
  const bkkNow = customBkkNow || getBangkokNowString();
  lastCheckedBkkTime = bkkNow;

  // Synchronous reentrancy guard BEFORE any await so overlapping ticks cannot race (IW-01)
  if (!tryBeginScannerSchedulerEvaluation()) {
    return {
      checkedAtBkk: bkkNow,
      intervalMinutes: autoSyncIntervalMinutesState,
      autoSyncEnabled: autoSyncEnabledState,
      nextSyncAt: nextSyncAtBkk,
      triggeredSchedules: [],
      skippedReason: 'SCHEDULER_EVALUATION_IN_PROGRESS',
    };
  }

  try {
    const currentDate = bkkNow.slice(0, 10); // YYYY-MM-DD
    const currentHm = bkkNow.slice(11, 16); // HH:mm

    await refreshScannerAutoSyncConfigFromDb();

    if (isScannerSyncLocked() || isSharedLockHeld('SCANNER_IO')) {
      return {
        checkedAtBkk: bkkNow,
        intervalMinutes: autoSyncIntervalMinutesState,
        autoSyncEnabled: autoSyncEnabledState,
        nextSyncAt: nextSyncAtBkk,
        triggeredSchedules: [],
        skippedReason: 'CONCURRENT_SYNC_IN_PROGRESS',
      };
    }

  const activeSchedules = await dbQuery<{
    id: number;
    schedule_label: string;
    cron_time: string;
    is_enabled: number;
  }>(
    'SELECT id, schedule_label, cron_time, is_enabled FROM sync_schedules WHERE is_enabled = 1 ORDER BY cron_time ASC'
  );

  const dueSchedules = activeSchedules.filter((s) => s.cron_time.trim() === currentHm);
  const triggeredSchedules: Array<{
    scheduleId: number;
    scheduleLabel: string;
    cronTime: string;
    status: string;
    syncRunId?: number;
    error?: string;
  }> = [];

  for (const sched of dueSchedules) {
    const dedupKey = `${currentDate}|${sched.cron_time}|${sched.id}`;
    if (executedScheduleKeys.has(dedupKey)) {
      continue;
    }

    executedScheduleKeys.add(dedupKey);
    lastTriggeredKey = dedupKey;
    executedCount++;

    try {
      const outcome = await executeScannerReaderSync({
        triggerMode: `SCHEDULED_AUTO_SYNC (${sched.cron_time})`,
        actorUsername: 'system_scheduler',
        actorRole: 'SYSTEM',
        machineNo: null,
      });
      recordScannerSyncCompletionForScheduler({
        finishedAtBkk: bkkNow,
        success: true,
      });
      triggeredSchedules.push({
        scheduleId: sched.id,
        scheduleLabel: sched.schedule_label,
        cronTime: sched.cron_time,
        status: 'SUCCESS',
        syncRunId: outcome.syncRunId,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      recordScannerSyncCompletionForScheduler({
        finishedAtBkk: bkkNow,
        success: false,
      });
      triggeredSchedules.push({
        scheduleId: sched.id,
        scheduleLabel: sched.schedule_label,
        cronTime: sched.cron_time,
        status: 'FAILED',
        error: msg,
      });
    }
  }

  // Check interval-based auto-sync (default 60 minutes) if no fixed schedule just ran in this tick
  const shouldCheckInterval = options?.checkInterval !== false;
  if (
    shouldCheckInterval &&
    triggeredSchedules.length === 0 &&
    autoSyncEnabledState &&
    autoSyncIntervalMinutesState > 0 &&
    !isScannerSyncLocked()
  ) {
    const nowEpochMs = parseBkkToEpochMs(bkkNow) ?? Date.now();
    const intervalMs = autoSyncIntervalMinutesState * 60 * 1000;
    const isIntervalDue =
      lastIntervalSyncEpochMs !== null && nowEpochMs - lastIntervalSyncEpochMs >= intervalMs;

    if (isIntervalDue) {
      const slotKey = `INTERVAL_${autoSyncIntervalMinutesState}M|${Math.floor(nowEpochMs / intervalMs)}`;
      if (!executedScheduleKeys.has(slotKey)) {
        executedScheduleKeys.add(slotKey);
        lastTriggeredKey = slotKey;
        executedCount++;
        try {
          const outcome = await executeScannerReaderSync({
            triggerMode: `INTERVAL_AUTO_SYNC (${autoSyncIntervalMinutesState}m)`,
            actorUsername: 'system_scheduler',
            actorRole: 'SYSTEM',
            machineNo: null,
          });
          recordScannerSyncCompletionForScheduler({
            finishedAtBkk: bkkNow,
            success: true,
          });
          triggeredSchedules.push({
            scheduleId: 0,
            scheduleLabel: `ซิงก์อัตโนมัติทุก ${autoSyncIntervalMinutesState} นาที`,
            cronTime: `EVERY_${autoSyncIntervalMinutesState}_MIN`,
            status: 'SUCCESS',
            syncRunId: outcome.syncRunId,
          });
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          recordScannerSyncCompletionForScheduler({
            finishedAtBkk: bkkNow,
            success: false,
          });
          triggeredSchedules.push({
            scheduleId: 0,
            scheduleLabel: `ซิงก์อัตโนมัติทุก ${autoSyncIntervalMinutesState} นาที`,
            cronTime: `EVERY_${autoSyncIntervalMinutesState}_MIN`,
            status: 'FAILED',
            error: msg,
          });
        }
      }
    } else if (lastIntervalSyncEpochMs === null) {
      // Initialize baseline timestamp on first check so next interval is scheduled cleanly
      lastIntervalSyncEpochMs = nowEpochMs;
      recomputeNextSyncAt(bkkNow);
    }
  }

    return {
      checkedAtBkk: bkkNow,
      intervalMinutes: autoSyncIntervalMinutesState,
      autoSyncEnabled: autoSyncEnabledState,
      nextSyncAt: nextSyncAtBkk,
      triggeredSchedules,
    };
  } finally {
    endScannerSchedulerEvaluation();
  }
}

/**
 * เริ่มต้น Background Scheduler ภายในโปรเซสของ Backend (ป้องกัน Duplicate Background Process)
 */
export function startAutomaticScannerScheduler(intervalMs = 30000): void {
  const cfg = loadConfig();
  if (!cfg.scanner.autoSchedulerEnabled) {
    return;
  }
  if (schedulerTimer) {
    return;
  }
  void refreshScannerAutoSyncConfigFromDb();
  schedulerTimer = setInterval(() => {
    if (!loadConfig().scanner.syncEnabled) {
      return;
    }
    evaluateDueSyncSchedules().catch((err) => {
      console.error(
        '[Scanner Scheduler] Background check error:',
        err instanceof Error ? err.message : String(err)
      );
    });
  }, intervalMs);
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

export function stopAutomaticScannerScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

export function resetSchedulerHistoryForTests(baselineBkkTime?: string): void {
  executedScheduleKeys.clear();
  lastCheckedBkkTime = null;
  lastTriggeredKey = null;
  executedCount = 0;
  lastIntervalSyncEpochMs = baselineBkkTime ? parseBkkToEpochMs(baselineBkkTime) : null;
  recomputeNextSyncAt(baselineBkkTime);
}

export function getScannerSchedulerStatus(): SchedulerStatus {
  const cfg = loadConfig();
  recomputeNextSyncAt();
  return {
    enabled: cfg.scanner.autoSchedulerEnabled && autoSyncEnabledState,
    autoSyncEnabled: autoSyncEnabledState,
    intervalMinutes: autoSyncIntervalMinutesState,
    allowedIntervals: [...ALLOWED_AUTO_SYNC_INTERVALS],
    timerActive: schedulerTimer !== null,
    syncCurrentlyRunning: isScannerSyncLocked(),
    lastCheckedBkkTime,
    lastTriggeredKey,
    lastSyncAt: lastSyncAtBkk,
    lastSuccessAt: lastSuccessAtBkk,
    nextSyncAt: nextSyncAtBkk,
    executedCount,
  };
}
