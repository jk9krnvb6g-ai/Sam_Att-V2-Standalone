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
  processArchitecture?: string | null;
  pointerSizeBits?: number | null;
  sdkDependenciesVerified?: boolean | null;
  nativeSdkLoadVerified?: boolean | null;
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
// 1. Device-Level Concurrency Lock Manager (Canonical Lock Dir + Atomic File Lock)
// ============================================================================

export interface ActiveDeviceLockEntry {
  lockId: string;
  key: number | 'ALL';
  ipAddress?: string | null;
  operation: ScannerTimeOperationType;
  actorUsername: string;
  startedAtMs: number;
  requestId: string;
  pid: number;
  ownerStartTimeEpochMs: number;
  ownerLinuxStartTicks: number;
  childPid?: number | null;
  childStartTimeEpochMs?: number | null;
  childLinuxStartTicks?: number | null;
  allowedChildPids?: number[] | null;
  ticketHmacKeySha256?: string | null;
  lockOwnershipToken: string;
  lockOwnershipTokenSha256: string;
  blockedUnconfirmedProcess?: boolean;
  blockedReason?: string;
}

export interface ProcessIdentityObservation {
  alive: boolean;
  startTimeEpochMs: number;
  linuxStartTicks: number;
}

const activeDeviceLocks = new Map<number | 'ALL', ActiveDeviceLockEntry>();
let customCrossProcessLockDirForTests: string | null = null;
let customProcessIdentityInspectorForTests:
  | ((pid: number) => ProcessIdentityObservation | null)
  | null = null;
let childRegistrationFaultInjectionForTests: boolean | Error | null = null;
let unconfirmedChildTerminationFaultInjectionForTests = false;

export function assertTestHookAllowedInIsolatedTestOnly(hookName: string): void {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.SAM_ATT_PRODUCTION_RUNTIME === 'true' ||
    process.env.SAM_ATT_DISABLE_TEST_HOOKS === 'true'
  ) {
    throw new ScannerTimeError(
      'SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION',
      `SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION: ไม่อนุญาตให้เปิดใช้งาน Test Hook (${hookName}) ในสภาพแวดล้อม Production`,
      403,
      { hookName }
    );
  }
}

export function setScannerCrossProcessLockDirForTests(dirPath: string | null): void {
  if (dirPath !== null) {
    assertTestHookAllowedInIsolatedTestOnly('setScannerCrossProcessLockDirForTests');
  }
  customCrossProcessLockDirForTests = dirPath;
}

export function setProcessIdentityInspectorForTests(
  inspector: ((pid: number) => ProcessIdentityObservation | null) | null
): void {
  if (inspector !== null) {
    assertTestHookAllowedInIsolatedTestOnly('setProcessIdentityInspectorForTests');
  }
  customProcessIdentityInspectorForTests = inspector;
}

export function setChildRegistrationFaultInjectionForTests(
  fault: boolean | Error | null,
  options?: { simulateUnconfirmedChildTermination?: boolean }
): void {
  if (fault !== null && fault !== false) {
    assertTestHookAllowedInIsolatedTestOnly('setChildRegistrationFaultInjectionForTests');
  }
  childRegistrationFaultInjectionForTests = fault;
  unconfirmedChildTerminationFaultInjectionForTests = Boolean(
    options?.simulateUnconfirmedChildTermination
  );
}

export function readLinuxProcessStartTicks(pid: number): number {
  if (!Number.isInteger(pid) || pid <= 0) return 0;
  try {
    const statPath = `/proc/${pid}/stat`;
    if (!fs.existsSync(statPath)) return 0;
    const raw = fs.readFileSync(statPath, 'utf8');
    const closeParenIdx = raw.lastIndexOf(')');
    if (closeParenIdx < 0) return 0;
    const afterComm = raw
      .slice(closeParenIdx + 1)
      .trim()
      .split(/\s+/);
    // In /proc/[pid]/stat, field 22 (starttime) is at 0-based index 19 after ') '
    if (afterComm.length >= 20) {
      const ticks = Number(afterComm[19]);
      if (Number.isFinite(ticks) && ticks > 0) {
        return Math.trunc(ticks);
      }
    }
  } catch {
    // non-Linux or unreadable /proc
  }
  return 0;
}

const CURRENT_PROCESS_START_TIME_EPOCH_MS = Math.max(
  1,
  Math.round(Date.now() - process.uptime() * 1000)
);
const CURRENT_PROCESS_LINUX_START_TICKS = readLinuxProcessStartTicks(process.pid);

export function getCurrentProcessIdentity(): {
  pid: number;
  startTimeEpochMs: number;
  linuxStartTicks: number;
} {
  return {
    pid: process.pid,
    startTimeEpochMs: CURRENT_PROCESS_START_TIME_EPOCH_MS,
    linuxStartTicks: CURRENT_PROCESS_LINUX_START_TICKS,
  };
}

export function isProcessIdentityAlive(
  pid: number | null | undefined,
  expectedStartTimeEpochMs?: number | null,
  expectedLinuxStartTicks?: number | string | null
): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  const parsedLinuxTicks =
    typeof expectedLinuxStartTicks === 'string' && expectedLinuxStartTicks.trim()
      ? Number(expectedLinuxStartTicks.trim())
      : typeof expectedLinuxStartTicks === 'number'
        ? expectedLinuxStartTicks
        : 0;
  const numericLinuxTicks =
    Number.isFinite(parsedLinuxTicks) && parsedLinuxTicks > 0 ? parsedLinuxTicks : 0;

  if (customProcessIdentityInspectorForTests) {
    const mocked = customProcessIdentityInspectorForTests(pid);
    if (mocked !== null) {
      if (!mocked.alive) return false;
      if (
        numericLinuxTicks > 0 &&
        mocked.linuxStartTicks > 0 &&
        mocked.linuxStartTicks !== numericLinuxTicks
      ) {
        return false;
      }
      if (
        typeof expectedStartTimeEpochMs === 'number' &&
        expectedStartTimeEpochMs > 0 &&
        mocked.startTimeEpochMs > 0 &&
        Math.abs(mocked.startTimeEpochMs - expectedStartTimeEpochMs) > 2500
      ) {
        return false;
      }
      return true;
    }
  }

  if (pid === process.pid) {
    if (
      numericLinuxTicks > 0 &&
      CURRENT_PROCESS_LINUX_START_TICKS > 0 &&
      CURRENT_PROCESS_LINUX_START_TICKS !== numericLinuxTicks
    ) {
      return false;
    }
    if (
      typeof expectedStartTimeEpochMs === 'number' &&
      expectedStartTimeEpochMs > 0 &&
      Math.abs(CURRENT_PROCESS_START_TIME_EPOCH_MS - expectedStartTimeEpochMs) > 2500
    ) {
      return false;
    }
    return true;
  }

  try {
    process.kill(pid, 0);
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || '');
    if (code !== 'EPERM') {
      return false;
    }
  }

  if (numericLinuxTicks > 0) {
    const actualTicks = readLinuxProcessStartTicks(pid);
    if (actualTicks > 0 && actualTicks !== numericLinuxTicks) {
      return false;
    }
  }

  return true;
}

function assertPathHasNoTraversalOrSymlink(rawPath: string): void {
  const normalizedRaw = String(rawPath || '').trim();
  if (!normalizedRaw) return;
  if (/(^|[\\/])\.\.([\\/]|$)/.test(normalizedRaw)) {
    throw new ScannerTimeError(
      'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN',
      'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN: ไม่อนุญาตให้ใช้ Path Traversal (..) หรือ Symbolic Link / Junction ในพาธของโฟลเดอร์ล็อก',
      403,
      { forbiddenPath: normalizedRaw }
    );
  }

  const resolved = path.resolve(normalizedRaw);
  let cursor = resolved;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    try {
      if (fs.existsSync(cursor)) {
        const lstat = fs.lstatSync(cursor);
        if (lstat.isSymbolicLink()) {
          throw new ScannerTimeError(
            'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN',
            'LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN: ตรวจพบ Symbolic Link / Junction ในพาธของโฟลเดอร์ล็อกซึ่งไม่อนุญาตตามมาตรฐานความปลอดภัย',
            403,
            { symlinkSegment: cursor }
          );
        }
      }
    } catch (err) {
      if (err instanceof ScannerTimeError) throw err;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

export function computeTrustedCanonicalScannerLockDir(exePath?: string): string {
  const resolvedExe = path.resolve(exePath || loadConfig().scanner.timeCliExePath);
  const scannerReaderDir = path.dirname(resolvedExe);
  const parentDir = path.dirname(scannerReaderDir);
  const parentBase = path.basename(parentDir).toLowerCase();
  const instanceRoot = parentBase === 'app' ? path.dirname(parentDir) : parentDir;
  return path.join(instanceRoot, 'State', 'scanner_locks');
}

export function validateAndResolveCanonicalScannerLockDir(options?: {
  exePath?: string;
  cliLockDirArg?: string | null;
  requestedLockDir?: string | null;
  envLockDir?: string | null;
  allowTestOverride?: boolean;
}): string {
  const canonicalDir = computeTrustedCanonicalScannerLockDir(options?.exePath);
  const isProductionRuntime =
    process.env.NODE_ENV === 'production' ||
    process.env.SAM_ATT_PRODUCTION_RUNTIME === 'true' ||
    process.env.SAM_ATT_DISABLE_TEST_HOOKS === 'true';
  const allowTest =
    !isProductionRuntime &&
    (options?.allowTestOverride !== undefined
      ? options.allowTestOverride && Boolean(customCrossProcessLockDirForTests)
      : Boolean(customCrossProcessLockDirForTests));

  const cliArgValue =
    options?.cliLockDirArg !== undefined ? options.cliLockDirArg : options?.requestedLockDir;
  if (cliArgValue !== undefined && cliArgValue !== null) {
    const rawCli = String(cliArgValue).trim();
    if (rawCli) {
      assertPathHasNoTraversalOrSymlink(rawCli);
      const fullCli = path.resolve(rawCli);
      const isCanonical =
        os.platform() === 'win32'
          ? fullCli.toLowerCase() === canonicalDir.toLowerCase()
          : fullCli === canonicalDir;
      const isAllowedTestDir =
        allowTest &&
        customCrossProcessLockDirForTests &&
        path.resolve(customCrossProcessLockDirForTests) === fullCli;
      if (!isCanonical && !isAllowedTestDir) {
        throw new ScannerTimeError(
          'UNAUTHORIZED_LOCK_DIR_OVERRIDE',
          'UNAUTHORIZED_LOCK_DIR_OVERRIDE: ไม่อนุญาตให้เปลี่ยนโฟลเดอร์ล็อกผ่าน --lock-dir นอกเหนือจาก Canonical Lock Directory ของระบบ',
          403,
          { requestedLockDir: rawCli, canonicalLockDir: canonicalDir }
        );
      }
    }
  }

  if (options?.envLockDir !== undefined && options?.envLockDir !== null) {
    const rawEnv = String(options.envLockDir).trim();
    if (rawEnv) {
      assertPathHasNoTraversalOrSymlink(rawEnv);
      const fullEnv = path.resolve(rawEnv);
      const isCanonical =
        os.platform() === 'win32'
          ? fullEnv.toLowerCase() === canonicalDir.toLowerCase()
          : fullEnv === canonicalDir;
      const isAllowedTestDir =
        allowTest &&
        customCrossProcessLockDirForTests &&
        path.resolve(customCrossProcessLockDirForTests) === fullEnv;
      if (!isCanonical && !isAllowedTestDir) {
        throw new ScannerTimeError(
          'UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE',
          'UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE: ไม่อนุญาตให้เปลี่ยนโฟลเดอร์ล็อกผ่านตัวแปรสภาพแวดล้อม SAM_ATT_SCANNER_LOCK_DIR นอกเหนือจาก Canonical Lock Directory',
          403,
          { requestedEnvLockDir: rawEnv, canonicalLockDir: canonicalDir }
        );
      }
    }
  }

  if (allowTest && customCrossProcessLockDirForTests) {
    assertPathHasNoTraversalOrSymlink(customCrossProcessLockDirForTests);
    return path.resolve(customCrossProcessLockDirForTests);
  }

  assertPathHasNoTraversalOrSymlink(canonicalDir);
  return canonicalDir;
}

const DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR = path.resolve(
  os.tmpdir(),
  `sam_att_scanner_locks_test_pid_${process.pid}`
);
let isolatedTestLockDirExitCleanupRegistered = false;

function isProductionScannerLockRuntime(): boolean {
  return (
    process.env.NODE_ENV === 'production' ||
    process.env.SAM_ATT_PRODUCTION_RUNTIME === 'true' ||
    process.env.SAM_ATT_DISABLE_TEST_HOOKS === 'true'
  );
}

export function isIsolatedTestProcessRuntime(): boolean {
  if (isProductionScannerLockRuntime()) {
    return false;
  }
  if (
    process.env.NODE_ENV === 'test' ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.env.SAM_ATT_ISOLATED_TEST_PROCESS === 'true'
  ) {
    return true;
  }
  if (
    process.execArgv.some((arg) => arg === '--test' || arg.startsWith('--test-')) ||
    process.argv.some((arg) => arg === '--test' || /\.test\.[cm]?[jt]s$/i.test(arg))
  ) {
    return true;
  }
  return false;
}

export function getDefaultIsolatedTestProcessLockDir(): string {
  return DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR;
}

function registerIsolatedTestLockDirExitCleanup(): void {
  if (isolatedTestLockDirExitCleanupRegistered) return;
  isolatedTestLockDirExitCleanupRegistered = true;
  process.once('exit', () => {
    try {
      if (fs.existsSync(DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR)) {
        fs.rmSync(DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR, { recursive: true, force: true });
      }
    } catch {
      // ignore exit cleanup errors
    }
  });
}

export function resolveScannerCrossProcessLockDir(exePath?: string): string {
  const isProductionRuntime = isProductionScannerLockRuntime();
  if (!isProductionRuntime && customCrossProcessLockDirForTests) {
    assertPathHasNoTraversalOrSymlink(customCrossProcessLockDirForTests);
    return path.resolve(customCrossProcessLockDirForTests);
  }
  if (
    !isProductionRuntime &&
    !exePath &&
    !process.env.SAM_ATT_SCANNER_LOCK_DIR &&
    isIsolatedTestProcessRuntime()
  ) {
    assertPathHasNoTraversalOrSymlink(DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR);
    registerIsolatedTestLockDirExitCleanup();
    return DEFAULT_ISOLATED_TEST_PROCESS_LOCK_DIR;
  }
  return validateAndResolveCanonicalScannerLockDir({
    exePath,
    envLockDir: process.env.SAM_ATT_SCANNER_LOCK_DIR || null,
    allowTestOverride: !isProductionRuntime && Boolean(customCrossProcessLockDirForTests),
  });
}

export function sanitizeIpForLockFileName(ipAddress: string): string {
  return String(ipAddress || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_');
}

function getCrossProcessLockFilePath(machineNo: number | 'ALL', lockDir?: string): string {
  const dir = lockDir || resolveScannerCrossProcessLockDir();
  return path.join(dir, `scanner-device-${String(machineNo)}.lock`);
}

function getCrossProcessIpLockFilePath(ipAddress: string, lockDir?: string): string {
  const dir = lockDir || resolveScannerCrossProcessLockDir();
  return path.join(dir, `scanner-device-ip-${sanitizeIpForLockFileName(ipAddress)}.lock`);
}

function getCoordinatorGateFilePath(lockDir?: string): string {
  const dir = lockDir || resolveScannerCrossProcessLockDir();
  return path.join(dir, 'scanner-coordinator-gate.lock');
}

function serializeLockPayload(entry: ActiveDeviceLockEntry, lockKeyOverride?: string): string {
  const deviceIdentity = entry.ipAddress
    ? `${String(entry.key)}@${entry.ipAddress}`
    : String(entry.key);
  return JSON.stringify({
    schemaVersion: 2,
    lockId: entry.lockId,
    key: lockKeyOverride || String(entry.key),
    machineNo: typeof entry.key === 'number' ? entry.key : 0,
    ipAddress: entry.ipAddress || null,
    deviceIdentity,
    operation: entry.operation,
    operationType: entry.operation,
    actorUsername: entry.actorUsername,
    pid: entry.pid,
    parentPid: entry.pid,
    ownerStartTimeEpochMs: entry.ownerStartTimeEpochMs,
    parentStartTimeEpochMs: entry.ownerStartTimeEpochMs,
    ownerLinuxStartTicks:
      entry.ownerLinuxStartTicks !== undefined &&
      entry.ownerLinuxStartTicks !== null &&
      entry.ownerLinuxStartTicks > 0
        ? String(entry.ownerLinuxStartTicks)
        : null,
    childPid: entry.childPid ?? null,
    childStartTimeEpochMs: entry.childStartTimeEpochMs ?? null,
    childLinuxStartTicks:
      entry.childLinuxStartTicks !== undefined &&
      entry.childLinuxStartTicks !== null &&
      entry.childLinuxStartTicks > 0
        ? String(entry.childLinuxStartTicks)
        : null,
    allowedChildPids:
      Array.isArray(entry.allowedChildPids) && entry.allowedChildPids.length > 0
        ? entry.allowedChildPids
        : null,
    ticketHmacKeySha256: entry.ticketHmacKeySha256 || null,
    lockOwnershipTokenSha256: entry.lockOwnershipTokenSha256,
    requestId: entry.requestId,
    startedAtMs: entry.startedAtMs,
    blockedUnconfirmedProcess: Boolean(entry.blockedUnconfirmedProcess),
    blockedReason: entry.blockedReason || null,
  });
}

function createLockFileExclusively(filePath: string, payloadJson: string): void {
  const fd = fs.openSync(filePath, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, payloadJson, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function overwriteLockFileAtomically(filePath: string, payloadJson: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tempPath, payloadJson, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, filePath);
}

function withCrossProcessLockCoordinatorGate<T>(lockDir: string, fn: () => T): T {
  fs.mkdirSync(lockDir, { recursive: true });
  const gatePath = getCoordinatorGateFilePath(lockDir);
  const deadline = Date.now() + 2500;
  let gateFd: number | null = null;

  while (Date.now() <= deadline) {
    try {
      gateFd = fs.openSync(gatePath, 'wx', 0o600);
      const ident = getCurrentProcessIdentity();
      fs.writeFileSync(
        gateFd,
        JSON.stringify({
          pid: ident.pid,
          ownerStartTimeEpochMs: ident.startTimeEpochMs,
          ownerLinuxStartTicks: ident.linuxStartTicks > 0 ? String(ident.linuxStartTicks) : null,
          acquiredAtMs: Date.now(),
        }),
        'utf8'
      );
      break;
    } catch (err: unknown) {
      const code = String((err as { code?: string })?.code || '');
      if (code !== 'EEXIST') {
        throw err;
      }
      // Check if existing coordinator gate is held by a dead process
      try {
        if (fs.existsSync(gatePath)) {
          const rawGate = fs.readFileSync(gatePath, 'utf8');
          const parsedGate = JSON.parse(rawGate) as {
            pid?: number;
            ownerStartTimeEpochMs?: number;
            ownerLinuxStartTicks?: number | string | null;
            acquiredAtMs?: number;
            createdAtMs?: number;
          };
          const gateAlive = isProcessIdentityAlive(
            parsedGate.pid,
            parsedGate.ownerStartTimeEpochMs,
            parsedGate.ownerLinuxStartTicks
          );
          const gateAgeMs =
            Date.now() - Number(parsedGate.acquiredAtMs || parsedGate.createdAtMs || 0);
          if (!gateAlive || gateAgeMs > 10_000) {
            fs.unlinkSync(gatePath);
            continue;
          }
        }
      } catch {
        // Gate file may be mid-write or just removed; retry briefly
      }
    }
  }

  if (gateFd === null) {
    throw new ScannerTimeError(
      'SCANNER_LOCK_COORDINATOR_TIMEOUT',
      'SCANNER_LOCK_COORDINATOR_TIMEOUT: ไม่สามารถเข้าถือสิทธิ์ Coordinator Gate ของระบบล็อกเครื่องสแกนได้ภายในเวลาที่กำหนด',
      409
    );
  }

  try {
    return fn();
  } finally {
    try {
      fs.closeSync(gateFd);
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(gatePath)) {
        fs.unlinkSync(gatePath);
      }
    } catch {
      // ignore
    }
  }
}

interface ParsedCrossProcessLockRecord {
  lockId?: string;
  key?: string;
  machineNo?: number;
  ipAddress?: string | null;
  operation?: ScannerTimeOperationType;
  actorUsername?: string;
  pid?: number;
  ownerStartTimeEpochMs?: number;
  ownerLinuxStartTicks?: number | string | null;
  childPid?: number | null;
  childStartTimeEpochMs?: number | null;
  childLinuxStartTicks?: number | string | null;
  lockOwnershipTokenSha256?: string;
  requestId?: string;
  startedAtMs?: number;
  blockedUnconfirmedProcess?: boolean;
  blockedReason?: string | null;
}

function inspectAndRecoverCrossProcessLockFile(
  lockFilePath: string
): ParsedCrossProcessLockRecord | null {
  if (!fs.existsSync(lockFilePath)) {
    return null;
  }

  let rawText = '';
  try {
    rawText = fs.readFileSync(lockFilePath, 'utf8').trim();
  } catch (err: unknown) {
    if (
      String((err as { code?: string })?.code || '') === 'ENOENT' ||
      !fs.existsSync(lockFilePath)
    ) {
      return null;
    }
    throw new ScannerTimeError(
      'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
      `SCANNER_LOCK_CORRUPTED_FAIL_CLOSED: ไม่สามารถอ่านไฟล์ล็อก "${path.basename(lockFilePath)}" ได้ ระบบจึงระงับการเข้าถึงแบบ Fail-Closed`,
      409,
      { lockFile: path.basename(lockFilePath) }
    );
  }

  if (!rawText) {
    throw new ScannerTimeError(
      'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
      `SCANNER_LOCK_CORRUPTED_FAIL_CLOSED: ไฟล์ล็อก "${path.basename(lockFilePath)}" ว่างเปล่าหรือเสียหาย ระบบจึงระงับการเข้าถึงแบบ Fail-Closed`,
      409,
      { lockFile: path.basename(lockFilePath) }
    );
  }

  let parsed: ParsedCrossProcessLockRecord;
  try {
    const obj = JSON.parse(rawText);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('Not a JSON object');
    }
    parsed = obj as ParsedCrossProcessLockRecord;
  } catch {
    throw new ScannerTimeError(
      'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
      `SCANNER_LOCK_CORRUPTED_FAIL_CLOSED: โครงสร้าง JSON ในไฟล์ล็อก "${path.basename(lockFilePath)}" เสียหายหรือไม่ถูกต้อง ระบบจึงระงับการเข้าถึงแบบ Fail-Closed`,
      409,
      { lockFile: path.basename(lockFilePath) }
    );
  }

  if (parsed.blockedUnconfirmedProcess) {
    return parsed;
  }

  if (typeof parsed.pid !== 'number' || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    throw new ScannerTimeError(
      'SCANNER_LOCK_CORRUPTED_FAIL_CLOSED',
      `SCANNER_LOCK_CORRUPTED_FAIL_CLOSED: ไฟล์ล็อก "${path.basename(lockFilePath)}" ไม่มีค่า PID ที่ถูกต้อง ระบบจึงระงับการเข้าถึงแบบ Fail-Closed`,
      409,
      { lockFile: path.basename(lockFilePath) }
    );
  }

  const parentAlive = isProcessIdentityAlive(
    parsed.pid,
    parsed.ownerStartTimeEpochMs,
    parsed.ownerLinuxStartTicks
  );
  const childAlive =
    typeof parsed.childPid === 'number' && parsed.childPid > 0
      ? isProcessIdentityAlive(
          parsed.childPid,
          parsed.childStartTimeEpochMs,
          parsed.childLinuxStartTicks
        )
      : false;

  if (!parentAlive && !childAlive) {
    // Both parent and child processes are confirmed dead (or PID was reused by a newer process with different start time) -> auto-recover stale lock
    try {
      fs.unlinkSync(lockFilePath);
    } catch {
      // ignore
    }
    if (parsed.key === 'ALL') {
      activeDeviceLocks.delete('ALL');
    } else if (typeof parsed.machineNo === 'number' && parsed.machineNo > 0) {
      const mem = activeDeviceLocks.get(parsed.machineNo);
      if (mem && mem.pid === parsed.pid && !mem.blockedUnconfirmedProcess) {
        activeDeviceLocks.delete(parsed.machineNo);
      }
    }
    return null;
  }

  return parsed;
}

function throwForExistingActiveLock(
  lockRecord: ParsedCrossProcessLockRecord,
  targetMachineNo: number | 'ALL'
): never {
  const op = lockRecord.operation || 'TIME_SYNC';
  const actor = lockRecord.actorUsername || 'external_cli_or_service';
  const lockedKey = lockRecord.key || String(lockRecord.machineNo || targetMachineNo);

  if (lockRecord.blockedUnconfirmedProcess) {
    throw new ScannerTimeError(
      'SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS',
      `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS: เครื่องสแกนหมายเลข #${lockedKey} ถูกระงับการใช้งานชั่วคราวเนื่องจากโปรเซสก่อนหน้า (${op}) ไม่สามารถยืนยันการสิ้นสุดการทำงานได้ กรุณาให้ผู้ดูแลระบบตรวจสอบ (${lockRecord.blockedReason || 'Unconfirmed termination'})`,
      409,
      {
        lockedMachineNo: lockRecord.machineNo ?? lockedKey,
        lockedByOperation: op,
        lockedByActor: actor,
        blockedUnconfirmedProcess: true,
        blockedReason: lockRecord.blockedReason || null,
      }
    );
  }

  throw new ScannerTimeError(
    'SCANNER_DEVICE_BUSY',
    `SCANNER_DEVICE_BUSY: เครื่องสแกนหมายเลข #${lockedKey} กำลังดำเนินการ (${op}) โดย ${actor} กรุณารอให้เสร็จสิ้นก่อน`,
    409,
    {
      lockedMachineNo: lockRecord.machineNo ?? lockedKey,
      lockedByOperation: op,
      lockedByActor: actor,
      lockedPid: lockRecord.pid ?? null,
      lockedChildPid: lockRecord.childPid ?? null,
    }
  );
}

export function acquireScannerDeviceLock(params: {
  machineNo: number | 'ALL';
  ipAddress?: string | null;
  operation: ScannerTimeOperationType;
  actorUsername: string;
  requestId?: string;
  lockDir?: string;
}): ActiveDeviceLockEntry {
  const { machineNo, operation, actorUsername } = params;
  const cleanIp = params.ipAddress ? String(params.ipAddress).trim() : null;
  const requestId =
    params.requestId || `lock-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const lockDir = params.lockDir
    ? validateAndResolveCanonicalScannerLockDir({
        cliLockDirArg: params.lockDir,
        allowTestOverride:
          Boolean(customCrossProcessLockDirForTests) ||
          process.env.SAM_ATT_ALLOW_TEST_LOCK_DIR === 'true',
      })
    : resolveScannerCrossProcessLockDir();

  return withCrossProcessLockCoordinatorGate(lockDir, () => {
    // 1. Check in-memory and on-disk ALL lock
    const allLockPath = getCrossProcessLockFilePath('ALL', lockDir);
    const activeAllDisk = inspectAndRecoverCrossProcessLockFile(allLockPath);
    if (activeAllDisk) {
      throwForExistingActiveLock(activeAllDisk, 'ALL');
    }
    const memGlobal = activeDeviceLocks.get('ALL');
    if (memGlobal) {
      throwForExistingActiveLock(
        {
          key: 'ALL',
          operation: memGlobal.operation,
          actorUsername: memGlobal.actorUsername,
          pid: memGlobal.pid,
          childPid: memGlobal.childPid,
          blockedUnconfirmedProcess: memGlobal.blockedUnconfirmedProcess,
          blockedReason: memGlobal.blockedReason,
        },
        'ALL'
      );
    }

    const ident = getCurrentProcessIdentity();
    const lockId = `lock_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const lockOwnershipToken = crypto.randomBytes(32).toString('hex');
    const lockOwnershipTokenSha256 = crypto
      .createHash('sha256')
      .update(lockOwnershipToken, 'utf8')
      .digest('hex')
      .toLowerCase();

    if (machineNo === 'ALL') {
      // Check all existing device lock files on disk before acquiring ALL lock
      if (fs.existsSync(lockDir)) {
        for (const file of fs.readdirSync(lockDir)) {
          if (
            file.startsWith('scanner-device-') &&
            file.endsWith('.lock') &&
            file !== 'scanner-coordinator-gate.lock'
          ) {
            const fullPath = path.join(lockDir, file);
            const rec = inspectAndRecoverCrossProcessLockFile(fullPath);
            if (rec) {
              throwForExistingActiveLock(rec, 'ALL');
            }
          }
        }
      }
      if (activeDeviceLocks.size > 0) {
        const firstEntry = activeDeviceLocks.values().next().value as ActiveDeviceLockEntry;
        throwForExistingActiveLock(
          {
            key: String(firstEntry.key),
            machineNo: typeof firstEntry.key === 'number' ? firstEntry.key : undefined,
            operation: firstEntry.operation,
            actorUsername: firstEntry.actorUsername,
            pid: firstEntry.pid,
            childPid: firstEntry.childPid,
            blockedUnconfirmedProcess: firstEntry.blockedUnconfirmedProcess,
            blockedReason: firstEntry.blockedReason,
          },
          firstEntry.key
        );
      }

      const entry: ActiveDeviceLockEntry = {
        lockId,
        key: 'ALL',
        ipAddress: null,
        operation,
        actorUsername,
        startedAtMs: Date.now(),
        requestId,
        pid: ident.pid,
        ownerStartTimeEpochMs: ident.startTimeEpochMs,
        ownerLinuxStartTicks: ident.linuxStartTicks,
        lockOwnershipToken,
        lockOwnershipTokenSha256,
      };
      createLockFileExclusively(allLockPath, serializeLockPayload(entry, 'ALL'));
      activeDeviceLocks.set('ALL', entry);
      return entry;
    }

    // 2. Check specific machineNo lock on disk & in memory
    const devLockPath = getCrossProcessLockFilePath(machineNo, lockDir);
    const activeDevDisk = inspectAndRecoverCrossProcessLockFile(devLockPath);
    if (activeDevDisk) {
      throwForExistingActiveLock(activeDevDisk, machineNo);
    }
    const existingMem = activeDeviceLocks.get(machineNo);
    if (existingMem) {
      throwForExistingActiveLock(
        {
          key: String(machineNo),
          machineNo,
          operation: existingMem.operation,
          actorUsername: existingMem.actorUsername,
          pid: existingMem.pid,
          childPid: existingMem.childPid,
          blockedUnconfirmedProcess: existingMem.blockedUnconfirmedProcess,
          blockedReason: existingMem.blockedReason,
        },
        machineNo
      );
    }

    // 3. Check physical IP Address lock on disk & in memory (prevents two machineNo records pointing to the same physical IP from colliding)
    let ipLockPath: string | null = null;
    if (cleanIp) {
      ipLockPath = getCrossProcessIpLockFilePath(cleanIp, lockDir);
      const activeIpDisk = inspectAndRecoverCrossProcessLockFile(ipLockPath);
      if (activeIpDisk) {
        throwForExistingActiveLock(activeIpDisk, machineNo);
      }
      for (const memEntry of activeDeviceLocks.values()) {
        if (memEntry.ipAddress && memEntry.ipAddress === cleanIp) {
          throwForExistingActiveLock(
            {
              key: `IP:${cleanIp}`,
              machineNo: typeof memEntry.key === 'number' ? memEntry.key : undefined,
              ipAddress: cleanIp,
              operation: memEntry.operation,
              actorUsername: memEntry.actorUsername,
              pid: memEntry.pid,
              childPid: memEntry.childPid,
              blockedUnconfirmedProcess: memEntry.blockedUnconfirmedProcess,
              blockedReason: memEntry.blockedReason,
            },
            machineNo
          );
        }
      }
    }

    const entry: ActiveDeviceLockEntry = {
      lockId,
      key: machineNo,
      ipAddress: cleanIp,
      operation,
      actorUsername,
      startedAtMs: Date.now(),
      requestId,
      pid: ident.pid,
      ownerStartTimeEpochMs: ident.startTimeEpochMs,
      ownerLinuxStartTicks: ident.linuxStartTicks,
      lockOwnershipToken,
      lockOwnershipTokenSha256,
    };

    createLockFileExclusively(devLockPath, serializeLockPayload(entry, String(machineNo)));
    if (ipLockPath && cleanIp) {
      try {
        createLockFileExclusively(ipLockPath, serializeLockPayload(entry, `IP:${cleanIp}`));
      } catch (ipErr) {
        try {
          fs.unlinkSync(devLockPath);
        } catch {
          // ignore
        }
        throw ipErr;
      }
    }

    activeDeviceLocks.set(machineNo, entry);
    return entry;
  });
}

export function registerScannerLockChildProcess(
  machineNo: number | 'ALL',
  childPid: number,
  options?: {
    childStartTimeEpochMs?: number;
    childLinuxStartTicks?: number;
    additionalAllowedChildPids?: number[];
  }
): ActiveDeviceLockEntry {
  if (!Number.isInteger(childPid) || childPid <= 0) {
    throw new ScannerTimeError(
      'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
      `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: ค่า childPid (${String(childPid)}) ไม่ถูกต้องสำหรับการลงทะเบียนความเป็นเจ้าของโปรเซสลูก`,
      503,
      { machineNo, childPid }
    );
  }

  if (childRegistrationFaultInjectionForTests) {
    const faultMsg =
      childRegistrationFaultInjectionForTests instanceof Error
        ? childRegistrationFaultInjectionForTests.message
        : 'Injected child ownership registration failure';
    throw new ScannerTimeError(
      'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
      `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: ${faultMsg}`,
      503,
      { machineNo, childPid, faultInjected: true }
    );
  }

  const existing = activeDeviceLocks.get(machineNo) || activeDeviceLocks.get('ALL');
  if (!existing) {
    throw new ScannerTimeError(
      'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
      `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: ไม่พบรายการถือครองล็อกของเครื่องสแกน #${String(machineNo)} สำหรับผูกความเป็นเจ้าของโปรเซสลูก (PID=${childPid})`,
      503,
      { machineNo, childPid }
    );
  }

  const lockDir = resolveScannerCrossProcessLockDir();
  return withCrossProcessLockCoordinatorGate(lockDir, () => {
    existing.childPid = childPid;
    existing.childStartTimeEpochMs =
      options?.childStartTimeEpochMs ??
      (childPid === process.pid ? CURRENT_PROCESS_START_TIME_EPOCH_MS : Date.now());
    existing.childLinuxStartTicks =
      options?.childLinuxStartTicks ?? readLinuxProcessStartTicks(childPid);
    if (Array.isArray(options?.additionalAllowedChildPids)) {
      const merged = new Set<number>([
        childPid,
        ...(existing.allowedChildPids || []),
        ...options.additionalAllowedChildPids.filter((p) => Number.isInteger(p) && p > 0),
      ]);
      existing.allowedChildPids = Array.from(merged);
    }

    const targetKey = existing.key;
    const devLockPath = getCrossProcessLockFilePath(targetKey, lockDir);
    overwriteLockFileAtomically(devLockPath, serializeLockPayload(existing, String(targetKey)));
    if (existing.ipAddress) {
      const ipLockPath = getCrossProcessIpLockFilePath(existing.ipAddress, lockDir);
      overwriteLockFileAtomically(
        ipLockPath,
        serializeLockPayload(existing, `IP:${existing.ipAddress}`)
      );
    }

    // Post-write verification on disk (Fail-Closed if file could not be verified)
    const verifiedRaw = fs.readFileSync(devLockPath, 'utf8');
    const verifiedParsed = JSON.parse(verifiedRaw) as {
      lockId?: string;
      childPid?: number;
      parentPid?: number;
      lockOwnershipTokenSha256?: string;
    };
    if (
      verifiedParsed.lockId !== existing.lockId ||
      verifiedParsed.childPid !== childPid ||
      verifiedParsed.parentPid !== existing.pid ||
      verifiedParsed.lockOwnershipTokenSha256 !== existing.lockOwnershipTokenSha256
    ) {
      throw new ScannerTimeError(
        'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
        `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: การตรวจสอบไฟล์ล็อกหลังบันทึกความเป็นเจ้าของโปรเซสลูก (PID=${childPid}) ไม่ตรงกับข้อมูลที่ลงทะเบียน`,
        503,
        { machineNo, childPid }
      );
    }

    return existing;
  });
}

export function markScannerDeviceLockBlockedUnconfirmed(
  machineNo: number | 'ALL',
  reason: string,
  childPid?: number
): void {
  const lockDir = resolveScannerCrossProcessLockDir();
  withCrossProcessLockCoordinatorGate(lockDir, () => {
    const existing = activeDeviceLocks.get(machineNo);
    if (existing) {
      existing.blockedUnconfirmedProcess = true;
      existing.blockedReason = reason;
      if (typeof childPid === 'number' && childPid > 0) {
        existing.childPid = childPid;
        existing.childStartTimeEpochMs = existing.childStartTimeEpochMs ?? Date.now();
        existing.childLinuxStartTicks =
          existing.childLinuxStartTicks ?? readLinuxProcessStartTicks(childPid);
      }
      const devLockPath = getCrossProcessLockFilePath(machineNo, lockDir);
      overwriteLockFileAtomically(devLockPath, serializeLockPayload(existing, String(machineNo)));
      if (existing.ipAddress) {
        const ipLockPath = getCrossProcessIpLockFilePath(existing.ipAddress, lockDir);
        overwriteLockFileAtomically(
          ipLockPath,
          serializeLockPayload(existing, `IP:${existing.ipAddress}`)
        );
      }
      return;
    }

    const ident = getCurrentProcessIdentity();
    const rawTok = crypto.randomBytes(32).toString('hex');
    const tokSha = crypto.createHash('sha256').update(rawTok, 'utf8').digest('hex').toLowerCase();
    const blockedEntry: ActiveDeviceLockEntry = {
      lockId: `blocked_${Date.now()}`,
      key: machineNo,
      operation: 'TIME_SYNC',
      actorUsername: 'system_watchdog',
      startedAtMs: Date.now(),
      requestId: `blocked-${Date.now()}`,
      pid: typeof childPid === 'number' && childPid > 0 ? childPid : ident.pid,
      ownerStartTimeEpochMs: ident.startTimeEpochMs,
      ownerLinuxStartTicks: ident.linuxStartTicks,
      childPid: typeof childPid === 'number' && childPid > 0 ? childPid : null,
      lockOwnershipToken: rawTok,
      lockOwnershipTokenSha256: tokSha,
      blockedUnconfirmedProcess: true,
      blockedReason: reason,
    };
    activeDeviceLocks.set(machineNo, blockedEntry);
    const devLockPath = getCrossProcessLockFilePath(machineNo, lockDir);
    overwriteLockFileAtomically(
      devLockPath,
      serializeLockPayload(blockedEntry, String(machineNo))
    );
  });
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

  const lockDir = resolveScannerCrossProcessLockDir();
  try {
    withCrossProcessLockCoordinatorGate(lockDir, () => {
      activeDeviceLocks.delete(machineNo);
      const devLockPath = getCrossProcessLockFilePath(machineNo, lockDir);
      if (fs.existsSync(devLockPath)) {
        fs.unlinkSync(devLockPath);
      }
      if (current.ipAddress) {
        const ipLockPath = getCrossProcessIpLockFilePath(current.ipAddress, lockDir);
        if (fs.existsSync(ipLockPath)) {
          fs.unlinkSync(ipLockPath);
        }
      }
    });
  } catch {
    activeDeviceLocks.delete(machineNo);
    try {
      const devLockPath = getCrossProcessLockFilePath(machineNo, lockDir);
      if (fs.existsSync(devLockPath)) fs.unlinkSync(devLockPath);
      if (current.ipAddress) {
        const ipLockPath = getCrossProcessIpLockFilePath(current.ipAddress, lockDir);
        if (fs.existsSync(ipLockPath)) fs.unlinkSync(ipLockPath);
      }
    } catch {
      // ignore
    }
  }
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
  activeDeviceLocks.clear();
  try {
    const dir = resolveScannerCrossProcessLockDir();
    if (fs.existsSync(dir)) {
      for (const entry of fs.readdirSync(dir)) {
        if (
          entry.endsWith('.lock') ||
          entry.includes('.lock.tmp.') ||
          entry.startsWith('synctime-ticket-')
        ) {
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

function formatBackendThaiDuration(totalSeconds: number): string {
  const absSec = Math.round(Math.abs(totalSeconds));
  if (absSec === 0) return '0 วินาที';
  const hours = Math.floor(absSec / 3600);
  const minutes = Math.floor((absSec % 3600) / 60);
  const seconds = absSec % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ชั่วโมง`);
  if (minutes > 0) parts.push(`${minutes} นาที`);
  if (seconds > 0) parts.push(`${seconds} วินาที`);
  return parts.join(' ');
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
  let offsetDisplayTh = 'ตรงกับเวลา Server (0 วินาที)';

  if (rounded > 0) {
    driftDirection = 'AHEAD';
    offsetDisplayTh = `เร็วกว่า Server ${formatBackendThaiDuration(absSec)}`;
  } else if (rounded < 0) {
    driftDirection = 'BEHIND';
    offsetDisplayTh = `ช้ากว่า Server ${formatBackendThaiDuration(absSec)}`;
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
// 4. Module 02 & 05 (HF241-R01, HF241-R04, HF241-R05):
//    Byte-Exact Runtime Artifact Integrity, Duplicate-Key Guard & Build Provenance
// ============================================================================

export interface ScannerTimeCliBuildProvenance {
  schemaVersion: number;
  releaseVersion?: string;
  hotfixId?: string;
  standard?: string;
  artifactRole: 'CI_AUTHORITATIVE_RELEASE_ARTIFACT' | 'DEVELOPMENT_FALLBACK_ONLY';
  sourceRepository: string;
  sourceCommitSha: string;
  sourceTreeDigestSha256: string;
  workflowRunId: string;
  workflowRunAttempt: string;
  workflowName: string;
  buildTimestampUtc: string;
  nodeVersion: string;
  npmVersion: string;
  dotnetSdkVersion: string;
  targetFramework: string;
  runtimeIdentifier: string;
  buildConfiguration: string;
  artifactFiles: Record<
    string,
    {
      sha256: string;
      sizeBytes: number;
      peMachineType: string | null;
    }
  >;
  nativeSdkFiles: Record<
    string,
    {
      sha256: string;
      sizeBytes: number;
      peMachineType: string | null;
    }
  >;
}

export interface ScannerTimeCliManifest {
  schemaVersion: number;
  releaseVersion: string;
  hotfixId: string;
  standard: string;
  artifactRole?: 'CI_AUTHORITATIVE_RELEASE_ARTIFACT' | 'DEVELOPMENT_FALLBACK_ONLY';
  targetFramework: string;
  runtimeIdentifier: string;
  platformTarget: string;
  selfContained: boolean;
  peMachineType: string;
  buildProvenance: {
    builder: string;
    artifactRole?: 'CI_AUTHORITATIVE_RELEASE_ARTIFACT' | 'DEVELOPMENT_FALLBACK_ONLY';
    sourceRepository?: string;
    sourceCommitSha?: string;
    baseCommitSha?: string;
    sourceTreeDigestSha256?: string;
    workflowRunId?: string;
    workflowRunAttempt?: string;
    workflowName?: string;
    buildTimestampUtc?: string;
    nodeVersion?: string;
    npmVersion?: string;
    dotnetSdkVersion?: string;
    configuration: string;
    deterministic: boolean;
    continuousIntegrationBuild?: boolean;
    pathMap?: string;
    debugType: string;
    lineEndings?: string;
    sourceProgramCsSha256?: string;
    sourceCsprojSha256?: string;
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

const PRESERVED_SCANNER_SYNC_CLI_SHA256 =
  '40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2';

const REQUIRED_RUNTIME_ARTIFACT_KEYS = [
  'ScannerTimeCli.exe',
  'ScannerTimeCli.dll',
  'ScannerTimeCli.deps.json',
  'ScannerTimeCli.runtimeconfig.json',
] as const;

const REQUIRED_NATIVE_SDK_KEYS = [
  'ScannerSyncCli.exe',
  'ScannerSyncCli.dll',
  'FK623Attend.dll',
  'FKAttend.dll',
] as const;

function computeFileSha256(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toLowerCase();
}

function computeNormalizedTextSha256(filePath: string): string {
  const normalized = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').toLowerCase();
}

export function computeScannerTimeCliSourceTreeDigest(
  programCsPath?: string,
  csprojPath?: string
): string {
  const resolvedProg =
    programCsPath || path.resolve(process.cwd(), 'ScannerTimeCli', 'Program.cs');
  const resolvedProj =
    csprojPath || path.resolve(process.cwd(), 'ScannerTimeCli', 'ScannerTimeCli.csproj');
  const progHash = computeNormalizedTextSha256(resolvedProg);
  const projHash = computeNormalizedTextSha256(resolvedProj);
  return crypto
    .createHash('sha256')
    .update(`Program.cs:${progHash}\nScannerTimeCli.csproj:${projHash}\n`, 'utf8')
    .digest('hex')
    .toLowerCase();
}

/**
 * ตรวจสอบว่า JSON Text ไม่มีคีย์ซ้ำซ้อน (Duplicate Object Keys) ในระดับ Object เดียวกัน
 * ป้องกันการโจมตีแบบ JSON Key Shadowing ใน ScannerTimeCli.manifest.json
 */
export function assertNoDuplicateJsonObjectKeys(rawJsonText: string): void {
  let i = 0;
  const len = rawJsonText.length;

  const skipWhitespace = () => {
    while (i < len && /\s/.test(rawJsonText[i])) i++;
  };

  const parseString = (): string => {
    if (rawJsonText[i] !== '"') {
      throw new Error(`Expected '"' at position ${i}`);
    }
    i++;
    let out = '';
    while (i < len) {
      const ch = rawJsonText[i++];
      if (ch === '"') return out;
      if (ch === '\\') {
        if (i >= len) throw new Error('Unexpected end of string escape');
        const esc = rawJsonText[i++];
        if (esc === 'u') {
          const hex = rawJsonText.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error('Invalid unicode escape');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        } else {
          out += esc;
        }
      } else {
        out += ch;
      }
    }
    throw new Error('Unterminated JSON string');
  };

  const parseValue = (): void => {
    skipWhitespace();
    if (i >= len) throw new Error('Unexpected end of JSON');
    const ch = rawJsonText[i];
    if (ch === '{') {
      i++;
      skipWhitespace();
      if (rawJsonText[i] === '}') {
        i++;
        return;
      }
      const seenKeys = new Set<string>();
      while (i < len) {
        skipWhitespace();
        const key = parseString();
        if (seenKeys.has(key)) {
          throw new ScannerTimeError(
            'SCANNER_TIME_MANIFEST_INVALID',
            `SCANNER_TIME_MANIFEST_INVALID: ตรวจพบคีย์ซ้ำซ้อน (Duplicate JSON Key: "${key}") ในไฟล์ ScannerTimeCli.manifest.json`,
            503,
            { duplicateKey: key }
          );
        }
        seenKeys.add(key);
        skipWhitespace();
        if (rawJsonText[i] !== ':') {
          throw new Error(`Expected ':' after key "${key}" at position ${i}`);
        }
        i++;
        parseValue();
        skipWhitespace();
        if (rawJsonText[i] === ',') {
          i++;
          continue;
        }
        if (rawJsonText[i] === '}') {
          i++;
          return;
        }
        throw new Error(`Expected ',' or '}' at position ${i}`);
      }
      throw new Error('Unterminated JSON object');
    } else if (ch === '[') {
      i++;
      skipWhitespace();
      if (rawJsonText[i] === ']') {
        i++;
        return;
      }
      while (i < len) {
        parseValue();
        skipWhitespace();
        if (rawJsonText[i] === ',') {
          i++;
          continue;
        }
        if (rawJsonText[i] === ']') {
          i++;
          return;
        }
        throw new Error(`Expected ',' or ']' at position ${i}`);
      }
      throw new Error('Unterminated JSON array');
    } else if (ch === '"') {
      parseString();
    } else {
      const m = /^(true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rawJsonText.slice(i));
      if (!m) {
        throw new Error(`Unexpected token at position ${i}`);
      }
      i += m[0].length;
    }
  };

  parseValue();
  skipWhitespace();
  if (i !== len) {
    throw new Error('Unexpected trailing content after JSON root');
  }
}

function assertSafeArtifactFileName(fileName: string): void {
  if (
    !fileName ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    fileName.includes(':') ||
    path.basename(fileName) !== fileName
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_MANIFEST_INVALID',
      `SCANNER_TIME_MANIFEST_INVALID: ชื่อไฟล์ "${fileName}" ใน ScannerTimeCli.manifest.json มีอักขระพาธต้องห้าม (Path Traversal Forbidden)`,
      503,
      { invalidFileName: fileName }
    );
  }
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
  expectedSourceCommitSha?: string;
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
  let rawManifestText = '';
  let manifest: ScannerTimeCliManifest;
  try {
    const rawManifestBytes = fs.readFileSync(manifestPath);
    if (
      rawManifestBytes.length >= 3 &&
      rawManifestBytes[0] === 0xef &&
      rawManifestBytes[1] === 0xbb &&
      rawManifestBytes[2] === 0xbf
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        'SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "ScannerTimeCli.manifest.json" มี UTF-8 BOM ต้องห้าม (Byte-Exact Artifact Integrity)',
        503,
        { fileName: 'ScannerTimeCli.manifest.json' }
      );
    }
    if (rawManifestBytes.includes(0x0d)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        'SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "ScannerTimeCli.manifest.json" มีอักขระขึ้นบรรทัดใหม่แบบ CRLF (0x0D) แทนที่จะเป็น LF ตามมาตรฐาน Byte-Exact Artifact Integrity',
        503,
        { fileName: 'ScannerTimeCli.manifest.json' }
      );
    }
    rawManifestText = rawManifestBytes.toString('utf8');
    assertNoDuplicateJsonObjectKeys(rawManifestText);
    manifest = JSON.parse(rawManifestText) as ScannerTimeCliManifest;
  } catch (err) {
    if (err instanceof ScannerTimeError) {
      throw err;
    }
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
    manifest.platformTarget !== 'x86' ||
    manifest.selfContained !== false ||
    manifest.peMachineType !== '0x014c' ||
    !manifest.buildProvenance ||
    manifest.buildProvenance.deterministic !== true ||
    manifest.scannerSyncCliPreservedSha256?.toLowerCase() !== PRESERVED_SCANNER_SYNC_CLI_SHA256 ||
    !manifest.runtimeArtifacts ||
    typeof manifest.runtimeArtifacts !== 'object' ||
    !manifest.nativeSdkDependencies ||
    typeof manifest.nativeSdkDependencies !== 'object'
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_MANIFEST_INVALID',
      'โครงสร้างข้อมูลใน ScannerTimeCli.manifest.json ไม่ถูกต้องตามมาตรฐาน SAM-DEV V1.3',
      503
    );
  }

  // Ensure all required runtime artifact entries are explicitly present in manifest
  for (const reqKey of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const spec = manifest.runtimeArtifacts[reqKey];
    if (
      !spec ||
      typeof spec.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(spec.sha256) ||
      typeof spec.sizeBytes !== 'number' ||
      !Number.isInteger(spec.sizeBytes) ||
      spec.sizeBytes <= 0
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_MANIFEST_INVALID',
        `SCANNER_TIME_MANIFEST_INVALID: ข้อมูลของไฟล์บังคับ "${reqKey}" ใน runtimeArtifacts หายไปหรือไม่สมบูรณ์`,
        503,
        { missingOrInvalidArtifactKey: reqKey }
      );
    }
  }

  // Ensure all required native SDK entries are explicitly present in manifest
  for (const reqSdkKey of REQUIRED_NATIVE_SDK_KEYS) {
    const spec = manifest.nativeSdkDependencies[reqSdkKey];
    if (
      !spec ||
      typeof spec.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/i.test(spec.sha256) ||
      typeof spec.sizeBytes !== 'number' ||
      !Number.isInteger(spec.sizeBytes) ||
      spec.sizeBytes <= 0
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_MANIFEST_INVALID',
        `SCANNER_TIME_MANIFEST_INVALID: ข้อมูลของไฟล์บังคับ "${reqSdkKey}" ใน nativeSdkDependencies หายไปหรือไม่สมบูรณ์`,
        503,
        { missingOrInvalidNativeSdkKey: reqSdkKey }
      );
    }
  }

  // 1. Verify Runtime Artifacts (HF241-R01: Strict Raw Byte Size + Raw Byte SHA-256 on ALL runtime artifacts, including .deps.json & .runtimeconfig.json)
  for (const [fileName, spec] of Object.entries(manifest.runtimeArtifacts)) {
    assertSafeArtifactFileName(fileName);
    const filePath = path.join(scannerReaderDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ "${fileName}" ตามที่ระบุใน Manifest`,
        503,
        { missingFile: fileName }
      );
    }

    const stat = fs.statSync(filePath);
    if (stat.size !== spec.sizeBytes) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ขนาดไฟล์ "${fileName}" (${stat.size} bytes) ไม่ตรงกับ Manifest (${spec.sizeBytes} bytes)`,
        503,
        { fileName, actualSize: stat.size, expectedSize: spec.sizeBytes }
      );
    }

    const isBinaryPe =
      fileName.toLowerCase().endsWith('.exe') || fileName.toLowerCase().endsWith('.dll');
    if (isBinaryPe) {
      if (!verifyPeHeader32BitX86(filePath)) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" ไม่ใช่สถาปัตยกรรม 32-bit x86 PE (0x014c)`,
          503,
          { fileName }
        );
      }
    } else if (fileName.toLowerCase().endsWith('.json')) {
      const rawBuf = fs.readFileSync(filePath);
      if (rawBuf.length >= 3 && rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" มี UTF-8 BOM ซึ่งไม่ตรงกับรูปแบบ Canonical UTF-8 (No BOM) + LF`,
          503,
          { fileName }
        );
      }
      if (rawBuf.includes(0x0d)) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" มีอักขระขึ้นบรรทัดใหม่แบบ CRLF (0x0D) แทนที่จะเป็น LF ตามมาตรฐาน Byte-Exact Artifact Integrity`,
          503,
          { fileName }
        );
      }
    }

    const actualRawHash = computeFileSha256(filePath);
    if (actualRawHash !== spec.sha256.toLowerCase()) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ค่า SHA-256 ของไฟล์ "${fileName}" ไม่ตรงกับค่าที่ผ่านการรับรองใน Manifest`,
        503,
        { fileName, actualHash: actualRawHash, expectedHash: spec.sha256 }
      );
    }
  }

  // 2. Verify Native SDK Dependencies & Untouched ScannerSyncCli.exe
  for (const [fileName, spec] of Object.entries(manifest.nativeSdkDependencies)) {
    assertSafeArtifactFileName(fileName);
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
      const expectedProgHash = (
        manifest.buildProvenance.sourceProgramCsSha256 ||
        manifest.buildProvenance.sourceProgramCsNormalizedSha256 ||
        ''
      ).toLowerCase();
      const expectedProjHash = (
        manifest.buildProvenance.sourceCsprojSha256 ||
        manifest.buildProvenance.sourceCsprojNormalizedSha256 ||
        ''
      ).toLowerCase();

      if (actualProgHash !== expectedProgHash || actualProjHash !== expectedProjHash) {
        throw new ScannerTimeError(
          'SCANNER_TIME_PROVENANCE_MISMATCH',
          'SCANNER_TIME_PROVENANCE_MISMATCH: ซอร์สโค้ดของ ScannerTimeCli ไม่ตรงกับ Binary Provenance ที่บันทึกไว้ใน ScannerTimeCli.manifest.json',
          503,
          {
            actualProgHash,
            expectedProgHash,
            actualProjHash,
            expectedProjHash,
          }
        );
      }

      if (manifest.buildProvenance.sourceTreeDigestSha256) {
        const actualTreeDigest = computeScannerTimeCliSourceTreeDigest(programCsPath, csprojPath);
        if (actualTreeDigest !== manifest.buildProvenance.sourceTreeDigestSha256.toLowerCase()) {
          throw new ScannerTimeError(
            'SCANNER_TIME_PROVENANCE_MISMATCH',
            'SCANNER_TIME_PROVENANCE_MISMATCH: ค่า sourceTreeDigestSha256 ของซอร์สโค้ด ScannerTimeCli ไม่ตรงกับที่บันทึกไว้ใน Manifest',
            503,
            {
              actualTreeDigest,
              expectedTreeDigest: manifest.buildProvenance.sourceTreeDigestSha256,
            }
          );
        }
      }
    }

    if (options?.expectedSourceCommitSha) {
      const expectedCommit = options.expectedSourceCommitSha.trim().toLowerCase();
      const manifestCommit = (
        manifest.buildProvenance.sourceCommitSha ||
        manifest.buildProvenance.baseCommitSha ||
        ''
      )
        .trim()
        .toLowerCase();
      if (!manifestCommit || manifestCommit !== expectedCommit) {
        throw new ScannerTimeError(
          'SCANNER_TIME_PROVENANCE_MISMATCH',
          `SCANNER_TIME_PROVENANCE_MISMATCH: sourceCommitSha/baseCommitSha ใน Manifest (${manifestCommit || 'missing'}) ไม่ตรงกับ Commit ที่คาดหวัง (${expectedCommit})`,
          503,
          {
            manifestBaseCommitSha: manifestCommit || null,
            expectedSourceCommitSha: expectedCommit,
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

export function prepareCanonicalScannerTimeCliArtifacts(params: {
  rawPublishDir: string;
  canonicalArtifactDir: string;
}): {
  ok: true;
  canonicalArtifactDir: string;
  preparedFiles: Record<string, { sha256: string; sizeBytes: number; peMachineType: string | null }>;
} {
  const rawDir = path.resolve(params.rawPublishDir);
  const canonicalDir = path.resolve(params.canonicalArtifactDir);
  if (!fs.existsSync(rawDir)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_RUNTIME_INCOMPLETE',
      `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบโฟลเดอร์ผลลัพธ์การ Build (${rawDir})`,
      503
    );
  }
  fs.mkdirSync(canonicalDir, { recursive: true });

  const preparedFiles: Record<
    string,
    { sha256: string; sizeBytes: number; peMachineType: string | null }
  > = {};

  for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const srcPath = path.join(rawDir, fileName);
    if (!fs.existsSync(srcPath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ที่ Build จาก CI "${fileName}" ใน ${rawDir}`,
        503,
        { missingCiFile: fileName }
      );
    }
    const dstPath = path.join(canonicalDir, fileName);
    if (fileName.endsWith('.json')) {
      const rawText = fs.readFileSync(srcPath, 'utf8');
      const normJson = rawText
        .replace(/^\uFEFF/, '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
      assertNoDuplicateJsonObjectKeys(normJson);
      JSON.parse(normJson);
      const outBuf = Buffer.from(normJson, 'utf8');
      if (
        (outBuf.length >= 3 && outBuf[0] === 0xef && outBuf[1] === 0xbb && outBuf[2] === 0xbf) ||
        outBuf.includes(0x0d)
      ) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: การแปลงไฟล์ JSON "${fileName}" เป็น Canonical UTF-8 No BOM + LF ล้มเหลว`,
          503,
          { fileName }
        );
      }
      fs.writeFileSync(dstPath, outBuf);
      preparedFiles[fileName] = {
        sha256: computeFileSha256(dstPath),
        sizeBytes: outBuf.length,
        peMachineType: null,
      };
    } else {
      if (srcPath !== dstPath) {
        fs.copyFileSync(srcPath, dstPath);
      }
      if (!verifyPeHeader32BitX86(dstPath)) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" ไม่ใช่ 32-bit x86 PE (0x014c)`,
          503,
          { fileName }
        );
      }
      const rawSha = computeFileSha256(srcPath);
      const dstSha = computeFileSha256(dstPath);
      if (rawSha !== dstSha) {
        throw new ScannerTimeError(
          'SCANNER_TIME_ARTIFACT_TAMPERED',
          `SCANNER_TIME_ARTIFACT_TAMPERED: ห้ามดัดแปลงไฟล์ไบนารี "${fileName}" ระหว่างการเตรียม Canonical Artifact`,
          503,
          { fileName, rawSha, dstSha }
        );
      }
      const stat = fs.statSync(dstPath);
      preparedFiles[fileName] = {
        sha256: dstSha,
        sizeBytes: stat.size,
        peMachineType: '0x014c',
      };
    }
  }

  return {
    ok: true,
    canonicalArtifactDir: canonicalDir,
    preparedFiles,
  };
}

export function generateScannerTimeCliProvenanceManifest(params: {
  scannerReaderDir?: string;
  ciPublishDir?: string;
  canonicalArtifactDir?: string;
  programCsPath?: string;
  csprojPath?: string;
  sourceCommitSha: string;
  baseCommitSha?: string;
  artifactRole?: 'CI_AUTHORITATIVE_RELEASE_ARTIFACT' | 'DEVELOPMENT_FALLBACK_ONLY';
  workflowRunId?: string;
  workflowRunAttempt?: string;
  workflowName?: string;
  dotnetSdkVersion?: string;
  nodeVersion?: string;
  npmVersion?: string;
  releaseVersion?: string;
  hotfixId?: string;
  buildProvenanceOutputPath?: string;
}): {
  manifest: ScannerTimeCliManifest;
  provenance: ScannerTimeCliBuildProvenance;
  manifestPath: string;
  provenancePath: string | null;
  canonicalArtifactDir: string | null;
} {
  const cfg = loadConfig();
  const scannerReaderDir =
    params.scannerReaderDir || path.dirname(cfg.scanner.timeCliExePath);
  const cleanCommit = String(params.sourceCommitSha || '').trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(cleanCommit)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_INVALID_COMMIT',
      `SCANNER_TIME_PROVENANCE_INVALID_COMMIT: ค่า sourceCommitSha ต้องเป็นเลขฐานสิบหก 40 ตัวอักษร (พบ "${params.sourceCommitSha}")`,
      500
    );
  }

  let cleanBaseCommit = '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49';
  if (params.baseCommitSha !== undefined && String(params.baseCommitSha).trim() !== '') {
    const candidateBase = String(params.baseCommitSha).trim().toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(candidateBase)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_PROVENANCE_INVALID_COMMIT',
        `SCANNER_TIME_PROVENANCE_INVALID_COMMIT: ค่า baseCommitSha ต้องเป็นเลขฐานสิบหก 40 ตัวอักษร (พบ "${params.baseCommitSha}")`,
        500
      );
    }
    cleanBaseCommit = candidateBase;
  }

  let resolvedCanonicalDir: string | null = params.canonicalArtifactDir
    ? path.resolve(params.canonicalArtifactDir)
    : null;

  if (params.ciPublishDir) {
    const prepTargetDir = resolvedCanonicalDir || scannerReaderDir;
    prepareCanonicalScannerTimeCliArtifacts({
      rawPublishDir: params.ciPublishDir,
      canonicalArtifactDir: prepTargetDir,
    });
    if (prepTargetDir !== path.resolve(scannerReaderDir)) {
      for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
        fs.copyFileSync(
          path.join(prepTargetDir, fileName),
          path.join(scannerReaderDir, fileName)
        );
      }
    }
  } else if (resolvedCanonicalDir && resolvedCanonicalDir !== path.resolve(scannerReaderDir)) {
    prepareCanonicalScannerTimeCliArtifacts({
      rawPublishDir: scannerReaderDir,
      canonicalArtifactDir: resolvedCanonicalDir,
    });
    for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
      fs.copyFileSync(
        path.join(resolvedCanonicalDir, fileName),
        path.join(scannerReaderDir, fileName)
      );
    }
  }

  const repoRoot = path.dirname(scannerReaderDir);
  const programCsPath =
    params.programCsPath || path.join(repoRoot, 'ScannerTimeCli', 'Program.cs');
  const csprojPath =
    params.csprojPath || path.join(repoRoot, 'ScannerTimeCli', 'ScannerTimeCli.csproj');
  const progHash = computeNormalizedTextSha256(programCsPath);
  const projHash = computeNormalizedTextSha256(csprojPath);
  const treeDigest = computeScannerTimeCliSourceTreeDigest(programCsPath, csprojPath);

  const runtimeArtifacts: ScannerTimeCliManifest['runtimeArtifacts'] = {};
  for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const filePath = path.join(scannerReaderDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ "${fileName}" ใน ${scannerReaderDir}`,
        503
      );
    }
    const isPe = fileName.endsWith('.exe') || fileName.endsWith('.dll');
    if (isPe && !verifyPeHeader32BitX86(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ "${fileName}" ไม่ใช่ 32-bit x86 PE (0x014c)`,
        503
      );
    }
    const stat = fs.statSync(filePath);
    runtimeArtifacts[fileName] = {
      sha256: computeFileSha256(filePath),
      sizeBytes: stat.size,
      peMachineType: isPe ? '0x014c' : null,
    };
  }

  const allNativeSdkFiles = [
    'ScannerSyncCli.exe',
    'ScannerSyncCli.dll',
    'FK623Attend.dll',
    'FKAttend.dll',
    'FKPwdEncDec.dll',
    'FKViaDev.dll',
    'LFWViaDev.dll',
    'FpDataConv.dll',
    'FaceDataConv.dll',
    'UniversalOfflineSDK.dll',
    'Interop.RealSvrOcxTcpLib.dll',
  ];
  const nativeSdkDependencies: ScannerTimeCliManifest['nativeSdkDependencies'] = {};
  for (const fileName of allNativeSdkFiles) {
    const filePath = path.join(scannerReaderDir, fileName);
    if (!fs.existsSync(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_RUNTIME_INCOMPLETE',
        `SCANNER_TIME_RUNTIME_INCOMPLETE: ไม่พบไฟล์ Native SDK "${fileName}" ใน ${scannerReaderDir}`,
        503
      );
    }
    if (!verifyPeHeader32BitX86(filePath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_ARTIFACT_TAMPERED',
        `SCANNER_TIME_ARTIFACT_TAMPERED: ไฟล์ Native SDK "${fileName}" ไม่ใช่ 32-bit x86 PE (0x014c)`,
        503
      );
    }
    const stat = fs.statSync(filePath);
    const sha256 = computeFileSha256(filePath);
    if (fileName === 'ScannerSyncCli.exe' && sha256 !== PRESERVED_SCANNER_SYNC_CLI_SHA256) {
      throw new ScannerTimeError(
        'SCANNER_SYNC_CLI_TAMPERED',
        `SCANNER_SYNC_CLI_TAMPERED: ค่า SHA-256 ของ ScannerSyncCli.exe (${sha256}) ไม่ตรงกับค่าที่อนุรักษ์ไว้ (${PRESERVED_SCANNER_SYNC_CLI_SHA256})`,
        503
      );
    }
    nativeSdkDependencies[fileName] = {
      sha256,
      sizeBytes: stat.size,
      peMachineType: '0x014c',
    };
  }

  const artifactRole = params.artifactRole || 'CI_AUTHORITATIVE_RELEASE_ARTIFACT';
  const releaseVersion = params.releaseVersion || 'v2.1.19-hf24.3.1';
  const hotfixId = params.hotfixId || 'HOTFIX #24.3.1 FINAL';
  const workflowRunId =
    params.workflowRunId || process.env.GITHUB_RUN_ID || 'local-ci-simulation';
  const workflowRunAttempt =
    params.workflowRunAttempt || process.env.GITHUB_RUN_ATTEMPT || '1';
  const workflowName =
    params.workflowName || process.env.GITHUB_WORKFLOW || 'Sam_Att V2 Standalone CI';
  const buildTimestampUtc = new Date().toISOString();
  const nodeVersion = (params.nodeVersion || process.version).replace(/^v/, '');
  const npmVersion = params.npmVersion || '11.20.0';
  const dotnetSdkVersion = params.dotnetSdkVersion || '10.0.404';

  const manifest: ScannerTimeCliManifest = {
    schemaVersion: 1,
    releaseVersion,
    hotfixId,
    standard: 'SAM-DEV V1.3 FINAL EDITION',
    artifactRole,
    targetFramework: 'net10.0',
    runtimeIdentifier: 'win-x86',
    platformTarget: 'x86',
    selfContained: false,
    peMachineType: '0x014c',
    buildProvenance: {
      builder: 'dotnet publish -c Release -r win-x86 --no-self-contained',
      artifactRole,
      sourceRepository: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone',
      sourceCommitSha: cleanCommit,
      baseCommitSha: cleanBaseCommit,
      sourceTreeDigestSha256: treeDigest,
      workflowRunId,
      workflowRunAttempt,
      workflowName,
      buildTimestampUtc,
      nodeVersion,
      npmVersion,
      dotnetSdkVersion,
      configuration: 'Release',
      deterministic: true,
      continuousIntegrationBuild: true,
      pathMap: '/ScannerTimeCli',
      debugType: 'none',
      lineEndings: 'LF',
      sourceProgramCsSha256: progHash,
      sourceCsprojSha256: projHash,
      sourceProgramCsNormalizedSha256: progHash,
      sourceCsprojNormalizedSha256: projHash,
    },
    scannerSyncCliPreservedSha256: PRESERVED_SCANNER_SYNC_CLI_SHA256,
    runtimeArtifacts,
    nativeSdkDependencies,
  };

  const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
  const manifestJson = `${JSON.stringify(manifest, null, 2).replace(/\r\n/g, '\n')}\n`;
  fs.writeFileSync(manifestPath, Buffer.from(manifestJson, 'utf8'));

  if (resolvedCanonicalDir && resolvedCanonicalDir !== path.resolve(scannerReaderDir)) {
    fs.writeFileSync(
      path.join(resolvedCanonicalDir, 'ScannerTimeCli.manifest.json'),
      Buffer.from(manifestJson, 'utf8')
    );
  }

  const provenance: ScannerTimeCliBuildProvenance = {
    schemaVersion: 1,
    releaseVersion,
    hotfixId,
    standard: 'SAM-DEV V1.3 FINAL EDITION',
    artifactRole,
    sourceRepository: 'https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone',
    sourceCommitSha: cleanCommit,
    sourceTreeDigestSha256: treeDigest,
    workflowRunId,
    workflowRunAttempt,
    workflowName,
    buildTimestampUtc,
    nodeVersion,
    npmVersion,
    dotnetSdkVersion,
    targetFramework: 'net10.0',
    runtimeIdentifier: 'win-x86',
    buildConfiguration: 'Release',
    artifactFiles: runtimeArtifacts,
    nativeSdkFiles: nativeSdkDependencies,
  };

  let provenancePath: string | null = null;
  if (params.buildProvenanceOutputPath) {
    provenancePath = path.resolve(params.buildProvenanceOutputPath);
    fs.mkdirSync(path.dirname(provenancePath), { recursive: true });
    const provJson = `${JSON.stringify(provenance, null, 2).replace(/\r\n/g, '\n')}\n`;
    fs.writeFileSync(provenancePath, Buffer.from(provJson, 'utf8'));
  }

  return {
    manifest,
    provenance,
    manifestPath,
    provenancePath,
    canonicalArtifactDir: resolvedCanonicalDir,
  };
}

export function verifyScannerTimeCliBuildProvenance(params: {
  scannerReaderDir?: string;
  buildProvenancePath: string;
  expectedSourceCommitSha?: string;
  requireCiAuthoritativeRole?: boolean;
}): {
  ok: true;
  provenance: ScannerTimeCliBuildProvenance;
  manifest: ScannerTimeCliManifest;
} {
  const cfg = loadConfig();
  const scannerReaderDir =
    params.scannerReaderDir || path.dirname(cfg.scanner.timeCliExePath);
  const exePath = path.join(scannerReaderDir, 'ScannerTimeCli.exe');
  const integrity = verifyScannerTimeCliRuntimeIntegrity({
    exePath,
    expectedSourceCommitSha: params.expectedSourceCommitSha,
  });

  if (!fs.existsSync(params.buildProvenancePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_MISSING',
      `SCANNER_TIME_PROVENANCE_MISSING: ไม่พบไฟล์ build-provenance.json ที่ "${params.buildProvenancePath}"`,
      503
    );
  }

  const rawProv = fs.readFileSync(params.buildProvenancePath, 'utf8');
  assertNoDuplicateJsonObjectKeys(rawProv);
  let provenance: ScannerTimeCliBuildProvenance;
  try {
    provenance = JSON.parse(rawProv) as ScannerTimeCliBuildProvenance;
  } catch {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_INVALID',
      'SCANNER_TIME_PROVENANCE_INVALID: ไฟล์ build-provenance.json ไม่ใช่รูปแบบ JSON ที่ถูกต้อง',
      503
    );
  }

  if (
    !provenance ||
    provenance.schemaVersion !== 1 ||
    !provenance.sourceRepository ||
    !provenance.sourceCommitSha ||
    !/^[0-9a-f]{40}$/i.test(provenance.sourceCommitSha) ||
    !provenance.sourceTreeDigestSha256 ||
    !/^[0-9a-f]{64}$/i.test(provenance.sourceTreeDigestSha256) ||
    !provenance.workflowRunId ||
    !provenance.workflowRunAttempt ||
    !provenance.workflowName ||
    !provenance.buildTimestampUtc ||
    !provenance.nodeVersion ||
    !provenance.npmVersion ||
    !provenance.dotnetSdkVersion ||
    provenance.targetFramework !== 'net10.0' ||
    provenance.runtimeIdentifier !== 'win-x86' ||
    provenance.buildConfiguration !== 'Release' ||
    !provenance.artifactFiles ||
    typeof provenance.artifactFiles !== 'object' ||
    !provenance.nativeSdkFiles ||
    typeof provenance.nativeSdkFiles !== 'object'
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_INVALID',
      'SCANNER_TIME_PROVENANCE_INVALID: ข้อมูลบังคับใน build-provenance.json ไม่ครบถ้วนหรือไม่ถูกต้องตามมาตรฐาน SAM-DEV V1.3',
      503
    );
  }

  if (
    params.requireCiAuthoritativeRole &&
    provenance.artifactRole !== 'CI_AUTHORITATIVE_RELEASE_ARTIFACT'
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_ROLE_MISMATCH',
      `SCANNER_TIME_PROVENANCE_ROLE_MISMATCH: Release Artifact ต้องมีสถานะ CI_AUTHORITATIVE_RELEASE_ARTIFACT เท่านั้น (พบ "${String(provenance.artifactRole)}")`,
      503
    );
  }

  if (params.expectedSourceCommitSha) {
    const exp = params.expectedSourceCommitSha.trim().toLowerCase();
    if (provenance.sourceCommitSha.trim().toLowerCase() !== exp) {
      throw new ScannerTimeError(
        'SCANNER_TIME_PROVENANCE_MISMATCH',
        `SCANNER_TIME_PROVENANCE_MISMATCH: sourceCommitSha ใน build-provenance.json (${provenance.sourceCommitSha}) ไม่ตรงกับ Commit ที่คาดหวัง (${exp})`,
        503
      );
    }
  }

  const manifestCommit = (
    integrity.manifest.buildProvenance.sourceCommitSha ||
    integrity.manifest.buildProvenance.baseCommitSha ||
    ''
  )
    .trim()
    .toLowerCase();
  if (
    manifestCommit !== provenance.sourceCommitSha.trim().toLowerCase() ||
    (integrity.manifest.buildProvenance.sourceTreeDigestSha256 || '').toLowerCase() !==
      provenance.sourceTreeDigestSha256.trim().toLowerCase()
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_PROVENANCE_MISMATCH',
      'SCANNER_TIME_PROVENANCE_MISMATCH: ข้อมูล sourceCommitSha หรือ sourceTreeDigestSha256 ใน build-provenance.json ไม่ตรงกับ ScannerTimeCli.manifest.json',
      503
    );
  }

  for (const key of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const provSpec = provenance.artifactFiles[key];
    const manSpec = integrity.manifest.runtimeArtifacts[key];
    if (
      !provSpec ||
      !manSpec ||
      provSpec.sha256.toLowerCase() !== manSpec.sha256.toLowerCase() ||
      provSpec.sizeBytes !== manSpec.sizeBytes
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_PROVENANCE_MISMATCH',
        `SCANNER_TIME_PROVENANCE_MISMATCH: ข้อมูลไฟล์ "${key}" ใน build-provenance.json ไม่ตรงกับ ScannerTimeCli.manifest.json และไฟล์จริง`,
        503,
        { fileName: key }
      );
    }
  }

  for (const key of REQUIRED_NATIVE_SDK_KEYS) {
    const provSpec = provenance.nativeSdkFiles[key];
    const manSpec = integrity.manifest.nativeSdkDependencies[key];
    if (
      !provSpec ||
      !manSpec ||
      provSpec.sha256.toLowerCase() !== manSpec.sha256.toLowerCase() ||
      provSpec.sizeBytes !== manSpec.sizeBytes
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_PROVENANCE_MISMATCH',
        `SCANNER_TIME_PROVENANCE_MISMATCH: ข้อมูลไฟล์ Native SDK "${key}" ใน build-provenance.json ไม่ตรงกับ ScannerTimeCli.manifest.json`,
        503,
        { fileName: key }
      );
    }
  }

  return {
    ok: true,
    provenance,
    manifest: integrity.manifest,
  };
}

/**
 * Module 01, 02 & 05 (HF241-R05, HF242-R01 & HF243-R02): ตรวจสอบความสอดคล้องแบบ Byte-Exact 100% ระหว่างชุดไฟล์ Canonical Artifact
 * ที่เตรียมจาก `dotnet publish` ใน CI กับชุดไฟล์ที่อยู่ใน `ScannerReader/` และ `ScannerTimeCli.manifest.json`
 */
export function verifyCiBuildCorrespondenceWithDeploymentArtifacts(params: {
  scannerReaderDir?: string;
  ciPublishDir?: string;
  canonicalArtifactDir?: string;
}): {
  ok: true;
  verifiedFiles: string[];
} {
  const cfg = loadConfig();
  const resolvedScannerReaderDir =
    params.scannerReaderDir || path.dirname(cfg.scanner.timeCliExePath);
  const referenceDir = params.canonicalArtifactDir || params.ciPublishDir;
  if (!referenceDir) {
    throw new ScannerTimeError(
      'SCANNER_TIME_CI_BUILD_MISMATCH',
      'SCANNER_TIME_CI_BUILD_MISMATCH: ต้องระบุ canonicalArtifactDir หรือ ciPublishDir สำหรับตรวจสอบความสอดคล้องของไฟล์',
      503
    );
  }
  const verifiedFiles: string[] = [];
  for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const deployedPath = path.join(resolvedScannerReaderDir, fileName);
    const ciBuiltPath = path.join(referenceDir, fileName);
    if (!fs.existsSync(deployedPath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_CI_BUILD_MISMATCH',
        `SCANNER_TIME_CI_BUILD_MISMATCH: ไม่พบไฟล์ "${fileName}" ในโฟลเดอร์ ScannerReader (${resolvedScannerReaderDir})`,
        503,
        { missingDeployedFile: fileName }
      );
    }
    if (!fs.existsSync(ciBuiltPath)) {
      throw new ScannerTimeError(
        'SCANNER_TIME_CI_BUILD_MISMATCH',
        `SCANNER_TIME_CI_BUILD_MISMATCH: ไม่พบไฟล์ "${fileName}" ในโฟลเดอร์ Canonical/CI Build (${referenceDir})`,
        503,
        { missingCiFile: fileName }
      );
    }

    const deployedBuf = fs.readFileSync(deployedPath);
    const ciBuiltBuf = fs.readFileSync(ciBuiltPath);

    if (fileName.endsWith('.json')) {
      if (
        (ciBuiltBuf.length >= 3 &&
          ciBuiltBuf[0] === 0xef &&
          ciBuiltBuf[1] === 0xbb &&
          ciBuiltBuf[2] === 0xbf) ||
        ciBuiltBuf.includes(0x0d) ||
        (deployedBuf.length >= 3 &&
          deployedBuf[0] === 0xef &&
          deployedBuf[1] === 0xbb &&
          deployedBuf[2] === 0xbf) ||
        deployedBuf.includes(0x0d)
      ) {
        throw new ScannerTimeError(
          'SCANNER_TIME_CI_BUILD_MISMATCH',
          `SCANNER_TIME_CI_BUILD_MISMATCH: ไฟล์ "${fileName}" ยังไม่ถูก Normalize เป็น UTF-8 No BOM + LF`,
          503,
          { fileName }
        );
      }
    }

    const deployedHash = crypto
      .createHash('sha256')
      .update(deployedBuf)
      .digest('hex')
      .toLowerCase();
    const ciBuiltHash = crypto
      .createHash('sha256')
      .update(ciBuiltBuf)
      .digest('hex')
      .toLowerCase();

    if (
      deployedBuf.length !== ciBuiltBuf.length ||
      deployedHash !== ciBuiltHash ||
      !deployedBuf.equals(ciBuiltBuf)
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_CI_BUILD_MISMATCH',
        `SCANNER_TIME_CI_BUILD_MISMATCH: ไฟล์ "${fileName}" ใน Canonical/CI Build (${ciBuiltBuf.length} bytes, sha256=${ciBuiltHash}) ไม่ตรงกับไฟล์ใน ScannerReader (${deployedBuf.length} bytes, sha256=${deployedHash})`,
        503,
        {
          fileName,
          ciSizeBytes: ciBuiltBuf.length,
          deployedSizeBytes: deployedBuf.length,
          ciSha256: ciBuiltHash,
          deployedSha256: deployedHash,
        }
      );
    }
    verifiedFiles.push(fileName);
  }

  const exePath = path.join(resolvedScannerReaderDir, 'ScannerTimeCli.exe');
  const integrity = verifyScannerTimeCliRuntimeIntegrity({ exePath });
  for (const fileName of REQUIRED_RUNTIME_ARTIFACT_KEYS) {
    const ciBuiltPath = path.join(referenceDir, fileName);
    const ciBuiltBuf = fs.readFileSync(ciBuiltPath);
    const ciBuiltHash = crypto
      .createHash('sha256')
      .update(ciBuiltBuf)
      .digest('hex')
      .toLowerCase();
    const manifestSpec = integrity.manifest.runtimeArtifacts[fileName];
    if (
      ciBuiltHash !== manifestSpec.sha256.toLowerCase() ||
      ciBuiltBuf.length !== manifestSpec.sizeBytes
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_CI_BUILD_MISMATCH',
        `SCANNER_TIME_CI_BUILD_MISMATCH: ไฟล์ "${fileName}" ใน Canonical/CI Build ไม่ตรงกับค่าที่บันทึกใน ScannerTimeCli.manifest.json`,
        503,
        { fileName }
      );
    }
  }

  return {
    ok: true,
    verifiedFiles,
  };
}

/**
 * Module 04 (HF241-R04): ตรวจสอบการติดตั้ง 32-bit .NET 10 x86 Runtime บน Windows
 * ห้าม fallback ไปใช้ 64-bit `C:\Program Files\dotnet\dotnet.exe` เด็ดขาดบน Windows
 */
export function detectWindowsX86DotnetRuntime(options?: {
  platformOverride?: string;
  customDotnetX86Path?: string;
  programFilesX86Dir?: string;
}): {
  ok: true;
  dotnetX86ExePath: string;
  dotnetRootX86Dir: string;
  is32BitPeVerified: boolean;
} {
  const platform = options?.platformOverride || os.platform();
  const baseProgFilesX86 =
    options?.programFilesX86Dir ||
    process.env['ProgramFiles(x86)'] ||
    'C:\\Program Files (x86)';
  const candidatePath =
    options?.customDotnetX86Path ||
    process.env.SAM_ATT_DOTNET_X86_PATH?.trim() ||
    (platform === 'win32'
      ? path.win32.join(baseProgFilesX86, 'dotnet', 'dotnet.exe')
      : path.join(baseProgFilesX86, 'dotnet', 'dotnet.exe'));

  // Reject any path pointing to 64-bit Program Files (without "(x86)") when on Windows without custom test override
  if (
    platform === 'win32' &&
    !options?.customDotnetX86Path &&
    /\\Program Files\\dotnet\\dotnet\.exe$/i.test(candidatePath)
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_X86_RUNTIME_MISSING',
      'SCANNER_TIME_X86_RUNTIME_MISSING: ไม่อนุญาตให้ใช้ 64-bit dotnet.exe (C:\\Program Files\\dotnet) สำหรับรัน ScannerTimeCli.exe (win-x86)',
      503,
      { rejectedPath: candidatePath }
    );
  }

  if (!fs.existsSync(candidatePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_X86_RUNTIME_MISSING',
      `SCANNER_TIME_X86_RUNTIME_MISSING: ไม่พบ 32-bit .NET 10 x86 Runtime ที่ "${candidatePath}" กรุณาติดตั้ง .NET 10 x86 Runtime`,
      503,
      { expectedPath: candidatePath }
    );
  }

  if (!verifyPeHeader32BitX86(candidatePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_X86_RUNTIME_INVALID_ARCH',
      `SCANNER_TIME_X86_RUNTIME_INVALID_ARCH: ไฟล์ Runtime "${candidatePath}" ไม่ใช่สถาปัตยกรรม 32-bit x86 PE (0x014c)`,
      503,
      { candidatePath }
    );
  }

  return {
    ok: true,
    dotnetX86ExePath: candidatePath,
    dotnetRootX86Dir: path.dirname(candidatePath),
    is32BitPeVerified: true,
  };
}

function resolveDotnetHostForNonWindowsSandbox(): string | null {
  const candidates = [
    process.env.SAM_ATT_DOTNET_HOST_PATH?.trim() || '',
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
  skipParentChildRegistration?: boolean;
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

  let windowsDotnetRootX86: string | null = null;
  const spawnTarget = (() => {
    if (os.platform() === 'win32') {
      // On Windows, NEVER fall back to 64-bit dotnet.exe! Always verify 32-bit x86 runtime and invoke ScannerTimeCli.exe directly.
      const x86Runtime = detectWindowsX86DotnetRuntime();
      windowsDotnetRootX86 = x86Runtime.dotnetRootX86Dir;
      return { cmd: exePath, args: params.args };
    }
    const dotnetHost = resolveDotnetHostForNonWindowsSandbox();
    if (dotnetHost) {
      return { cmd: dotnetHost, args: [dllPath, ...params.args] };
    }
    return { cmd: exePath, args: params.args };
  })();

  const defaultLockDir =
    process.env.SAM_ATT_SCANNER_LOCK_DIR ||
    (customCrossProcessLockDirForTests
      ? path.resolve(customCrossProcessLockDirForTests)
      : computeTrustedCanonicalScannerLockDir(exePath));

  return new Promise((resolve, reject) => {
    let settled = false;
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_NOLOGO: '1',
      SAM_ATT_SCANNER_LOCK_DIR: defaultLockDir,
      ...(customCrossProcessLockDirForTests ? { SAM_ATT_ALLOW_TEST_LOCK_DIR: 'true' } : {}),
      ...(windowsDotnetRootX86
        ? {
            'DOTNET_ROOT(x86)': windowsDotnetRootX86,
            DOTNET_ROOT_X86: windowsDotnetRootX86,
          }
        : {}),
      ...(params.envOverrides || {}),
    };

    const child = spawn(spawnTarget.cmd, spawnTarget.args, {
      cwd: scannerDir,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: childEnv,
    });

    // If the parent process holds an active lock matching SAM_ATT_LOCK_OWNERSHIP_TOKEN, register child.pid immediately
    const ownershipTokenInEnv = childEnv.SAM_ATT_LOCK_OWNERSHIP_TOKEN;
    if (
      !params.skipParentChildRegistration &&
      typeof child.pid === 'number' &&
      child.pid > 0 &&
      ownershipTokenInEnv
    ) {
      for (const [lockKey, entry] of activeDeviceLocks.entries()) {
        if (entry.lockOwnershipToken === ownershipTokenInEnv) {
          try {
            registerScannerLockChildProcess(lockKey, child.pid, {
              additionalAllowedChildPids: entry.allowedChildPids
                ? [...entry.allowedChildPids, child.pid]
                : [child.pid],
            });
          } catch {
            // If test intentionally injected a fault or has no lock, let CLI fail closed
          }
        }
      }
    }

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

export function validateSmokeTestOutputContract(
  parsed: ScannerTimeCliJsonOutput,
  exitCode: number | null,
  options?: { requireStrictX86ProcessArchitecture?: boolean }
): void {
  const requireStrictX86 =
    options?.requireStrictX86ProcessArchitecture !== undefined
      ? options.requireStrictX86ProcessArchitecture
      : os.platform() === 'win32';

  if (
    exitCode !== 0 ||
    !parsed.ok ||
    parsed.mode !== 'SmokeTest' ||
    parsed.targetArchitecture !== 'x86' ||
    parsed.sdkDependenciesVerified !== true ||
    parsed.nativeSdkLoadVerified === false
  ) {
    throw new ScannerTimeError(
      'SCANNER_TIME_SMOKE_TEST_FAILED',
      `SCANNER_TIME_SMOKE_TEST_FAILED: การทดสอบ Runtime Smoke Test ของ ScannerTimeCli ล้มเหลว (exitCode=${String(exitCode)}, error=${parsed.errorCode || 'UNKNOWN'})`,
      503,
      { exitCode, parsed }
    );
  }

  if (requireStrictX86) {
    if (
      String(parsed.processArchitecture || '').toLowerCase() !== 'x86' ||
      parsed.pointerSizeBits !== 32
    ) {
      throw new ScannerTimeError(
        'SCANNER_TIME_SMOKE_TEST_ARCHITECTURE_MISMATCH',
        `SCANNER_TIME_SMOKE_TEST_ARCHITECTURE_MISMATCH: โปรเซส ScannerTimeCli.exe ไม่ได้รันภายใต้สถาปัตยกรรม 32-bit x86 (พบ processArchitecture=${String(parsed.processArchitecture)}, pointerSizeBits=${String(parsed.pointerSizeBits)})`,
        503,
        {
          processArchitecture: parsed.processArchitecture ?? null,
          pointerSizeBits: parsed.pointerSizeBits ?? null,
        }
      );
    }
  }
}

export async function runScannerTimeCliRuntimeSmokeTest(options?: {
  exePath?: string;
  flag?: '--version' | '--help' | '--smoke-test';
  requireStrictX86ProcessArchitecture?: boolean;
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

  validateSmokeTestOutputContract(res.parsed, res.exitCode, {
    requireStrictX86ProcessArchitecture: options?.requireStrictX86ProcessArchitecture,
  });

  return {
    ok: true,
    exitCode: res.exitCode!,
    output: res.parsed,
    manifest: integrity.manifest,
  };
}

// ============================================================================
// 4B. Module 05 (HF242-R05): Service Identity Boundary Inspection
// ============================================================================

export interface ScannerServiceIdentityBoundaryReport {
  samAttServiceName: string;
  cohostedServiceName: string;
  samAttServiceAccount: string;
  cohostedServiceAccount: string;
  sharedServiceIdentityDetected: boolean;
  serviceSidIsolationEnabled: boolean;
  isolationLevel:
    | 'DEDICATED_ACCOUNT_ISOLATED'
    | 'SERVICE_SID_ISOLATED'
    | 'SHARED_NETWORK_SERVICE_BOUNDARY';
  strictIsolationRequired: boolean;
  allowedForTimeSync: boolean;
  boundaryControls: string[];
  advisoryMessageTh: string;
}

export function evaluateScannerServiceIdentityBoundary(options?: {
  samAttServiceAccount?: string;
  cohostedServiceAccount?: string;
  serviceSidIsolationEnabled?: boolean;
  requireStrictServiceIsolation?: boolean;
}): ScannerServiceIdentityBoundaryReport {
  const samAttAccount = (
    options?.samAttServiceAccount ||
    process.env.SAM_ATT_SERVICE_ACCOUNT ||
    'NT AUTHORITY\\NetworkService'
  ).trim();
  const cohostedAccount = (
    options?.cohostedServiceAccount ||
    process.env.SAM_ATT_COHOSTED_SERVICE_ACCOUNT ||
    'NT AUTHORITY\\NetworkService'
  ).trim();
  const serviceSidIsolationEnabled =
    options?.serviceSidIsolationEnabled !== undefined
      ? options.serviceSidIsolationEnabled
      : process.env.SAM_ATT_SERVICE_SID_ISOLATION === 'true';
  const strictIsolationRequired =
    options?.requireStrictServiceIsolation !== undefined
      ? options.requireStrictServiceIsolation
      : process.env.SAM_ATT_REQUIRE_STRICT_SERVICE_ISOLATION === 'true';

  const normalizedSamAtt = samAttAccount.toLowerCase();
  const normalizedCohosted = cohostedAccount.toLowerCase();
  const sharedServiceIdentityDetected = normalizedSamAtt === normalizedCohosted;

  let isolationLevel: ScannerServiceIdentityBoundaryReport['isolationLevel'] =
    'DEDICATED_ACCOUNT_ISOLATED';
  if (sharedServiceIdentityDetected) {
    isolationLevel = serviceSidIsolationEnabled
      ? 'SERVICE_SID_ISOLATED'
      : 'SHARED_NETWORK_SERVICE_BOUNDARY';
  }

  const allowedForTimeSync =
    !strictIsolationRequired ||
    !sharedServiceIdentityDetected ||
    serviceSidIsolationEnabled;

  const boundaryControls = [
    'PARENT_PID_AND_START_TIME_OWNERSHIP_BINDING',
    'MANDATORY_CHILD_PID_LOCK_REGISTRATION',
    'LOCK_FILE_BOUND_TICKET_HMAC_KEY_SHA256',
    'ATOMIC_SINGLE_USE_FILE_MOVE_CLAIM',
    'CANONICAL_STATE_DIR_NTFS_ACL',
  ];

  const advisoryMessageTh = !sharedServiceIdentityDetected
    ? `บริการ SamAttV2Standalone (${samAttAccount}) แยกบัญชีผู้ใช้งานออกจาก ProcurementStandalone (${cohostedAccount}) อย่างสมบูรณ์`
    : serviceSidIsolationEnabled
      ? `บริการ SamAttV2Standalone ใช้บัญชี ${samAttAccount} ร่วมกับ ProcurementStandalone แต่เปิดใช้งาน Windows Service SID Isolation (NT SERVICE\\SamAttV2Standalone) แล้ว`
      : `บริการ SamAttV2Standalone และ ProcurementStandalone ใช้บัญชี ${samAttAccount} ร่วมกัน ระบบบังคับใช้การผูกความเป็นเจ้าของโปรเซส (Parent PID + Child PID + Lock-Bound Ticket HMAC Digest) เพื่อป้องกันการปลอมแปลงตั๋วข้ามโปรเซส ทั้งนี้หากต้องการแยกสิทธิ์ระดับ OS อย่างสมบูรณ์ แนะนำให้กำหนด Service SID (sc.exe sidtype SamAttV2Standalone unrestricted) หรือใช้ Dedicated Service Account`;

  if (!allowedForTimeSync) {
    throw new ScannerTimeError(
      'SCANNER_SERVICE_IDENTITY_ISOLATION_REQUIRED',
      `SCANNER_SERVICE_IDENTITY_ISOLATION_REQUIRED: ระบบกำหนดให้บังคับใช้การแยกบัญชี Windows Service อย่างเคร่งครัด (SAM_ATT_REQUIRE_STRICT_SERVICE_ISOLATION=true) แต่ตรวจพบว่า SamAttV2Standalone และ ProcurementStandalone ยังใช้บัญชี "${samAttAccount}" ร่วมกันโดยไม่ได้เปิดใช้ Service SID Isolation`,
      403,
      {
        samAttServiceAccount: samAttAccount,
        cohostedServiceAccount: cohostedAccount,
        sharedServiceIdentityDetected,
        serviceSidIsolationEnabled,
        isolationLevel,
      }
    );
  }

  return {
    samAttServiceName: 'SamAttV2Standalone',
    cohostedServiceName: 'ProcurementStandalone',
    samAttServiceAccount: samAttAccount,
    cohostedServiceAccount: cohostedAccount,
    sharedServiceIdentityDetected,
    serviceSidIsolationEnabled,
    isolationLevel,
    strictIsolationRequired,
    allowedForTimeSync,
    boundaryControls,
    advisoryMessageTh,
  };
}

// ============================================================================
// 5. Module 01, 02, 03, 04 & 06: Safe ScannerTimeCli.exe Runner & Lifecycle Control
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
  if (runner !== null) {
    assertTestHookAllowedInIsolatedTestOnly('setScannerTimeCliRunnerForTests');
  }
  customCliProcessRunnerForTests = runner;
}

export function setScannerTimeCliSpawnFactoryForTests(
  factory: ScannerTimeCliSpawnFactory | null
): void {
  if (factory !== null) {
    assertTestHookAllowedInIsolatedTestOnly('setScannerTimeCliSpawnFactoryForTests');
  }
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
    const validatedLockDir = validateAndResolveCanonicalScannerLockDir({
      cliLockDirArg: String(params.lockDir),
      allowTestOverride:
        Boolean(customCrossProcessLockDirForTests) ||
        process.env.SAM_ATT_ALLOW_TEST_LOCK_DIR === 'true',
    });
    args.push('--lock-dir', validatedLockDir);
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
    processArchitecture: obj.processArchitecture ? String(obj.processArchitecture) : null,
    pointerSizeBits:
      typeof obj.pointerSizeBits === 'number' && Number.isFinite(obj.pointerSizeBits)
        ? Number(obj.pointerSizeBits)
        : null,
    sdkDependenciesVerified:
      typeof obj.sdkDependenciesVerified === 'boolean' ? obj.sdkDependenciesVerified : null,
    nativeSdkLoadVerified:
      typeof obj.nativeSdkLoadVerified === 'boolean' ? obj.nativeSdkLoadVerified : null,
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

export interface BackendSyncTimeAuthTicketPayload {
  schemaVersion: number;
  requestId: string;
  machineNo: number;
  ipAddress: string;
  port: number;
  authorizedOperation: string;
  authorizedBackendInvocation: boolean;
  issuerPid: number;
  issuerStartTimeEpochMs: number;
  issuerLinuxStartTicks: string | null;
  lockId: string;
  lockOwnershipTokenSha256: string;
  serverTimeTrusted: boolean;
  serverTimeTrustCheckedAtEpochMs: number;
  issuedAtEpochMs: number;
  expiresAtEpochMs: number;
  allowBackwardAdjustment: boolean;
  confirmedBackwardOffsetSeconds: number | null;
  maxBackwardDriftDeltaSeconds: number;
  tokenSha256: string;
  hmacSha256: string;
}

export function buildSyncTimeTicketCanonicalPayload(
  ticket: Omit<BackendSyncTimeAuthTicketPayload, 'hmacSha256'>
): string {
  const confirmedStr =
    typeof ticket.confirmedBackwardOffsetSeconds === 'number' &&
    Number.isFinite(ticket.confirmedBackwardOffsetSeconds)
      ? String(Math.round(ticket.confirmedBackwardOffsetSeconds))
      : 'null';
  return [
    ticket.requestId,
    String(ticket.machineNo),
    ticket.ipAddress.trim().toLowerCase(),
    String(ticket.port),
    ticket.authorizedOperation,
    ticket.authorizedBackendInvocation ? '1' : '0',
    String(ticket.issuerPid),
    String(ticket.issuerStartTimeEpochMs),
    ticket.lockId,
    ticket.lockOwnershipTokenSha256.toLowerCase(),
    ticket.serverTimeTrusted ? '1' : '0',
    String(ticket.serverTimeTrustCheckedAtEpochMs),
    String(ticket.issuedAtEpochMs),
    String(ticket.expiresAtEpochMs),
    ticket.allowBackwardAdjustment ? '1' : '0',
    confirmedStr,
    String(ticket.maxBackwardDriftDeltaSeconds),
    ticket.tokenSha256.toLowerCase(),
  ].join('|');
}

export function createBackendSyncTimeAuthTicket(params: {
  lockDir?: string;
  requestId: string;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  allowBackwardAdjustment?: boolean;
  confirmedOffsetSeconds?: number | null;
  maxBackwardDriftDeltaSeconds?: number;
  lockId?: string;
  lockOwnershipToken?: string;
  lockOwnershipTokenSha256?: string;
  issuerPid?: number;
  issuerStartTimeEpochMs?: number;
  ttlMs?: number;
}): {
  rawToken: string;
  token: string;
  hmacKey: string;
  hmacKeyHex: string;
  ticketPath: string;
  payload: BackendSyncTimeAuthTicketPayload;
} {
  const lockDir = params.lockDir || resolveScannerCrossProcessLockDir();
  fs.mkdirSync(lockDir, { recursive: true });
  const safeReqId = params.requestId.replace(/[^A-Za-z0-9_-]/g, '_');
  const rawToken = crypto.randomBytes(32).toString('hex');
  const hmacKey = crypto.randomBytes(32).toString('hex');
  const tokenSha256 = crypto
    .createHash('sha256')
    .update(rawToken, 'utf8')
    .digest('hex')
    .toLowerCase();
  const ticketHmacKeySha256 = crypto
    .createHash('sha256')
    .update(hmacKey, 'utf8')
    .digest('hex')
    .toLowerCase();

  const ident = getCurrentProcessIdentity();
  const activeLock = getActiveScannerDeviceLockEntry(params.machineNo);
  if (activeLock) {
    activeLock.ticketHmacKeySha256 = ticketHmacKeySha256;
    withCrossProcessLockCoordinatorGate(lockDir, () => {
      const targetKey = activeLock.key;
      const devLockPath = getCrossProcessLockFilePath(targetKey, lockDir);
      if (fs.existsSync(devLockPath)) {
        overwriteLockFileAtomically(devLockPath, serializeLockPayload(activeLock, String(targetKey)));
      }
      if (activeLock.ipAddress) {
        const ipLockPath = getCrossProcessIpLockFilePath(activeLock.ipAddress, lockDir);
        if (fs.existsSync(ipLockPath)) {
          overwriteLockFileAtomically(
            ipLockPath,
            serializeLockPayload(activeLock, `IP:${activeLock.ipAddress}`)
          );
        }
      }
    });
  }
  const lockId = params.lockId ?? activeLock?.lockId ?? `lock_${Date.now()}`;
  const lockOwnershipTokenSha256 =
    params.lockOwnershipTokenSha256 ??
    (params.lockOwnershipToken
      ? crypto
          .createHash('sha256')
          .update(params.lockOwnershipToken, 'utf8')
          .digest('hex')
          .toLowerCase()
      : activeLock?.lockOwnershipTokenSha256 ?? '');
  const issuedAtEpochMs = Date.now();
  const expiresAtEpochMs = issuedAtEpochMs + (params.ttlMs ?? 30_000);
  const confirmedBackwardOffsetSeconds =
    typeof params.confirmedOffsetSeconds === 'number' &&
    Number.isFinite(params.confirmedOffsetSeconds)
      ? Math.round(params.confirmedOffsetSeconds)
      : null;
  const maxBackwardDriftDeltaSeconds =
    typeof params.maxBackwardDriftDeltaSeconds === 'number' &&
    Number.isFinite(params.maxBackwardDriftDeltaSeconds)
      ? Math.max(1, Math.round(params.maxBackwardDriftDeltaSeconds))
      : 30;

  const unsignedPayload: Omit<BackendSyncTimeAuthTicketPayload, 'hmacSha256'> = {
    schemaVersion: 2,
    requestId: safeReqId,
    machineNo: params.machineNo,
    ipAddress: params.ipAddress.trim(),
    port: params.devicePort,
    authorizedOperation: 'SyncTime',
    authorizedBackendInvocation: true,
    issuerPid: params.issuerPid ?? ident.pid,
    issuerStartTimeEpochMs: params.issuerStartTimeEpochMs ?? ident.startTimeEpochMs,
    issuerLinuxStartTicks: ident.linuxStartTicks > 0 ? String(ident.linuxStartTicks) : null,
    lockId,
    lockOwnershipTokenSha256,
    serverTimeTrusted: true,
    serverTimeTrustCheckedAtEpochMs: issuedAtEpochMs,
    issuedAtEpochMs,
    expiresAtEpochMs,
    allowBackwardAdjustment: Boolean(params.allowBackwardAdjustment),
    confirmedBackwardOffsetSeconds,
    maxBackwardDriftDeltaSeconds,
    tokenSha256,
  };

  const canonical = buildSyncTimeTicketCanonicalPayload(unsignedPayload);
  const hmacSha256 = crypto
    .createHmac('sha256', Buffer.from(hmacKey, 'utf8'))
    .update(canonical, 'utf8')
    .digest('hex')
    .toLowerCase();

  const payload: BackendSyncTimeAuthTicketPayload = {
    ...unsignedPayload,
    hmacSha256,
  };

  const ticketPath = path.join(lockDir, `synctime-ticket-${params.machineNo}-${safeReqId}.json`);
  const tempPath = `${ticketPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tempPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, ticketPath);

  return {
    rawToken,
    token: rawToken,
    hmacKey,
    hmacKeyHex: hmacKey,
    ticketPath,
    payload,
  };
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
  if (params.mode === 'SyncTime') {
    evaluateScannerServiceIdentityBoundary();
  }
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

  const activeLock = getActiveScannerDeviceLockEntry(params.machineNo);
  let syncAuthTicket: {
    rawToken: string;
    hmacKey: string;
    ticketPath: string;
  } | null = null;
  if (params.mode === 'SyncTime') {
    syncAuthTicket = createBackendSyncTimeAuthTicket({
      lockDir,
      requestId: safeRequestId,
      machineNo: params.machineNo,
      ipAddress: params.ipAddress,
      devicePort: params.devicePort,
      allowBackwardAdjustment: Boolean(params.allowBackwardAdjustment),
      confirmedOffsetSeconds: params.confirmedOffsetSeconds ?? null,
      maxBackwardDriftDeltaSeconds:
        params.maxBackwardDriftDeltaSeconds ?? cfg.scanner.backwardDriftScopeMaxDeltaSeconds,
      lockId: activeLock?.lockId,
      lockOwnershipTokenSha256: activeLock?.lockOwnershipTokenSha256,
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
          SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION: '1',
          ...(customCrossProcessLockDirForTests ? { SAM_ATT_ALLOW_TEST_LOCK_DIR: 'true' } : {}),
          ...(activeLock ? { SAM_ATT_LOCK_OWNERSHIP_TOKEN: activeLock.lockOwnershipToken } : {}),
          ...(syncAuthTicket
            ? {
                SAM_ATT_SYNCTIME_AUTH_TOKEN: syncAuthTicket.rawToken,
                SAM_ATT_SYNCTIME_HMAC_KEY: syncAuthTicket.hmacKey,
              }
            : {}),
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
    let childOwnershipRegistrationError: Error | null = null;

    if (activeLock || childRegistrationFaultInjectionForTests) {
      if (!processCreated || typeof child.pid !== 'number') {
        childOwnershipRegistrationError = new ScannerTimeError(
          'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
          'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: ไม่สามารถอ่านเลข PID ของโปรเซสลูกหลัง Spawn เพื่อลงทะเบียนความเป็นเจ้าของในไฟล์ล็อก',
          503,
          { machineNo: params.machineNo }
        );
      } else {
        try {
          registerScannerLockChildProcess(params.machineNo, child.pid);
        } catch (regErr) {
          childOwnershipRegistrationError =
            regErr instanceof Error
              ? regErr
              : new ScannerTimeError(
                  'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
                  String(regErr),
                  503
                );
        }
      }
    }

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
          // Fail-Closed Rule (Module 01 & HF242-R02): Process did not confirm exit after SIGTERM + SIGKILL escalation.
          // Keep the device lock in BLOCKED state and do NOT let finally release it!
          markScannerDeviceLockBlockedUnconfirmed(
            params.machineNo,
            `โปรเซส ScannerTimeCli.exe (PID=${String(child.pid ?? 'unknown')}) ไม่ยืนยันการปิดตัวเองหลังจากส่งคำสั่งยุติการทำงาน (${reason})`,
            child.pid
          );
          if (childOwnershipRegistrationError) {
            safeReject(
              new ScannerTimeError(
                'SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION',
                `SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION: การลงทะเบียนความเป็นเจ้าของโปรเซสลูก (PID=${String(
                  child.pid ?? 'unknown'
                )}) ล้มเหลว และไม่สามารถยืนยันการสิ้นสุดของโปรเซสลูกได้ ระบบจึงกักกันและบล็อกล็อกเครื่องสแกน #${params.machineNo} แบบ Fail-Closed`,
                503,
                {
                  machineNo: params.machineNo,
                  pid: child.pid ?? null,
                  reason,
                  deviceLockBlocked: true,
                }
              )
            );
            return;
          }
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

    if (childOwnershipRegistrationError) {
      cleanupTicketFile();
      if (!processCreated || unconfirmedChildTerminationFaultInjectionForTests) {
        if (unconfirmedChildTerminationFaultInjectionForTests) {
          markScannerDeviceLockBlockedUnconfirmed(
            params.machineNo,
            `การลงทะเบียนความเป็นเจ้าของโปรเซสลูก (PID=${String(child.pid ?? 'unknown')}) ล้มเหลว และไม่สามารถยืนยันการยุติโปรเซสลูกได้`,
            child.pid
          );
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
          safeReject(
            new ScannerTimeError(
              'SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION',
              `SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION: การลงทะเบียนความเป็นเจ้าของโปรเซสลูก (PID=${String(
                child.pid ?? 'unknown'
              )}) ล้มเหลว และไม่สามารถยืนยันการสิ้นสุดของโปรเซสลูกได้ ระบบจึงคงล็อกเครื่องสแกน #${params.machineNo} เป็น BLOCKED แบบ Fail-Closed`,
              503,
              {
                machineNo: params.machineNo,
                pid: child.pid ?? null,
                deviceLockBlocked: true,
              }
            )
          );
          return;
        }
        safeReject(childOwnershipRegistrationError);
        return;
      }
      triggerTerminationWithEscalation(
        `CHILD_OWNERSHIP_REGISTRATION_FAILED:${childOwnershipRegistrationError.message}`
      );
    }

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

      if (childOwnershipRegistrationError) {
        safeReject(
          childOwnershipRegistrationError instanceof ScannerTimeError
            ? childOwnershipRegistrationError
            : new ScannerTimeError(
                'SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED',
                `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED: ${childOwnershipRegistrationError.message}`,
                503,
                {
                  machineNo: params.machineNo,
                  pid: child.pid ?? null,
                  terminatedConfirmed: true,
                }
              )
        );
        return;
      }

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
    ipAddress: device.ip_address,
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
    ipAddress: device.ip_address,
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
