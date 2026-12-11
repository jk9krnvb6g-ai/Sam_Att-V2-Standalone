/**
 * ============================================================================
 * Unified Operational Scheduler & Concurrency Lock Coordinator (IW-01 / IW-03)
 * File: backend/src/modules/automation/coordinator.ts
 * ============================================================================
 * Authoritative coordination layer shared across:
 * - Legacy Scanner Scheduler (`scanners/scheduler.ts`)
 * - Manual Scanner Sync API (`scanners/routes.ts`)
 * - Central Automation Engine (`automation/engine.ts`)
 * - Attendance Reprocessing (`attendance/processor.ts` & automation tasks)
 *
 * Lock Ownership & Release Rules:
 * 1. Every lock acquisition records explicit `ownerId`, `ownerSource`, `acquiredAt`,
 *    and optional `ruleKey`.
 * 2. Only the lock owner (`ownerId`) may release the lock normally.
 * 3. If an operation times out or is cancelled and termination CANNOT be confirmed,
 *    the lock transitions to `terminationUnconfirmed = true` (fail-closed).
 *    A fail-closed lock CANNOT be acquired by another job and CANNOT be released
 *    automatically until the underlying execution settles AND an ADMIN explicitly
 *    acknowledges intervention (or the process restarts).
 * 4. Scheduler evaluation loops (`scannerSchedulerEvaluationActive` and
 *    `automationEvaluationActive`) enforce synchronous reentrancy guards before
 *    any `await` so overlapping timer ticks cannot trigger duplicate executions.
 */
import { nowBkkString } from '../../utils/crypto.ts';

export type SharedLockGroup =
  | 'SCANNER_IO'
  | 'ATTENDANCE_CALC'
  | 'HOLIDAY_SYNC'
  | 'DIAGNOSTICS';

export type SharedLockOwnerSource =
  | 'AUTOMATION_ENGINE'
  | 'LEGACY_SCANNER_SCHEDULER'
  | 'MANUAL_SCANNER_API'
  | 'ATTENDANCE_API';

export interface SharedLockEntry {
  lockGroup: SharedLockGroup;
  ownerId: string;
  ownerSource: SharedLockOwnerSource;
  description: string;
  acquiredAt: string;
  cancellationRequested: boolean;
  terminationUnconfirmed: boolean;
  underlyingSettled: boolean;
  blockedReason: string | null;
}

const activeSharedLocks = new Map<SharedLockGroup, SharedLockEntry>();
let scannerSchedulerEvaluationActive = false;
let automationEvaluationActive = false;

export function tryAcquireSharedLock(params: {
  lockGroup: SharedLockGroup;
  ownerId: string;
  ownerSource: SharedLockOwnerSource;
  description: string;
}):
  | { acquired: true; lock: SharedLockEntry }
  | { acquired: false; existing: SharedLockEntry } {
  const existing = activeSharedLocks.get(params.lockGroup);
  if (existing) {
    return { acquired: false, existing: { ...existing } };
  }
  const entry: SharedLockEntry = {
    lockGroup: params.lockGroup,
    ownerId: params.ownerId,
    ownerSource: params.ownerSource,
    description: params.description,
    acquiredAt: nowBkkString(),
    cancellationRequested: false,
    terminationUnconfirmed: false,
    underlyingSettled: false,
    blockedReason: null,
  };
  activeSharedLocks.set(params.lockGroup, entry);
  return { acquired: true, lock: { ...entry } };
}

export function isSharedLockHeld(lockGroup: SharedLockGroup): boolean {
  return activeSharedLocks.has(lockGroup);
}

export function isSharedLockOwnedBy(lockGroup: SharedLockGroup, ownerId: string): boolean {
  const entry = activeSharedLocks.get(lockGroup);
  return Boolean(entry && entry.ownerId === ownerId);
}

export function getSharedLockEntry(lockGroup: SharedLockGroup): SharedLockEntry | null {
  const entry = activeSharedLocks.get(lockGroup);
  return entry ? { ...entry } : null;
}

export function listActiveSharedLocks(): SharedLockEntry[] {
  return Array.from(activeSharedLocks.values()).map((entry) => ({ ...entry }));
}

export function markSharedLockCancellationRequested(
  lockGroup: SharedLockGroup,
  ownerId: string
): boolean {
  const entry = activeSharedLocks.get(lockGroup);
  if (!entry || entry.ownerId !== ownerId) return false;
  entry.cancellationRequested = true;
  return true;
}

export function markSharedLockTerminationUnconfirmed(
  lockGroup: SharedLockGroup,
  ownerId: string,
  reason: string
): boolean {
  const entry = activeSharedLocks.get(lockGroup);
  if (!entry || entry.ownerId !== ownerId) return false;
  entry.terminationUnconfirmed = true;
  entry.blockedReason = reason;
  return true;
}

export function markSharedLockUnderlyingSettled(
  lockGroup: SharedLockGroup,
  ownerId: string
): boolean {
  const entry = activeSharedLocks.get(lockGroup);
  if (!entry || entry.ownerId !== ownerId) return false;
  entry.underlyingSettled = true;
  return true;
}

/**
 * Releases a shared lock owned by `ownerId`.
 * Fail-closed rule: if `terminationUnconfirmed` is true, normal release is REFUSED
 * unless `forceOperatorAcknowledge === true` AND `underlyingSettled === true`.
 */
export function releaseSharedLock(
  lockGroup: SharedLockGroup,
  ownerId: string,
  options?: { forceOperatorAcknowledge?: boolean }
): { released: boolean; reason?: string } {
  const entry = activeSharedLocks.get(lockGroup);
  if (!entry) {
    return { released: false, reason: 'LOCK_NOT_HELD' };
  }
  if (entry.ownerId !== ownerId) {
    return { released: false, reason: 'LOCK_OWNED_BY_OTHER' };
  }
  if (entry.terminationUnconfirmed) {
    if (!options?.forceOperatorAcknowledge) {
      return { released: false, reason: 'TERMINATION_UNCONFIRMED_LOCK_HELD' };
    }
    if (!entry.underlyingSettled) {
      return { released: false, reason: 'UNDERLYING_EXECUTION_STILL_ACTIVE' };
    }
  }
  activeSharedLocks.delete(lockGroup);
  return { released: true };
}

/* ---- Synchronous Reentrancy Guards for Evaluation Loops ---- */

export function tryBeginScannerSchedulerEvaluation(): boolean {
  if (scannerSchedulerEvaluationActive) {
    return false;
  }
  scannerSchedulerEvaluationActive = true;
  return true;
}

export function endScannerSchedulerEvaluation(): void {
  scannerSchedulerEvaluationActive = false;
}

export function isScannerSchedulerEvaluationActive(): boolean {
  return scannerSchedulerEvaluationActive;
}

export function tryBeginAutomationEvaluation(): boolean {
  if (automationEvaluationActive) {
    return false;
  }
  automationEvaluationActive = true;
  return true;
}

export function endAutomationEvaluation(): void {
  automationEvaluationActive = false;
}

export function isAutomationEvaluationActive(): boolean {
  return automationEvaluationActive;
}

export function resetCoordinatorStateForTests(): void {
  activeSharedLocks.clear();
  scannerSchedulerEvaluationActive = false;
  automationEvaluationActive = false;
}
