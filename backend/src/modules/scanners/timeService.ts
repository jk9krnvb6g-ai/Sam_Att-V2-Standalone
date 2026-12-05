/**
 * ============================================================================
 * โมดูลตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ (Scanner Time Management Service)
 * ไฟล์: backend/src/modules/scanners/timeService.ts
 * ============================================================================
 * หน้าที่หลัก (HOTFIX #24 FINAL — SAM-DEV V1.3 FINAL EDITION):
 * 1. เรียกใช้โปรแกรมแยกเฉพาะ `ScannerTimeCli.exe` (.NET 10 x86) โดยไม่แตะต้อง `ScannerSyncCli.exe` เดิม
 * 2. หลักการทำงาน: Read Time -> Compare Time -> Set Time -> Verify Time
 * 3. Module 04 (Server Time Safety — Read-Only):
 *    - ตรวจสอบสถานะ Windows Time Service (`w32time`), `w32tm /query /status`, Time Source,
 *      Last Successful Sync และเขตเวลา `Asia/Bangkok` แบบ Read-Only
 *    - หากเวลาของ Server ไม่น่าเชื่อถือ จะบล็อก `SyncTime` (`SERVER_TIME_UNTRUSTED`)
 *      แต่ยังอนุญาตให้เรียก `GetTime` (Read-Only) พร้อมคำเตือนได้
 * 4. Module 06 (Device-Level Concurrency & Lock Protection):
 *    - ใช้ Device Lock ร่วมกันระหว่าง `ScannerSyncCli.exe` (ดึงข้อมูลสแกน) และ `ScannerTimeCli.exe`
 *    - รอให้ Child Process จบจริงเมื่อเกิด Timeout ก่อนปลดล็อก
 * 5. Module 07 & 08 (Security, RBAC, Audit & Data Protection):
 *    - ดึง IP/Port จากตาราง `scanner_devices` บน Server เท่านั้น ห้ามรับ IP/Port/Path จาก Client
 *    - เตือนและบังคับยืนยันเมื่อเป็นการปรับเวลาเครื่องสแกนย้อนหลัง (Scanner เร็วกว่า Server)
 *    - ไม่แก้ไขหรือลบข้อมูลใน `raw_scans` หรือตารางสรุปเวลาทำงานใดๆ ทั้งสิ้น
 */

import { spawn, execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadConfig } from '../../config/env.ts';
import { dbQuery } from '../../database/adapter.ts';
import { getCurrentBangkokDateParts } from '../../utils/crypto.ts';
import { writeAuditLog } from '../audit/service.ts';
import { sanitizeScannerErrorMessage } from './exeRunner.ts';

export type ScannerTimeMode = 'GetTime' | 'SyncTime';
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
  lastSuccessfulSync: string | null;
  trustedForScannerTimeSync: boolean;
  warningMessageTh: string | null;
  checkedAtBkk: string;
}

export interface ScannerTimeCliJsonOutput {
  ok: boolean;
  mode: ScannerTimeMode;
  machineNo: number;
  ip: string;
  port: number;
  serverTime: string;
  scannerTime?: string | null;
  scannerTimeBefore?: string | null;
  scannerTimeAfter?: string | null;
  offsetSeconds?: number | null;
  offsetBeforeSeconds?: number | null;
  offsetAfterSeconds?: number | null;
  driftDirection?: ScannerTimeDriftDirection;
  inSync?: boolean;
  toleranceSeconds?: number;
  verified: boolean;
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

// ============================================================================
// 1. Device-Level Concurrency Lock Manager (Module 06)
// ============================================================================

interface ActiveDeviceLockEntry {
  key: number | 'ALL';
  operation: ScannerTimeOperationType;
  actorUsername: string;
  startedAtMs: number;
  requestId: string;
}

const activeDeviceLocks = new Map<number | 'ALL', ActiveDeviceLockEntry>();

export function acquireScannerDeviceLock(params: {
  machineNo: number | 'ALL';
  operation: ScannerTimeOperationType;
  actorUsername: string;
  requestId?: string;
}): void {
  const { machineNo, operation, actorUsername } = params;
  const requestId = params.requestId || `lock-${Date.now()}`;

  const globalLock = activeDeviceLocks.get('ALL');
  if (globalLock) {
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
    activeDeviceLocks.set('ALL', {
      key: 'ALL',
      operation,
      actorUsername,
      startedAtMs: Date.now(),
      requestId,
    });
    return;
  }

  const existing = activeDeviceLocks.get(machineNo);
  if (existing) {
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

  activeDeviceLocks.set(machineNo, {
    key: machineNo,
    operation,
    actorUsername,
    startedAtMs: Date.now(),
    requestId,
  });
}

export function releaseScannerDeviceLock(
  machineNo: number | 'ALL',
  operation?: ScannerTimeOperationType
): void {
  const current = activeDeviceLocks.get(machineNo);
  if (!current) return;
  if (operation && current.operation !== operation) return;
  activeDeviceLocks.delete(machineNo);
}

export function isScannerDeviceLocked(machineNo?: number | 'ALL'): boolean {
  if (activeDeviceLocks.has('ALL')) return true;
  if (machineNo === undefined || machineNo === 'ALL') {
    return activeDeviceLocks.size > 0;
  }
  return activeDeviceLocks.has(machineNo);
}

export function hasAnyActiveScannerTimeOperation(): boolean {
  for (const entry of activeDeviceLocks.values()) {
    if (entry.operation === 'TIME_CHECK' || entry.operation === 'TIME_SYNC') {
      return true;
    }
  }
  return false;
}

export function clearAllScannerDeviceLocksForTests(): void {
  activeDeviceLocks.clear();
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
// 3. Module 04: Server Time Safety (Read-Only Inspection)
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

export function parseW32tmStatusOutput(rawText: string): {
  timeSource: string;
  stratum: number | null;
  lastSuccessfulSync: string | null;
  healthy: boolean;
} {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let timeSource = '';
  let stratum: number | null = null;
  let lastSuccessfulSync: string | null = null;
  let leapIndicatorRaw = '';

  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key.includes('source') || key.includes('แหล่ง')) {
      timeSource = val;
    } else if (key.includes('stratum')) {
      const m = /^(\d+)/.exec(val);
      if (m) stratum = Number(m[1]);
    } else if (key.includes('last successful sync time') || key.includes('ซิงก์สำเร็จล่าสุด')) {
      lastSuccessfulSync = val;
    } else if (key.includes('leap indicator')) {
      leapIndicatorRaw = val;
    }
  }

  const isFreeRunning = /free-running|local cmos clock/i.test(timeSource);
  const isUnsyncedLeap = /not synchronized|3\s*\(/i.test(leapIndicatorRaw);
  const hasValidStratum = stratum !== null && stratum >= 1 && stratum <= 15;
  const hasSource = Boolean(timeSource) && !isFreeRunning;
  const healthy = hasSource && !isUnsyncedLeap && (hasValidStratum || stratum === null);

  return {
    timeSource: timeSource || 'ไม่พบข้อมูลแหล่งเวลา (Unknown Time Source)',
    stratum,
    lastSuccessfulSync,
    healthy,
  };
}

export async function inspectServerTimeTrustReadOnly(): Promise<ServerTimeTrustReport> {
  if (testOverrideServerTimeTrust) {
    const nowBkk = getCurrentBangkokDateParts().nowDateTimeBkk;
    return {
      ...testOverrideServerTimeTrust,
      serverTimeBkk: testOverrideServerTimeTrust.serverTimeBkk || nowBkk,
      checkedAtBkk: nowBkk,
    };
  }

  const bkkParts = getCurrentBangkokDateParts();
  const nowBkk = bkkParts.nowDateTimeBkk;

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
      lastSuccessfulSync: nowBkk,
      trustedForScannerTimeSync: bkkFormatterValid,
      warningMessageTh: bkkFormatterValid
        ? null
        : 'เขตเวลาของระบบไม่ถูกต้อง กรุณาตรวจสอบการตั้งค่า Timezone Asia/Bangkok',
      checkedAtBkk: nowBkk,
    };
  }

  const [scRes, w32Res, tzRes] = await Promise.all([
    execFileReadOnlyWithTimeout('sc.exe', ['query', 'w32time'], 3000),
    execFileReadOnlyWithTimeout('w32tm.exe', ['/query', '/status'], 3000),
    execFileReadOnlyWithTimeout('tzutil.exe', ['/g'], 2500),
  ]);

  const w32TimeServiceRunning =
    scRes.ok && /STATE\s*:\s*4\s+RUNNING/i.test(scRes.stdout);
  const parsedW32 = parseW32tmStatusOutput(w32Res.stdout);
  const winTzName = tzRes.stdout.trim();
  const winTzIsBangkok =
    !winTzName ||
    /SE Asia Standard Time|Asia\/Bangkok/i.test(winTzName) ||
    new Date().getTimezoneOffset() === -420;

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
      `สถานะการซิงก์เวลาของ Windows Time ยังไม่ปกติหรือใช้แหล่งเวลาที่ไม่น่าเชื่อถือ (Source: ${parsedW32.timeSource})`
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
    lastSuccessfulSync: parsedW32.lastSuccessfulSync,
    trustedForScannerTimeSync,
    warningMessageTh: warnings.length > 0 ? warnings.join(' · ') : null,
    checkedAtBkk: nowBkk,
  };
}

// ============================================================================
// 4. Module 05 & 07: Safe ScannerTimeCli.exe Runner & Input Validation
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
}) => Promise<{
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  parsed: ScannerTimeCliJsonOutput;
}>;

let customCliProcessRunnerForTests: ScannerTimeCliProcessRunner | null = null;

export function setScannerTimeCliRunnerForTests(
  runner: ScannerTimeCliProcessRunner | null
): void {
  customCliProcessRunnerForTests = runner;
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

  return [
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
  return {
    ok: Boolean(obj.ok),
    mode: obj.mode === 'SyncTime' ? 'SyncTime' : 'GetTime',
    machineNo: Number(obj.machineNo || 0),
    ip: String(obj.ip || ''),
    port: Number(obj.port || 0),
    serverTime: String(obj.serverTime || ''),
    scannerTime: obj.scannerTime ? String(obj.scannerTime) : null,
    scannerTimeBefore: obj.scannerTimeBefore ? String(obj.scannerTimeBefore) : null,
    scannerTimeAfter: obj.scannerTimeAfter ? String(obj.scannerTimeAfter) : null,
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
    driftDirection:
      obj.driftDirection === 'AHEAD' ||
      obj.driftDirection === 'BEHIND' ||
      obj.driftDirection === 'EXACT'
        ? obj.driftDirection
        : 'UNKNOWN',
    inSync: Boolean(obj.inSync),
    toleranceSeconds:
      typeof obj.toleranceSeconds === 'number' ? Number(obj.toleranceSeconds) : 5,
    verified: Boolean(obj.verified),
    sdkLastError: typeof obj.sdkLastError === 'number' ? obj.sdkLastError : undefined,
    errorCode: obj.errorCode ? String(obj.errorCode) : null,
    errorMessage: obj.errorMessage
      ? sanitizeScannerErrorMessage(String(obj.errorMessage))
      : null,
  };
}

export async function executeScannerTimeCliProcess(params: {
  mode: ScannerTimeMode;
  machineNo: number;
  ipAddress: string;
  devicePort: number;
  timeoutMs?: number;
  toleranceSeconds?: number;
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
  const args = buildScannerTimeCliArgs({
    mode: params.mode,
    machineNo: params.machineNo,
    ipAddress: params.ipAddress,
    devicePort: params.devicePort,
    timeoutMs,
    toleranceSeconds,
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
    });
  }

  if (!fs.existsSync(exePath)) {
    throw new ScannerTimeError(
      'SCANNER_TIME_CLI_NOT_FOUND',
      'ไม่พบไฟล์โปรแกรม ScannerTimeCli.exe ในโฟลเดอร์ ScannerReader ของระบบ',
      503
    );
  }

  const maxBufferBytes = 256 * 1024;
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const child = spawn(exePath, args, {
      cwd,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let bufferOverflow = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const killTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      forceKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 1500);
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= maxBufferBytes) {
        stdoutChunks.push(chunk);
      } else {
        bufferOverflow = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= maxBufferBytes) {
        stderrChunks.push(chunk);
      }
    });

    child.on('error', (err) => {
      clearTimeout(killTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      reject(
        new ScannerTimeError(
          'SCANNER_TIME_CLI_SPAWN_ERROR',
          `ไม่สามารถเรียกโปรแกรม ScannerTimeCli.exe ได้: ${sanitizeScannerErrorMessage(err.message)}`,
          503
        )
      );
    });

    // Wait for child process termination before resolving/rejecting so device lock is never released while child is still alive
    child.on('close', (exitCode, signal) => {
      clearTimeout(killTimer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      const durationMs = Date.now() - startedAt;

      if (timedOut) {
        reject(
          new ScannerTimeError(
            'SCANNER_TIME_CLI_TIMEOUT',
            `SCANNER_TIME_CLI_TIMEOUT: โปรแกรม ScannerTimeCli.exe ใช้เวลานานเกินกำหนด (${timeoutMs} ms) และถูกยุติการทำงานอย่างปลอดภัย`,
            504
          )
        );
        return;
      }

      if (bufferOverflow) {
        reject(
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
        resolve({
          exitCode,
          signal: signal ? String(signal) : null,
          stdout,
          stderr,
          durationMs,
          parsed,
        });
      } catch (parseErr) {
        reject(parseErr);
      }
    });
  });
}

// ============================================================================
// 5. High-Level Operations (GetTime, CheckAll, SyncTime, SyncAll, Overview)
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
    });

    const parsed = execRes.parsed;
    const prev = deviceTimeSnapshotCache.get(device.machine_no) || {};

    if (!parsed.ok) {
      const errCode = parsed.errorCode || 'DEVICE_UNREACHABLE';
      const errMsgTh =
        errCode === 'DEVICE_UNREACHABLE'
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
  skipAudit?: boolean;
}): Promise<{
  snapshot: ScannerDeviceTimeSnapshot;
  serverTimeStatus: ServerTimeTrustReport;
  timeBeforeBkk: string | null;
  timeAfterBkk: string | null;
  offsetBeforeSeconds: number | null;
  offsetAfterSeconds: number | null;
  verified: boolean;
  backwardAdjustmentOccurred: boolean;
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

  // Module 04: Fail-Closed if Server Time is untrusted
  const serverTimeStatus = await inspectServerTimeTrustReadOnly();
  if (!serverTimeStatus.trustedForScannerTimeSync) {
    await writeAuditLog({
      requestId: params.requestId,
      actorUsername: params.actorUsername,
      actorRole: params.actorRole,
      ipAddress: params.ipAddress,
      action: 'SCANNER_TIME_SYNC',
      targetType: 'SCANNER_DEVICE_TIME',
      targetId: String(device.machine_no),
      result: 'DENIED',
      errorCode: 'SERVER_TIME_UNTRUSTED',
      detail: {
        deviceId: device.id,
        machineNo: device.machine_no,
        serverTimeStatus,
      },
    });
    throw new ScannerTimeError(
      'SERVER_TIME_UNTRUSTED',
      `SERVER_TIME_UNTRUSTED: ไม่สามารถปรับเวลาเครื่องสแกนได้ เนื่องจากเวลาของ Server ยังไม่สามารถยืนยันความน่าเชื่อถือได้ (${serverTimeStatus.warningMessageTh || 'w32time not synchronized'})`,
      409,
      { serverTimeStatus }
    );
  }

  // Module 08: Check if cached snapshot shows scanner is ahead of server (offsetSeconds > 0 -> backward adjustment)
  const cachedBefore = deviceTimeSnapshotCache.get(device.machine_no);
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
    // If not yet checked and backward acknowledgment not provided, run GetTime preflight first
    if (
      (!cachedBefore || typeof cachedBefore.offsetSeconds !== 'number') &&
      !params.acknowledgeBackwardAdjustment
    ) {
      const preGet = await executeScannerTimeCliProcess({
        mode: 'GetTime',
        machineNo: device.machine_no,
        ipAddress: device.ip_address,
        devicePort: Number(device.device_port || 5005),
        timeoutMs: cfg.scanner.timeCliTimeoutMs,
        toleranceSeconds: cfg.scanner.timeToleranceSeconds,
      });

      if (
        preGet.parsed.ok &&
        typeof preGet.parsed.offsetSeconds === 'number' &&
        preGet.parsed.offsetSeconds > 0
      ) {
        const preOffset = Math.round(preGet.parsed.offsetSeconds);
        const preClass = classifyScannerTimeOffset(preOffset, cfg.scanner.timeToleranceSeconds);
        deviceTimeSnapshotCache.set(device.machine_no, {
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
    }

    const execRes = await executeScannerTimeCliProcess({
      mode: 'SyncTime',
      machineNo: device.machine_no,
      ipAddress: device.ip_address,
      devicePort: Number(device.device_port || 5005),
      timeoutMs: cfg.scanner.timeCliTimeoutMs,
      toleranceSeconds: cfg.scanner.timeToleranceSeconds,
    });

    const parsed = execRes.parsed;
    const prev = deviceTimeSnapshotCache.get(device.machine_no) || {};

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
        errCode === 'DEVICE_UNREACHABLE'
          ? `ไม่สามารถเชื่อมต่อเครื่องสแกน #${device.machine_no} (${device.ip_address}:${device.device_port}) ได้`
          : errCode === 'VERIFICATION_FAILED'
            ? `ตั้งเวลาเครื่องสแกน #${device.machine_no} แล้ว แต่การอ่านเวลาเพื่อยืนยันผลล้มเหลวหรือเวลาหลังตั้งค่ายังคลาดเคลื่อนเกิน ±${cfg.scanner.timeToleranceSeconds} วินาที`
            : sanitizeScannerErrorMessage(
                parsed.errorMessage || `ตั้งเวลาเครื่องสแกน #${device.machine_no} ไม่สำเร็จ`
              );

      deviceTimeSnapshotCache.set(device.machine_no, {
        ...prev,
        serverTimeBkk: parsed.serverTime || nowBkk,
        scannerTimeBkk: parsed.scannerTimeAfter || parsed.scannerTimeBefore || null,
        offsetSeconds: postOffset,
        status: errCode === 'DEVICE_UNREACHABLE' ? 'UNREACHABLE' : 'HIGH_DRIFT',
        statusLabelTh:
          errCode === 'DEVICE_UNREACHABLE' ? 'เชื่อมต่อไม่ได้' : 'ยืนยันเวลาไม่ผ่าน',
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
            scannerTimeBeforeBkk: parsed.scannerTimeBefore || null,
            scannerTimeAfterBkk: parsed.scannerTimeAfter || null,
            offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
            offsetAfterSeconds: postOffset,
            verified: false,
            errorCode: errCode,
            errorMessage: errMsgTh,
          },
        });
      }

      throw new ScannerTimeError(
        errCode,
        errMsgTh,
        errCode === 'DEVICE_UNREACHABLE' ? 503 : 502,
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
    const backwardAdjustmentOccurred =
      typeof parsed.offsetBeforeSeconds === 'number' && parsed.offsetBeforeSeconds > 0;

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
          scannerTimeBeforeBkk: parsed.scannerTimeBefore || null,
          scannerTimeAfterBkk: parsed.scannerTimeAfter || null,
          offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
          offsetAfterSeconds: postOffset,
          verified: true,
          backwardAdjustmentOccurred,
          acknowledgeBackwardAdjustment: Boolean(params.acknowledgeBackwardAdjustment),
        },
      });
    }

    return {
      snapshot,
      serverTimeStatus,
      timeBeforeBkk: parsed.scannerTimeBefore || null,
      timeAfterBkk: parsed.scannerTimeAfter || null,
      offsetBeforeSeconds: parsed.offsetBeforeSeconds ?? null,
      offsetAfterSeconds: postOffset,
      verified: true,
      backwardAdjustmentOccurred,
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
  if (!serverTimeStatus.trustedForScannerTimeSync) {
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
