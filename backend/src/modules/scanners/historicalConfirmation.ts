/**
 * ============================================================================
 * โมดูลจัดการ Confirmation Challenge แบบผูกตัวตน ขอบเขต และป้องกัน Replay (HOTFIX #11.2)
 * ไฟล์: backend/src/modules/scanners/historicalConfirmation.ts
 * ============================================================================
 * หลักความปลอดภัย:
 * - สร้าง One-Time HMAC-signed Confirmation Token ที่ผูกกับ userId, username, role,
 *   operation, machineNo, dateFrom, dateTo และรายการ rawScanIds ที่มีสิทธิ์
 * - ไม่เชื่อ Boolean flag เปล่าจากฝั่ง Client
 * - ปฏิเสธ Token หมดอายุ (TTL 15 นาที), Token ใช้ซ้ำ (409), ข้ามผู้ใช้ (403), หรือแก้ขอบเขต (400)
 * - ป้องกัน Concurrent Double Submit ด้วย inFlight Mutex ต่อ Challenge
 */
import crypto from 'crypto';
import { loadConfig } from '../../config/env.ts';

export type HistoricalConfirmationOperation =
  | 'SCANNER_SYNC_HISTORICAL'
  | 'EXISTING_RAW_HISTORICAL';

export interface HistoricalConfirmationChallengeRecord {
  challengeId: string;
  operation: HistoricalConfirmationOperation;
  userId: number;
  username: string;
  role: string;
  machineNo: number | null;
  dateFrom: string;
  dateTo: string;
  effectiveProcessFrom: string;
  processTo: string;
  syncRunId: number | null;
  syncMode: string;
  canonicalImportType: string;
  yearMonth: string | null;
  filterFromBkk: string | null;
  filterToBkk: string | null;
  filterStrategy: string | null;
  filterModeNotice: string | null;
  exeLimitationWarning: string | null;
  exeDaysArgUsed: number | null;
  totalReadFromDevice: number;
  matchedInRange: number;
  filteredOutCount: number;
  newInserted: number;
  duplicatesSkipped: number;
  existingRawInScopeCount: number;
  normalMappedCount: number;
  unmatchedRemainingCount: number;
  conflictCount: number;
  protectedAttendanceCount: number;
  failedCount: number;
  failedSamples: string[];
  machineResults: Array<Record<string, unknown>>;
  partialFailure: boolean;
  warningMessage: string | null;
  scannerImportStatus: 'SUCCESS' | 'PARTIAL_SUCCESS';
  durationMs: number;
  affectedDates: string[];
  personId?: string;
  eligibleRawScanIds: number[];
  eligibleIdsDigest: string;
  createdAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
  inFlight: boolean;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_CHALLENGES = 500;
const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32);
const challengesById = new Map<string, HistoricalConfirmationChallengeRecord>();

function getSigningSecret(): Buffer {
  try {
    const cfg = loadConfig();
    if (cfg.auth?.jwtSecret && cfg.auth.jwtSecret.trim().length >= 16) {
      return crypto.createHash('sha256').update(`historical-confirm:${cfg.auth.jwtSecret}`).digest();
    }
  } catch {
    // Fallback to process-local ephemeral CSPRNG key
  }
  return EPHEMERAL_FALLBACK_KEY;
}

function signChallengeId(challengeId: string, digest: string): string {
  return crypto
    .createHmac('sha256', getSigningSecret())
    .update(`${challengeId}:${digest}`)
    .digest('hex');
}

function computeEligibleIdsDigest(ids: number[]): string {
  const sorted = [...ids].sort((a, b) => a - b);
  return crypto.createHash('sha256').update(sorted.join(',')).digest('hex');
}

function pruneChallenges(nowMs: number): void {
  for (const [id, rec] of challengesById.entries()) {
    if (rec.consumed || nowMs > rec.expiresAtMs) {
      if (!rec.inFlight) {
        challengesById.delete(id);
      }
    }
  }
  while (challengesById.size > MAX_CHALLENGES) {
    const oldestKey = challengesById.keys().next().value;
    if (!oldestKey) break;
    challengesById.delete(oldestKey);
  }
}

export class HistoricalConfirmationError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'HistoricalConfirmationError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export interface IssueHistoricalConfirmationInput {
  operation: HistoricalConfirmationOperation;
  userId: number;
  username: string;
  role: string;
  machineNo: number | null;
  dateFrom: string;
  dateTo: string;
  effectiveProcessFrom: string;
  processTo: string;
  syncRunId: number | null;
  syncMode: string;
  canonicalImportType: string;
  yearMonth?: string | null;
  filterFromBkk?: string | null;
  filterToBkk?: string | null;
  filterStrategy?: string | null;
  filterModeNotice?: string | null;
  exeLimitationWarning?: string | null;
  exeDaysArgUsed?: number | null;
  totalReadFromDevice?: number;
  matchedInRange?: number;
  filteredOutCount?: number;
  newInserted?: number;
  duplicatesSkipped?: number;
  existingRawInScopeCount?: number;
  normalMappedCount?: number;
  unmatchedRemainingCount?: number;
  conflictCount?: number;
  protectedAttendanceCount?: number;
  failedCount?: number;
  failedSamples?: string[];
  machineResults?: Array<Record<string, unknown>>;
  partialFailure?: boolean;
  warningMessage?: string | null;
  scannerImportStatus?: 'SUCCESS' | 'PARTIAL_SUCCESS';
  durationMs?: number;
  affectedDates?: string[];
  personId?: string;
  eligibleRawScanIds: number[];
  ttlMs?: number;
}

export function issueHistoricalConfirmationChallenge(input: IssueHistoricalConfirmationInput): {
  confirmationToken: string;
  challengeId: string;
  expiresAtIso: string;
} {
  const nowMs = Date.now();
  pruneChallenges(nowMs);

  const challengeId = crypto.randomBytes(16).toString('hex');
  const uniqueSortedIds = Array.from(new Set(input.eligibleRawScanIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))).sort((a, b) => a - b);
  const eligibleIdsDigest = computeEligibleIdsDigest(uniqueSortedIds);
  const ttl = Math.max(1000, Math.min(60 * 60 * 1000, Number(input.ttlMs ?? DEFAULT_TTL_MS)));

  const record: HistoricalConfirmationChallengeRecord = {
    challengeId,
    operation: input.operation,
    userId: input.userId,
    username: input.username,
    role: String(input.role || '').toUpperCase(),
    machineNo: input.machineNo ?? null,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    effectiveProcessFrom: input.effectiveProcessFrom,
    processTo: input.processTo,
    syncRunId: input.syncRunId ?? null,
    syncMode: input.syncMode,
    canonicalImportType: input.canonicalImportType,
    yearMonth: input.yearMonth ?? null,
    filterFromBkk: input.filterFromBkk ?? null,
    filterToBkk: input.filterToBkk ?? null,
    filterStrategy: input.filterStrategy ?? null,
    filterModeNotice: input.filterModeNotice ?? null,
    exeLimitationWarning: input.exeLimitationWarning ?? null,
    exeDaysArgUsed: input.exeDaysArgUsed ?? null,
    totalReadFromDevice: Number(input.totalReadFromDevice ?? 0),
    matchedInRange: Number(input.matchedInRange ?? 0),
    filteredOutCount: Number(input.filteredOutCount ?? 0),
    newInserted: Number(input.newInserted ?? 0),
    duplicatesSkipped: Number(input.duplicatesSkipped ?? 0),
    existingRawInScopeCount: Number(input.existingRawInScopeCount ?? 0),
    normalMappedCount: Number(input.normalMappedCount ?? 0),
    unmatchedRemainingCount: Number(input.unmatchedRemainingCount ?? 0),
    conflictCount: Number(input.conflictCount ?? 0),
    protectedAttendanceCount: Number(input.protectedAttendanceCount ?? 0),
    failedCount: Number(input.failedCount ?? 0),
    failedSamples: Array.isArray(input.failedSamples) ? input.failedSamples : [],
    machineResults: Array.isArray(input.machineResults) ? input.machineResults : [],
    partialFailure: Boolean(input.partialFailure),
    warningMessage: input.warningMessage ?? null,
    scannerImportStatus: input.scannerImportStatus ?? 'SUCCESS',
    durationMs: Number(input.durationMs ?? 0),
    affectedDates: Array.isArray(input.affectedDates) ? input.affectedDates : [],
    personId: input.personId,
    eligibleRawScanIds: uniqueSortedIds,
    eligibleIdsDigest,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttl,
    consumed: false,
    inFlight: false,
  };

  challengesById.set(challengeId, record);
  const sig = signChallengeId(challengeId, eligibleIdsDigest);
  return {
    confirmationToken: `${challengeId}.${sig}`,
    challengeId,
    expiresAtIso: new Date(record.expiresAtMs).toISOString(),
  };
}

export function verifyAndAcquireHistoricalConfirmation(params: {
  confirmationToken: unknown;
  operation: HistoricalConfirmationOperation;
  userId: number;
  username: string;
  role: string;
  action: 'CONFIRM' | 'DECLINE';
  confirmedCheckbox?: unknown;
  dateFrom?: string | null;
  dateTo?: string | null;
  machineNo?: number | null;
}): HistoricalConfirmationChallengeRecord {
  const rawToken = String(params.confirmationToken || '').trim();
  const parts = rawToken.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new HistoricalConfirmationError(
      'INVALID_CONFIRMATION_TOKEN',
      'โทเค็นยืนยันการจับคู่ข้อมูลย้อนหลังไม่ถูกต้องหรือสูญหาย กรุณาสั่งตรวจสอบรายการใหม่อีกครั้ง',
      400
    );
  }
  const [challengeId, providedSig] = parts;
  const record = challengesById.get(challengeId);
  if (!record) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_TOKEN_NOT_FOUND',
      'ไม่พบคำขอยืนยันการจับคู่ข้อมูลย้อนหลังนี้ หรือคำขอหมดอายุแล้ว กรุณาสั่งตรวจสอบใหม่อีกครั้ง',
      400
    );
  }

  const expectedSig = signChallengeId(challengeId, record.eligibleIdsDigest);
  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    throw new HistoricalConfirmationError(
      'INVALID_CONFIRMATION_TOKEN',
      'ลายเซ็นยืนยันคำขอไม่ถูกต้อง',
      400
    );
  }

  if (Date.now() > record.expiresAtMs) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_EXPIRED',
      'คำขอยืนยันการจับคู่ข้อมูลย้อนหลังหมดอายุแล้ว (เกิน 15 นาที) กรุณาสั่งตรวจสอบใหม่อีกครั้ง',
      400
    );
  }

  if (record.consumed) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_ALREADY_CONSUMED',
      'คำขอยืนยันนี้ถูกดำเนินการไปแล้ว ไม่สามารถส่งซ้ำซ้อนได้ (Replay Rejected)',
      409
    );
  }

  if (record.inFlight) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_IN_FLIGHT',
      'คำขอยืนยันนี้กำลังประมวลผลอยู่ กรุณารอสักครู่',
      409
    );
  }

  const actorRoleUpper = String(params.role || '').trim().toUpperCase();
  if (
    record.userId !== params.userId ||
    record.username !== params.username ||
    record.role !== actorRoleUpper
  ) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_ACTOR_MISMATCH',
      'โทเค็นยืนยันนี้ผูกกับผู้ใช้งานอื่น ไม่สามารถนำมาใช้ข้ามบัญชีได้',
      403
    );
  }

  if (record.operation !== params.operation) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_SCOPE_MISMATCH',
      'ประเภทคำขอยืนยันไม่ตรงกับขั้นตอนที่ร้องขอ',
      400
    );
  }

  if (
    (params.dateFrom && String(params.dateFrom).trim() !== record.dateFrom) ||
    (params.dateTo && String(params.dateTo).trim() !== record.dateTo) ||
    (params.machineNo !== undefined &&
      (params.machineNo ?? null) !== (record.machineNo ?? null))
  ) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_SCOPE_MISMATCH',
      'ช่วงวันที่หรือหมายเลขเครื่องสแกนไม่ตรงกับขอบเขตที่ออกโทเค็นยืนยัน',
      400
    );
  }

  if (params.action === 'CONFIRM' && params.confirmedCheckbox !== true) {
    throw new HistoricalConfirmationError(
      'CONFIRMATION_CHECKBOX_REQUIRED',
      'กรุณาทำเครื่องหมายถูกยืนยันการตรวจสอบขอบเขตก่อนกด "ยืนยัน Mapping"',
      400
    );
  }

  record.inFlight = true;
  return record;
}

export function completeHistoricalConfirmation(challengeId: string): void {
  const rec = challengesById.get(challengeId);
  if (rec) {
    rec.inFlight = false;
    rec.consumed = true;
  }
}

export function releaseHistoricalConfirmationOnError(challengeId: string): void {
  const rec = challengesById.get(challengeId);
  if (rec) {
    rec.inFlight = false;
  }
}

export function resetHistoricalConfirmationChallengesForTests(): void {
  challengesById.clear();
}
