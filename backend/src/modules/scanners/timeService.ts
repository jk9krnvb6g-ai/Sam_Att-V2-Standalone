/**
 * ============================================================================
 * โมดูลตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ (Scanner Time Management Service)
 * ไฟล์: backend/src/modules/scanners/timeService.ts
 * ============================================================================
 * หน้าที่หลัก (HOTFIX #24 & HOTFIX #24.1 FINAL — SAM-DEV V1.3 FINAL EDITION):
 * 1. เรียกใช้โปรแกรมแยกเฉพาะ `ScannerTimeCli.exe` (.NET 10 x86) โดยไม่แตะต้อง `ScannerSyncCli.exe` เดิม
 * 2. หลักการทำงาน: Read Time -> Compare Time -> Set Time -> Verify Time
 * 3. Module 01 (Process Lifecycle & Concurrency Lock Safety):
 *    - แยก Spawn Failure ออกจาก Runtime Process Error
 *    - เมื่อเกิด Runtime Process Error, Timeout หรือ Output Overflow จะรอให้โปรเซสสิ้นสุดจริง (`close`) ก่อนปลดล็อก
 *    - รองรับ Force Kill Escalation (SIGTERM -> SIGKILL) และหากยืนยันการจบโปรเซสไม่ได้ จะล็อกสถานะ Blocked แบบ Fail-Closed
 *    - ป้องกัน Double Resolve / Double Reject และล้าง Timer ทุกเส้นทาง
 * 4. Module 02 & 05 (Complete Runtime & Binary Provenance Integrity):
 *    - ตรวจสอบ `ScannerTimeCli.manifest.json`, `ScannerTimeCli.exe`, `ScannerTimeCli.dll`, `.deps.json`, `.runtimeconfig.json`
 *      และ Native SDK (`FK623Attend.dll` ฯลฯ) ทั้ง PE Architecture (`0x014c`), ขนาดไฟล์ และ SHA-256 แบบ Fail-Closed
 *    - รองรับ Runtime Smoke Test (`--version` / `--help`) โดยไม่เชื่อมต่อเครื่องสแกนจริง
 * 5. Module 03 (Server Time Trust Hardening — Read-Only):
 *    - ตรวจสอบ `w32time`, `w32tm /query /status`, Time Source, Stratum (1..15), Leap Indicator (0..2),
 *      Last Successful Sync Time (ต้องอ่านได้และไม่เก่าเกินเกณฑ์ `serverTimeMaxSyncAgeSeconds`),
 *      Timezone `Asia/Bangkok` และอายุผลการตรวจสอบ (`trustTtlMs`) ก่อนสั่ง Set Time
 * 6. Module 04 & 06 (Backward Time Adjustment Race-Condition Guard & Direct CLI Security):
 *    - อ่านเวลาเครื่องสแกนซ้ำก่อน Set Time และส่งขอบเขตที่ยืนยัน (`--allow-backward`, `--confirmed-offset-sec`)
 *      ให้ `ScannerTimeCli.exe` ตรวจสอบซ้ำภายในโปรเซส
 *    - ใช้ Cross-Process Shared Lock และ Single-Use Backend Authorization Ticket ป้องกันการรัน `SyncTime` โดยตรงจาก CLI
 *    - ไม่แก้ไขหรือลบข้อมูลใน `raw_scans` หรือตารางสรุปเวลาทำงานใดๆ ทั้งสิ้น
 */

import { spawn, execFile, type ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadConfig } from '../../config/env.ts';
import { dbQuery } from '../../database/adapter.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { writeAuditLog } from '../audit/service.ts';
import { sanitizeScannerErrorMessage } from './exeRunner.ts';

export type ScannerTimeMode = 'GetTime' | 'SyncTime' | 'SmokeTest';
export type ScannerTimeOperationType = 'SCAN_SYNC' | 'TIME_CHECK' | 'TIME_SYNC';
export type ScannerTimeDriftDirection = 'AHEAD' | 'BEHIND' | 'EXACT' | 'UNKNOWN';
export type ScannerTimeHealthStatus =
  | 'IN_SYNC'
  | 'SLIGHT_DRIFT'
  | 'HIGH_DRIFT'
  | 'UNREACHABLE'
  | 'UNCHECKED'
  | 'DISABLED';

export class ScannerTimeError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly detail?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    detail?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ScannerTimeError';
    this.code = code;
    this.statusCode = statusCode;
    this.detail = detail;
  }
}

export interface ScannerDeviceRow {
  id: number;
  machine_no: number;
  device_name: string;
  ip_address: string;
  device_port: number;
  location_name: string;
  is_enabled: number;
  last_sync_at?: string | null;
  last_sync_status?: string | null;
  last_error_message?: string | null;
}

export interface ServerTimeTrustReport {
  serverTimeBkk: string;
  timezone: string;
  timezoneValid: boolean;
  w32TimeServiceRunning: boolean;
  w32TimeSyncHealthy: boolean;
  timeSource: string;
  stratum: number | null;
  leapIndicator?: number | null;
  lastSuccessfulSync: string | null;
  lastSyncAgeSeconds?: number | null;
  maxSyncAgeSeconds?: number;
  isSyncStale?: boolean;
  failureReasons?: string[];
  trustedForScannerTimeSync: boolean;
  warningMessageTh: string | null;
  checkedAtBkk: string;
  checkedAtEpochMs?: number;
  trustTtlMs?: number;
}

export interface ScannerTimeCliJsonOutput {
  ok: boolean;
  mode: ScannerTimeMode;
  status?: string;
  version?: string;
  runtimeFramework?: string | null;
  targetArchitecture?: string;
  sdkDependenciesVerified?: boolean | null;
  machineNo: number;
  ip: string;
  port: number;
  serverTime: string;
  scannerTime?: string | null;
  scannerTimeBefore?: string | null;
  scannerTimeAfter?: string | null;
  serverTimeBefore?: string | null;
  serverTimeApplied?: string | null;
  serverTimeAfter?: string | null;
  offsetSeconds?: number | null;
  offsetBeforeSeconds?: number | null;
  offsetAfterSeconds?: number | null;
  driftDirection?: ScannerTimeDriftDirection;
  inSync?: boolean;
  toleranceSeconds?: number;
  verified: boolean;
  backwardAdjustmentOccurred?: boolean;
  sdkLastError?: number;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface ScannerDeviceTimeSnapshot {
  deviceId: number;
  machineNo: number;
  deviceName: string;
  ipAddress: string;
  devicePort: number;
  locationName: string;
  isEnabled: boolean;
  scannerTimeBkk: string | null;
  serverTimeBkk: string | null;
  offsetSeconds: number | null;
  driftDirection: ScannerTimeDriftDirection;
  offsetDisplayTh: string;
  status: ScannerTimeHealthStatus;
  statusLabelTh: string;
  lastCheckedAtBkk: string | null;
  lastCheckedBy: string | null;
  lastSyncedAtBkk: string | null;
  lastSyncedBy: string | null;
  lastErrorCode: string | null;
  lastErrorMessageTh: string | null;
}

export interface ScannerTimeSummaryCounts {
  totalDevices: number;
  inSyncCount: number;
  driftedCount: number;
  unreachableCount: number;
  uncheckedCount: number;
}

export interface BackwardAdjustmentImpactReport {
  machineNo: number;
  backwardWindowStartBkk: string;
  backwardWindowEndBkk: string;
  backwardSeconds: number;
  overlappingRawScanCount: number;
  latestOverlappingScanBkk: string | null;
  timestampCollisionRisk: boolean;
  hasApprovedAttendanceInWindow: boolean;
  isPeriodClosedInWindow: boolean;
  rawScansMutated: false;
  deduplicationRuleModified: false;
  advisoryMessageTh: string;
}

// ============================================================================
// 1. Device-Level Concurrency Lock Manager (In-Memory + Cross-Process File Lock)
// ============================================================================

export interface ActiveDeviceLockEntry {
  key: number | 'ALL';
  operation: ScannerTimeOperationType;
  actorUsername: string;
  startedAtMs: number;
  requestId: string;
  pid: number;
  blockedUnconfirmedProcess?: boolean;
  blockedReason?: string;
}

const activeDeviceLocks = new Map<number | 'ALL', ActiveDeviceLockEntry>();
let customCrossProcessLockDirForTests: string | null = null;

export function setScannerCrossProcessLockDirForTests(dirPath: string | null): void {
  customCrossProcessLockDirForTests = dirPath;
}

export function resolveScannerCrossProcessLockDir(exePath?: string): string {
  if (customCrossProcessLockDirForTests) {
    return customCrossProcessLockDirForTests;
  }
  const envDir = process.env.SAM_ATT_SCANNER_LOCK_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (process.env.NODE_ENV === 'test' || process.env.SAM_ATT_TEST_ISOLATION === 'true') {
    return path.join(os.tmpdir(), `sam_att_scanner_locks_${process.pid}`);
  }
  const resolvedExe = exePath || loadConfig().scanner.timeCliExePath;
  return path.join(path.dirname(resolvedExe), '.locks');
}

function getCrossProcessLockFilePath(machineNo: number | 'ALL', lockDir?: string): string {
  const dir = lockDir || resolveScannerCrossProcessLockDir();
  return path.join(dir, `scanner-device-${String(machineNo)}.lock`);
}

function writeCrossProcessLockFile(entry: ActiveDeviceLockEntry): void {
  try {
    const dir = resolveScannerCrossProcessLockDir();
    fs.mkdirSync(dir, { recursive: true });
    const filePath = getCrossProcessLockFilePath(entry.key, dir);
    const payload = {
      key: String(entry.key),
      operation: entry.operation,
      actorUsername: entry.actorUsername,
      pid: entry.pid,
      requestId: entry.requestId,
      startedAtMs: entry.startedAtMs,
      blockedUnconfirmedProcess: Boolean(entry.blockedUnconfirmedProcess),
      blockedReason: entry.blockedReason || null,
    };
    fs.writeFileSync(filePath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Non-fatal if filesystem is read-only in synthetic tests
  }
}

function removeCrossProcessLockFile(machineNo: number | 'ALL'): void {
  try {
    const filePath = getCrossProcessLockFilePath(machineNo);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore cleanup errors
  }
}

export function acquireScannerDeviceLock(params: {
  machineNo: number | 'ALL';
  operation: ScannerTimeOperationType;
  actorUsername: string;
  requestId?: string;
}): void {
  const { machineNo, operation, actorUsername } = params;
  const requestId = params.requestId || `lock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const globalLock = activeDeviceLocks.get('ALL');
  if (globalLock) {
    if (globalLock.blockedUnconfirmedProcess) {
      throw new ScannerTimeError(
        'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
        `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS: ระบบล็อกเครื่องสแกนถูกระงับชั่วคราวเนื่องจากโปรเซสก่อนหน้า (${globalLock.operation}) ยังไม่สามารถยืนยันการสิ้นสุดการทำงานได้ กรุณาให้ผู้ดูแลระบบตรวจสอบ (${globalLock.blockedReason || 'Unconfirmed termination'})`,
        409,
        {
          lockedByOperation: globalLock.operation,
          lockedByActor: globalLock.actorUsername,
          blockedUnconfirmedProcess: true,
        }
      );
    }
    throw new ScannerTimeError(
      'SCANNER_DEVICE_BUSY',
      `SCANNER_DEVICE_BUSY: เครื่องสแกนกำลังดำเนินการ (${globalLock.operation}) โดย ${globalLock.actorUsername} กรุณารอให้เสร็จสิ้นก่อน`,
      409,
      {
        lockedByOperation: globalLock.operation,
        lockedByActor: globalLock.actorUsername,
      }
    );
  }

  if (machineNo === 'ALL') {
    if (activeDeviceLocks.size > 0) {
      const firstEntry = activeDeviceLocks.values().next().value as ActiveDeviceLockEntry;
      if (firstEntry.blockedUnconfirmedProcess) {
        throw new ScannerTimeError(
          'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
          `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS: เครื่องสแกนหมายเลข #${String(firstEntry.key)} ถูกระงับชั่วคราวเนื่องจากโปรเซสก่อนหน้ายังไม่สามารถยืนยันการสิ้นสุดได้ (${firstEntry.blockedReason || 'Unconfirmed process exit'})`,
          409,
          {
            lockedMachineNo: firstEntry.key,
            lockedByOperation: firstEntry.operation,
            blockedUnconfirmedProcess: true,
          }
        );
      }
      throw new ScannerTimeError(
        'SCANNER_DEVICE_BUSY',
        `SCANNER_DEVICE_BUSY: เครื่องสแกนหมายเลข #${String(firstEntry.key)} กำลังดำเนินการ (${firstEntry.operation}) อยู่ กรุณารอสักครู่`,
        409,
        {
          lockedMachineNo: firstEntry.key,
          lockedByOperation: firstEntry.operation,
          lockedByActor: firstEntry.actorUsername,
        }
      );
    }
    const entry: ActiveDeviceLockEntry = {
      key: 'ALL',
      operation,
      actorUsername,
      startedAtMs: Date.now(),
      requestId,
      pid: process.pid,
    };
    activeDeviceLocks.set('ALL', entry);
    writeCrossProcessLockFile(entry);
    return;
  }

  const existing = activeDeviceLocks.get(machineNo);
  if (existing) {
    if (existing.blockedUnconfirmedProcess) {
      throw new ScannerTimeError(
        'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
        `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS: เครื่องสแกนหมายเลข #${machineNo} ถูกระงับการใช้งานชั่วคราวเนื่องจากโปรเซสก่อนหน้า (${existing.operation}) ไม่สามารถยืนยันการปิดโปรเซสได้ กรุณาให้ผู้ดูแลระบบตรวจสอบ`,
        409,
        {
          lockedMachineNo: machineNo,
          lockedByOperation: existing.operation,
          lockedByActor: existing.actorUsername,
          blockedUnconfirmedProcess: true,
          blockedReason: existing.blockedReason,
        }
      );
    }
    throw new ScannerTimeError(
      'SCANNER_DEVICE_BUSY',
      `SCANNER_DEVICE_BUSY: เครื่องสแกนหมายเลข #${machineNo} กำลังดำเนินการ (${existing.operation}) โดย ${existing.actorUsername} กรุณารอให้เสร็จสิ้นก่อน`,
      409,
      {
        lockedMachineNo: machineNo,
        lockedByOperation: existing.operation,
        lockedByActor: existing.actorUsername,
      }
    );
  }

  const entry: ActiveDeviceLockEntry = {
    key: machineNo,
    operation,
    actorUsername,
    startedAtMs: Date.now(),
    requestId,
    pid: process.pid,
  };
  activeDeviceLocks.set(machineNo, entry);
  writeCrossProcessLockFile(entry);
}

export function markScannerDeviceLockBlockedUnconfirmed(
  machineNo: number | 'ALL',
  reason: string,
  childPid?: number
): void {
  const existing = activeDeviceLocks.get(machineNo);
  if (existing) {
    existing.blockedUnconfirmedProcess = true;
    existing.blockedReason = reason;
    if (typeof childPid === 'number' && childPid > 0) {
      existing.pid = childPid;
    }
    writeCrossProcessLockFile(existing);
    return;
  }
  const blockedEntry: ActiveDeviceLockEntry = {
    key: machineNo,
    operation: 'TIME_SYNC',
    actorUsername: 'system_watchdog',
    startedAtMs: Date.now(),
    requestId: `blocked-${Date.now()}`,
    pid: typeof childPid === 'number' && childPid > 0 ? childPid : process.pid,
    blockedUnconfirmedProcess: true,
    blockedReason: reason,
  };
  activeDeviceLocks.set(machineNo, blockedEntry);
  writeCrossProcessLockFile(blockedEntry);
}

export function releaseScannerDeviceLock(
  machineNo: number | 'ALL',
  operation?: ScannerTimeOperationType
): void {
  const current = activeDeviceLocks.get(machineNo);
  if (!current) return;
  // Module 01 Fail-Closed Rule: Never release a device lock if the child process termination could not be confirmed
  if (current.blockedUnconfirmedProcess) {
    return;
  }
  if (operation && current.operation !== operation) return;
  activeDeviceLocks.delete(machineNo);
  removeCrossProcessLockFile(machineNo);
}

export function isScannerDeviceLocked(machineNo?: number | 'ALL'): boolean {
  if (activeDeviceLocks.has('ALL')) return true;
  if (machineNo === undefined || machineNo === 'ALL') {
    return activeDeviceLocks.size > 0;
  }
  return activeDeviceLocks.has(machineNo);
}

export function isScannerDeviceBlockedByUnconfirmedProcess(machineNo?: number | 'ALL'): boolean {
  const globalEntry = activeDeviceLocks.get('ALL');
  if (globalEntry?.blockedUnconfirmedProcess) return true;
  if (machineNo === undefined || machineNo === 'ALL') {
    for (const entry of activeDeviceLocks.values()) {
      if (entry.blockedUnconfirmedProcess) return true;
    }
    return false;
  }
  return Boolean(activeDeviceLocks.get(machineNo)?.blockedUnconfirmedProcess);
}

export function getActiveScannerDeviceLockEntry(
  machineNo: number | 'ALL'
): ActiveDeviceLockEntry | null {
  return activeDeviceLocks.get(machineNo) || activeDeviceLocks.get('ALL') || null;
}

export function hasAnyActiveScannerTimeOperation(): boolean {
  for (const entry of activeDeviceLocks.values()) {
    if (
      entry.operation === 'TIME_CHECK' ||
      entry.operation === 'TIME_SYNC' ||
      entry.blockedUnconfirmedProcess
    ) {
      return true;
    }
  }
  return false;
}

export function clearAllScannerDeviceLocksForTests(): void {
  for (const key of activeDeviceLocks.keys()) {
    removeCrossProcessLockFile(key);
  }
  activeDeviceLocks.clear();
  try {
    const dir = resolveScannerCrossProcessLockDir();
    if (fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir)) {
        if (entry.endsWith('.lock') || entry.startsWith('synctime-ticket-')) {
          fs.rmSync(path.join(dir, entry), { force: true });
        }
      }
    }
  } catch {
    // ignore
  }
}

// ============================================================================
// 2. In-Memory Latest Device Time Snapshot Store
// ============================================================================

const deviceTimeSnapshotCache = new Map<number, Partial<ScannerDeviceTimeSnapshot>>();

export function resetScannerTimeSnapshotsForTests(): void {
  deviceTimeSnapshotCache.clear();
}

export function classifyScannerTimeOffset(
  offsetSeconds: number | null | undefined,
  toleranceSeconds: number
): {
  driftDirection: ScannerTimeDriftDirection;
  offsetDisplayTh: string;
  status: 'IN_SYNC' | 'SLIGHT_DRIFT' | 'HIGH_DRIFT' | 'UNCHECKED';
  statusLabelTh: string;
} {
  if (offsetSeconds === null || offsetSeconds === undefined || !Number.isFinite(offsetSeconds)) {
    return {
      driftDirection: 'UNKNOWN',
      offsetDisplayTh: 'ยังไม่ได้ตรวจสอบ',
      status: 'UNCHECKED',
      statusLabelTh: 'ยังไม่ได้ตรวจสอบ',
    };
  }

  const rounded = Math.round(offsetSeconds);
  const absSec = Math.abs(rounded);

  let driftDirection: ScannerTimeDriftDirection = 'EXACT';
  let offsetDisplayTh = '0 วินาที (ตรงกับ Server)';

  if (rounded > 0) {
    driftDirection = 'AHEAD';
    offsetDisplayTh = `+${rounded} วินาที (เครื่องเร็วกว่า Server)`;
  } else if (rounded < 0) {
    driftDirection = 'BEHIND';
    offsetDisplayTh = `${rounded} วินาที (เครื่องช้ากว่า Server)`;
  }

  if (absSec <= toleranceSeconds) {
    return {
      driftDirection,
      offsetDisplayTh,
      status: 'IN_SYNC',
      statusLabelTh: 'ตรงกับ Server',
    };
  }

  if (absSec <= 60) {
    return {
      driftDirection,
      offsetDisplayTh,
      status: 'SLIGHT_DRIFT',
      statusLabelTh: 'คลาดเคลื่อนเล็กน้อย',
    };
  }

  return {
    driftDirection,
    offsetDisplayTh,
    status: 'HIGH_DRIFT',
    statusLabelTh: 'คลาดเคลื่อนมาก',
  };
}

// ============================================================================
// 3. Module 03: Server Time Trust Hardening (Read-Only Inspection)
// ============================================================================

let testOverrideServerTimeTrust: ServerTimeTrustReport | null = null;

export function setServerTimeTrustTestOverride(report: ServerTimeTrustReport | null): void {
  testOverrideServerTimeTrust = report;
}

function execFileReadOnlyWithTimeout(
  cmd: string,
  args: string[],
  timeoutMs = 3500
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    try {
      execFile(
        cmd,
        args,
        {
          timeout: timeoutMs,
          maxBuffer: 128 * 1024,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          resolve({
            ok: !err,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
          });
        }
      );
    } catch (e) {
      resolve({
        ok: false,
        stdout: '',
        stderr: e instanceof Error ? e.message : String(e),
      });
    }
  });
}

export function parseW32tmSyncTimestamp(
  rawSyncTime: string | null | undefined,
  referenceNowMs?: number
): {
  parsedEpochMs: number | null;
  ageSeconds: number | null;
} {
  if (!rawSyncTime || typeof rawSyncTime !== 'string') {
    return { parsedEpochMs: null, ageSeconds: null };
  }
  const trimmed = rawSyncTime.trim();
  if (
    !trimmed ||
    /^(unspecified|unknown|never|n\/a|none|null|0|ไม่ทราบ|ไม่ได้ระบุ)$/i.test(trimmed)
  ) {
    return { parsedEpochMs: null, ageSeconds: null };
  }

  const nowMs = typeof referenceNowMs === 'number' && Number.isFinite(referenceNowMs)
    ? referenceNowMs
    : Date.now();

  let parsedMs: number | null = null;

  // 1. ISO / YYYY-MM-DD HH:mm:ss format (assume Asia/Bangkok UTC+07:00 if no offset suffix)
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
    trimmed
  );
  if (isoMatch) {
    let year = Number(isoMatch[1]);
    if (year >= 2400) year -= 543;
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const hour = isoMatch[4] !== undefined ? Number(isoMatch[4]) : 0;
    const minute = isoMatch[5] !== undefined ? Number(isoMatch[5]) : 0;
    const second = isoMatch[6] !== undefined ? Number(isoMatch[6]) : 0;
    if (
      year >= 2000 &&
      year <= 2100 &&
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      hour >= 0 &&
      hour <= 23 &&
      minute >= 0 &&
      minute <= 59 &&
      second >= 0 &&
      second <= 59
    ) {
      parsedMs = Date.UTC(year, month - 1, day, hour - 7, minute, second);
    }
  }

  // 2. Slash date format: M/D/YYYY h:mm:ss AM/PM or D/M/YYYY HH:mm:ss
  if (parsedMs === null) {
    const slashMatch =
      /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM))?$/i.exec(
        trimmed
      );
    if (slashMatch) {
      const p1 = Number(slashMatch[1]);
      const p2 = Number(slashMatch[2]);
      let year = Number(slashMatch[3]);
      if (year >= 2400) year -= 543;
      let hour = Number(slashMatch[4]);
      const minute = Number(slashMatch[5]);
      const second = slashMatch[6] !== undefined ? Number(slashMatch[6]) : 0;
      const ampm = slashMatch[7] ? slashMatch[7].toUpperCase() : null;

      if (ampm === 'PM' && hour < 12) hour += 12;
      if (ampm === 'AM' && hour === 12) hour = 0;

      // Windows US locale uses M/D/YYYY (especially when AM/PM is present or p1 <= 12)
      let month = p1;
      let day = p2;
      if (p1 > 12 && p2 <= 12) {
        day = p1;
        month = p2;
      }

      if (
        year >= 2000 &&
        year <= 2100 &&
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= 31 &&
        hour >= 0 &&
        hour <= 23 &&
        minute >= 0 &&
        minute <= 59 &&
        second >= 0 &&
        second <= 59
      ) {
        parsedMs = Date.UTC(year, month - 1, day, hour - 7, minute, second);
      }
    }
  }

  if (parsedMs === null || !Number.isFinite(parsedMs)) {
    return { parsedEpochMs: null, ageSeconds: null };
  }

  const ageSeconds = Math.round((nowMs - parsedMs) / 1000);
  return { parsedEpochMs: parsedMs, ageSeconds };
}

export function parseW32tmStatusOutput(
  rawText: string,
  options?: {
    maxSyncAgeSeconds?: number;
    referenceNowMs?: number;
  }
): {
  timeSource: string;
  stratum: number | null;
  leapIndicator: number | null;
  lastSuccessfulSync: string | null;
  lastSyncEpochMs: number | null;
  lastSyncAgeSeconds: number | null;
  maxSyncAgeSeconds: number;
  isSyncStale: boolean;
  failureReasons: string[];
  healthy: boolean;
} {
  const cfg = loadConfig();
  const maxSyncAgeSeconds =
    typeof options?.maxSyncAgeSeconds === 'number' && options.maxSyncAgeSeconds > 0
      ? options.maxSyncAgeSeconds
      : cfg.scanner.serverTimeMaxSyncAgeSeconds;

  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let timeSource = '';
  let stratum: number | null = null;
  let stratumFieldFound = false;
  let lastSuccessfulSync: string | null = null;
  let leapIndicatorRaw = '';
  let leapIndicator: number | null = null;

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key.includes('source') || key.includes('แหล่ง')) {
      timeSource = val;
    } else if (key.includes('stratum')) {
      stratumFieldFound = true;
      const m = /^(\d+)/.exec(val);
      if (m) {
        stratum = Number(m[1]);
      }
    } else if (key.includes('last successful sync time') || key.includes('ซิงก์สำเร็จล่าสุด')) {
      lastSuccessfulSync = val;
    } else if (key.includes('leap indicator')) {
      leapIndicatorRaw = val;
      const lm = /^(\d+)/.exec(val);
      if (lm) {
        leapIndicator = Number(lm[1]);
      }
    }
  }

  const failureReasons: string[] = [];

  // 1. Validate Time Source
  const cleanSource = timeSource.replace(/,0x[0-9a-f]+$/i, '').trim();
  const isUntrustedSource =
    !cleanSource ||
    /free-running|local cmos clock|unspecified|unknown|none|null|ไม่พบข้อมูล/i.test(cleanSource);
  if (isUntrustedSource) {
    failureReasons.push('UNTRUSTED_OR_MISSING_TIME_SOURCE');
  }

  // 2. Validate Stratum (strictly 1..15; null, 0, >=16, or unparseable is Fail-Closed)
  const hasValidStratum =
    stratumFieldFound &&
    stratum !== null &&
    Number.isInteger(stratum) &&
    stratum >= 1 &&
    stratum <= 15;
  if (!hasValidStratum) {
    failureReasons.push('INVALID_OR_MISSING_STRATUM');
  }

  // 3. Validate Leap Indicator (must be present, 0..2, and not "not synchronized" / 3)
  const isUnsyncedLeap =
    !leapIndicatorRaw ||
    leapIndicator === null ||
    leapIndicator < 0 ||
    leapIndicator >= 3 ||
    /not synchronized|unsynchronized|ไม่ได้ซิงก์/i.test(leapIndicatorRaw);
  if (isUnsyncedLeap) {
    failureReasons.push('UNSYNCHRONIZED_OR_INVALID_LEAP_INDICATOR');
  }

  // 4. Validate Last Successful Sync Time & Freshness
  const syncParsed = parseW32tmSyncTimestamp(lastSuccessfulSync, options?.referenceNowMs);
  let isSyncStale = false;
  if (syncParsed.parsedEpochMs === null || syncParsed.ageSeconds === null) {
    failureReasons.push('MISSING_OR_UNPARSEABLE_LAST_SYNC_TIME');
    isSyncStale = true;
  } else if (syncParsed.ageSeconds < -300) {
    failureReasons.push('LAST_SYNC_TIME_IN_FUTURE');
    isSyncStale = true;
  } else if (syncParsed.ageSeconds > maxSyncAgeSeconds) {
    failureReasons.push('STALE_LAST_SUCCESSFUL_SYNC');
    isSyncStale = true;
  }

  const healthy = failureReasons.length === 0;

  return {
    timeSource: timeSource || 'ไม่พบข้อมูลแหล่งเวลา (Unknown Time Source)',
    stratum,
    leapIndicator,
    lastSuccessfulSync,
    lastSyncEpochMs: syncParsed.parsedEpochMs,
    lastSyncAgeSeconds: syncParsed.ageSeconds,
    maxSyncAgeSeconds,
    isSyncStale,
    failureReasons,
    healthy,
  };
}

export function isServerTimeTrustReportFresh(
  report: ServerTimeTrustReport,
  referenceNowMs = Date.now()
): boolean {
  if (!report || !report.trustedForScannerTimeSync) {
    return false;
  }
  const cfg = loadConfig();
  const ttlMs =
    typeof report.trustTtlMs === 'number' && report.trustTtlMs > 0
      ? report.trustTtlMs
      : cfg.scanner.serverTimeTrustTtlMs;
  if (typeof report.checkedAtEpochMs !== 'number' || !Number.isFinite(report.checkedAtEpochMs)) {
    return false;
  }
  const elapsedMs = referenceNowMs - report.checkedAtEpochMs;
  return elapsedMs >= -1000 && elapsedMs <= ttlMs;
}

export async function inspectServerTimeTrustReadOnly(): Promise<ServerTimeTrustReport> {
  const cfg = loadConfig();
  if (testOverrideServerTimeTrust) {
    const nowBkk = getCurrentBangkokDateParts().nowDateTimeBkk;
    return {
      ...testOverrideServerTimeTrust,
      serverTimeBkk: testOverrideServerTimeTrust.serverTimeBkk || nowBkk,
      checkedAtBkk: testOverrideServerTimeTrust.checkedAtBkk || nowBkk,
      checkedAtEpochMs:
        typeof testOverrideServerTimeTrust.checkedAtEpochMs === 'number'
          ? testOverrideServerTimeTrust.checkedAtEpochMs
          : Date.now(),
      trustTtlMs:
        typeof testOverrideServerTimeTrust.trustTtlMs === 'number'
          ? testOverrideServerTimeTrust.trustTtlMs
          : cfg.scanner.serverTimeTrustTtlMs,
    };
  }

  const bkkParts = getCurrentBangkokDateParts();
  const nowBkk = bkkParts.nowDateTimeBkk;
  const nowEpochMs = Date.now();

  let bkkFormatterValid = false;
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Bangkok',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    bkkFormatterValid = /^\d{4}-\d{2}-\d{2}$/.test(formatted);
  } catch {
    bkkFormatterValid = false;
  }

  if (os.platform() !== 'win32') {
    return {
      serverTimeBkk: nowBkk,
      timezone: 'Asia/Bangkok (UTC+07:00)',
      timezoneValid: bkkFormatterValid,
      w32TimeServiceRunning: true,
      w32TimeSyncHealthy: true,
      timeSource: 'System Clock / Host NTP (Non-Windows Sandbox)',
      stratum: 2,
      leapIndicator: 0,
      lastSuccessfulSync: nowBkk,
      lastSyncAgeSeconds: 0,
      maxSyncAgeSeconds: cfg.scanner.serverTimeMaxSyncAgeSeconds,
      isSyncStale: false,
      failureReasons: bkkFormatterValid ? [] : ['INVALID_TIMEZONE'],
      trustedForScannerTimeSync: bkkFormatterValid,
      warningMessageTh: bkkFormatterValid
        ? null
        : 'เขตเวลาของระบบไม่ถูกต้อง กรุณาตรวจสอบการตั้งค่า Timezone Asia/Bangkok',
      checkedAtBkk: nowBkk,
      checkedAtEpochMs: nowEpochMs,
      trustTtlMs: cfg.scanner.serverTimeTrustTtlMs,
    };
  }

  const [scRes, w32Res, tzRes] = await Promise.all([
    execFileReadOnlyWithTimeout('sc.exe', ['query', 'w32time'], 3000),
    execFileReadOnlyWithTimeout('w32tm.exe', ['/query', '/status'], 3000),
    execFileReadOnlyWithTimeout('tzutil.exe', ['/g'], 2500),
  ]);

  const w32TimeServiceRunning =
    scRes.ok && /STATE\s*:\s*4\s+RUNNING/i.test(scRes.stdout);
  const parsedW32 = parseW32tmStatusOutput(w32Res.stdout, {
    maxSyncAgeSeconds: cfg.scanner.serverTimeMaxSyncAgeSeconds,
    referenceNowMs: nowEpochMs,
  });
  const winTzName = tzRes.stdout.trim();
  const winTzIsBangkok =
    Boolean(winTzName && /SE Asia Standard Time|Asia\/Bangkok/i.test(winTzName)) ||
    (!winTzName && new Date().getTimezoneOffset() === -420);

  const timezoneValid = bkkFormatterValid && winTzIsBangkok;
  const w32TimeSyncHealthy = w32Res.ok && parsedW32.healthy;
  const trustedForScannerTimeSync =
    timezoneValid && w32TimeServiceRunning && w32TimeSyncHealthy;

  const warnings: string[] = [];
  if (!timezoneValid) {
    warnings.push(
      `เขตเวลาของ Windows Server ไม่ใช่ Asia/Bangkok (SE Asia Standard Time: พบ "${winTzName || 'ไม่ทราบ'}")`
    );
  }
  if (!w32TimeServiceRunning) {
    warnings.push('บริการ Windows Time (w32time) ไม่ได้ทำงานอยู่ (Stopped)');
  }
  if (!w32TimeSyncHealthy) {
    warnings.push(
      `สถานะการซิงก์เวลาของ Windows Time ไม่ผ่านเกณฑ์ความปลอดภัย (Source: ${parsedW32.timeSource}, Stratum: ${String(parsedW32.stratum ?? 'N/A')}, Reasons: ${parsedW32.failureReasons.join(', ') || 'W32TM_QUERY_FAILED'})`
    );
  }

  return {
    serverTimeBkk: nowBkk,
    timezone: winTzName
      ? `Asia/Bangkok (${winTzName})`
      : 'Asia/Bangkok (UTC+07:00)',
    timezoneValid,
    w32TimeServiceRunning,
    w32TimeSyncHealthy,
    timeSource: parsedW32.timeSource,
    stratum: parsedW32.stratum,
    leapIndicator: parsedW32.leapIndicator,
    lastSuccessfulSync: parsedW32.lastSuccessfulSync,
    lastSyncAgeSeconds: parsedW32.lastSyncAgeSeconds,
    maxSyncAgeSeconds: parsedW32.maxSyncAgeSeconds,
    isSyncStale: parsedW32.isSyncStale,
    failureReasons: parsedW32.failureReasons,
    trustedForScannerTimeSync,
    warningMessageTh: warnings.length > 0 ? warnings.join(' · ') : null,
    checkedAtBkk: nowBkk,
    checkedAtEpochMs: nowEpochMs,
    trustTtlMs: cfg.scanner.serverTimeTrustTtlMs,
  };
}

// ============================================================================
// 4. Module 02 & 05: Runtime Artifact & Binary Provenance Verification
// ============================================================================

export interface ScannerTimeCliManifest {
  schemaVersion: number;
  releaseVersion: string;
  hotfixId: string;
  standard: string;
  targetFramework: string;
  runtimeIdentifier: string;
  platformTarget: string;
  selfContained: boolean;
  peMachineType: string;
  buildProvenance: {
    builder: string;
    configuration: string;
    deterministic: boolean;
    debugType: string;
    sourceProgramCsNormalizedSha256: string;
    sourceCsprojNormalizedSha256: string;
  };
  scannerSyncCliPreservedSha256: string;
  runtimeArtifacts: Record<
    string,
    {
      sha256: string;
      sizeBytes: number;
      peMachineType: string | null;
    }
  >;
  nativeSdkDependencies: Record<
    string,
    {
      sha256: string;
      sizeBytes: number;
      peMachineType: string | null;
    }
  >;
}

function computeFileSha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function computeNormalizedTextSha256(filePath: string): string {
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').toLowerCase();
}

export function verifyPeHeader32BitX86(filePath: string): boolean {
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.length < 64) return false;
    if (buf.toString('ascii', 0, 2) !== 'MZ') return false;
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset < 0 || peOffset + 6 > buf.length) return false;
    if (buf.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') return false;
    const machine = buf.readUInt16LE(peOffset + 4);
    return machine === 0x014c;
  } catch {
    return false;
  }
}

export function verifyScannerTimeCliRuntimeIntegrity(options?: {
  exePath?: string;
  verifySourceProvenance?: boolean;
}): {
  ok: true;
  scannerReaderDir: string;
  manifest: ScannerTimeCliManifest;
} {
  const cfg = loadConfig();
  const exePath = validateScannerTimeCliExecutablePath(
    options?.exePath || cfg.scanner.timeCliExePath
  );
  const scannerReaderDir = path.dirname(exePath);

  if (!fs.existsSync(exePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_NOT_FOUND',
      `ไม่พบไฟล์โปรแกรม ScannerTimeCli.exe ในโฟลเดอร์ ${scannerReaderDir}`,
      503
    );
  }

  const requiredRuntimeFiles = [
    'ScannerTimeCli.exe',
    'ScannerTimeCli.dll',
    'ScannerTimeCli.deps.json',
    'ScannerTimeCli.runtimeconfig.json',
    'ScannerTimeCli.manifest.json',
  ];

  for (const reqFile of requiredRuntimeFiles) {
    const fullPath = path.join(scannerReaderDir, reqFile);
    if (!fs.existsSync(fullPath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ Runtime ที่จำเป็น "${reqFile}" ในโฟลเดอร์ ${scannerReaderDir}`,
        503,
        { missingFile: reqFile, scannerReaderDir }
      );
    }
  }

  const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
  let manifest: ScannerTimeCliManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as ScannerTimeCliManifest;
  } catch {
    throw new ScannerTimeError(
      'SCANNER_TIME_MANIFEST_INVALID',
      'ไม่สามารถอ่านหรือแปลงไฟล์ ScannerTimeCli.manifest.json ได้',
      503
    );
  }

  if (
    !manifest ||
    manifest.schemaVersion !== 1 ||
    manifest.targetFramework !== 'net10.0' ||
    manifest.runtimeIdentifier !== 'win-x86' ||
    manifest.selfContained !== false ||
    !manifest.runtimeArtifacts ||
    !manifest.nativeSdkDependencies
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_MANIFEST_INVALID',
      'โครงสร้างข้อมูลใน ScannerTimeCli.manifest.json ไม่ถูกต้องตามมาตรฐาน SAM-DEV V1.3',
      503
    );
  }

  // 1. Verify Runtime Artifacts (ScannerTimeCli.exe, ScannerTimeCli.dll, .deps.json, .runtimeconfig.json)
  for (const [fileName, spec] of Object.entries(manifest.runtimeArtifacts)) {
    const filePath = path.join(scannerReaderDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ "${fileName}" ตามที่ระบุใน Manifest`,
        503,
        { missingFile: fileName }
      );
    }

    const isBinaryPe =
      fileName.toLowerCase().endsWith('.exe') || fileName.toLowerCase().endsWith('.dll');
    if (isBinaryPe) {
      const stat = fs.statSync(filePath);
      if (stat.size !== spec.sizeBytes) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ขนาดไฟล์ "${fileName}" (${stat.size} bytes) ไม่ตรงกับ Manifest (${spec.sizeBytes} bytes)`,
          503,
          { fileName, actualSize: stat.size, expectedSize: spec.sizeBytes }
        );
      }
      if (!verifyPeHeader32BitX86(filePath)) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" ไม่ใช่สถาปัตยกรรม 32-bit x86 PE (0x014c)`,
          503,
          { fileName }
        );
      }
      const actualHash = computeFileSha256(filePath);
      if (actualHash !== spec.sha256.toLowerCase()) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ค่า SHA-256 ของไฟล์ "${fileName}" ไม่ตรงกับค่าที่ผ่านการรับรองใน Manifest`,
          503,
          { fileName, actualHash, expectedHash: spec.sha256 }
        );
      }
    } else {
      const actualNormHash = computeNormalizedTextSha256(filePath);
      if (actualNormHash !== spec.sha256.toLowerCase()) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ค่า SHA-256 ของไฟล์กำหนดค่า "${fileName}" ไม่ตรงกับ Manifest`,
          503,
          { fileName, actualHash: actualNormHash, expectedHash: spec.sha256 }
        );
      }
    }
  }

  // 2. Verify Native SDK Dependencies & Untouched ScannerSyncCli.exe
  for (const [fileName, spec] of Object.entries(manifest.nativeSdkDependencies)) {
    const filePath = path.join(scannerReaderDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ Native SDK "${fileName}" ในโฟลเดอร์ ${scannerReaderDir}`,
        503,
        { missingFile: fileName }
      );
    }
    const stat = fs.statSync(filePath);
    if (stat.size !== spec.sizeBytes) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ขนาดไฟล์ "${fileName}" ไม่ตรงกับ Manifest`,
        503,
        { fileName, actualSize: stat.size, expectedSize: spec.sizeBytes }
      );
    }
    if (!verifyPeHeader32BitX86(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" ไม่ใช่ 32-bit x86 PE (0x014c)`,
        503,
        { fileName }
      );
    }
    const actualHash = computeFileSha256(filePath);
    if (actualHash !== spec.sha256.toLowerCase()) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ค่า SHA-256 ของไฟล์ "${fileName}" ถูกเปลี่ยนแปลงจากค่าที่รับรองไว้`,
        503,
        { fileName, actualHash, expectedHash: spec.sha256 }
      );
    }
  }

  // 3. Verify Source Code Provenance if ScannerTimeCli source directory exists alongside ScannerReader
  if (options?.verifySourceProvenance !== false) {
    const repoRoot = path.dirname(scannerReaderDir);
    const programCsPath = path.join(repoRoot, 'ScannerTimeCli', 'Program.cs');
    const csprojPath = path.join(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj');
    if (fs.existsSync(programCsPath) && fs.existsSync(csprojPath)) {
      const actualProgHash = computeNormalizedTextSha256(programCsPath);
      const actualProjHash = computeNormalizedTextSha256(csprojPath);
      if (
        actualProgHash !==
          manifest.buildProvenance.sourceProgramCsNormalizedSha256.toLowerCase() ||
        actualProjHash !==
          manifest.buildProvenance.sourceCsprojNormalizedSha256.toLowerCase()
      ) {
        throw new ScannerTimeError(
          'SCANNER_TIME_PROVENANCE_MISMATCH',
          'SCANNER_TIME_PROVENANCE_MISMATCH: ซอร์สโค้ดของ ScannerTimeCli ไม่ตรงกับ Binary Provenance ที่บันทึกไว้ใน ScannerTimeCli.manifest.json',
          503,
          {
            actualProgHash,
            expectedProgHash: manifest.buildProvenance.sourceProgramCsNormalizedSha256,
            actualProjHash,
            expectedProjHash: manifest.buildProvenance.sourceCsprojNormalizedSha256,
          }
        );
      }
    }
  }

  return {
    ok: true,
    scannerReaderDir,
    manifest,
  };
}

function resolveDotnetHostForManagedDll(): string | null {
  const candidates = [
    process.env.SAM_ATT_DOTNET_HOST_PATH?.trim() || '',
    os.platform() === 'win32' ? 'C:\\Program Files (x86)\\dotnet\\dotnet.exe' : '',
    os.platform() === 'win32' ? 'C:\\Program Files\\dotnet\\dotnet.exe' : '',
    '/tmp/dotnet10/dotnet',
    '/usr/share/dotnet/dotnet',
    '/usr/bin/dotnet',
  ].filter(Boolean);

  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

export async function runRawScannerTimeCliInvocation(params: {
  exePath?: string;
  args: string[];
  envOverrides?: Record<string, string>;
  timeoutMs?: number;
}): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  parsed: ScannerTimeCliJsonOutput;
}> {
  const cfg = loadConfig();
  const exePath = validateScannerTimeCliExecutablePath(
    params.exePath || cfg.scanner.timeCliExePath
  );
  verifyScannerTimeCliRuntimeIntegrity({ exePath });

  const scannerDir = path.dirname(exePath);
  const dllPath = path.join(scannerDir, 'ScannerTimeCli.dll');
  const timeoutMs = params.timeoutMs ?? 8000;

  const spawnTarget = (() => {
    if (os.platform() === 'win32') {
      const x86Dotnet = 'C:\\Program Files (x86)\\dotnet\\dotnet.exe';
      if (fs.existsSync(x86Dotnet)) {
        return { cmd: exePath, args: params.args };
      }
      const dotnetHost = resolveDotnetHostForManagedDll();
      if (dotnetHost) {
        return { cmd: dotnetHost, args: [dllPath, ...params.args] };
      }
      return { cmd: exePath, args: params.args };
    }
    const dotnetHost = resolveDotnetHostForManagedDll();
    if (dotnetHost) {
      return { cmd: dotnetHost, args: [dllPath, ...params.args] };
    }
    return { cmd: exePath, args: params.args };
  })();

  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(spawnTarget.cmd, spawnTarget.args, {
      cwd: scannerDir,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        DOTNET_CLI_TELEMETRY_OPTOUT: '1',
        DOTNET_NOLOGO: '1',
        ...(params.envOverrides || {}),
      },
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        reject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_TIMEOUT',
            'การรัน ScannerTimeCli ใช้เวลานานเกินกำหนด',
            504
          )
        );
      }
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on('data', (c: Buffer) => stderrChunks.push(c));

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_SPAWN_ERROR',
            `ไม่สามารถเรียกใช้ ScannerTimeCli ได้: ${sanitizeScannerErrorMessage(err.message)}`,
            503
          )
        );
      }
    });

    child.on('close', (exitCode) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      try {
        const parsed = parseScannerTimeCliOutput(stdout, exitCode);
        resolve({
          exitCode,
          stdout,
          stderr,
          parsed,
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

export async function runScannerTimeCliRuntimeSmokeTest(options?: {
  exePath?: string;
  flag?: '--version' | '--help' | '--smoke-test';
}): Promise<{
  ok: true;
  exitCode: number;
  output: ScannerTimeCliJsonOutput;
  manifest: ScannerTimeCliManifest;
}> {
  const integrity = verifyScannerTimeCliRuntimeIntegrity({ exePath: options?.exePath });
  const flag = options?.flag || '--version';
  const res = await runRawScannerTimeCliInvocation({
    exePath: options?.exePath,
    args: [flag],
    timeoutMs: 8000,
  });

  if (
    res.exitCode !== 0 ||
    !res.parsed.ok ||
    res.parsed.mode !== 'SmokeTest' ||
    res.parsed.sdkDependenciesVerified !== true
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_SMOKE_TEST_FAILED',
      `SCANNER_TIME_SMOKE_TEST_FAILED: การทดสอบ Runtime Smoke Test ของ ScannerTimeCli ล้มเหลว (exitCode=${String(res.exitCode)}, error=${res.parsed.errorCode || 'UNKNOWN'})`,
      503,
      { exitCode: res.exitCode, parsed: res.parsed }
    );
  }

  return {
    ok: true,
    exitCode: res.exitCode,
    output: res.parsed,
    manifest: integrity.manifest,
  };
}

// ============================================================================
// 5. Module 01, 04 & 06: Safe ScannerTimeCli.exe Runner & Lifecycle Control
// ============================================================================

export type ScannerTimeCliProcessRunner = (params: {
  exePath: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  mode: ScannerTimeMode;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  toleranceSeconds: number;
  allowBackwardAdjustment?: boolean;
  confirmedOffsetSeconds?: number;
  requestId?: string;
}) => Promise<{
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  parsed: ScannerTimeCliJsonOutput;
}>;

export type ScannerTimeCliSpawnFactory = (
  command: string,
  args: string[],
  options: Record<string, unknown>
) => ChildProcess;

let customCliProcessRunnerForTests: ScannerTimeCliProcessRunner | null = null;
let customCliSpawnFactoryForTests: ScannerTimeCliSpawnFactory | null = null;

export function setScannerTimeCliRunnerForTests(
  runner: ScannerTimeCliProcessRunner | null
): void {
  customCliProcessRunnerForTests = runner;
}

export function setScannerTimeCliSpawnFactoryForTests(
  factory: ScannerTimeCliSpawnFactory | null
): void {
  customCliSpawnFactoryForTests = factory;
}

export function validateScannerTimeCliExecutablePath(exePath: string): string {
  const trimmed = String(exePath || '').trim();
  if (!trimmed) {
    throw new ScannerTimeError(
      'INVALID_SCANNER_TIME_CLI_PATH',
      'ไม่ได้กำหนดพาธของโปรแกรม ScannerTimeCli.exe',
      500
    );
  }
  if (/[;&|`$<>]/.test(trimmed)) {
    throw new ScannerTimeError(
      'INVALID_SCANNER_TIME_CLI_PATH',
      'พาธของโปรแกรม ScannerTimeCli.exe มีอักขระต้องห้าม',
      500
    );
  }
  const baseName = path.win32.basename(trimmed);
  if (baseName.toLowerCase() !== 'scannertimecli.exe') {
    throw new ScannerTimeError(
      'UNTAMPERED_EXE_NAME_REQUIRED',
      'อนุญาตให้เรียกใช้งานเฉพาะไฟล์ชื่อ ScannerTimeCli.exe เท่านั้น',
      500
    );
  }
  return trimmed;
}

export function validateStrictIpv4Address(ip: string): string {
  const trimmed = String(ip || '').trim();
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (!m) {
    throw new ScannerTimeError(
      'INVALID_DEVICE_IP',
      `INVALID_DEVICE_IP: รูปแบบ IP Address ของเครื่องสแกนในฐานข้อมูลไม่ถูกต้อง (${trimmed || 'ว่าง'})`,
      422
    );
  }
  for (let i = 1; i <= 4; i++) {
    const octet = Number(m[i]);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      throw new ScannerTimeError(
        'INVALID_DEVICE_IP',
        `INVALID_DEVICE_IP: ค่า IP Address ของเครื่องสแกนไม่ถูกต้อง (${trimmed})`,
        422
      );
    }
  }
  return trimmed;
}

export function buildScannerTimeCliArgs(params: {
  mode: ScannerTimeMode;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  timeoutMs: number;
  toleranceSeconds: number;
  allowBackwardAdjustment?: boolean;
  confirmedOffsetSeconds?: number;
  maxBackwardDriftDeltaSeconds?: number;
  requestId?: string;
  lockDir?: string;
}): string[] {
  if (params.mode !== 'GetTime' && params.mode !== 'SyncTime') {
    throw new ScannerTimeError(
      'INVALID_CLI_MODE',
      `INVALID_CLI_MODE: โหมดคำสั่งของ ScannerTimeCli.exe ไม่ถูกต้อง (${String(params.mode)})`,
      400
    );
  }
  if (!Number.isInteger(params.machineNo) || params.machineNo <= 0 || params.machineNo > 9999) {
    throw new ScannerTimeError(
      'INVALID_MACHINE_NO',
      `INVALID_MACHINE_NO: หมายเลขเครื่องสแกน (machineNo) ไม่ถูกต้อง (${String(params.machineNo)})`,
      400
    );
  }
  const cleanIp = validateStrictIpv4Address(params.ipAddress);
  if (!Number.isInteger(params.devicePort) || params.devicePort <= 0 || params.devicePort > 65535) {
    throw new ScannerTimeError(
      'INVALID_DEVICE_PORT',
      `INVALID_DEVICE_PORT: พอร์ตของเครื่องสแกนไม่ถูกต้อง (${String(params.devicePort)})`,
      422
    );
  }
  const timeoutMs = Math.min(30000, Math.max(1000, Math.round(params.timeoutMs)));
  const toleranceSeconds = Math.min(300, Math.max(0, Math.round(params.toleranceSeconds)));

  const args: string[] = [
    '--mode',
    params.mode,
    '--machine-no',
    String(params.machineNo),
    '--ip',
    cleanIp,
    '--port',
    String(params.devicePort),
    '--timeout-ms',
    String(timeoutMs),
    '--tolerance-sec',
    String(toleranceSeconds),
  ];

  if (params.allowBackwardAdjustment) {
    args.push('--allow-backward');
  }
  if (
    typeof params.confirmedOffsetSeconds === 'number' &&
    Number.isFinite(params.confirmedOffsetSeconds)
  ) {
    args.push('--confirmed-offset-sec', String(Math.round(params.confirmedOffsetSeconds)));
  }
  if (
    typeof params.maxBackwardDriftDeltaSeconds === 'number' &&
    Number.isFinite(params.maxBackwardDriftDeltaSeconds)
  ) {
    args.push(
      '--max-backward-drift-delta-sec',
      String(Math.max(1, Math.round(params.maxBackwardDriftDeltaSeconds)))
    );
  }
  if (params.requestId) {
    args.push('--request-id', String(params.requestId));
  }
  if (params.lockDir) {
    args.push('--lock-dir', String(params.lockDir));
  }

  return args;
}

export function assertNoClientConnectionOverride(body: unknown): void {
  if (!body || typeof body !== 'object') return;
  const obj = body as Record<string, unknown>;
  const forbiddenKeys = [
    'ip',
    'ipAddress',
    'ip_address',
    'port',
    'devicePort',
    'device_port',
    'exePath',
    'cliPath',
    'command',
    'args',
    'password',
    'commPassword',
  ];
  for (const key of forbiddenKeys) {
    if (obj[key] !== undefined) {
      throw new ScannerTimeError(
        'CLIENT_PARAMETER_OVERRIDE_FORBIDDEN',
        `ไม่อนุญาตให้ส่งพารามิเตอร์ "${key}" จากฝั่ง Client ระบบจะอ้างอิงข้อมูลการเชื่อมต่อจากทะเบียนเครื่องสแกนบน Server เท่านั้น`,
        400
      );
    }
  }
}

export function parseScannerTimeCliOutput(
  stdout: string,
  exitCode: number | null
): ScannerTimeCliJsonOutput {
  const trimmed = String(stdout || '').trim();
  if (!trimmed) {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_EMPTY_OUTPUT',
      `ScannerTimeCli.exe ไม่ได้ส่งผลลัพธ์ JSON กลับมา (exitCode=${String(exitCode)})`,
      502
    );
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{') && l.endsWith('}'));
  const jsonCandidate = lines.length > 0 ? lines[lines.length - 1] : trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_INVALID_JSON',
      'ผลลัพธ์จาก ScannerTimeCli.exe ไม่ใช่รูปแบบ JSON ที่ถูกต้อง',
      502
    );
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_INVALID_JSON',
      'ผลลัพธ์จาก ScannerTimeCli.exe ไม่มีโครงสร้าง JSON Object',
      502
    );
  }

  const obj = parsed as Record<string, unknown>;
  const rawMode = String(obj.mode || 'GetTime');
  const resolvedMode: ScannerTimeMode =
    rawMode === 'SyncTime' ? 'SyncTime' : rawMode === 'SmokeTest' ? 'SmokeTest' : 'GetTime';

  const rawDir = String(obj.driftDirection || '').toUpperCase();
  const driftDirection: ScannerTimeDriftDirection =
    rawDir === 'AHEAD' || rawDir === 'FAST'
      ? 'AHEAD'
      : rawDir === 'BEHIND' || rawDir === 'SLOW'
        ? 'BEHIND'
        : rawDir === 'EXACT'
          ? 'EXACT'
          : 'UNKNOWN';

  const okVal = obj.ok !== undefined ? Boolean(obj.ok) : Boolean(obj.success);
  const inSyncVal =
    obj.inSync !== undefined ? Boolean(obj.inSync) : Boolean(obj.isWithinTolerance);
  const verifiedVal =
    obj.verified !== undefined
      ? Boolean(obj.verified)
      : resolvedMode === 'SyncTime'
        ? okVal && inSyncVal
        : okVal;

  const rawErrMsg = obj.errorMessage ?? obj.message ?? null;

  return {
    ok: okVal,
    mode: resolvedMode,
    status: obj.status ? String(obj.status) : undefined,
    version: obj.version ? String(obj.version) : undefined,
    runtimeFramework: obj.runtimeFramework ? String(obj.runtimeFramework) : null,
    targetArchitecture: obj.targetArchitecture ? String(obj.targetArchitecture) : undefined,
    sdkDependenciesVerified:
      typeof obj.sdkDependenciesVerified === 'boolean' ? obj.sdkDependenciesVerified : null,
    machineNo: Number(obj.machineNo || 0),
    ip: String(obj.ip || obj.ipAddress || ''),
    port: Number(obj.port || 0),
    serverTime: String(obj.serverTime || ''),
    scannerTime: obj.scannerTime ? String(obj.scannerTime) : null,
    scannerTimeBefore: obj.scannerTimeBefore ? String(obj.scannerTimeBefore) : null,
    scannerTimeAfter: obj.scannerTimeAfter ? String(obj.scannerTimeAfter) : null,
    serverTimeBefore: obj.serverTimeBefore ? String(obj.serverTimeBefore) : null,
    serverTimeApplied: obj.serverTimeApplied ? String(obj.serverTimeApplied) : null,
    serverTimeAfter: obj.serverTimeAfter ? String(obj.serverTimeAfter) : null,
    offsetSeconds:
      typeof obj.offsetSeconds === 'number' && Number.isFinite(obj.offsetSeconds)
        ? Math.round(obj.offsetSeconds)
        : null,
    offsetBeforeSeconds:
      typeof obj.offsetBeforeSeconds === 'number' && Number.isFinite(obj.offsetBeforeSeconds)
        ? Math.round(obj.offsetBeforeSeconds)
        : null,
    offsetAfterSeconds:
      typeof obj.offsetAfterSeconds === 'number' && Number.isFinite(obj.offsetAfterSeconds)
        ? Math.round(obj.offsetAfterSeconds)
        : null,
    driftDirection,
    inSync: inSyncVal,
    toleranceSeconds:
      typeof obj.toleranceSeconds === 'number' ? Number(obj.toleranceSeconds) : 5,
    verified: verifiedVal,
    backwardAdjustmentOccurred: Boolean(obj.backwardAdjustmentOccurred),
    sdkLastError: typeof obj.sdkLastError === 'number' ? obj.sdkLastError : undefined,
    errorCode: obj.errorCode ? String(obj.errorCode) : null,
    errorMessage: rawErrMsg ? sanitizeScannerErrorMessage(String(rawErrMsg)) : null,
  };
}

function createBackendSyncTimeAuthTicket(params: {
  lockDir: string;
  requestId: string;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  ttlMs?: number;
}): {
  rawToken: string;
  ticketPath: string;
} {
  fs.mkdirSync(params.lockDir, { recursive: true });
  const safeReqId = params.requestId.replace(/[^A-Za-z0-9_-]/g, '_');
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenSha256 = crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex').toLowerCase();
  const ticketPath = path.join(
    params.lockDir,
    `synctime-ticket-${params.machineNo}-${safeReqId}.json`
  );
  const ticketPayload = {
    requestId: safeReqId,
    machineNo: params.machineNo,
    ipAddress: params.ipAddress,
    port: params.devicePort,
    serverTimeTrusted: true,
    tokenSha256,
    expiresAtEpochMs: Date.now() + (params.ttlMs ?? 30_000),
  };
  fs.writeFileSync(ticketPath, JSON.stringify(ticketPayload), { encoding: 'utf8', mode: 0o600 });
  return { rawToken, ticketPath };
}

export async function executeScannerTimeCliProcess(params: {
  mode: ScannerTimeMode;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  timeoutMs?: number;
  toleranceSeconds?: number;
  allowBackwardAdjustment?: boolean;
  confirmedOffsetSeconds?: number;
  maxBackwardDriftDeltaSeconds?: number;
  requestId?: string;
  forceKillEscalationDelayMs?: number;
  unconfirmedTerminationWatchdogMs?: number;
  maxOutputBufferBytes?: number;
}): Promise<{
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  parsed: ScannerTimeCliJsonOutput;
}> {
  const cfg = loadConfig();
  const exePath = validateScannerTimeCliExecutablePath(cfg.scanner.timeCliExePath);
  const timeoutMs = params.timeoutMs ?? cfg.scanner.timeCliTimeoutMs;
  const toleranceSeconds = params.toleranceSeconds ?? cfg.scanner.timeToleranceSeconds;
  const safeRequestId = (
    params.requestId || `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  ).replace(/[^A-Za-z0-9_-]/g, '_');
  const lockDir = resolveScannerCrossProcessLockDir(exePath);

  const args = buildScannerTimeCliArgs({
    mode: params.mode,
    machineNo: params.machineNo,
    ipAddress: params.ipAddress,
    devicePort: params.devicePort,
    timeoutMs,
    toleranceSeconds,
    allowBackwardAdjustment: params.allowBackwardAdjustment,
    confirmedOffsetSeconds: params.confirmedOffsetSeconds,
    maxBackwardDriftDeltaSeconds: params.maxBackwardDriftDeltaSeconds,
    requestId: safeRequestId,
    lockDir,
  });
  const cwd = path.dirname(exePath) || process.cwd();

  if (customCliProcessRunnerForTests) {
    return customCliProcessRunnerForTests({
      exePath,
      args,
      cwd,
      timeoutMs,
      mode: params.mode,
      machineNo: params.machineNo,
      ipAddress: params.ipAddress,
      devicePort: params.devicePort,
      toleranceSeconds,
      allowBackwardAdjustment: params.allowBackwardAdjustment,
      confirmedOffsetSeconds: params.confirmedOffsetSeconds,
      requestId: safeRequestId,
    });
  }

  // Verify full runtime artifact & manifest integrity when not using an injected spawn test double
  if (!customCliSpawnFactoryForTests) {
    verifyScannerTimeCliRuntimeIntegrity({ exePath });
  } else if (!fs.existsSync(exePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_NOT_FOUND',
      'ไม่พบไฟล์โปรแกรม ScannerTimeCli.exe ในโฟลเดอร์ ScannerReader ของระบบ',
      503
    );
  }

  let syncAuthTicket: { rawToken: string; ticketPath: string } | null = null;
  if (params.mode === 'SyncTime') {
    syncAuthTicket = createBackendSyncTimeAuthTicket({
      lockDir,
      requestId: safeRequestId,
      machineNo: params.machineNo,
      ipAddress: params.ipAddress,
      devicePort: params.devicePort,
      ttlMs: Math.max(30_000, timeoutMs + 10_000),
    });
  }

  const maxBufferBytes = params.maxOutputBufferBytes ?? 256 * 1024;
  const forceKillDelayMs = params.forceKillEscalationDelayMs ?? 1500;
  const unconfirmedWatchdogMs = params.unconfirmedTerminationWatchdogMs ?? 3000;
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let unconfirmedExitTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupTicketFile = () => {
      if (syncAuthTicket?.ticketPath) {
        try {
          if (fs.existsSync(syncAuthTicket.ticketPath)) {
            fs.unlinkSync(syncAuthTicket.ticketPath);
          }
        } catch {
          // ignore
        }
      }
    };

    const clearAllTimers = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (forceKillTimer) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      if (unconfirmedExitTimer) {
        clearTimeout(unconfirmedExitTimer);
        unconfirmedExitTimer = null;
      }
    };

    const safeResolve = (value: {
      exitCode: number | null;
      signal: string | null;
      stdout: string;
      stderr: string;
      durationMs: number;
      parsed: ScannerTimeCliJsonOutput;
    }) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      cleanupTicketFile();
      resolve(value);
    };

    const safeReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      cleanupTicketFile();
      reject(err);
    };

    const spawner = customCliSpawnFactoryForTests || spawn;
    let child: ChildProcess;
    try {
      child = spawner(exePath, args, {
        cwd,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          SAM_ATT_SCANNER_LOCK_DIR: lockDir,
          ...(syncAuthTicket ? { SAM_ATT_SYNCTIME_AUTH_TOKEN: syncAuthTicket.rawToken } : {}),
        },
      });
    } catch (syncSpawnErr) {
      safeReject(
        new ScannerTimeError(
          'SCANNER_TIME_CLI_SPAWN_ERROR',
          `ไม่สามารถสร้างโปรเซส ScannerTimeCli.exe ได้: ${sanitizeScannerErrorMessage(
            syncSpawnErr instanceof Error ? syncSpawnErr.message : String(syncSpawnErr)
          )}`,
          503
        )
      );
      return;
    }

    const processCreated = typeof child.pid === 'number' && child.pid > 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let bufferOverflow = false;
    let runtimeProcessError: Error | null = null;
    let terminationSequenceStarted = false;

    const triggerTerminationWithEscalation = (reason: string) => {
      if (terminationSequenceStarted || settled) return;
      terminationSequenceStarted = true;

      try {
        child.kill('SIGTERM');
      } catch {
        // Proceed to force kill escalation even if SIGTERM throws
      }

      forceKillTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill('SIGKILL');
        } catch {
          // Proceed to unconfirmed termination watchdog
        }

        unconfirmedExitTimer = setTimeout(() => {
          if (settled) return;
          // Fail-Closed Rule (Module 01): Process did not confirm exit after SIGTERM + SIGKILL escalation.
          // Keep the device lock in BLOCKED state and do NOT let finally release it!
          markScannerDeviceLockBlockedUnconfirmed(
            params.machineNo,
            `โปรเซส ScannerTimeCli.exe (PID=${String(child.pid ?? 'unknown')}) ไม่ยืนยันการปิดตัวเองหลังจากส่งคำสั่งยุติการทำงาน (${reason})`,
            child.pid
          );
          safeReject(
            new ScannerTimeError(
              'SCANNER_TIME_CLI_TERMINATION_UNCONFIRMED',
              `SCANNER_TIME_CLI_TERMINATION_UNCONFIRMED: ไม่สามารถยืนยันการสิ้นสุดของโปรเซส ScannerTimeCli.exe (PID=${String(
                child.pid ?? 'unknown'
              )}) ได้ ระบบจึงคงสถานะล็อกเครื่องสแกน #${params.machineNo} เป็น BLOCKED เพื่อความปลอดภัย กรุณาให้ผู้ดูแลระบบตรวจสอบ`,
              503,
              {
                machineNo: params.machineNo,
                pid: child.pid ?? null,
                reason,
                deviceLockBlocked: true,
              }
            )
          );
        }, unconfirmedWatchdogMs);
      }, forceKillDelayMs);
    };

    killTimer = setTimeout(() => {
      timedOut = true;
      triggerTerminationWithEscalation(`TIMEOUT_${timeoutMs}MS`);
    }, timeoutMs);

    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes <= maxBufferBytes) {
          stdoutChunks.push(chunk);
        } else if (!bufferOverflow) {
          bufferOverflow = true;
          triggerTerminationWithEscalation('STDOUT_BUFFER_OVERFLOW');
        }
      });
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= maxBufferBytes) {
          stderrChunks.push(chunk);
        } else if (!bufferOverflow) {
          bufferOverflow = true;
          triggerTerminationWithEscalation('STDERR_BUFFER_OVERFLOW');
        }
      });
    }

    child.on('error', (err) => {
      const hasLivePid = processCreated || (typeof child.pid === 'number' && child.pid > 0);
      if (!hasLivePid) {
        // Pure Spawn Failure (OS process was never created) -> safe to reject immediately
        safeReject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_SPAWN_ERROR',
            `ไม่สามารถเรียกโปรแกรม ScannerTimeCli.exe ได้: ${sanitizeScannerErrorMessage(err.message)}`,
            503
          )
        );
        return;
      }

      // Runtime Process Error after process creation -> DO NOT reject before confirming process exit ('close')!
      runtimeProcessError = err;
      triggerTerminationWithEscalation(`RUNTIME_PROCESS_ERROR:${err.message}`);
    });

    // Wait for child process termination before resolving/rejecting so device lock is never released while child is still alive
    child.on('close', (exitCode, signal) => {
      clearAllTimers();
      const durationMs = Date.now() - startedAt;

      if (runtimeProcessError) {
        safeReject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_RUNTIME_ERROR',
            `SCANNER_TIME_CLI_RUNTIME_ERROR: เกิดข้อผิดพลาดระหว่างการทำงานของโปรเซส ScannerTimeCli.exe และโปรเซสปิดตัวเองแล้ว: ${sanitizeScannerErrorMessage(
              runtimeProcessError.message
            )}`,
            502
          )
        );
        return;
      }

      if (timedOut) {
        safeReject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_TIMEOUT',
            `SCANNER_TIME_CLI_TIMEOUT: โปรแกรม ScannerTimeCli.exe ใช้เวลานานเกินกำหนด (${timeoutMs} ms) และถูกยุติการทำงานอย่างปลอดภัย`,
            504
          )
        );
        return;
      }

      if (bufferOverflow) {
        safeReject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_OUTPUT_TOO_LARGE',
            'ผลลัพธ์จากโปรแกรม ScannerTimeCli.exe มีขนาดเกินขีดจำกัดที่ปลอดภัย',
            502
          )
        );
        return;
      }

      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');

      try {
        const parsed = parseScannerTimeCliOutput(stdout, exitCode);
        safeResolve({
          exitCode,
          signal: signal ? String(signal) : null,
          stdout,
          stderr,
          durationMs,
          parsed,
        });
      } catch (parseErr) {
        safeReject(parseErr);
      }
    });
  });
}

// ============================================================================
// 6. Module 04: Backward Time Adjustment Read-Only Impact & Collision Assessment
// ============================================================================

export async function assessBackwardAdjustmentImpactReadOnly(params: {
  machineNo: number;
  targetServerTimeBkk: string;
  scannerTimeBeforeBkk: string;
  backwardSeconds: number;
}): Promise<BackwardAdjustmentImpactReport> {
  const windowStart = params.targetServerTimeBkk;
  const windowEnd = params.scannerTimeBeforeBkk;
  const targetDateOnly = windowStart.slice(0, 10);
  const targetMonthKey = windowStart.slice(0, 7);

  let overlappingRawScanCount = 0;
  let latestOverlappingScanBkk: string | null = null;
  let hasApprovedAttendanceInWindow = false;
  let isPeriodClosedInWindow = false;

  try {
    const scanRows = await dbQuery<{ cnt: number; max_dt: string | null }>(
      `SELECT COUNT(*) AS cnt, MAX(canonical_bkk_time) AS max_dt
       FROM raw_scans
       WHERE machine_no = ?
         AND canonical_bkk_time >= ?
         AND canonical_bkk_time <= ?`,
      [params.machineNo, windowStart, windowEnd]
    );
    if (scanRows.length > 0) {
      overlappingRawScanCount = Number(scanRows[0].cnt || 0);
      latestOverlappingScanBkk = scanRows[0].max_dt || null;
    }
  } catch {
    // Table query non-fatal fallback
  }

  try {
    const attRows = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM attendance
       WHERE work_date = ?
         AND review_status = 'VERIFIED_APPROVED'`,
      [targetDateOnly]
    );
    if (attRows.length > 0 && Number(attRows[0].cnt || 0) > 0) {
      hasApprovedAttendanceInWindow = true;
    }
  } catch {
    // ignore
  }

  try {
    const lockRows = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM attendance_periods
       WHERE period_ym = ?
         AND status = 'CLOSED'`,
      [targetMonthKey]
    );
    if (lockRows.length > 0 && Number(lockRows[0].cnt || 0) > 0) {
      isPeriodClosedInWindow = true;
    }
  } catch {
    // ignore
  }

  const timestampCollisionRisk = overlappingRawScanCount > 0;
  const advisories: string[] = [];
  if (timestampCollisionRisk) {
    advisories.push(
      `ตรวจพบข้อมูลสแกนเดิมในตาราง raw_scans จำนวน ${overlappingRawScanCount} รายการ ในช่วงเวลาที่จะย้อนกลับ (${windowStart} ถึง ${windowEnd}, ล่าสุด ${latestOverlappingScanBkk}) ระบบจะไม่แก้ไขหรือลบ raw_scans เดิม และคงกฎ Deduplication เดิม กรุณาตรวจสอบรายการสแกนในช่วงเวลาดังกล่าว`
    );
  } else {
    advisories.push(
      `ไม่พบข้อมูลสแกนซ้อนทับในช่วงเวลาย้อนหลัง (${windowStart} ถึง ${windowEnd}) ข้อมูล raw_scans เดิมปลอดภัย 100%`
    );
  }
  if (hasApprovedAttendanceInWindow) {
    advisories.push(`วันที่ ${targetDateOnly} มีรายการเวลาทำงานที่ HR อนุมัติแล้ว (VERIFIED_APPROVED) ซึ่งจะถูกรักษาไว้ไม่เปลี่ยนแปลง`);
  }
  if (isPeriodClosedInWindow) {
    advisories.push(`งวดเดือน ${targetMonthKey} ถูกปิดงวดแล้ว (CLOSED) ข้อมูลงวดที่ปิดแล้วจะไม่ถูกกระทบ`);
  }

  return {
    machineNo: params.machineNo,
    backwardWindowStartBkk: windowStart,
    backwardWindowEndBkk: windowEnd,
    backwardSeconds: params.backwardSeconds,
    overlappingRawScanCount,
    latestOverlappingScanBkk,
    timestampCollisionRisk,
    hasApprovedAttendanceInWindow,
    isPeriodClosedInWindow,
    rawScansMutated: false,
    deduplicationRuleModified: false,
    advisoryMessageTh: advisories.join(' · '),
  };
}

// ============================================================================
// 7. High-Level Operations (GetTime, CheckAll, SyncTime, SyncAll, Overview)
// ============================================================================

async function lookupScannerDeviceById(deviceId: number): Promise<ScannerDeviceRow> {
  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    throw new ScannerTimeError(
      'INVALID_DEVICE_ID',
      'รหัสเครื่องสแกน (deviceId) ต้องเป็นจำนวนเต็มบวก',
      400
    );
  }
  const rows = await dbQuery<ScannerDeviceRow>(
    'SELECT * FROM scanner_devices WHERE id = ? LIMIT 1',
    [deviceId]
  );
  if (rows.length === 0) {
    throw new ScannerTimeError(
      'SCANNER_DEVICE_NOT_FOUND',
      `ไม่พบเครื่องสแกนรหัส #${deviceId} ในทะเบียน`,
      404
    );
  }
  return rows[0];
}

function buildDeviceTimeSnapshot(
  device: ScannerDeviceRow,
  toleranceSeconds: number
): ScannerDeviceTimeSnapshot {
  const isEnabled = Number(device.is_enabled) === 1;
  const cached = deviceTimeSnapshotCache.get(device.machine_no);

  if (!isEnabled) {
    return {
      deviceId: device.id,
      machineNo: device.machine_no,
      deviceName: device.device_name,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      locationName: device.location_name,
      isEnabled: false,
      scannerTimeBkk: cached?.scannerTimeBkk ?? null,
      serverTimeBkk: cached?.serverTimeBkk ?? null,
      offsetSeconds: cached?.offsetSeconds ?? null,
      driftDirection: cached?.driftDirection ?? 'UNKNOWN',
      offsetDisplayTh: 'ปิดใช้งานเครื่องสแกนชั่วคราว',
      status: 'DISABLED',
      statusLabelTh: 'ปิดใช้งานเครื่อง',
      lastCheckedAtBkk: cached?.lastCheckedAtBkk ?? null,
      lastCheckedBy: cached?.lastCheckedBy ?? null,
      lastSyncedAtBkk: cached?.lastSyncedAtBkk ?? null,
      lastSyncedBy: cached?.lastSyncedBy ?? null,
      lastErrorCode: null,
      lastErrorMessageTh: null,
    };
  }

  if (!cached) {
    return {
      deviceId: device.id,
      machineNo: device.machine_no,
      deviceName: device.device_name,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      locationName: device.location_name,
      isEnabled: true,
      scannerTimeBkk: null,
      serverTimeBkk: null,
      offsetSeconds: null,
      driftDirection: 'UNKNOWN',
      offsetDisplayTh: 'ยังไม่ได้ตรวจสอบ',
      status: 'UNCHECKED',
      statusLabelTh: 'ยังไม่ได้ตรวจสอบ',
      lastCheckedAtBkk: null,
      lastCheckedBy: null,
      lastSyncedAtBkk: null,
      lastSyncedBy: null,
      lastErrorCode: null,
      lastErrorMessageTh: null,
    };
  }

  if (cached.status === 'UNREACHABLE') {
    return {
      deviceId: device.id,
      machineNo: device.machine_no,
      deviceName: device.device_name,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      locationName: device.location_name,
      isEnabled: true,
      scannerTimeBkk: null,
      serverTimeBkk: cached.serverTimeBkk ?? null,
      offsetSeconds: null,
      driftDirection: 'UNKNOWN',
      offsetDisplayTh: 'เชื่อมต่อเครื่องสแกนไม่ได้',
      status: 'UNREACHABLE',
      statusLabelTh: 'เชื่อมต่อไม่ได้',
      lastCheckedAtBkk: cached.lastCheckedAtBkk ?? null,
      lastCheckedBy: cached.lastCheckedBy ?? null,
      lastSyncedAtBkk: cached.lastSyncedAtBkk ?? null,
      lastSyncedBy: cached.lastSyncedBy ?? null,
      lastErrorCode: cached.lastErrorCode ?? 'DEVICE_UNREACHABLE',
      lastErrorMessageTh:
        cached.lastErrorMessageTh ?? 'ไม่สามารถเชื่อมต่อเครื่องสแกนผ่านเครือข่ายได้',
    };
  }

  const classified = classifyScannerTimeOffset(cached.offsetSeconds, toleranceSeconds);
  return {
    deviceId: device.id,
    machineNo: device.machine_no,
    deviceName: device.device_name,
    ipAddress: device.ip_address,
    devicePort: Number(device.device_port || 5005),
    locationName: device.location_name,
    isEnabled: true,
    scannerTimeBkk: cached.scannerTimeBkk ?? null,
    serverTimeBkk: cached.serverTimeBkk ?? null,
    offsetSeconds: cached.offsetSeconds ?? null,
    driftDirection: classified.driftDirection,
    offsetDisplayTh: classified.offsetDisplayTh,
    status: classified.status,
    statusLabelTh: classified.statusLabelTh,
    lastCheckedAtBkk: cached.lastCheckedAtBkk ?? null,
    lastCheckedBy: cached.lastCheckedBy ?? null,
    lastSyncedAtBkk: cached.lastSyncedAtBkk ?? null,
    lastSyncedBy: cached.lastSyncedBy ?? null,
    lastErrorCode: cached.lastErrorCode ?? null,
    lastErrorMessageTh: cached.lastErrorMessageTh ?? null,
  };
}

export async function checkSingleScannerTime(params: {
  deviceId: number;
  actorUsername: string;
  actorRole: string;
  requestId: string;
  ipAddress: string;
  skipAudit?: boolean;
}): Promise<{
  snapshot: ScannerDeviceTimeSnapshot;
  serverTimeStatus: ServerTimeTrustReport;
  cliResult: ScannerTimeCliJsonOutput;
}> {
  const cfg = loadConfig();
  const device = await lookupScannerDeviceById(params.deviceId);
  const serverTimeStatus = await inspectServerTimeTrustReadOnly();

  if (Number(device.is_enabled) !== 1) {
    throw new ScannerTimeError(
      'SCANNER_DEVICE_DISABLED',
      `เครื่องสแกนหมายเลข #${device.machine_no} (${device.device_name}) ถูกปิดใช้งานชั่วคราว กรุณาเปิดใช้งานก่อนตรวจสอบเวลา`,
      409
    );
  }

  acquireScannerDeviceLock({
    machineNo: device.machine_no,
    operation: 'TIME_CHECK',
    actorUsername: params.actorUsername,
    requestId: params.requestId,
  });

  const nowBkk = getCurrentBangkokDateParts().nowDateTimeBkk;
  try {
    const execRes = await executeScannerTimeCliProcess({
      mode: 'GetTime',
      machineNo: device.machine_no,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      timeoutMs: cfg.scanner.timeCliTimeoutMs,
      toleranceSeconds: cfg.scanner.timeToleranceSeconds,
      requestId: params.requestId,
    });

    const parsed = execRes.parsed;
    const prev = deviceTimeSnapshotCache.get(device.machine_no) || {};

    if (!parsed.ok) {
      const errCode = parsed.errorCode || 'DEVICE_UNREACHABLE';
      const errMsgTh =
        errCode === 'DEVICE_UNREACHABLE' || errCode === 'CONNECT_FAILED'
          ? `ไม่สามารถเชื่อมต่อเครื่องสแกน #${device.machine_no} (${device.ip_address}:${device.device_port}) ได้`
          : sanitizeScannerErrorMessage(
              parsed.errorMessage || `อ่านเวลาเครื่องสแกน #${device.machine_no} ไม่สำเร็จ`
            );

      deviceTimeSnapshotCache.set(device.machine_no, {
        ...prev,
        serverTimeBkk: parsed.serverTime || nowBkk,
        scannerTimeBkk: null,
        offsetSeconds: null,
        driftDirection: 'UNKNOWN',
        status: 'UNREACHABLE',
        statusLabelTh: 'เชื่อมต่อไม่ได้',
        lastCheckedAtBkk: nowBkk,
        lastCheckedBy: params.actorUsername,
        lastErrorCode: errCode,
        lastErrorMessageTh: errMsgTh,
      });

      const snapshot = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);

      if (!params.skipAudit) {
        await writeAuditLog({
          requestId: params.requestId,
          actorUsername: params.actorUsername,
          actorRole: params.actorRole,
          ipAddress: params.ipAddress,
          action: 'SCANNER_TIME_CHECK',
          targetType: 'SCANNER_DEVICE_TIME',
          targetId: String(device.machine_no),
          result: 'FAILURE',
          errorCode: errCode,
          detail: {
            deviceId: device.id,
            machineNo: device.machine_no,
            deviceName: device.device_name,
            ipAddress: device.ip_address,
            devicePort: device.device_port,
            serverTimeBkk: parsed.serverTime || nowBkk,
            errorCode: errCode,
            errorMessage: errMsgTh,
          },
        });
      }

      return {
        snapshot,
        serverTimeStatus,
        cliResult: parsed,
      };
    }

    const offsetSec =
      typeof parsed.offsetSeconds === 'number' ? Math.round(parsed.offsetSeconds) : 0;
    const classified = classifyScannerTimeOffset(offsetSec, cfg.scanner.timeToleranceSeconds);

    deviceTimeSnapshotCache.set(device.machine_no, {
      ...prev,
      scannerTimeBkk: parsed.scannerTime || null,
      serverTimeBkk: parsed.serverTime || nowBkk,
      offsetSeconds: offsetSec,
      driftDirection: classified.driftDirection,
      offsetDisplayTh: classified.offsetDisplayTh,
      status: classified.status,
      statusLabelTh: classified.statusLabelTh,
      lastCheckedAtBkk: nowBkk,
      lastCheckedBy: params.actorUsername,
      lastErrorCode: null,
      lastErrorMessageTh: null,
    });

    const snapshot = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);

    if (!params.skipAudit) {
      await writeAuditLog({
        requestId: params.requestId,
        actorUsername: params.actorUsername,
        actorRole: params.actorRole,
        ipAddress: params.ipAddress,
        action: 'SCANNER_TIME_CHECK',
        targetType: 'SCANNER_DEVICE_TIME',
        targetId: String(device.machine_no),
        result: 'SUCCESS',
        detail: {
          deviceId: device.id,
          machineNo: device.machine_no,
          deviceName: device.device_name,
          ipAddress: device.ip_address,
          devicePort: device.device_port,
          serverTimeBkk: snapshot.serverTimeBkk,
          scannerTimeBkk: snapshot.scannerTimeBkk,
          offsetSeconds: snapshot.offsetSeconds,
          driftDirection: snapshot.driftDirection,
          status: snapshot.status,
        },
      });
    }

    return {
      snapshot,
      serverTimeStatus,
      cliResult: parsed,
    };
  } finally {
    releaseScannerDeviceLock(device.machine_no, 'TIME_CHECK');
  }
}

export async function checkAllScannersTime(params: {
  actorUsername: string;
  actorRole: string;
  requestId: string;
  ipAddress: string;
}): Promise<{
  serverTimeStatus: ServerTimeTrustReport;
  totalDevices: number;
  checkedCount: number;
  inSyncCount: number;
  driftedCount: number;
  unreachableCount: number;
  skippedDisabledCount: number;
  results: ScannerDeviceTimeSnapshot[];
}> {
  if (activeDeviceLocks.has('ALL')) {
    const globalLock = activeDeviceLocks.get('ALL')!;
    throw new ScannerTimeError(
      'SCANNER_DEVICE_BUSY',
      `SCANNER_DEVICE_BUSY: เครื่องสแกนทั้งหมดกำลังดำเนินการ (${globalLock.operation}) โดย ${globalLock.actorUsername} กรุณารอให้เสร็จสิ้นก่อน`,
      409
    );
  }

  const cfg = loadConfig();
  const serverTimeStatus = await inspectServerTimeTrustReadOnly();
  const devices = await dbQuery<ScannerDeviceRow>(
    'SELECT * FROM scanner_devices ORDER BY machine_no ASC'
  );

  const results: ScannerDeviceTimeSnapshot[] = [];
  let checkedCount = 0;
  let inSyncCount = 0;
  let driftedCount = 0;
  let unreachableCount = 0;
  let skippedDisabledCount = 0;

  for (const device of devices) {
    if (Number(device.is_enabled) !== 1) {
      skippedDisabledCount++;
      results.push(buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds));
      continue;
    }

    try {
      const single = await checkSingleScannerTime({
        deviceId: device.id,
        actorUsername: params.actorUsername,
        actorRole: params.actorRole,
        requestId: params.requestId,
        ipAddress: params.ipAddress,
        skipAudit: true,
      });
      checkedCount++;
      results.push(single.snapshot);
      if (single.snapshot.status === 'IN_SYNC') {
        inSyncCount++;
      } else if (
        single.snapshot.status === 'SLIGHT_DRIFT' ||
        single.snapshot.status === 'HIGH_DRIFT'
      ) {
        driftedCount++;
      } else if (single.snapshot.status === 'UNREACHABLE') {
        unreachableCount++;
      }
    } catch (err) {
      unreachableCount++;
      const errCode = err instanceof ScannerTimeError ? err.code : 'TIME_CHECK_FAILED';
      const errMsg = sanitizeScannerErrorMessage(
        err instanceof Error ? err.message : String(err)
      );
      const prev = deviceTimeSnapshotCache.get(device.machine_no) || {};
      deviceTimeSnapshotCache.set(device.machine_no, {
        ...prev,
        status: 'UNREACHABLE',
        statusLabelTh: 'เชื่อมต่อไม่ได้',
        lastCheckedAtBkk: getCurrentBangkokDateParts().nowDateTimeBkk,
        lastCheckedBy: params.actorUsername,
        lastErrorCode: errCode,
        lastErrorMessageTh: errMsg,
      });
      results.push(buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds));
    }
  }

  await writeAuditLog({
    requestId: params.requestId,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    ipAddress: params.ipAddress,
    action: 'SCANNER_TIME_CHECK_ALL',
    targetType: 'SCANNER_DEVICE_TIME',
    targetId: 'ALL',
    result: unreachableCount > 0 ? 'PARTIAL_SUCCESS' : 'SUCCESS',
    detail: {
      totalDevices: devices.length,
      checkedCount,
      inSyncCount,
      driftedCount,
      unreachableCount,
      skippedDisabledCount,
      serverTimeBkk: serverTimeStatus.serverTimeBkk,
    },
  });

  return {
    serverTimeStatus,
    totalDevices: devices.length,
    checkedCount,
    inSyncCount,
    driftedCount,
    unreachableCount,
    skippedDisabledCount,
    results,
  };
}

export async function syncSingleScannerTime(params: {
  deviceId: number;
  actorUsername: string;
  actorRole: string;
  requestId: string;
  ipAddress: string;
  acknowledgeBackwardAdjustment?: boolean;
  confirmedBackwardOffsetSeconds?: number;
  skipAudit?: boolean;
}): Promise<{
  snapshot: ScannerDeviceTimeSnapshot;
  serverTimeStatus: ServerTimeTrustReport;
  timeBeforeBkk: string | null;
  timeAppliedBkk?: string | null;
  timeAfterBkk: string | null;
  offsetBeforeSeconds: number | null;
  offsetAfterSeconds: number | null;
  verified: boolean;
  backwardAdjustmentOccurred: boolean;
  backwardImpactReport?: BackwardAdjustmentImpactReport | null;
}> {
  const cfg = loadConfig();
  const device = await lookupScannerDeviceById(params.deviceId);

  if (Number(device.is_enabled) !== 1) {
    throw new ScannerTimeError(
      'SCANNER_DEVICE_DISABLED',
      `เครื่องสแกนหมายเลข #${device.machine_no} (${device.device_name}) ถูกปิดใช้งานชั่วคราว กรุณาเปิดใช้งานก่อนปรับเวลา`,
      409
    );
  }

  // Module 03: Fail-Closed if Server Time is untrusted or trust report is already stale/expired
  const serverTimeStatus = await inspectServerTimeTrustReadOnly();
  if (
    !serverTimeStatus.trustedForScannerTimeSync ||
    !isServerTimeTrustReportFresh(serverTimeStatus)
  ) {
    const errCode = !serverTimeStatus.trustedForScannerTimeSync
      ? 'SERVER_TIME_UNTRUSTED'
      : 'SERVER_TIME_TRUST_EXPIRED';
    await writeAuditLog({
      requestId: params.requestId,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      ipAddress: params.ipAddress,
      action: 'SCANNER_TIME_SYNC',
      targetType: 'SCANNER_DEVICE_TIME',
      targetId: String(device.machine_no),
      result: 'DENIED',
      errorCode: errCode,
      detail: {
        deviceId: device.id,
        machineNo: device.machine_no,
        serverTimeStatus,
      },
    });
    throw new ScannerTimeError(
      errCode,
      `${errCode}: ไม่สามารถปรับเวลาเครื่องสแกนได้ เนื่องจากเวลาของ Server ยังไม่สามารถยืนยันความน่าเชื่อถือได้หรือผลการตรวจสอบหมดอายุ (${serverTimeStatus.warningMessageTh || 'w32time not synchronized'})`,
      409,
      { serverTimeStatus }
    );
  }

  // Module 04: Check if cached snapshot shows scanner is ahead of server (offsetSeconds > 0 -> backward adjustment)
  const cachedBefore = deviceTimeSnapshotCache.get(device.machine_no);
  const confirmedBaselineOffset =
    typeof params.confirmedBackwardOffsetSeconds === 'number' &&
    Number.isFinite(params.confirmedBackwardOffsetSeconds)
      ? Math.round(params.confirmedBackwardOffsetSeconds)
      : typeof cachedBefore?.offsetSeconds === 'number' && cachedBefore.offsetSeconds > 0
        ? Math.round(cachedBefore.offsetSeconds)
        : undefined;

  if (
    cachedBefore &&
    typeof cachedBefore.offsetSeconds === 'number' &&
    cachedBefore.offsetSeconds > 0 &&
    !params.acknowledgeBackwardAdjustment
  ) {
    throw new ScannerTimeError(
      'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED',
      `เครื่องสแกน #${device.machine_no} มีเวลาเร็วกว่า Server (+${cachedBefore.offsetSeconds} วินาที) การตั้งเวลาให้ตรงกับ Server จะเป็นการย้อนเวลาเครื่องสแกนกลับ กรุณายืนยันรับทราบผลกระทบก่อนดำเนินการ`,
      409,
      {
        machineNo: device.machine_no,
        scannerTimeBkk: cachedBefore.scannerTimeBkk,
        serverTimeBkk: cachedBefore.serverTimeBkk,
        offsetSeconds: cachedBefore.offsetSeconds,
        backwardAdjustmentRequired: true,
      }
    );
  }

  acquireScannerDeviceLock({
    machineNo: device.machine_no,
    operation: 'TIME_SYNC',
    actorUsername: params.actorUsername,
    requestId: params.requestId,
  });

  const nowBkk = getCurrentBangkokDateParts().nowDateTimeBkk;
  try {
    // Module 04: Re-read live scanner time inside lock immediately before SetTime to detect any backward drift or race condition
    const preGet = await executeScannerTimeCliProcess({
      mode: 'GetTime',
      machineNo: device.machine_no,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      timeoutMs: cfg.scanner.timeCliTimeoutMs,
      toleranceSeconds: cfg.scanner.timeToleranceSeconds,
      requestId: `${params.requestId}_precheck`,
    });

    let livePreOffset: number | undefined = confirmedBaselineOffset;
    if (preGet.parsed.ok && typeof preGet.parsed.offsetSeconds === 'number') {
      const preOffset = Math.round(preGet.parsed.offsetSeconds);
      livePreOffset = preOffset;
      const preClass = classifyScannerTimeOffset(preOffset, cfg.scanner.timeToleranceSeconds);
      deviceTimeSnapshotCache.set(device.machine_no, {
        ...(deviceTimeSnapshotCache.get(device.machine_no) || {}),
        scannerTimeBkk: preGet.parsed.scannerTime || null,
        serverTimeBkk: preGet.parsed.serverTime || nowBkk,
        offsetSeconds: preOffset,
        driftDirection: preClass.driftDirection,
        offsetDisplayTh: preClass.offsetDisplayTh,
        status: preClass.status,
        statusLabelTh: preClass.statusLabelTh,
        lastCheckedAtBkk: nowBkk,
        lastCheckedBy: params.actorUsername,
        lastErrorCode: null,
        lastErrorMessageTh: null,
      });

      if (preOffset > 0) {
        if (!params.acknowledgeBackwardAdjustment) {
          throw new ScannerTimeError(
            'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED',
            `เครื่องสแกน #${device.machine_no} มีเวลาเร็วกว่า Server (+${preOffset} วินาที) การตั้งเวลาให้ตรงกับ Server จะเป็นการย้อนเวลาเครื่องสแกนกลับ กรุณายืนยันรับทราบผลกระทบก่อนดำเนินการ`,
            409,
            {
              machineNo: device.machine_no,
              scannerTimeBkk: preGet.parsed.scannerTime,
              serverTimeBkk: preGet.parsed.serverTime,
              offsetSeconds: preOffset,
              backwardAdjustmentRequired: true,
            }
          );
        }

        // Check for Backward Adjustment Race Condition:
        // If ADMIN confirmed a specific offset (or cached snapshot before sync was <= 0 or differed by > backwardDriftScopeMaxDeltaSeconds)
        const maxDelta = cfg.scanner.backwardDriftScopeMaxDeltaSeconds;
        const cachedWasNonBackward =
          cachedBefore !== undefined &&
          typeof cachedBefore.offsetSeconds === 'number' &&
          cachedBefore.offsetSeconds <= 0 &&
          params.confirmedBackwardOffsetSeconds === undefined;

        const scopeMismatch =
          cachedWasNonBackward ||
          (confirmedBaselineOffset !== undefined &&
            Math.abs(preOffset - confirmedBaselineOffset) > maxDelta);

        if (scopeMismatch) {
          await writeAuditLog({
            requestId: params.requestId,
            actorUsername: params.actorUsername,
            actorRole: params.actorRole,
            ipAddress: params.ipAddress,
            action: 'SCANNER_TIME_SYNC',
            targetType: 'SCANNER_DEVICE_TIME',
            targetId: String(device.machine_no),
            result: 'DENIED',
            errorCode: 'BACKWARD_CONFIRMATION_SCOPE_MISMATCH',
            detail: {
              deviceId: device.id,
              machineNo: device.machine_no,
              confirmedOffsetSeconds: confirmedBaselineOffset ?? cachedBefore?.offsetSeconds ?? null,
              livePreSyncOffsetSeconds: preOffset,
              maxAllowedDeltaSeconds: maxDelta,
              scannerTimeBeforeBkk: preGet.parsed.scannerTime,
              serverTimeBeforeBkk: preGet.parsed.serverTime,
            },
          });

          throw new ScannerTimeError(
            'BACKWARD_CONFIRMATION_SCOPE_MISMATCH',
            `BACKWARD_CONFIRMATION_SCOPE_MISMATCH: เวลาของเครื่องสแกน #${device.machine_no} ล่าสุด (+${preOffset} วินาที) เปลี่ยนแปลงไปจากขอบเขตที่ยืนยันไว้ (${confirmedBaselineOffset !== undefined ? `+${confirmedBaselineOffset}` : String(cachedBefore?.offsetSeconds ?? 0)} วินาที) เกินเกณฑ์ความปลอดภัย (±${maxDelta} วินาที) ระบบจึงยกเลิกการตั้งเวลาและขอให้ผู้ดูแลระบบยืนยันใหม่อีกครั้ง`,
            409,
            {
              machineNo: device.machine_no,
              scannerTimeBkk: preGet.parsed.scannerTime,
              serverTimeBkk: preGet.parsed.serverTime,
              liveOffsetSeconds: preOffset,
              confirmedOffsetSeconds: confirmedBaselineOffset ?? cachedBefore?.offsetSeconds ?? null,
              maxAllowedDeltaSeconds: maxDelta,
              reconfirmationRequired: true,
            }
          );
        }
      }
    }

    // Re-verify Server Time Trust Report has not expired before sending SetTime command
    if (!isServerTimeTrustReportFresh(serverTimeStatus)) {
      throw new ScannerTimeError(
        'SERVER_TIME_TRUST_EXPIRED',
        'SERVER_TIME_TRUST_EXPIRED: ผลการตรวจสอบความน่าเชื่อถือของเวลา Server หมดอายุก่อนส่งคำสั่งตั้งเวลา กรุณาตรวจสอบและลองใหม่อีกครั้ง',
        409
      );
    }

    const execRes = await executeScannerTimeCliProcess({
      mode: 'SyncTime',
      machineNo: device.machine_no,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      timeoutMs: cfg.scanner.timeCliTimeoutMs,
      toleranceSeconds: cfg.scanner.timeToleranceSeconds,
      allowBackwardAdjustment: Boolean(params.acknowledgeBackwardAdjustment),
      confirmedOffsetSeconds:
        typeof livePreOffset === 'number' && livePreOffset > 0 ? livePreOffset : confirmedBaselineOffset,
      maxBackwardDriftDeltaSeconds: cfg.scanner.backwardDriftScopeMaxDeltaSeconds,
      requestId: params.requestId,
    });

    const parsed = execRes.parsed;
    const prev = deviceTimeSnapshotCache.get(device.machine_no) || {};

    if (
      !parsed.ok &&
      (parsed.errorCode === 'BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED' ||
        parsed.errorCode === 'BACKWARD_CONFIRMATION_SCOPE_MISMATCH')
    ) {
      throw new ScannerTimeError(
        parsed.errorCode,
        parsed.errorMessage || 'กรุณายืนยันการปรับเวลาเครื่องสแกนย้อนหลังใหม่อีกครั้ง',
        409,
        {
          machineNo: device.machine_no,
          scannerTimeBefore: parsed.scannerTimeBefore ?? null,
          offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
        }
      );
    }

    // Module 03 Mandatory Rule: Never treat SetTime as successful unless read-back verification succeeded
    const postOffset =
      typeof parsed.offsetAfterSeconds === 'number'
        ? Math.round(parsed.offsetAfterSeconds)
        : typeof parsed.offsetSeconds === 'number'
          ? Math.round(parsed.offsetSeconds)
          : null;

    const readBackVerified =
      parsed.ok &&
      parsed.verified === true &&
      Boolean(parsed.scannerTimeAfter) &&
      postOffset !== null &&
      Math.abs(postOffset) <= cfg.scanner.timeToleranceSeconds;

    if (!readBackVerified) {
      const errCode = parsed.errorCode || 'VERIFICATION_FAILED';
      const errMsgTh =
        errCode === 'DEVICE_UNREACHABLE' || errCode === 'CONNECT_FAILED'
          ? `ไม่สามารถเชื่อมต่อเครื่องสแกน #${device.machine_no} (${device.ip_address}:${device.device_port}) ได้`
          : errCode === 'VERIFICATION_FAILED' ||
              errCode === 'VERIFICATION_READBACK_FAILED' ||
              errCode === 'VERIFICATION_DRIFT_EXCEEDED'
            ? `ตั้งเวลาเครื่องสแกน #${device.machine_no} แล้ว แต่การอ่านเวลาเพื่อยืนยันผลล้มเหลวหรือเวลาหลังตั้งค่ายังคลาดเคลื่อนเกิน ±${cfg.scanner.timeToleranceSeconds} วินาที`
            : sanitizeScannerErrorMessage(
                parsed.errorMessage || `ตั้งเวลาเครื่องสแกน #${device.machine_no} ไม่สำเร็จ`
              );

      const isUnreachableErr =
        errCode === 'DEVICE_UNREACHABLE' || errCode === 'CONNECT_FAILED';

      deviceTimeSnapshotCache.set(device.machine_no, {
        ...prev,
        serverTimeBkk: parsed.serverTime || nowBkk,
        scannerTimeBkk: parsed.scannerTimeAfter || parsed.scannerTimeBefore || null,
        offsetSeconds: postOffset,
        status: isUnreachableErr ? 'UNREACHABLE' : 'HIGH_DRIFT',
        statusLabelTh: isUnreachableErr ? 'เชื่อมต่อไม่ได้' : 'ยืนยันเวลาไม่ผ่าน',
        lastCheckedAtBkk: nowBkk,
        lastCheckedBy: params.actorUsername,
        lastErrorCode: errCode,
        lastErrorMessageTh: errMsgTh,
      });

      if (!params.skipAudit) {
        await writeAuditLog({
          requestId: params.requestId,
          actorUsername: params.actorUsername,
          actorRole: params.actorRole,
          ipAddress: params.ipAddress,
          action: 'SCANNER_TIME_SYNC',
          targetType: 'SCANNER_DEVICE_TIME',
          targetId: String(device.machine_no),
          result: 'FAILURE',
          errorCode: errCode,
          detail: {
            deviceId: device.id,
            machineNo: device.machine_no,
            deviceName: device.device_name,
            ipAddress: device.ip_address,
            devicePort: device.device_port,
            serverTimeBkk: parsed.serverTime || nowBkk,
            serverTimeAppliedBkk: parsed.serverTimeApplied || parsed.serverTime || nowBkk,
            scannerTimeBeforeBkk: parsed.scannerTimeBefore || null,
            scannerTimeAfterBkk: parsed.scannerTimeAfter || null,
            offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
            offsetAfterSeconds: postOffset,
            actorUsername: params.actorUsername,
            verified: false,
            errorCode: errCode,
            errorMessage: errMsgTh,
          },
        });
      }

      throw new ScannerTimeError(
        errCode,
        errMsgTh,
        isUnreachableErr ? 503 : 502,
        {
          deviceId: device.id,
          machineNo: device.machine_no,
          scannerTimeBefore: parsed.scannerTimeBefore ?? null,
          scannerTimeAfter: parsed.scannerTimeAfter ?? null,
          offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
          offsetAfterSeconds: postOffset,
          verified: false,
        }
      );
    }

    const classified = classifyScannerTimeOffset(postOffset, cfg.scanner.timeToleranceSeconds);
    const offsetBeforeVal =
      typeof parsed.offsetBeforeSeconds === 'number'
        ? Math.round(parsed.offsetBeforeSeconds)
        : typeof livePreOffset === 'number'
          ? livePreOffset
          : null;
    const backwardAdjustmentOccurred =
      typeof offsetBeforeVal === 'number' && offsetBeforeVal > 0;

    let backwardImpactReport: BackwardAdjustmentImpactReport | null = null;
    if (backwardAdjustmentOccurred) {
      backwardImpactReport = await assessBackwardAdjustmentImpactReadOnly({
        machineNo: device.machine_no,
        targetServerTimeBkk: parsed.serverTimeApplied || parsed.serverTime || nowBkk,
        scannerTimeBeforeBkk: parsed.scannerTimeBefore || preGet.parsed.scannerTime || nowBkk,
        backwardSeconds: offsetBeforeVal!,
      });
    }

    deviceTimeSnapshotCache.set(device.machine_no, {
      ...prev,
      scannerTimeBkk: parsed.scannerTimeAfter || null,
      serverTimeBkk: parsed.serverTime || nowBkk,
      offsetSeconds: postOffset,
      driftDirection: classified.driftDirection,
      offsetDisplayTh: classified.offsetDisplayTh,
      status: classified.status,
      statusLabelTh: classified.statusLabelTh,
      lastCheckedAtBkk: nowBkk,
      lastCheckedBy: params.actorUsername,
      lastSyncedAtBkk: nowBkk,
      lastSyncedBy: params.actorUsername,
      lastErrorCode: null,
      lastErrorMessageTh: null,
    });

    const snapshot = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);

    if (!params.skipAudit) {
      await writeAuditLog({
        requestId: params.requestId,
        actorUsername: params.actorUsername,
        actorRole: params.actorRole,
        ipAddress: params.ipAddress,
        action: 'SCANNER_TIME_SYNC',
        targetType: 'SCANNER_DEVICE_TIME',
        targetId: String(device.machine_no),
        result: 'SUCCESS',
        detail: {
          deviceId: device.id,
          machineNo: device.machine_no,
          deviceName: device.device_name,
          ipAddress: device.ip_address,
          devicePort: device.device_port,
          serverTimeBkk: parsed.serverTime || nowBkk,
          serverTimeBeforeBkk: parsed.serverTimeBefore || preGet.parsed.serverTime || nowBkk,
          serverTimeAppliedBkk: parsed.serverTimeApplied || parsed.serverTime || nowBkk,
          serverTimeAfterBkk: parsed.serverTimeAfter || parsed.serverTime || nowBkk,
          scannerTimeBeforeBkk: parsed.scannerTimeBefore || preGet.parsed.scannerTime || null,
          scannerTimeAfterBkk: parsed.scannerTimeAfter || null,
          offsetBeforeSeconds: offsetBeforeVal,
          offsetAfterSeconds: postOffset,
          actorUsername: params.actorUsername,
          verified: true,
          verificationResult: 'VERIFIED_WITHIN_TOLERANCE',
          backwardAdjustmentOccurred,
          acknowledgeBackwardAdjustment: Boolean(params.acknowledgeBackwardAdjustment),
          backwardImpactReport,
        },
      });
    }

    return {
      snapshot,
      serverTimeStatus,
      timeBeforeBkk: parsed.scannerTimeBefore || preGet.parsed.scannerTime || null,
      timeAppliedBkk: parsed.serverTimeApplied || parsed.serverTime || nowBkk,
      timeAfterBkk: parsed.scannerTimeAfter || null,
      offsetBeforeSeconds: offsetBeforeVal,
      offsetAfterSeconds: postOffset,
      verified: true,
      backwardAdjustmentOccurred,
      backwardImpactReport,
    };
  } finally {
    releaseScannerDeviceLock(device.machine_no, 'TIME_SYNC');
  }
}

export async function syncAllScannersTime(params: {
  actorUsername: string;
  actorRole: string;
  requestId: string;
  ipAddress: string;
  acknowledgeBackwardAdjustment?: boolean;
  onlyDrifted?: boolean;
  deviceIds?: number[];
}): Promise<{
  serverTimeStatus: ServerTimeTrustReport;
  totalDevices: number;
  syncedCount: number;
  skippedInSyncCount: number;
  skippedDisabledCount: number;
  failedCount: number;
  results: Array<{
    deviceId: number;
    machineNo: number;
    deviceName: string;
    ipAddress: string;
    outcome: 'SYNCED' | 'SKIPPED_IN_SYNC' | 'SKIPPED_DISABLED' | 'FAILED';
    timeBeforeBkk: string | null;
    timeAfterBkk: string | null;
    offsetBeforeSeconds: number | null;
    offsetAfterSeconds: number | null;
    errorCode: string | null;
    messageTh: string;
    snapshot: ScannerDeviceTimeSnapshot;
  }>;
}> {
  if (activeDeviceLocks.has('ALL')) {
    const globalLock = activeDeviceLocks.get('ALL')!;
    throw new ScannerTimeError(
      'SCANNER_DEVICE_BUSY',
      `SCANNER_DEVICE_BUSY: เครื่องสแกนทั้งหมดกำลังดำเนินการ (${globalLock.operation}) โดย ${globalLock.actorUsername} กรุณารอให้เสร็จสิ้นก่อน`,
      409
    );
  }

  const cfg = loadConfig();
  const serverTimeStatus = await inspectServerTimeTrustReadOnly();
  if (
    !serverTimeStatus.trustedForScannerTimeSync ||
    !isServerTimeTrustReportFresh(serverTimeStatus)
  ) {
    await writeAuditLog({
      requestId: params.requestId,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      ipAddress: params.ipAddress,
      action: 'SCANNER_TIME_SYNC_ALL',
      targetType: 'SCANNER_DEVICE_TIME',
      targetId: 'ALL',
      result: 'DENIED',
      errorCode: 'SERVER_TIME_UNTRUSTED',
      detail: { serverTimeStatus },
    });
    throw new ScannerTimeError(
      'SERVER_TIME_UNTRUSTED',
      `SERVER_TIME_UNTRUSTED: ไม่สามารถปรับเวลาเครื่องสแกนได้ เนื่องจากเวลาของ Server ยังไม่สามารถยืนยันความน่าเชื่อถือได้ (${serverTimeStatus.warningMessageTh || 'w32time not synchronized'})`,
      409,
      { serverTimeStatus }
    );
  }

  let devices = await dbQuery<ScannerDeviceRow>(
    'SELECT * FROM scanner_devices ORDER BY machine_no ASC'
  );
  if (Array.isArray(params.deviceIds) && params.deviceIds.length > 0) {
    const idSet = new Set(params.deviceIds.map((id) => Number(id)));
    devices = devices.filter((d) => idSet.has(d.id));
  }

  const onlyDrifted = params.onlyDrifted !== false;
  let syncedCount = 0;
  let skippedInSyncCount = 0;
  let skippedDisabledCount = 0;
  let failedCount = 0;

  const results: Array<{
    deviceId: number;
    machineNo: number;
    deviceName: string;
    ipAddress: string;
    outcome: 'SYNCED' | 'SKIPPED_IN_SYNC' | 'SKIPPED_DISABLED' | 'FAILED';
    timeBeforeBkk: string | null;
    timeAfterBkk: string | null;
    offsetBeforeSeconds: number | null;
    offsetAfterSeconds: number | null;
    errorCode: string | null;
    messageTh: string;
    snapshot: ScannerDeviceTimeSnapshot;
  }> = [];

  for (const device of devices) {
    if (Number(device.is_enabled) !== 1) {
      skippedDisabledCount++;
      const snap = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);
      results.push({
        deviceId: device.id,
        machineNo: device.machine_no,
        deviceName: device.device_name,
        ipAddress: device.ip_address,
        outcome: 'SKIPPED_DISABLED',
        timeBeforeBkk: null,
        timeAfterBkk: null,
        offsetBeforeSeconds: null,
        offsetAfterSeconds: null,
        errorCode: null,
        messageTh: 'ข้ามเนื่องจากเครื่องสแกนถูกปิดใช้งานชั่วคราว',
        snapshot: snap,
      });
      continue;
    }

    const currentSnap = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);
    if (onlyDrifted && currentSnap.status === 'IN_SYNC') {
      skippedInSyncCount++;
      results.push({
        deviceId: device.id,
        machineNo: device.machine_no,
        deviceName: device.device_name,
        ipAddress: device.ip_address,
        outcome: 'SKIPPED_IN_SYNC',
        timeBeforeBkk: currentSnap.scannerTimeBkk,
        timeAfterBkk: currentSnap.scannerTimeBkk,
        offsetBeforeSeconds: currentSnap.offsetSeconds,
        offsetAfterSeconds: currentSnap.offsetSeconds,
        errorCode: null,
        messageTh: `ข้ามเนื่องจากเวลาตรงกับ Server อยู่แล้ว (${currentSnap.offsetDisplayTh})`,
        snapshot: currentSnap,
      });
      continue;
    }

    try {
      const syncRes = await syncSingleScannerTime({
        deviceId: device.id,
        actorUsername: params.actorUsername,
        actorRole: params.actorRole,
        requestId: params.requestId,
        ipAddress: params.ipAddress,
        acknowledgeBackwardAdjustment: params.acknowledgeBackwardAdjustment,
        skipAudit: true,
      });
      syncedCount++;
      results.push({
        deviceId: device.id,
        machineNo: device.machine_no,
        deviceName: device.device_name,
        ipAddress: device.ip_address,
        outcome: 'SYNCED',
        timeBeforeBkk: syncRes.timeBeforeBkk,
        timeAfterBkk: syncRes.timeAfterBkk,
        offsetBeforeSeconds: syncRes.offsetBeforeSeconds,
        offsetAfterSeconds: syncRes.offsetAfterSeconds,
        errorCode: null,
        messageTh: `ปรับและยืนยันเวลาสำเร็จ (${syncRes.timeBeforeBkk || '-'} -> ${syncRes.timeAfterBkk || '-'})`,
        snapshot: syncRes.snapshot,
      });
    } catch (err) {
      failedCount++;
      const errCode = err instanceof ScannerTimeError ? err.code : 'TIME_SYNC_FAILED';
      const errMsg = sanitizeScannerErrorMessage(
        err instanceof Error ? err.message : String(err)
      );
      const snap = buildDeviceTimeSnapshot(device, cfg.scanner.timeToleranceSeconds);
      results.push({
        deviceId: device.id,
        machineNo: device.machine_no,
        deviceName: device.device_name,
        ipAddress: device.ip_address,
        outcome: 'FAILED',
        timeBeforeBkk: snap.scannerTimeBkk,
        timeAfterBkk: null,
        offsetBeforeSeconds: snap.offsetSeconds,
        offsetAfterSeconds: null,
        errorCode: errCode,
        messageTh: errMsg,
        snapshot: snap,
      });
    }
  }

  await writeAuditLog({
    requestId: params.requestId,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    ipAddress: params.ipAddress,
    action: 'SCANNER_TIME_SYNC_ALL',
    targetType: 'SCANNER_DEVICE_TIME',
    targetId: 'ALL',
    result:
      failedCount === 0
        ? 'SUCCESS'
        : syncedCount > 0
          ? 'PARTIAL_SUCCESS'
          : 'FAILURE',
    errorCode: failedCount > 0 ? 'BULK_TIME_SYNC_PARTIAL_OR_FAILED' : null,
    detail: {
      totalDevices: devices.length,
      syncedCount,
      skippedInSyncCount,
      skippedDisabledCount,
      failedCount,
      onlyDrifted,
      acknowledgeBackwardAdjustment: Boolean(params.acknowledgeBackwardAdjustment),
      results: results.map((r) => ({
        machineNo: r.machineNo,
        deviceName: r.deviceName,
        ipAddress: r.ipAddress,
        outcome: r.outcome,
        timeBeforeBkk: r.timeBeforeBkk,
        timeAfterBkk: r.timeAfterBkk,
        offsetBeforeSeconds: r.offsetBeforeSeconds,
        offsetAfterSeconds: r.offsetAfterSeconds,
        errorCode: r.errorCode,
      })),
    },
  });

  return {
    serverTimeStatus,
    totalDevices: devices.length,
    syncedCount,
    skippedInSyncCount,
    skippedDisabledCount,
    failedCount,
    results,
  };
}

export async function getScannerTimeManagementOverview(): Promise<{
  serverTimeStatus: ServerTimeTrustReport;
  toleranceSeconds: number;
  cliExecutablePath: string;
  cliBinaryPresent: boolean;
  summary: ScannerTimeSummaryCounts;
  devices: ScannerDeviceTimeSnapshot[];
  history: Array<{
    id: number;
    createdAt: string;
    actorUsername: string;
    actorRole: string;
    action: string;
    targetId: string;
    result: string;
    errorCode: string | null;
    detail: Record<string, unknown> | null;
  }>;
}> {
  const cfg = loadConfig();
  const [serverTimeStatus, deviceRows, historyRows] = await Promise.all([
    inspectServerTimeTrustReadOnly(),
    dbQuery<ScannerDeviceRow>('SELECT * FROM scanner_devices ORDER BY machine_no ASC'),
    dbQuery<{
      id: number;
      created_at: string;
      actor_username: string;
      actor_role: string;
      action: string;
      target_id: string;
      result: string;
      error_code: string | null;
      detail_json: string | null;
    }>(
      `SELECT id, created_at, actor_username, actor_role, action, target_id, result, error_code, detail_json
       FROM audit_logs
       WHERE action IN (
         'SCANNER_TIME_CHECK',
         'SCANNER_TIME_CHECK_ALL',
         'SCANNER_TIME_SYNC',
         'SCANNER_TIME_SYNC_ALL',
         'SCANNER_TIME_SYNC_DENIED'
       )
       ORDER BY id DESC
       LIMIT 30`
    ),
  ]);

  const devices = deviceRows.map((d) =>
    buildDeviceTimeSnapshot(d, cfg.scanner.timeToleranceSeconds)
  );

  let inSyncCount = 0;
  let driftedCount = 0;
  let unreachableCount = 0;
  let uncheckedCount = 0;

  for (const snap of devices) {
    if (snap.status === 'IN_SYNC') {
      inSyncCount++;
    } else if (snap.status === 'SLIGHT_DRIFT' || snap.status === 'HIGH_DRIFT') {
      driftedCount++;
    } else if (snap.status === 'UNREACHABLE') {
      unreachableCount++;
    } else {
      uncheckedCount++;
    }
  }

  const history = historyRows.map((r) => {
    let parsedDetail: Record<string, unknown> | null = null;
    if (r.detail_json) {
      try {
        parsedDetail = JSON.parse(r.detail_json) as Record<string, unknown>;
      } catch {
        parsedDetail = null;
      }
    }
    return {
      id: r.id,
      createdAt: r.created_at,
      actorUsername: r.actor_username,
      actorRole: r.actor_role,
      action: r.action,
      targetId: r.target_id,
      result: r.result,
      errorCode: r.error_code,
      detail: parsedDetail,
    };
  });

  return {
    serverTimeStatus,
    toleranceSeconds: cfg.scanner.timeToleranceSeconds,
    cliExecutablePath: cfg.scanner.timeCliExePath,
    cliBinaryPresent: fs.existsSync(cfg.scanner.timeCliExePath),
    summary: {
      totalDevices: devices.length,
      inSyncCount,
      driftedCount,
      unreachableCount,
      uncheckedCount,
    },
    devices,
    history,
  };
}
