/**
 * ============================================================================
 * โมดูลจัดการเครื่องสแกนนิ้ว การรับข้อมูลสแกนดิบ 6 ฟิลด์ และตารางเวลาซิงก์ (Scanner & Raw Scans Routes)
 * ไฟล์: backend/src/modules/scanners/routes.ts
 * ============================================================================
 * หน้าที่หลัก:
 * 1. ตรวจสอบสัญญาข้อมูลสแกน 6 ฟิลด์จาก `ScannerReader.exe` อย่างเคร่งครัด (`validateSixFieldEvent`)
 * 2. บันทึกข้อมูลสแกนดิบลงตาราง `raw_scans` แบบ Append-Only เท่านั้น (ห้าม UPDATE/DELETE เด็ดขาด — แก้ไข P1 ข้อ 08)
 *    และบันทึกผลการจับคู่ `FINGLE_ID` ลงตาราง `raw_scan_mappings`
 * 3. มีกลไก Mutex Lock (`scannerSyncMutexLocked`) ป้องกันการกดซิงก์ซ้อนกับรอบซิงก์อัตโนมัติ (แก้ไข P1 ข้อ 09)
 * 4. รองรับการตรวจสอบโทเค็นของเครื่องสแกน (`X-Scanner-Token`) ด้วย `verifyScannerIngestToken` แบบ Timing-Safe (แก้ไข P0 ข้อ 04)
 * 5. ทดสอบและจัดการกรณีเครื่องสแกนไม่ตอบสนอง, Timeout, JSON ผิดรูปแบบ และการซิงก์ซ้ำ (แก้ไข P1 ข้อ 18)
 */
import fs from 'fs';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { loadConfig } from '../../config/env.ts';
import { dbQuery, dbExecute } from '../../database/adapter.ts';
import {
  computeRawScanDedupKey,
  verifyScannerIngestToken,
  getCurrentBangkokDateParts,
  type SixFieldScannerEvent,
} from '../../utils/crypto.ts';
import { requireAuth, requireRoles, enforceOwnPersonMapping } from '../../middleware/auth.ts';
import {
  resolveRawScanPersonnelMappings,
  chunkedReprocessAttendanceRange,
  getRawScansHistoricalDateBounds,
  inspectHistoricalMappingScope,
  type ChunkedBatchOutcome,
  type UnmatchedReasonBreakdown,
  type UnmatchedScanSample,
} from '../attendance/processor.ts';
import { addDaysYmd } from '../attendance/matchingEngine.ts';
import {
  applyEffectiveDateRangeGuard,
  getSystemEffectiveDatePolicy,
} from '../settings/effectiveDate.ts';
import { writeAuditLog } from '../audit/service.ts';
import {
  ALLOWED_AUTO_SYNC_INTERVALS,
  evaluateDueSyncSchedules,
  getScannerSchedulerStatus,
  recordScannerSyncCompletionForScheduler,
  refreshScannerAutoSyncConfigFromDb,
  updateScannerAutoSyncConfig,
} from './scheduler.ts';
import {
  startCentralJob,
  updateCentralJobStep,
  completeCentralJob,
  failCentralJob,
  getLatestJobByType,
  type CentralJobStage,
} from '../jobs/tracker.ts';
import {
  validateAndNormalizeScannerSyncRange,
  isCanonicalBkkTimeInRange,
  assertRoleAuthorizedForDateRange,
  getResponsibleStaffMonthWindow,
  ScannerSyncRangeError,
  type ScannerSyncRangeInput,
  type ResolvedScannerSyncRange,
} from './syncRange.ts';
import {
  buildScannerExeArgs,
  runScannerExeProcess,
  parseScannerExeJsonOutput,
  extractScannerContractPayload,
  sanitizeScannerErrorMessage,
  emitScannerSyncDiagnostic,
  hasScannerExeProcessRunnerForTests,
  ScannerExeError,
  type ScannerMachineStatusReport,
} from './exeRunner.ts';
import { verifyActorReauthentication } from '../auth/reauth.ts';
import {
  issueHistoricalConfirmationChallenge,
  verifyAndAcquireHistoricalConfirmation,
  completeHistoricalConfirmation,
  releaseHistoricalConfirmationOnError,
  HistoricalConfirmationError,
} from './historicalConfirmation.ts';
import {
  ScannerTimeError,
  acquireScannerDeviceLock,
  registerScannerLockChildProcess,
  markScannerDeviceLockBlockedUnconfirmed,
  releaseScannerDeviceLock,
  hasAnyActiveScannerTimeOperation,
  assertNoClientConnectionOverride,
  inspectServerTimeTrustReadOnly,
  getScannerTimeManagementOverview,
  checkSingleScannerTime,
  checkAllScannersTime,
  syncSingleScannerTime,
  syncAllScannersTime,
} from './timeService.ts';

import {
  isSharedLockHeld,
  isSharedLockOwnedBy,
  markSharedLockTerminationUnconfirmed,
  releaseSharedLock,
  tryAcquireSharedLock,
} from '../automation/coordinator.ts';

// Test Double hook strictly for automated integration tests (never active in production)
let testDoubleScannerOutput: string | Error | null = null;
let scannerSyncMutexLocked = false;
export type ScannerProcessingFailureHookForTests = {
  mode: 'MAPPING_FAILURE' | 'ATTENDANCE_PARTIAL_FAILURE' | 'ATTENDANCE_TOTAL_FAILURE';
  errorMessage?: string;
} | null;
let testProcessingFailureHook: ScannerProcessingFailureHookForTests = null;

export function setScannerExeTestDouble(output: string | Error | null): void {
  testDoubleScannerOutput = output;
}

export function setScannerProcessingFailureHookForTests(
  hook: ScannerProcessingFailureHookForTests
): void {
  if (process.env.NODE_ENV === 'production' && !process.env.SAM_ATT_ALLOW_TEST_HOOKS) {
    return;
  }
  testProcessingFailureHook = hook;
}

export function isScannerSyncLocked(): boolean {
  return (
    scannerSyncMutexLocked ||
    hasAnyActiveScannerTimeOperation() ||
    isSharedLockHeld('SCANNER_IO')
  );
}

export function setScannerSyncLockForTests(locked: boolean): void {
  scannerSyncMutexLocked = locked;
}

/**
 * Validates that an incoming object strictly conforms to the 6-field Scanner Reader EXE JSON contract:
 * { machineNo, enrollNumber, scanDateTime, verifyMode, inOutMode, workCode }
 */
export function validateSixFieldEvent(raw: unknown): SixFieldScannerEvent {
  if (!raw || typeof raw !== 'object') {
    throw new Error('INVALID_EVENT_OBJECT: Event must be a JSON object');
  }
  const obj = raw as Record<string, unknown>;
  const machineNo = Number(obj.machineNo);
  const enrollNumber = String(obj.enrollNumber ?? '').trim();
  const scanDateTime = String(obj.scanDateTime ?? '').trim();
  const verifyMode = Number(obj.verifyMode);
  const inOutMode = Number(obj.inOutMode);
  const workCode = Number(obj.workCode);

  if (!Number.isInteger(machineNo) || machineNo <= 0) {
    throw new Error(`INVALID_MACHINE_NO: ${String(obj.machineNo)}`);
  }
  if (!enrollNumber) {
    throw new Error('INVALID_ENROLL_NUMBER: enrollNumber cannot be empty');
  }
  if (!scanDateTime) {
    throw new Error('INVALID_SCAN_DATETIME: scanDateTime cannot be empty');
  }
  if (!Number.isInteger(verifyMode) || !Number.isInteger(inOutMode) || !Number.isInteger(workCode)) {
    throw new Error('INVALID_MODE_FIELDS: verifyMode, inOutMode, and workCode must be integers');
  }

  return {
    machineNo,
    enrollNumber,
    scanDateTime,
    verifyMode,
    inOutMode,
    workCode,
  };
}

function isDuplicateKeyError(err: unknown): boolean {
  const code = String((err as { code?: string })?.code || '');
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    code === 'ER_DUP_ENTRY' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    /UNIQUE constraint failed|Duplicate entry/i.test(msg)
  );
}

/**
 * บันทึกชุดข้อมูลสแกน 6 ฟิลด์ลงตาราง `raw_scans` แบบ Append-Only และ Atomic Deduplication
 * - ใช้ INSERT IGNORE ระดับฐานข้อมูล + จับ Duplicate Error เพื่อให้ปลอดภัยภายใต้ Concurrency
 * - ติดตามวันที่ที่เกี่ยวข้องทั้งรายการใหม่และรายการที่มีอยู่แล้ว เพื่อให้การจับคู่บุคลากรและการ Reprocess
 *   ทำงานได้ครบถ้วนแม้เป็นการดึงซ้ำหลังเพิ่ม mapping บุคลากรแล้ว
 * - รองรับสถานะ PARTIAL_SUCCESS เมื่อบางเครื่องหรือบางรายการไม่สำเร็จโดยไม่ทำข้อมูลเครื่องที่สำเร็จหาย
 */
export async function ingestSixFieldEventsBatch(
  rawEvents: unknown[],
  triggerMode: string,
  triggeredBy: string,
  machineNoFilter?: number | null,
  options?: {
    rangeFilter?: ResolvedScannerSyncRange | null;
    allowPartialInvalidEvents?: boolean;
    machineResults?: ScannerMachineStatusReport[];
    partialFailure?: boolean;
    warningMessage?: string | null;
    actorRole?: string;
    actorUserId?: number;
    historicalMappingMode?: 'NONE' | 'AUTHORIZED_SCOPE';
    pauseIfHrHistoricalEligible?: boolean;
    onProgress?: (
      step: string,
      processed?: number,
      total?: number,
      stage?: CentralJobStage
    ) => void;
  }
): Promise<{
  syncRunId: number;
  status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' | 'AWAITING_CONFIRMATION';
  requiresHistoricalConfirmation?: boolean;
  historicalMappingConfirmed?: boolean;
  confirmationToken?: string | null;
  confirmationSummary?: Record<string, unknown> | null;
  totalRead: number;
  totalReadFromDevice: number;
  totalRawInScope: number;
  matchedInRange: number;
  filteredOutCount: number;
  newInserted: number;
  duplicatesSkipped: number;
  existingRawReprocessedCount: number;
  existingRawInScopeCount: number;
  failedCount: number;
  errorCount: number;
  failedSamples: string[];
  matchedScansCount: number;
  newlyMatchedScansCount: number;
  normalMappedCount: number;
  historicalMappedCount: number;
  historicalNewlyMatchedCount: number;
  historicalEligibleRemainingCount: number;
  unmatchedCount: number;
  conflictScansCount: number;
  unmatchedReasons: UnmatchedReasonBreakdown;
  unmatchedSamples: UnmatchedScanSample[];
  attendanceCreatedCount: number;
  attendanceUpdatedCount: number;
  manualEditsPreservedCount: number;
  durationMs: number;
  affectedDates: string[];
  syncMode: string;
  canonicalImportType: string;
  yearMonth: string | null;
  filterFromBkk: string | null;
  filterToBkk: string | null;
  filterStrategy: string | null;
  filterModeNotice: string | null;
  exeLimitationWarning: string | null;
  exeDaysArgUsed: number | null;
  machineResults: ScannerMachineStatusReport[];
  warningMessage: string | null;
  scannerImportSummary: {
    status: 'SUCCESS' | 'PARTIAL_SUCCESS';
    totalReadFromDevice: number;
    matchedInRange: number;
    filteredOutCount: number;
    newInserted: number;
    duplicatesSkipped: number;
    failedCount: number;
    failedSamples: string[];
    machineResults: ScannerMachineStatusReport[];
  };
  mappingSummary: {
    status: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'AWAITING_CONFIRMATION';
    totalEvaluated: number;
    matchedCount: number;
    newlyMatchedCount: number;
    normalMappedCount: number;
    historicalMappedCount: number;
    historicalNewlyMatchedCount: number;
    historicalEligibleRemainingCount: number;
    existingRawReprocessedCount: number;
    existingRawInScopeCount: number;
    unmatchedCount: number;
    conflictCount: number;
    batchesProcessed: number;
    unmatchedReasons: UnmatchedReasonBreakdown;
    unmatchedSamples: UnmatchedScanSample[];
    errorCode: string | null;
    errorMessage: string | null;
  };
  attendanceProcessingSummary: {
    status: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' | 'SKIPPED';
    dateFrom: string | null;
    dateTo: string | null;
    totalProcessed: number;
    insertedCount: number;
    updatedCount: number;
    changedCount: number;
    unchangedCount: number;
    manualEditsPreservedCount: number;
    closedPeriodSkippedCount: number;
    closedPeriodsSkipped: string[];
    batchesTotal: number;
    batchesCompleted: number;
    batchesFailed: number;
    failedBatches: ChunkedBatchOutcome[];
    errorCode: string | null;
    errorMessage: string | null;
  };
}> {
  const pipelineStartedAtMs = Date.now();
  const rangeFilter = options?.rangeFilter ?? null;
  const allowPartialInvalid = Boolean(options?.allowPartialInvalidEvents);
  const totalReadFromDevice = rawEvents.length;
  const machineResults = Array.isArray(options?.machineResults) ? options.machineResults : [];

  options?.onProgress?.(
    rangeFilter?.filterFromBkk && rangeFilter?.filterToBkk
      ? `กำลังตรวจสอบและคัดกรองช่วงเวลา ${rangeFilter.filterFromBkk} ถึง ${rangeFilter.filterToBkk} (อ่านพบ ${totalReadFromDevice} รายการ)...`
      : `กำลังตรวจสอบโครงสร้างข้อมูลสแกน 6 ฟิลด์ (${totalReadFromDevice} รายการ)...`,
    0,
    totalReadFromDevice,
    'DEDUPLICATING'
  );

  const inRangeEvents: Array<{
    event: SixFieldScannerEvent;
    dedupKey: string;
    canonicalBkkTime: string;
  }> = [];
  let filteredOutCount = 0;
  let failedCount = 0;
  const failedSamples: string[] = [];

  for (const item of rawEvents) {
    try {
      const ev = validateSixFieldEvent(item);
      const { dedupKey, canonicalBkkTime } = computeRawScanDedupKey(ev);
      if (
        rangeFilter &&
        !isCanonicalBkkTimeInRange(
          canonicalBkkTime,
          rangeFilter.filterFromBkk,
          rangeFilter.filterToBkk
        )
      ) {
        filteredOutCount++;
        continue;
      }
      inRangeEvents.push({ event: ev, dedupKey, canonicalBkkTime });
    } catch (evErr: unknown) {
      if (!allowPartialInvalid) {
        throw evErr;
      }
      failedCount++;
      if (failedSamples.length < 5) {
        failedSamples.push(evErr instanceof Error ? evErr.message : String(evErr));
      }
    }
  }

  const matchedInRange = inRangeEvents.length;
  const syncScopeMode = rangeFilter?.syncMode || 'ALL_RECORDS';
  const canonicalImportType = rangeFilter?.canonicalImportType || 'ALL_RECORDS';
  const importYearMonth = rangeFilter?.yearMonth ?? null;
  const filterFromBkk = rangeFilter?.filterFromBkk ?? null;
  const filterToBkk = rangeFilter?.filterToBkk ?? null;
  const filterStrategy = rangeFilter?.filterStrategy ?? null;

  const runRes = await dbExecute(
    `INSERT INTO sync_runs (
      trigger_mode, machine_no, status,
      sync_scope_mode, import_year_month, filter_from_bkk, filter_to_bkk, filter_strategy,
      total_events_read, matched_in_range_count, filtered_out_count, failed_events_count,
      machine_results_json, triggered_by
    ) VALUES (?, ?, 'RUNNING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      triggerMode,
      machineNoFilter ?? null,
      syncScopeMode,
      importYearMonth,
      filterFromBkk,
      filterToBkk,
      filterStrategy,
      totalReadFromDevice,
      matchedInRange,
      filteredOutCount,
      failedCount,
      machineResults.length > 0 ? JSON.stringify(machineResults) : null,
      triggeredBy,
    ]
  );
  const syncRunId = runRes.insertId || 1;

  options?.onProgress?.(
    `กำลังตรวจสอบรายการซ้ำและบันทึกสแกนใหม่ (ตรงช่วงเวลา ${matchedInRange} จาก ${totalReadFromDevice} รายการ)...`,
    0,
    Math.max(1, matchedInRange),
    'DEDUPLICATING'
  );

  // Stage 3 & 4: Deduplication + Append-Only RAW Persistence in bounded batches (250/batch)
  const RAW_INGEST_BATCH_SIZE = 250;
  let newInserted = 0;
  let duplicatesSkipped = 0;
  const newlyInsertedRawScanIds = new Set<number>();
  const affectedDateSet = new Set<string>();

  for (let batchStart = 0; batchStart < inRangeEvents.length; batchStart += RAW_INGEST_BATCH_SIZE) {
    const batchSlice = inRangeEvents.slice(batchStart, batchStart + RAW_INGEST_BATCH_SIZE);
    for (let j = 0; j < batchSlice.length; j++) {
      const { event, dedupKey, canonicalBkkTime } = batchSlice[j];
      const scanDate = canonicalBkkTime.slice(0, 10);
      if (scanDate) {
        // รวมวันที่ของทุกรายการในช่วง (แม้จะเป็น duplicate) เพื่อให้ mapping & attendance recovery ทำงานครบ
        affectedDateSet.add(scanDate);
      }

      const payloadJson = JSON.stringify(event);
      try {
        const insertRes = await dbExecute(
          `INSERT IGNORE INTO raw_scans (
            event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
            verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state, sync_run_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'IMMUTABLE_RAW', ?)`,
          [
            dedupKey,
            event.machineNo,
            event.enrollNumber,
            event.scanDateTime,
            canonicalBkkTime,
            event.verifyMode,
            event.inOutMode,
            event.workCode,
            payloadJson,
            syncRunId,
          ]
        );

        if (Number(insertRes.affectedRows || 0) === 0) {
          duplicatesSkipped++;
        } else {
          if (insertRes.insertId) {
            newlyInsertedRawScanIds.add(Number(insertRes.insertId));
            await dbExecute(
              `INSERT IGNORE INTO raw_scan_mappings (
                raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note
              ) VALUES (?, ?, ?, NULL, 'UNMATCHED', 'PENDING_INITIAL_RESOLUTION')`,
              [insertRes.insertId, dedupKey, event.enrollNumber]
            );
          }
          newInserted++;
        }
      } catch (insErr: unknown) {
        if (isDuplicateKeyError(insErr)) {
          duplicatesSkipped++;
        } else {
          throw insErr;
        }
      }
    }

    const processedSoFar = Math.min(inRangeEvents.length, batchStart + batchSlice.length);
    if (matchedInRange > 0) {
      options?.onProgress?.(
        `ตรวจสอบรายการซ้ำและบันทึกสแกนดิบแล้ว ${processedSoFar}/${matchedInRange} รายการ (ใหม่ ${newInserted}, ซ้ำ ${duplicatesSkipped})...`,
        processedSoFar,
        matchedInRange,
        'DEDUPLICATING'
      );
    }
  }

  const sortedDates = Array.from(affectedDateSet).sort();
  let matchedScansCount = 0;
  let newlyMatchedScansCount = 0;
  let normalMappedCount = 0;
  let historicalMappedCount = 0;
  let historicalNewlyMatchedCount = 0;
  let historicalEligibleRemainingCount = 0;
  let historicalEligibleRawScanIds: number[] = [];
  let existingRawReprocessedCount = 0;
  let totalRawInScope = 0;
  let existingRawInScopeCount = 0;
  let unmatchedCount = 0;
  let conflictScansCount = 0;
  let mappingTotalEvaluated = 0;
  let mappingBatchesProcessed = 0;
  let mappingStatus: 'SUCCESS' | 'FAILED' | 'SKIPPED' | 'AWAITING_CONFIRMATION' = 'SKIPPED';
  let mappingErrorCode: string | null = null;
  let mappingErrorMessage: string | null = null;
  let unmatchedReasons: UnmatchedReasonBreakdown = {
    NO_FINGERPRINT_MAPPING: 0,
    BEFORE_EFFECTIVE_FROM: 0,
    AFTER_EFFECTIVE_TO: 0,
    DUPLICATE_CONFLICT: 0,
  };
  let unmatchedSamples: UnmatchedScanSample[] = [];
  let attendanceCreatedCount = 0;
  let attendanceUpdatedCount = 0;
  let manualEditsPreservedCount = 0;

  const actorRoleUpper = String(options?.actorRole || '').trim().toUpperCase();
  const isDateRangeScope =
    canonicalImportType === 'DATE_RANGE' ||
    canonicalImportType === 'CUSTOM_RANGE' ||
    syncScopeMode === 'DATE_RANGE' ||
    syncScopeMode === 'CUSTOM_RANGE';

  let processFrom: string | null = sortedDates.length > 0 ? sortedDates[0] : null;
  let processTo: string | null = sortedDates.length > 0 ? sortedDates[sortedDates.length - 1] : null;

  if (rangeFilter?.dateFrom && rangeFilter?.dateTo) {
    if (!processFrom || rangeFilter.dateFrom < processFrom) processFrom = rangeFilter.dateFrom;
    if (!processTo || rangeFilter.dateTo > processTo) processTo = rangeFilter.dateTo;
  }

  const isAllRecordsScope =
    !rangeFilter ||
    canonicalImportType === 'ALL_RECORDS' ||
    canonicalImportType === 'FULL_HISTORICAL' ||
    syncScopeMode === 'ALL_RECORDS' ||
    syncScopeMode === 'FULL_HISTORICAL' ||
    syncScopeMode === 'ALL';

  if (isAllRecordsScope) {
    const dbBounds = await getRawScansHistoricalDateBounds();
    if (dbBounds.minDate && (!processFrom || dbBounds.minDate < processFrom)) {
      processFrom = dbBounds.minDate;
    }
    if (dbBounds.maxDate && (!processTo || dbBounds.maxDate > processTo)) {
      processTo = dbBounds.maxDate;
    }
  }

  let attendanceStatus: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' | 'SKIPPED' = 'SKIPPED';
  let attendanceTotalProcessed = 0;
  let attendanceChangedCount = 0;
  let attendanceUnchangedCount = 0;
  let closedPeriodSkippedCount = 0;
  let closedPeriodsSkipped: string[] = [];
  let batchesTotal = 0;
  let batchesCompleted = 0;
  let batchesFailed = 0;
  let failedBatches: ChunkedBatchOutcome[] = [];
  let attendanceErrorCode: string | null = null;
  let attendanceErrorMessage: string | null = null;
  let effectiveProcessFrom: string | null = processFrom;

  const effectivePolicy = await getSystemEffectiveDatePolicy();
  if (processFrom && processTo && effectivePolicy.excludePreEffectiveProcessing) {
    const effGuard = applyEffectiveDateRangeGuard(processFrom, processTo, effectivePolicy, 'PROCESS');
    if (effGuard.fullyExcluded) {
      processFrom = null;
      processTo = null;
      effectiveProcessFrom = null;
    } else if (effGuard.clamped) {
      processFrom = effGuard.effectiveFrom;
      processTo = effGuard.effectiveTo;
    }
  }

  if (processFrom && processTo && processFrom <= processTo) {
    // Expand by -1 day whenever incoming OR existing RAW scans exist in scope
    // so post-midnight OUT scans always link to the previous day's cross-midnight shift (ATT-01)
    let hasRawInScope = sortedDates.length > 0;
    if (!hasRawInScope) {
      const existingCheck = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM raw_scans WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?`,
        [`${processFrom} 00:00:00`, `${processTo} 23:59:59`]
      );
      hasRawInScope = Number(existingCheck[0]?.cnt ?? 0) > 0;
    }
    effectiveProcessFrom = hasRawInScope ? addDaysYmd(processFrom, -1) : processFrom;

    const scopeCntRows = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt
       FROM raw_scans
       WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?${machineNoFilter ? ' AND machine_no = ?' : ''}`,
      machineNoFilter
        ? [`${processFrom} 00:00:00`, `${processTo} 23:59:59`, machineNoFilter]
        : [`${processFrom} 00:00:00`, `${processTo} 23:59:59`]
    );
    totalRawInScope = Number(scopeCntRows[0]?.cnt ?? 0);
    existingRawInScopeCount = Math.max(0, totalRawInScope - newInserted);

    const effectiveHistoricalMode: 'NONE' | 'AUTHORIZED_SCOPE' =
      options?.historicalMappingMode === 'AUTHORIZED_SCOPE'
        ? 'AUTHORIZED_SCOPE'
        : actorRoleUpper === 'ADMIN' && (isAllRecordsScope || isDateRangeScope)
          ? 'AUTHORIZED_SCOPE'
          : 'NONE';

    // Stage 5: Unified Personnel Mapping (always runs for new + existing unmapped RAW in job scope, batched 500/batch)
    let mappingFailed = false;
    try {
      options?.onProgress?.(
        `กำลังจับคู่รหัสลายนิ้วมือกับทะเบียนบุคลากร (${processFrom} ถึง ${processTo})...`,
        0,
        Math.max(1, matchedInRange),
        'MAPPING'
      );

      if (testProcessingFailureHook?.mode === 'MAPPING_FAILURE') {
        const err = new Error(
          testProcessingFailureHook.errorMessage ||
            'SIMULATED_MAPPING_FAILURE: Simulated personnel mapping failure'
        ) as Error & { code?: string };
        err.code = 'MAPPING_PROCESSING_FAILED';
        throw err;
      }

      const mapStats = await resolveRawScanPersonnelMappings(effectiveProcessFrom, processTo, {
        machineNo: machineNoFilter ?? null,
        batchSize: 500,
        excludeRawScanIdsFromExistingCount: newlyInsertedRawScanIds,
        scopeDateFrom: processFrom,
        scopeDateTo: processTo,
        historicalMappingMode: effectiveHistoricalMode,
        historicalScopeDateFrom: processFrom,
        historicalScopeDateTo: processTo,
        historicalMachineNo: machineNoFilter ?? null,
        historicalActor: triggeredBy,
        onBatchProgress: (processedTotal, batchNumber) => {
          options?.onProgress?.(
            `กำลังจับคู่รหัสสแกนกับทะเบียนบุคลากร Batch #${batchNumber} (ประมวลผลแล้ว ${processedTotal} รายการ)...`,
            processedTotal,
            Math.max(processedTotal + 1, matchedInRange),
            'MAPPING'
          );
        },
      });
      mappingTotalEvaluated = mapStats.totalEvaluated;
      matchedScansCount = mapStats.matchedCount;
      newlyMatchedScansCount = mapStats.newlyMatched;
      normalMappedCount = mapStats.normalMappedCount;
      historicalMappedCount = mapStats.historicalMappedCount;
      historicalNewlyMatchedCount = mapStats.historicalNewlyMatchedCount;
      historicalEligibleRemainingCount = mapStats.historicalEligibleRemainingCount;
      historicalEligibleRawScanIds = mapStats.historicalEligibleRawScanIds;
      existingRawReprocessedCount = mapStats.existingUnmappedReprocessed;
      unmatchedCount = mapStats.unmatchedCount;
      conflictScansCount = mapStats.conflictCount;
      unmatchedReasons = mapStats.unmatchedReasons;
      unmatchedSamples = mapStats.unmatchedSamples;
      mappingBatchesProcessed = mapStats.batchesProcessed;
      mappingStatus = 'SUCCESS';
    } catch (mapErr: unknown) {
      mappingFailed = true;
      mappingStatus = 'FAILED';
      mappingErrorCode = (mapErr as { code?: string })?.code || 'MAPPING_PROCESSING_FAILED';
      mappingErrorMessage = sanitizeScannerErrorMessage(
        mapErr instanceof Error ? mapErr.message : String(mapErr)
      );
    }

    if (
      !mappingFailed &&
      options?.pauseIfHrHistoricalEligible &&
      historicalEligibleRemainingCount > 0
    ) {
      const inspection = await inspectHistoricalMappingScope({
        dateFrom: processFrom,
        dateTo: processTo,
        machineNo: machineNoFilter ?? null,
      });
      const eligibleIdsForConfirm =
        inspection.historicalEligibleRawScanIds.length > 0
          ? inspection.historicalEligibleRawScanIds
          : historicalEligibleRawScanIds;

      const scannerImportStatusOnPause: 'SUCCESS' | 'PARTIAL_SUCCESS' =
        Boolean(options?.partialFailure) || (failedCount > 0 && matchedInRange > 0)
          ? 'PARTIAL_SUCCESS'
          : 'SUCCESS';

      await dbExecute(
        `UPDATE sync_runs
         SET status = 'AWAITING_CONFIRMATION',
             matched_in_range_count = ?, filtered_out_count = ?, failed_events_count = ?,
             new_scans_inserted = ?, duplicate_scans_skipped = ?,
             matched_scans_count = ?, unmatched_scans_count = ?, conflict_scans_count = ?,
             machine_results_json = ?, error_message = ?
         WHERE id = ?`,
        [
          matchedInRange,
          filteredOutCount,
          failedCount,
          newInserted,
          duplicatesSkipped,
          matchedScansCount,
          unmatchedCount,
          conflictScansCount,
          machineResults.length > 0 ? JSON.stringify(machineResults) : null,
          'รอเจ้าหน้าที่ยืนยันการจับคู่ข้อมูลย้อนหลัง (AWAITING_CONFIRMATION)',
          syncRunId,
        ]
      );

      const challenge = issueHistoricalConfirmationChallenge({
        operation: 'SCANNER_SYNC_HISTORICAL',
        userId: Number(options?.actorUserId || 0),
        username: triggeredBy,
        role: actorRoleUpper || 'RESPONSIBLE_STAFF',
        machineNo: machineNoFilter ?? null,
        dateFrom: processFrom,
        dateTo: processTo,
        effectiveProcessFrom: effectiveProcessFrom || processFrom,
        processTo,
        syncRunId,
        syncMode: syncScopeMode,
        canonicalImportType,
        yearMonth: importYearMonth,
        filterFromBkk,
        filterToBkk,
        filterStrategy,
        filterModeNotice: rangeFilter?.filterModeNotice ?? null,
        exeLimitationWarning: rangeFilter?.exeLimitationWarning ?? null,
        exeDaysArgUsed: rangeFilter?.exeDaysArg ?? null,
        totalReadFromDevice,
        matchedInRange,
        filteredOutCount,
        newInserted,
        duplicatesSkipped,
        existingRawInScopeCount,
        normalMappedCount,
        unmatchedRemainingCount: unmatchedCount,
        conflictCount: conflictScansCount,
        protectedAttendanceCount: inspection.protectedAttendanceCount,
        failedCount,
        failedSamples,
        machineResults: machineResults as unknown as Array<Record<string, unknown>>,
        partialFailure: Boolean(options?.partialFailure),
        warningMessage: options?.warningMessage ?? null,
        scannerImportStatus: scannerImportStatusOnPause,
        durationMs: Math.max(0, Date.now() - pipelineStartedAtMs),
        affectedDates: sortedDates,
        eligibleRawScanIds: eligibleIdsForConfirm,
      });

      const failedMachinesOnPause = machineResults.filter(
        (m) => String(m.status || '').toUpperCase() !== 'OK'
      ).length;
      const pauseDurationMs = Math.max(0, Date.now() - pipelineStartedAtMs);

      return {
        syncRunId,
        status: 'AWAITING_CONFIRMATION',
        requiresHistoricalConfirmation: true,
        historicalMappingConfirmed: false,
        confirmationToken: challenge.confirmationToken,
        confirmationSummary: {
          challengeId: challenge.challengeId,
          expiresAtIso: challenge.expiresAtIso,
          machineNo: machineNoFilter ?? null,
          dateFrom: processFrom,
          dateTo: processTo,
          totalRawInScope,
          totalReadFromDevice,
          newInserted,
          existingRawInScopeCount,
          duplicatesSkipped,
          normalMappedCount,
          historicalEligibleCount: eligibleIdsForConfirm.length,
          unmatchedCount,
          conflictCount: conflictScansCount,
          protectedAttendanceCount: inspection.protectedAttendanceCount,
          closedPeriods: inspection.closedPeriods,
          samples: inspection.historicalEligibleSamples,
        },
        totalRead: totalReadFromDevice,
        totalReadFromDevice,
        totalRawInScope,
        matchedInRange,
        filteredOutCount,
        newInserted,
        duplicatesSkipped,
        existingRawReprocessedCount,
        existingRawInScopeCount,
        failedCount,
        errorCount: failedCount + failedMachinesOnPause,
        failedSamples,
        matchedScansCount,
        newlyMatchedScansCount,
        normalMappedCount,
        historicalMappedCount,
        historicalNewlyMatchedCount,
        historicalEligibleRemainingCount: eligibleIdsForConfirm.length,
        unmatchedCount,
        conflictScansCount,
        unmatchedReasons,
        unmatchedSamples,
        attendanceCreatedCount: 0,
        attendanceUpdatedCount: 0,
        manualEditsPreservedCount: 0,
        durationMs: pauseDurationMs,
        affectedDates: sortedDates,
        syncMode: syncScopeMode,
        canonicalImportType,
        yearMonth: importYearMonth,
        filterFromBkk,
        filterToBkk,
        filterStrategy,
        filterModeNotice: rangeFilter?.filterModeNotice ?? null,
        exeLimitationWarning: rangeFilter?.exeLimitationWarning ?? null,
        exeDaysArgUsed: rangeFilter?.exeDaysArg ?? null,
        machineResults,
        warningMessage:
          options?.warningMessage ??
          `พบข้อมูลสแกนที่เกิดก่อนวันที่มีผลของรหัสสแกนจำนวน ${eligibleIdsForConfirm.length} รายการ รอการยืนยันการจับคู่ย้อนหลัง`,
        scannerImportSummary: {
          status: scannerImportStatusOnPause,
          totalReadFromDevice,
          matchedInRange,
          filteredOutCount,
          newInserted,
          duplicatesSkipped,
          failedCount,
          failedSamples,
          machineResults,
        },
        mappingSummary: {
          status: 'AWAITING_CONFIRMATION',
          totalEvaluated: mappingTotalEvaluated,
          matchedCount: matchedScansCount,
          newlyMatchedCount: newlyMatchedScansCount,
          normalMappedCount,
          historicalMappedCount,
          historicalNewlyMatchedCount,
          historicalEligibleRemainingCount: eligibleIdsForConfirm.length,
          existingRawReprocessedCount,
          existingRawInScopeCount,
          unmatchedCount,
          conflictCount: conflictScansCount,
          batchesProcessed: mappingBatchesProcessed,
          unmatchedReasons,
          unmatchedSamples,
          errorCode: null,
          errorMessage: null,
        },
        attendanceProcessingSummary: {
          status: 'SKIPPED',
          dateFrom: effectiveProcessFrom,
          dateTo: processTo,
          totalProcessed: 0,
          insertedCount: 0,
          updatedCount: 0,
          changedCount: 0,
          unchangedCount: 0,
          manualEditsPreservedCount: 0,
          closedPeriodSkippedCount: 0,
          closedPeriodsSkipped: [],
          batchesTotal: 0,
          batchesCompleted: 0,
          batchesFailed: 0,
          failedBatches: [],
          errorCode: null,
          errorMessage: 'รอเจ้าหน้าที่ยืนยันการจับคู่ข้อมูลย้อนหลังก่อนคำนวณเวลาปฏิบัติงาน',
        },
      };
    }

    // Stage 6: Unified Chunked Attendance Processing (skips duplicate mapping pass since Stage 5 already ran)
    if (!mappingFailed) {
      try {
        options?.onProgress?.(
          `กำลังคำนวณและจับคู่เวลาเข้า-ออกงานกับตารางเวร (${processFrom} ถึง ${processTo})...`,
          0,
          1,
          'PROCESSING_ATTENDANCE'
        );

        const activeHook = testProcessingFailureHook;
        const simulateBatchFailureForTests =
          activeHook?.mode === 'ATTENDANCE_PARTIAL_FAILURE'
            ? (batch: { batchIndex: number }) => {
                if (batch.batchIndex === 2) {
                  throw new Error(
                    activeHook.errorMessage ||
                      'SIMULATED_ATTENDANCE_PARTIAL_FAILURE: Batch 2 failed'
                  );
                }
              }
            : activeHook?.mode === 'ATTENDANCE_TOTAL_FAILURE'
              ? () => {
                  throw new Error(
                    activeHook.errorMessage ||
                      'SIMULATED_ATTENDANCE_TOTAL_FAILURE: All attendance batches failed'
                  );
                }
              : undefined;

        const reprocessRes = await chunkedReprocessAttendanceRange({
          dateFrom: effectiveProcessFrom,
          dateTo: processTo,
          actorUsername: triggeredBy,
          chunkDays: 14,
          skipMappingResolution: true,
          simulateBatchFailureForTests,
          onBatchProgress: ({ completedBatches, totalBatches, currentRange }) => {
            options?.onProgress?.(
              `กำลังประมวลผลตารางเวร Batch ${Math.min(totalBatches, completedBatches + 1)}/${totalBatches} (${currentRange})...`,
              completedBatches,
              totalBatches,
              'PROCESSING_ATTENDANCE'
            );
          },
        });
        attendanceCreatedCount = reprocessRes.insertedCount;
        attendanceUpdatedCount = reprocessRes.updatedCount;
        attendanceTotalProcessed = reprocessRes.totalProcessed;
        attendanceChangedCount = reprocessRes.changedCount;
        attendanceUnchangedCount = reprocessRes.unchangedCount;
        manualEditsPreservedCount = reprocessRes.manualEditsPreservedCount;
        closedPeriodSkippedCount = reprocessRes.closedPeriodSkippedCount;
        closedPeriodsSkipped = reprocessRes.closedPeriodsSkipped;
        batchesTotal = reprocessRes.batchesTotal;
        batchesCompleted = reprocessRes.batchesCompleted;
        batchesFailed = reprocessRes.batchesFailed;
        failedBatches = reprocessRes.failedBatches;
        attendanceStatus = reprocessRes.status;
        if (batchesFailed > 0) {
          attendanceErrorCode =
            reprocessRes.failedBatches[0]?.errorCode ||
            (attendanceStatus === 'FAILED'
              ? 'ATTENDANCE_PROCESSING_FAILED'
              : 'ATTENDANCE_BATCH_PARTIAL_FAILED');
          attendanceErrorMessage =
            attendanceStatus === 'FAILED'
              ? `การประมวลผลเวลาปฏิบัติงานล้มเหลวทั้งหมด (${batchesFailed}/${batchesTotal} ช่วง): ${reprocessRes.failedBatches[0]?.errorMessage || 'กรุณาตรวจสอบและลองประมวลผลซ้ำ'}`
              : `ประมวลผลเวลาปฏิบัติงานสำเร็จ ${batchesCompleted}/${batchesTotal} ช่วง (${batchesFailed} ช่วงไม่สำเร็จ)`;
        }
      } catch (attErr: unknown) {
        // Preserve saved raw_scans and update sync_runs cleanly instead of leaving RUNNING orphan row
        attendanceStatus = 'FAILED';
        attendanceErrorCode = (attErr as { code?: string })?.code || 'ATTENDANCE_PROCESSING_FAILED';
        attendanceErrorMessage = sanitizeScannerErrorMessage(
          attErr instanceof Error ? attErr.message : String(attErr)
        );
        batchesTotal = Math.max(1, batchesTotal);
        batchesFailed = Math.max(1, batchesFailed);
        failedBatches = [
          {
            batchIndex: 1,
            dateFrom: effectiveProcessFrom,
            dateTo: processTo,
            status: 'FAILED',
            totalProcessed: 0,
            insertedCount: 0,
            updatedCount: 0,
            closedPeriodSkippedCount: 0,
            errorCode: attendanceErrorCode,
            errorMessage: attendanceErrorMessage,
            retryable: true,
          },
        ];
      }
    } else {
      attendanceStatus = 'SKIPPED';
      attendanceErrorCode = mappingErrorCode;
      attendanceErrorMessage = 'ข้ามขั้นตอนคำนวณเวลาปฏิบัติงาน เนื่องจากขั้นตอนจับคู่บุคลากรล้มเหลว';
    }
  }

  const failedMachinesCount = machineResults.filter(
    (m) => String(m.status || '').toUpperCase() !== 'OK'
  ).length;
  const errorCount =
    failedCount +
    failedMachinesCount +
    batchesFailed +
    (mappingStatus === 'FAILED' ? 1 : 0);

  const scannerImportStatus: 'SUCCESS' | 'PARTIAL_SUCCESS' =
    Boolean(options?.partialFailure) || (failedCount > 0 && matchedInRange > 0)
      ? 'PARTIAL_SUCCESS'
      : 'SUCCESS';

  // Honest final status: NEVER report SUCCESS if mapping or attendance processing failed!
  const finalStatus: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' =
    mappingStatus === 'FAILED' || attendanceStatus === 'FAILED'
      ? 'FAILED'
      : scannerImportStatus === 'PARTIAL_SUCCESS' ||
          attendanceStatus === 'PARTIAL_SUCCESS' ||
          failedCount > 0
        ? 'PARTIAL_SUCCESS'
        : 'SUCCESS';

  const warningParts: string[] = [];
  if (options?.warningMessage) {
    warningParts.push(options.warningMessage);
  }
  if (failedCount > 0 && matchedInRange > 0) {
    warningParts.push(
      `พบข้อมูลสแกนที่ไม่ตรงตามรูปแบบสัญญา EXE จำนวน ${failedCount} รายการ ระบบได้ข้ามรายการที่ผิดรูปแบบและบันทึกรายการที่ถูกต้องครบถ้วนแล้ว`
    );
  }
  if (mappingStatus === 'FAILED') {
    warningParts.push(
      mappingErrorMessage ||
        'ดึงและบันทึกข้อมูลสแกนดิบเรียบร้อยแล้ว แต่ขั้นตอนจับคู่รหัสลายนิ้วมือกับบุคลากรล้มเหลว สามารถกดประมวลผลซ้ำจากฐานข้อมูลได้โดยไม่เสียข้อมูลดิบ'
    );
  } else if (attendanceStatus === 'FAILED' || attendanceStatus === 'PARTIAL_SUCCESS') {
    warningParts.push(
      attendanceErrorMessage ||
        'ดึงและบันทึกข้อมูลสแกนดิบเรียบร้อยแล้ว แต่การประมวลผลเวลาปฏิบัติงานบางช่วงไม่สำเร็จ สามารถกดลองประมวลผลซ้ำได้โดยไม่ต้องดึงจากเครื่องสแกนใหม่'
    );
  }
  const warningMessage = warningParts.length > 0 ? warningParts.join(' · ') : null;
  const runErrorCode = mappingErrorCode || attendanceErrorCode || null;
  const durationMs = Math.max(0, Date.now() - pipelineStartedAtMs);

  await dbExecute(
    `UPDATE sync_runs
     SET finished_at = CURRENT_TIMESTAMP, status = ?,
         matched_in_range_count = ?, filtered_out_count = ?, failed_events_count = ?,
         new_scans_inserted = ?, duplicate_scans_skipped = ?,
         matched_scans_count = ?, unmatched_scans_count = ?, conflict_scans_count = ?,
         attendance_created_count = ?, attendance_updated_count = ?,
         machine_results_json = ?, error_code = ?, error_message = ?
     WHERE id = ?`,
    [
      finalStatus,
      matchedInRange,
      filteredOutCount,
      failedCount,
      newInserted,
      duplicatesSkipped,
      matchedScansCount,
      unmatchedCount,
      conflictScansCount,
      attendanceCreatedCount,
      attendanceUpdatedCount,
      machineResults.length > 0 ? JSON.stringify(machineResults) : null,
      runErrorCode,
      warningMessage,
      syncRunId,
    ]
  );

  if (machineNoFilter) {
    if (finalStatus === 'FAILED') {
      await dbExecute(
        `UPDATE scanner_devices
         SET last_sync_at = CURRENT_TIMESTAMP,
             last_sync_status = 'FAILED', last_error_message = ?
         WHERE machine_no = ?`,
        [warningMessage, machineNoFilter]
      );
    } else {
      await dbExecute(
        `UPDATE scanner_devices
         SET last_sync_at = CURRENT_TIMESTAMP, last_success_at = CURRENT_TIMESTAMP,
             last_sync_status = ?, last_error_message = ?
         WHERE machine_no = ?`,
        [finalStatus === 'PARTIAL_SUCCESS' ? 'PARTIAL_SUCCESS' : 'SUCCESS', warningMessage, machineNoFilter]
      );
    }
  }

  const scannerImportSummary = {
    status: scannerImportStatus,
    totalReadFromDevice,
    matchedInRange,
    filteredOutCount,
    newInserted,
    duplicatesSkipped,
    failedCount,
    failedSamples,
    machineResults,
  };

  const mappingSummary = {
    status: mappingStatus,
    totalEvaluated: mappingTotalEvaluated,
    matchedCount: matchedScansCount,
    newlyMatchedCount: newlyMatchedScansCount,
    normalMappedCount,
    historicalMappedCount,
    historicalNewlyMatchedCount,
    historicalEligibleRemainingCount,
    existingRawReprocessedCount,
    existingRawInScopeCount,
    unmatchedCount,
    conflictCount: conflictScansCount,
    batchesProcessed: mappingBatchesProcessed,
    unmatchedReasons,
    unmatchedSamples,
    errorCode: mappingErrorCode,
    errorMessage: mappingErrorMessage,
  };

  const attendanceProcessingSummary = {
    status: attendanceStatus,
    dateFrom: effectiveProcessFrom,
    dateTo: processTo,
    totalProcessed: attendanceTotalProcessed,
    insertedCount: attendanceCreatedCount,
    updatedCount: attendanceUpdatedCount,
    changedCount: attendanceChangedCount,
    unchangedCount: attendanceUnchangedCount,
    manualEditsPreservedCount,
    closedPeriodSkippedCount,
    closedPeriodsSkipped,
    batchesTotal,
    batchesCompleted,
    batchesFailed,
    failedBatches,
    errorCode: attendanceErrorCode,
    errorMessage: attendanceErrorMessage,
  };

  return {
    syncRunId,
    status: finalStatus,
    requiresHistoricalConfirmation: false,
    historicalMappingConfirmed:
      options?.historicalMappingMode === 'AUTHORIZED_SCOPE' ||
      (actorRoleUpper === 'ADMIN' && (isAllRecordsScope || isDateRangeScope)),
    totalRead: totalReadFromDevice,
    totalReadFromDevice,
    totalRawInScope,
    matchedInRange,
    filteredOutCount,
    newInserted,
    duplicatesSkipped,
    existingRawReprocessedCount,
    existingRawInScopeCount,
    failedCount,
    errorCount,
    failedSamples,
    matchedScansCount,
    newlyMatchedScansCount,
    normalMappedCount,
    historicalMappedCount,
    historicalNewlyMatchedCount,
    historicalEligibleRemainingCount,
    unmatchedCount,
    conflictScansCount,
    unmatchedReasons,
    unmatchedSamples,
    attendanceCreatedCount,
    attendanceUpdatedCount,
    manualEditsPreservedCount,
    durationMs,
    affectedDates: sortedDates,
    syncMode: syncScopeMode,
    canonicalImportType,
    yearMonth: importYearMonth,
    filterFromBkk,
    filterToBkk,
    filterStrategy,
    filterModeNotice: rangeFilter?.filterModeNotice ?? null,
    exeLimitationWarning: rangeFilter?.exeLimitationWarning ?? null,
    exeDaysArgUsed: rangeFilter?.exeDaysArg ?? null,
    machineResults,
    warningMessage,
    scannerImportSummary,
    mappingSummary,
    attendanceProcessingSummary,
  };
}

/**
 * ฟังก์ชันกลางสำหรับสั่งรัน `ScannerReader.exe` / `ScannerSyncCli.exe` (ใช้ร่วมกันทั้งการกด Manual Sync และ Automatic Scheduler)
 * - ไม่แก้ไขตัวไฟล์ EXE เดิม
 * - มีการตรวจสอบช่วงวันที่/เวลา (Asia/Bangkok) และคัดกรองบน Backend ก่อนบันทึก Raw Scans
 * - มีการล็อกป้องกันการทำงานซ้อนกัน (Concurrency Mutex) และรองรับการตรวจจับ Timeout / เครื่องสแกนไม่ตอบสนอง
 */
export async function executeScannerReaderSync(options: {
  triggerMode: string;
  actorUsername: string;
  actorRole: string;
  actorUserId?: number;
  machineNo?: number | null;
  requestId?: string;
  jobId?: string | null;
  ipAddress?: string;
  rangeInput?: ScannerSyncRangeInput;
  referenceDate?: Date;
  signal?: AbortSignal;
  heldSharedLockOwnerId?: string;
  pauseIfHrHistoricalEligible?: boolean;
  onProgress?: (
    step: string,
    processed?: number,
    total?: number,
    stage?: CentralJobStage
  ) => void;
}) {
  const cfg = loadConfig();
  const isScannerSyncCli = /ScannerSyncCli\.exe$/i.test(cfg.scanner.readerExePath);
  const isScheduledSync = options.triggerMode.toUpperCase().includes('SCHEDULED');

  // ตรวจสอบความถูกต้องของช่วงวันที่และเวลาก่อนจอง Mutex และก่อนเรียก EXE (Fail-Fast 400)
  const resolvedRange = validateAndNormalizeScannerSyncRange(options.rangeInput, {
    maxRangeDays: cfg.scanner.maxRangeDays,
    defaultExeSyncDays: cfg.scanner.syncDays,
    isScannerSyncCli,
    isScheduledSync,
    referenceDate: options.referenceDate,
  });

  const callerOwnsSharedLock = Boolean(
    options.heldSharedLockOwnerId &&
      isSharedLockOwnedBy('SCANNER_IO', options.heldSharedLockOwnerId)
  );

  if (
    scannerSyncMutexLocked ||
    hasAnyActiveScannerTimeOperation() ||
    (!callerOwnsSharedLock && isSharedLockHeld('SCANNER_IO'))
  ) {
    const conflictErr = new ScannerExeError(
      'SYNC_ALREADY_RUNNING',
      'SYNC_ALREADY_RUNNING: ระบบกำลังดึงข้อมูลหรือตรวจสอบ/ปรับเวลาเครื่องสแกนอยู่ในขณะนี้ กรุณารอให้รอบปัจจุบันเสร็จสิ้นก่อน',
      409
    );
    throw conflictErr;
  }

  let localSharedLockOwnerId: string | null = null;
  if (!callerOwnsSharedLock) {
    const ownerId = `scanner-sync:${options.requestId || Date.now()}`;
    const ownerSource =
      options.triggerMode.toUpperCase().includes('AUTO_SYNC') || isScheduledSync
        ? 'LEGACY_SCANNER_SCHEDULER'
        : 'MANUAL_SCANNER_API';
    const acquired = tryAcquireSharedLock({
      lockGroup: 'SCANNER_IO',
      ownerId,
      ownerSource,
      description: `Scanner sync (${options.triggerMode})`,
    });
    if (!acquired.acquired) {
      throw new ScannerExeError(
        'SYNC_ALREADY_RUNNING',
        `SYNC_ALREADY_RUNNING: มีกระบวนการสแกน (${acquired.existing.ownerSource}: ${acquired.existing.ownerId}) กำลังถือสิทธิ์ล็อก SCANNER_IO อยู่`,
        409
      );
    }
    localSharedLockOwnerId = ownerId;
  }

  const machineNo = options.machineNo ?? null;
  const deviceLockKey: number | 'ALL' = machineNo ?? 'ALL';
  try {
    acquireScannerDeviceLock({
      machineNo: deviceLockKey,
      operation: 'SCAN_SYNC',
      actorUsername: options.actorUsername,
      requestId: options.requestId || 'scanner-sync',
    });
  } catch {
    if (localSharedLockOwnerId) {
      releaseSharedLock('SCANNER_IO', localSharedLockOwnerId);
    }
    throw new ScannerExeError(
      'SYNC_ALREADY_RUNNING',
      'SYNC_ALREADY_RUNNING: ระบบกำลังดึงข้อมูลหรือตรวจสอบ/ปรับเวลาเครื่องสแกนอยู่ในขณะนี้ กรุณารอให้รอบปัจจุบันเสร็จสิ้นก่อน',
      409
    );
  }

  scannerSyncMutexLocked = true;
  let terminationUnconfirmed = false;
  const syncStartedAt = Date.now();
  let lastExitCode: number | null = null;
  let lastSignal: string | null = null;
  let lastStdoutBytes = 0;
  let lastStderrBytes = 0;

  try {
    let stdoutText: string;

    options.onProgress?.(
      machineNo
        ? `กำลังเชื่อมต่อเครื่องสแกนหมายเลข #${machineNo} และอ่านข้อมูลสแกน...`
        : 'กำลังเชื่อมต่อโปรแกรมอ่านเครื่องสแกนและดึงข้อมูลจากเครื่องที่เปิดใช้งาน...',
      undefined,
      undefined,
      'READING_SCANNER'
    );

    if (testDoubleScannerOutput !== null) {
      if (testDoubleScannerOutput instanceof Error) {
        throw testDoubleScannerOutput;
      }
      stdoutText = testDoubleScannerOutput;
      lastExitCode = 0;
      lastStdoutBytes = Buffer.byteLength(stdoutText, 'utf8');
      if (lastStdoutBytes > cfg.scanner.maxBufferBytes) {
        const limitMb = (cfg.scanner.maxBufferBytes / (1024 * 1024)).toFixed(1);
        throw new ScannerExeError(
          'SCANNER_OUTPUT_TOO_LARGE',
          `SCANNER_OUTPUT_TOO_LARGE: ข้อมูลจากโปรแกรมดึงสแกนมีขนาดเกินขีดจำกัด Buffer ที่ปลอดภัย (${limitMb} MB) กรุณาลดช่วงวันที่ที่เลือกหรือปรับค่า SCANNER_READER_MAX_BUFFER_BYTES`,
          413,
          {
            exitCode: 0,
            signal: null,
            stdoutBytes: lastStdoutBytes,
            stderrBytes: 0,
            durationMs: Date.now() - syncStartedAt,
          }
        );
      }
    } else {
      if (!cfg.scanner.syncEnabled && !hasScannerExeProcessRunnerForTests()) {
        throw new ScannerExeError(
          'BLOCKED_BY_EXTERNAL_CONTRACT',
          'BLOCKED_BY_EXTERNAL_CONTRACT: ปิดการเรียก ScannerReader.exe อัตโนมัติไว้ (SCANNER_SYNC_ENABLED=false) กรุณาตั้งค่า Path ของไฟล์ EXE เดิมบนเครื่อง Windows Server ก่อนเปิดใช้งานจริง',
          503
        );
      }

      const args = buildScannerExeArgs({
        isScannerSyncCli,
        exeDaysArg: resolvedRange.exeDaysArg,
        previewMode: cfg.scanner.previewMode,
        machineNo,
      });

      const exeWorkingDir = cfg.scanner.readerExePath.replace(/[\\/][^\\/]+$/, '') || process.cwd();
      const usingMockRunner = hasScannerExeProcessRunnerForTests();
      const execResult = await runScannerExeProcess({
        exePath: cfg.scanner.readerExePath,
        args,
        cwd: exeWorkingDir,
        timeoutMs: cfg.scanner.timeoutMs,
        maxBufferBytes: cfg.scanner.maxBufferBytes,
        mysqlConnectionString: cfg.scanner.mysqlConnectionString,
        signal: options.signal,
        ...(usingMockRunner
          ? {}
          : {
              onChildSpawned: (childPid: number) => {
                registerScannerLockChildProcess(deviceLockKey, childPid);
              },
              onUnconfirmedTermination: (childPid: number | null, reason: string) => {
                terminationUnconfirmed = true;
                markScannerDeviceLockBlockedUnconfirmed(deviceLockKey, reason, childPid ?? undefined);
                const activeOwner = localSharedLockOwnerId || options.heldSharedLockOwnerId;
                if (activeOwner) {
                  markSharedLockTerminationUnconfirmed('SCANNER_IO', activeOwner, reason);
                }
              },
            }),
      });

      stdoutText = execResult.stdout;
      lastExitCode = execResult.exitCode;
      lastSignal = execResult.signal;
      lastStdoutBytes = execResult.stdoutBytes;
      lastStderrBytes = execResult.stderrBytes;
    }

    const parsed = parseScannerExeJsonOutput(stdoutText, { exitCode: lastExitCode });
    const contractPayload = extractScannerContractPayload(parsed);

    if (contractPayload.machines.length > 0) {
      for (const m of contractPayload.machines) {
        if (typeof m.machineNo === 'number') {
          const machineOk = String(m.status || '').toUpperCase() === 'OK';
          await dbExecute(
            `UPDATE scanner_devices
             SET last_sync_at = CURRENT_TIMESTAMP,
                 last_sync_status = ?,
                 last_error_message = ?
             WHERE machine_no = ?`,
            [
              machineOk ? 'SUCCESS' : 'FAILED',
              machineOk
                ? null
                : sanitizeScannerErrorMessage(`สถานะจาก ScannerSyncCli: ${m.status || 'FAILED'}`),
              m.machineNo,
            ]
          );
        }
      }
    }

    if (!contractPayload.ok) {
      const errMsg = contractPayload.errorMessage;
      if (errMsg.includes('Another sync process')) {
        throw new ScannerExeError('SYNC_ALREADY_RUNNING', `SYNC_ALREADY_RUNNING: ${errMsg}`, 409);
      }
      throw new ScannerExeError(
        'SCANNER_DEVICE_UNREACHABLE',
        `SCANNER_DEVICE_UNREACHABLE: ${errMsg}`,
        503
      );
    }

    const result = await ingestSixFieldEventsBatch(
      contractPayload.events,
      options.triggerMode,
      options.actorUsername,
      machineNo,
      {
        rangeFilter: resolvedRange,
        allowPartialInvalidEvents: true,
        machineResults: contractPayload.machines,
        partialFailure: contractPayload.partialFailure,
        warningMessage: contractPayload.warningMessage,
        actorRole: options.actorRole,
        actorUserId: options.actorUserId,
        pauseIfHrHistoricalEligible: options.pauseIfHrHistoricalEligible,
        onProgress: options.onProgress,
      }
    );

    emitScannerSyncDiagnostic({
      event: 'SCANNER_SYNC_DIAGNOSTIC',
      requestId: options.requestId || 'scanner-sync',
      jobId: options.jobId ?? null,
      syncMode: resolvedRange.syncMode,
      exeDaysArgUsed: resolvedRange.exeDaysArg,
      requestedDateRange: {
        fromBkk: resolvedRange.filterFromBkk,
        toBkk: resolvedRange.filterToBkk,
      },
      durationMs: Date.now() - syncStartedAt,
      exitCode: lastExitCode,
      signal: lastSignal,
      stdoutBytes: lastStdoutBytes,
      stderrBytes: lastStderrBytes,
      bufferLimitBytes: cfg.scanner.maxBufferBytes,
      timeoutMs: cfg.scanner.timeoutMs,
      errorCode:
        result.status === 'FAILED'
          ? result.mappingSummary.errorCode || result.attendanceProcessingSummary.errorCode || 'PIPELINE_FAILED'
          : result.status === 'PARTIAL_SUCCESS'
            ? 'PARTIAL_SUCCESS'
            : null,
    });

    await writeAuditLog({
      requestId: options.requestId || 'scanner-sync',
      actorUsername: options.actorUsername,
      actorRole: options.actorRole,
      ipAddress: options.ipAddress || '127.0.0.1',
      action:
        result.status === 'AWAITING_CONFIRMATION'
          ? 'SCANNER_SYNC_AWAITING_HISTORICAL_CONFIRMATION'
          : result.status === 'FAILED'
            ? 'SCANNER_SYNC_FAILED'
            : result.status === 'PARTIAL_SUCCESS'
              ? 'SCANNER_SYNC_PARTIAL_SUCCESS'
              : 'SCANNER_SYNC_SUCCESS',
      targetType: 'SCANNER',
      targetId: machineNo ? String(machineNo) : 'ALL',
      result: result.status === 'FAILED' ? 'FAILURE' : result.status,
      errorCode:
        result.status === 'FAILED'
          ? result.mappingSummary.errorCode || result.attendanceProcessingSummary.errorCode || 'PIPELINE_FAILED'
          : undefined,
      detail: {
        actorUserId: options.actorUserId ?? null,
        actorRole: options.actorRole,
        actionType: 'SCANNER_SYNC',
        syncRunId: result.syncRunId,
        syncMode: result.syncMode,
        machineNo: machineNo ?? 'ALL',
        dateFrom: resolvedRange.dateFrom,
        dateTo: resolvedRange.dateTo,
        filterFromBkk: result.filterFromBkk,
        filterToBkk: result.filterToBkk,
        passwordReauthVerified: resolvedRange.canonicalImportType !== 'TODAY',
        historicalMappingConfirmed: Boolean(result.historicalMappingConfirmed),
        totalRawInScope: result.totalRawInScope,
        totalReadFromDevice: result.totalReadFromDevice,
        newRawInserted: result.newInserted,
        newInserted: result.newInserted,
        duplicatesSkipped: result.duplicatesSkipped,
        existingRawReprocessed: result.existingRawInScopeCount,
        existingRawReprocessedCount: result.existingRawReprocessedCount,
        normalMappedCount: result.normalMappedCount,
        historicalMappedCount: result.historicalMappedCount,
        matchedScansCount: result.matchedScansCount,
        unmatchedCount: result.unmatchedCount,
        conflictCount: result.conflictScansCount,
        attendanceProcessedCount: result.attendanceProcessingSummary.totalProcessed,
        attendanceCreatedCount: result.attendanceCreatedCount,
        attendanceUpdatedCount: result.attendanceUpdatedCount,
        manualEditsPreservedCount: result.manualEditsPreservedCount,
        resultStatus: result.status,
        status: result.status,
        errorCount: result.errorCount,
        durationMs: result.durationMs,
        timestamp: new Date().toISOString(),
      },
    });

    recordScannerSyncCompletionForScheduler({
      finishedAtBkk: getCurrentBangkokDateParts().nowDateTimeBkk,
      success: result.status !== 'FAILED',
    });

    return result;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || 'SCANNER_SYNC_FAILED';
    const rawMessage = err instanceof Error ? err.message : String(err);
    const message = sanitizeScannerErrorMessage(rawMessage);
    const meta = err instanceof ScannerExeError ? err.meta : undefined;

    emitScannerSyncDiagnostic({
      event: 'SCANNER_SYNC_DIAGNOSTIC',
      requestId: options.requestId || 'scanner-sync',
      jobId: options.jobId ?? null,
      syncMode: resolvedRange.syncMode,
      exeDaysArgUsed: resolvedRange.exeDaysArg,
      requestedDateRange: {
        fromBkk: resolvedRange.filterFromBkk,
        toBkk: resolvedRange.filterToBkk,
      },
      durationMs: meta?.durationMs ?? Date.now() - syncStartedAt,
      exitCode: meta?.exitCode ?? lastExitCode,
      signal: meta?.signal ?? lastSignal,
      stdoutBytes: meta?.stdoutBytes ?? lastStdoutBytes,
      stderrBytes: meta?.stderrBytes ?? lastStderrBytes,
      bufferLimitBytes: cfg.scanner.maxBufferBytes,
      timeoutMs: cfg.scanner.timeoutMs,
      errorCode: code,
    });

    await dbExecute(
      `INSERT INTO sync_runs (
        trigger_mode, machine_no, finished_at, status,
        sync_scope_mode, filter_from_bkk, filter_to_bkk, filter_strategy,
        total_events_read, matched_in_range_count, filtered_out_count,
        new_scans_inserted, duplicate_scans_skipped, failed_events_count, unmatched_scans_count,
        error_code, error_message, triggered_by
      ) VALUES (?, ?, CURRENT_TIMESTAMP, 'FAILED', ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?, ?)`,
      [
        options.triggerMode,
        machineNo,
        resolvedRange.syncMode,
        resolvedRange.filterFromBkk,
        resolvedRange.filterToBkk,
        resolvedRange.filterStrategy,
        code,
        message,
        options.actorUsername,
      ]
    );

    if (machineNo) {
      await dbExecute(
        `UPDATE scanner_devices
         SET last_sync_at = CURRENT_TIMESTAMP, last_sync_status = 'FAILED', last_error_message = ?
         WHERE machine_no = ?`,
        [message, machineNo]
      );
    }

    await writeAuditLog({
      requestId: options.requestId || 'scanner-sync',
      actorUsername: options.actorUsername,
      actorRole: options.actorRole,
      ipAddress: options.ipAddress || '127.0.0.1',
      action: 'SCANNER_SYNC_FAILED',
      targetType: 'SCANNER',
      targetId: machineNo ? String(machineNo) : 'ALL',
      result: 'FAILURE',
      errorCode: code,
      detail: {
        message,
        syncMode: resolvedRange.syncMode,
        exeDaysArgUsed: resolvedRange.exeDaysArg,
        filterFromBkk: resolvedRange.filterFromBkk,
        filterToBkk: resolvedRange.filterToBkk,
        stdoutBytes: meta?.stdoutBytes ?? lastStdoutBytes,
        stderrBytes: meta?.stderrBytes ?? lastStderrBytes,
        bufferLimitBytes: cfg.scanner.maxBufferBytes,
      },
    });

    recordScannerSyncCompletionForScheduler({
      finishedAtBkk: getCurrentBangkokDateParts().nowDateTimeBkk,
      success: false,
    });

    if (
      code === 'SCANNER_TERMINATION_UNCONFIRMED' ||
      code === 'SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION'
    ) {
      terminationUnconfirmed = true;
      const activeOwner = localSharedLockOwnerId || options.heldSharedLockOwnerId;
      if (activeOwner) {
        markSharedLockTerminationUnconfirmed('SCANNER_IO', activeOwner, message);
      }
    }

    throw err;
  } finally {
    scannerSyncMutexLocked = false;
    if (!terminationUnconfirmed) {
      releaseScannerDeviceLock(deviceLockKey, 'SCAN_SYNC');
      if (localSharedLockOwnerId) {
        releaseSharedLock('SCANNER_IO', localSharedLockOwnerId);
      }
    }
  }
}

export const scannersRouter = Router();

scannersRouter.get(
  '/scanners',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const rawDevices = await dbQuery('SELECT * FROM scanner_devices ORDER BY machine_no ASC');
      const isAdmin = req.user!.role === 'ADMIN';
      const devices = isAdmin
        ? rawDevices
        : rawDevices.map((d: any) => ({
            id: d.id,
            machine_no: d.machine_no,
            device_name: d.device_name,
            location_name: d.location_name,
            is_enabled: d.is_enabled,
            last_sync_status: d.last_sync_status,
            last_success_at: d.last_success_at,
            created_at: d.created_at,
            updated_at: d.updated_at,
          }));
      const schedules = isAdmin
        ? await dbQuery('SELECT * FROM sync_schedules ORDER BY cron_time ASC')
        : [];
      const syncRuns = await dbQuery('SELECT * FROM sync_runs ORDER BY id DESC LIMIT 25');
      const cfg = loadConfig();
      const isScannerSyncCli = /ScannerSyncCli\.exe$/i.test(cfg.scanner.readerExePath);
      const staffWindow = getResponsibleStaffMonthWindow();

      await refreshScannerAutoSyncConfigFromDb();

      res.json({
        devices,
        schedules,
        syncRuns,
        schedulerStatus: getScannerSchedulerStatus(),
        exeContractStatus: {
          syncEnabled: cfg.scanner.syncEnabled,
          readerExePath: isAdmin ? cfg.scanner.readerExePath : undefined,
          exeBinaryPresent: fs.existsSync(cfg.scanner.readerExePath),
          contractFields: ['machineNo', 'enrollNumber', 'scanDateTime', 'verifyMode', 'inOutMode', 'workCode'],
        },
        roleSyncPolicy: {
          role: req.user!.role,
          timezone: 'Asia/Bangkok',
          serverTodayBkkYmd: staffWindow.serverTodayBkkYmd,
          currentYearMonth: staffWindow.currentYearMonth,
          previousYearMonth: staffWindow.previousYearMonth,
          earliestAllowedYmd: isAdmin ? null : staffWindow.earliestAllowedYmd,
          allowedYearMonths: isAdmin ? null : staffWindow.allowedYearMonths,
          canDateRangeImport: isAdmin || req.user!.role === 'RESPONSIBLE_STAFF',
          canAllRecordsImport: isAdmin,
          canFullHistoricalImport: isAdmin,
          canAnyPastMonthImport: isAdmin,
          canHistoricalMappingAuto: isAdmin,
          requiresHistoricalConfirmationForHr: req.user!.role === 'RESPONSIBLE_STAFF',
          requiresPasswordConfirmationFor: [
            'DATE_RANGE',
            'ALL_RECORDS',
            'CUSTOM_RANGE',
            'FULL_HISTORICAL',
            'ALL',
            'MONTHLY',
          ],
        },
        syncRangeCapabilities: {
          timezone: 'Asia/Bangkok',
          maxRangeDays: cfg.scanner.maxRangeDays,
          has90DayLimit: false,
          supportedUiModes: ['TODAY', 'DATE_RANGE', 'ALL_RECORDS'],
          defaultScheduledSyncDays: cfg.scanner.syncDays,
          maxBufferBytes: cfg.scanner.maxBufferBytes,
          timeoutMs: cfg.scanner.timeoutMs,
          supportsTodayMode: true,
          supportsDateRangeMode: true,
          supportsAllRecordsMode: true,
          supportsCustomRangeMode: true,
          supportsMonthlyMode: true,
          supportsFullHistoricalMode: true,
          supportsAllMode: true,
          exeSupportsNativeDateTimeRange: false,
          exeSupportsNativePagination: false,
          filterStrategy: 'BACKEND_POST_READ_FILTER',
          exeBinaryName: isScannerSyncCli ? 'ScannerSyncCli.exe' : 'ScannerReader.exe',
          explanationTh: isScannerSyncCli
            ? `ระบบดึงข้อมูลผ่าน ScannerSyncCli.exe (ไม่จำกัด 90 วันบน Backend) แล้วคัดกรองช่วงวันที่ตามเวลาประเทศไทย (Asia/Bangkok) ตรวจสอบรายการซ้ำ จับคู่รหัสสแกนกับบุคลากรทั้ง RAW ใหม่และ RAW เดิมที่ค้าง และประมวลผลตารางเวรแบบ Batch ทั้งนี้โปรแกรม EXE เดิมไม่รองรับ native pagination/streaming และจำนวนสแกนย้อนหลังที่ดึงได้จากตัวเครื่องขึ้นอยู่กับหน่วยความจำของเครื่องสแกนแต่ละเครื่อง`
            : `ระบบอ่านข้อมูลจากโปรแกรมเครื่องสแกนเดิม แล้วคัดกรองช่วงวันที่ตามเวลาประเทศไทย (Asia/Bangkok) ตรวจสอบรายการซ้ำ จับคู่รหัสสแกนกับบุคลากรทั้ง RAW ใหม่และ RAW เดิมที่ค้าง และประมวลผลตารางเวรแบบ Batch`,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.get(
  '/scanners/scheduler/status',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (_req, res) => {
    await refreshScannerAutoSyncConfigFromDb();
    res.json(getScannerSchedulerStatus());
  }
);

scannersRouter.put(
  '/scanners/scheduler/config',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const autoSyncEnabled =
        req.body?.autoSyncEnabled === undefined ? true : Boolean(req.body.autoSyncEnabled);
      const intervalMinutes = Number(req.body?.intervalMinutes ?? 60);

      if (!ALLOWED_AUTO_SYNC_INTERVALS.includes(intervalMinutes as 30 | 60 | 120 | 240)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: `รอบการซิงก์อัตโนมัติต้องเป็น ${ALLOWED_AUTO_SYNC_INTERVALS.join(', ')} นาทีเท่านั้น`,
          requestId: req.requestId,
        });
        return;
      }

      const updatedStatus = await updateScannerAutoSyncConfig({
        autoSyncEnabled,
        intervalMinutes,
        actorUsername: req.user!.username,
      });

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SCANNER_SCHEDULER_CONFIG_UPDATED',
        targetType: 'SCANNER_SCHEDULER',
        targetId: 'AUTO_SYNC_INTERVAL',
        result: 'SUCCESS',
        detail: {
          autoSyncEnabled,
          intervalMinutes,
          nextSyncAt: updatedStatus.nextSyncAt,
        },
      });

      res.json({
        status: 'UPDATED',
        schedulerStatus: updatedStatus,
      });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.post(
  '/scanners/scheduler/run-due',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const referenceBkkNow = req.body?.referenceBkkNow ? String(req.body.referenceBkkNow).trim() : undefined;
      const result = await evaluateDueSyncSchedules(referenceBkkNow);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.post('/scanners', requireAuth, requireRoles('ADMIN'), async (req, res, next) => {
  try {
    const machineNo = Number(req.body?.machineNo);
    const deviceName = String(req.body?.deviceName || '').trim();
    const ipAddress = String(req.body?.ipAddress || '').trim();
    const devicePort = Number(req.body?.devicePort || 4370);
    const locationName = String(req.body?.locationName || '').trim();

    if (!Number.isInteger(machineNo) || machineNo <= 0 || !deviceName || !ipAddress || !locationName) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'กรุณาระบุหมายเลขเครื่อง (machineNo), ชื่อเครื่อง, IP Address และสถานที่ติดตั้งให้ครบถ้วน',
        requestId: req.requestId,
      });
      return;
    }

    const dup = await dbQuery<{ id: number }>(
      'SELECT id FROM scanner_devices WHERE machine_no = ? LIMIT 1',
      [machineNo]
    );
    if (dup.length > 0) {
      res.status(409).json({
        error: 'DUPLICATE_MACHINE_NO',
        message: `เครื่องสแกนหมายเลข ${machineNo} มีอยู่ในทะเบียนแล้ว`,
        requestId: req.requestId,
      });
      return;
    }

    const result = await dbExecute(
      `INSERT INTO scanner_devices (
        machine_no, device_name, ip_address, device_port, location_name, is_enabled, last_sync_status
      ) VALUES (?, ?, ?, ?, ?, 1, 'NEVER_RUN')`,
      [machineNo, deviceName, ipAddress, devicePort, locationName]
    );

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'SCANNER_DEVICE_CREATED',
      targetType: 'SCANNER_DEVICE',
      targetId: String(machineNo),
      result: 'SUCCESS',
      detail: { machineNo, deviceName, ipAddress, devicePort, locationName },
    });

    res.status(201).json({
      id: result.insertId,
      machineNo,
      deviceName,
      ipAddress,
      devicePort,
      locationName,
      isEnabled: 1,
    });
  } catch (err) {
    next(err);
  }
});

scannersRouter.put('/scanners/:id', requireAuth, requireRoles('ADMIN'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const deviceName = String(req.body?.deviceName || '').trim();
    const ipAddress = String(req.body?.ipAddress || '').trim();
    const devicePort = Number(req.body?.devicePort || 4370);
    const locationName = String(req.body?.locationName || '').trim();

    if (!deviceName || !ipAddress || !locationName) {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'กรุณาระบุชื่อเครื่อง, IP Address และสถานที่ติดตั้ง',
        requestId: req.requestId,
      });
      return;
    }

    await dbExecute(
      `UPDATE scanner_devices
       SET device_name = ?, ip_address = ?, device_port = ?, location_name = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [deviceName, ipAddress, devicePort, locationName, id]
    );

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'SCANNER_DEVICE_UPDATED',
      targetType: 'SCANNER_DEVICE',
      targetId: String(id),
      result: 'SUCCESS',
      detail: { deviceName, ipAddress, devicePort, locationName },
    });

    res.json({ status: 'UPDATED', id });
  } catch (err) {
    next(err);
  }
});

scannersRouter.patch(
  '/scanners/:id/enabled',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const isEnabled = req.body?.isEnabled ? 1 : 0;

      await dbExecute(
        'UPDATE scanner_devices SET is_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [isEnabled, id]
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SCANNER_DEVICE_TOGGLED',
        targetType: 'SCANNER_DEVICE',
        targetId: String(id),
        result: 'SUCCESS',
        detail: { isEnabled },
      });

      res.json({ status: 'UPDATED', id, isEnabled });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.delete('/scanners/:id', requireAuth, requireRoles('ADMIN'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    await dbExecute('DELETE FROM scanner_devices WHERE id = ?', [id]);

    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user!.username,
      actorRole: req.user!.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'SCANNER_DEVICE_DELETED',
      targetType: 'SCANNER_DEVICE',
      targetId: String(id),
      result: 'SUCCESS',
    });

    res.json({ status: 'DELETED', id });
  } catch (err) {
    next(err);
  }
});

scannersRouter.get(
  '/sync-runs',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const period = String(req.query.period || 'ALL').trim().toUpperCase();
      let dateFrom = String(req.query.dateFrom || '').trim();
      let dateTo = String(req.query.dateTo || '').trim();
      const machineNo = String(req.query.machineNo || '').trim();
      const status = String(req.query.status || '').trim();
      const rawPageSizeStr = String(req.query.pageSize || '50').trim().toUpperCase();
      const isAllPageSize = rawPageSizeStr === 'ALL';
      const page = isAllPageSize ? 1 : Math.max(1, Number(req.query.page || 1) || 1);
      const parsedPageSize = Number.parseInt(rawPageSizeStr, 10);
      const pageSize = isAllPageSize
        ? null
        : Number.isFinite(parsedPageSize)
          ? Math.min(200, Math.max(5, parsedPageSize))
          : 50;

      if (!dateFrom && !dateTo && (period === 'TODAY' || period === '7D' || period === '30D')) {
        const bkk = getCurrentBangkokDateParts();
        dateTo = bkk.todayYmd;
        const [y, m, d] = bkk.todayYmd.split('-').map(Number);
        const offsetDays = period === 'TODAY' ? 0 : period === '7D' ? -6 : -29;
        const startDt = new Date(Date.UTC(y, m - 1, d + offsetDays));
        dateFrom = startDt.toISOString().slice(0, 10);
      }

      const conditions = ['1=1'];
      const params: unknown[] = [];

      if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
        conditions.push('started_at >= ?');
        params.push(`${dateFrom} 00:00:00`);
      }
      if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
        conditions.push('started_at <= ?');
        params.push(`${dateTo} 23:59:59`);
      }
      if (machineNo && machineNo !== 'ALL') {
        conditions.push('machine_no = ?');
        params.push(Number(machineNo));
      }
      if (status && status !== 'ALL') {
        conditions.push('status = ?');
        params.push(status);
      }

      const whereSql = conditions.join(' AND ');
      const countRows = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM sync_runs WHERE ${whereSql}`,
        params
      );
      const totalCount = Number(countRows[0]?.cnt ?? 0);
      const offset = isAllPageSize ? 0 : (page - 1) * (pageSize as number);

      const items = isAllPageSize
        ? await dbQuery(
            `SELECT * FROM sync_runs WHERE ${whereSql} ORDER BY id DESC`,
            params
          )
        : await dbQuery(
            `SELECT * FROM sync_runs WHERE ${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
            [...params, pageSize, offset]
          );

      const totalPages = isAllPageSize
        ? 1
        : Math.max(1, Math.ceil(totalCount / (pageSize as number)));
      res.json({
        items,
        total: totalCount,
        totalCount,
        page,
        pageSize: isAllPageSize ? 'ALL' : pageSize,
        pagination: {
          page,
          pageSize: isAllPageSize ? 'ALL' : pageSize,
          totalCount,
          totalPages,
        },
        latestJob: getLatestJobByType('SCANNER_MANUAL_SYNC'),
      });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.get(
  '/sync-runs/:id',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const runId = Number(req.params.id);
      const rows = await dbQuery('SELECT * FROM sync_runs WHERE id = ? LIMIT 1', [runId]);
      if (rows.length === 0) {
        res.status(404).json({
          error: 'SYNC_RUN_NOT_FOUND',
          message: 'ไม่พบข้อมูลรอบการดึงข้อมูลที่เลือก',
          requestId: req.requestId,
        });
        return;
      }
      res.json({ item: rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.post(
  '/sync-schedules',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const scheduleLabel = String(req.body?.scheduleLabel || '').trim();
      const cronTime = String(req.body?.cronTime || '').trim();
      if (!scheduleLabel || !/^\d{2}:\d{2}$/.test(cronTime)) {
        res.status(400).json({
          error: 'VALIDATION_ERROR',
          message: 'กรุณาระบุชื่อรอบซิงก์และเวลาในรูปแบบ HH:mm (เช่น 00:00 หรือ 08:00)',
          requestId: req.requestId,
        });
        return;
      }

      const result = await dbExecute(
        'INSERT INTO sync_schedules (schedule_label, cron_time, is_enabled, updated_by) VALUES (?, ?, 1, ?)',
        [scheduleLabel, cronTime, req.user!.username]
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SYNC_SCHEDULE_CREATED',
        targetType: 'SYNC_SCHEDULE',
        targetId: String(result.insertId),
        result: 'SUCCESS',
        detail: { scheduleLabel, cronTime },
      });

      res.status(201).json({
        id: result.insertId,
        scheduleLabel,
        cronTime,
        isEnabled: 1,
      });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.patch(
  '/sync-schedules/:id',
  requireAuth,
  requireRoles('ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const isEnabled = req.body?.isEnabled ? 1 : 0;
      await dbExecute(
        'UPDATE sync_schedules SET is_enabled = ?, updated_by = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [isEnabled, req.user!.username, id]
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'SYNC_SCHEDULE_TOGGLED',
        targetType: 'SYNC_SCHEDULE',
        targetId: String(id),
        result: 'SUCCESS',
        detail: { isEnabled },
      });

      res.json({ status: 'UPDATED', id, isEnabled });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * Triggers Scanner Reader EXE Sync (Manual Sync) with optional Date/Time Range filtering (Asia/Bangkok).
 */
scannersRouter.post(
  '/scanners/sync',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res) => {
    const actor = req.user!.username;
    const rawMachineNo = req.body?.machineNo;
    const machineNo =
      rawMachineNo !== undefined && rawMachineNo !== null && String(rawMachineNo).trim() !== ''
        ? Number(rawMachineNo)
        : null;

    if (machineNo !== null && (!Number.isInteger(machineNo) || machineNo <= 0)) {
      res.status(400).json({
        error: 'INVALID_MACHINE_NO',
        message: 'หมายเลขเครื่องสแกน (machineNo) ต้องเป็นจำนวนเต็มบวก',
        requestId: req.requestId,
      });
      return;
    }

    const rangeInput: ScannerSyncRangeInput = {
      syncMode: req.body?.syncMode ?? undefined,
      yearMonth: req.body?.yearMonth ?? undefined,
      dateFrom: req.body?.dateFrom ?? undefined,
      timeFrom: req.body?.timeFrom ?? undefined,
      dateTo: req.body?.dateTo ?? undefined,
      timeTo: req.body?.timeTo ?? undefined,
    };

    // 1. ตรวจสอบช่วงวันที่และเวลาก่อนสร้าง Background Job เพื่อคืน HTTP 400 ทันทีหากไม่ถูกต้อง
    const cfg = loadConfig();
    const isScannerSyncCli = /ScannerSyncCli\.exe$/i.test(cfg.scanner.readerExePath);
    let previewRange: ResolvedScannerSyncRange;
    try {
      previewRange = validateAndNormalizeScannerSyncRange(rangeInput, {
        maxRangeDays: cfg.scanner.maxRangeDays,
        defaultExeSyncDays: cfg.scanner.syncDays,
        isScannerSyncCli,
      });
    } catch (rangeErr: unknown) {
      if (rangeErr instanceof ScannerSyncRangeError) {
        res.status(rangeErr.statusCode).json({
          error: rangeErr.code,
          message: rangeErr.message,
          requestId: req.requestId,
        });
        return;
      }
      res.status(400).json({
        error: 'INVALID_DATE_TIME_RANGE',
        message: rangeErr instanceof Error ? rangeErr.message : 'ช่วงวันที่และเวลาไม่ถูกต้อง',
        requestId: req.requestId,
      });
      return;
    }

    // 2. บังคับตรวจสิทธิ์ตาม Role ฝั่ง Server (Asia/Bangkok) ก่อนเรียก EXE เสมอ (ป้องกัน UI Bypass)
    //    - TODAY: ADMIN และ RESPONSIBLE_STAFF
    //    - DATE_RANGE / CUSTOM_RANGE: ADMIN และ RESPONSIBLE_STAFF (ต้องยืนยันรหัสผ่าน + ยืนยัน Historical Confirmation Dialog สำหรับ HR)
    //    - ALL_RECORDS / FULL_HISTORICAL / ALL: ADMIN เท่านั้น
    try {
      assertRoleAuthorizedForDateRange({
        role: req.user!.role,
        syncMode: previewRange.syncMode,
        yearMonth: previewRange.yearMonth,
        dateFrom: previewRange.dateFrom,
        dateTo: previewRange.dateTo,
        context: 'SCANNER_SYNC',
      });
    } catch (authErr: unknown) {
      if (authErr instanceof ScannerSyncRangeError) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: actor,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'SCANNER_SYNC_FORBIDDEN_POLICY',
          targetType: 'SCANNER',
          targetId: machineNo ? String(machineNo) : 'ALL',
          result: 'DENIED',
          errorCode: authErr.code,
          detail: {
            syncMode: previewRange.syncMode,
            yearMonth: previewRange.yearMonth,
            dateFrom: previewRange.dateFrom,
            dateTo: previewRange.dateTo,
          },
        });
        res.status(authErr.statusCode).json({
          error: authErr.code,
          message: authErr.message,
          requestId: req.requestId,
        });
        return;
      }
      res.status(403).json({
        error: 'FORBIDDEN',
        message: 'ไม่มีสิทธิ์ดำเนินการดึงข้อมูลในช่วงนี้',
        requestId: req.requestId,
      });
      return;
    }

    // 3. บังคับยืนยันผลกระทบ + รหัสผ่านของผู้ดำเนินการปัจจุบันสำหรับทุกโหมดยกเว้น TODAY
    //    (DATE_RANGE, CUSTOM_RANGE, ALL_RECORDS, FULL_HISTORICAL, MONTHLY)
    if (previewRange.canonicalImportType !== 'TODAY') {
      const opName =
        previewRange.canonicalImportType === 'ALL_RECORDS' ||
        previewRange.canonicalImportType === 'FULL_HISTORICAL'
          ? 'SCANNER_ALL_RECORDS_SYNC'
          : previewRange.canonicalImportType === 'DATE_RANGE' ||
              previewRange.canonicalImportType === 'CUSTOM_RANGE'
            ? 'SCANNER_DATE_RANGE_SYNC'
            : 'SCANNER_MONTHLY_SYNC';

      const reauth = await verifyActorReauthentication({
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        requestId: req.requestId,
        operationName: opName,
        targetType: 'SCANNER',
        targetId: machineNo ? String(machineNo) : 'ALL',
        confirmPassword: req.body?.confirmPassword,
        impactAcknowledged: req.body?.impactAcknowledged,
      });

      if (!reauth.ok) {
        res.status(reauth.statusCode || 401).json({
          error: reauth.errorCode,
          message: reauth.message,
          lockedUntil: reauth.lockedUntil ?? undefined,
          requestId: req.requestId,
        });
        return;
      }
    }

    if (scannerSyncMutexLocked || hasAnyActiveScannerTimeOperation()) {
      res.status(409).json({
        error: 'SYNC_ALREADY_RUNNING',
        message:
          'SYNC_ALREADY_RUNNING: ระบบกำลังดึงข้อมูลหรือตรวจสอบ/ปรับเวลาเครื่องสแกนอยู่ในขณะนี้ กรุณารอให้รอบปัจจุบันเสร็จสิ้นก่อน',
        failClosed: true,
        requestId: req.requestId,
      });
      return;
    }

    let trackedJobId: string | null = null;
    try {
      const rangeLabel =
        previewRange.yearMonth
          ? ` รายเดือน ${previewRange.yearMonth}`
          : previewRange.filterFromBkk && previewRange.filterToBkk
            ? ` ช่วง ${previewRange.filterFromBkk} ถึง ${previewRange.filterToBkk}`
            : ' (ดึงข้อมูลทั้งหมดที่เครื่องรองรับ)';
      const job = startCentralJob({
        jobType: 'SCANNER_MANUAL_SYNC',
        actorUsername: actor,
        stage: 'READING_SCANNER',
        initialStep: machineNo
          ? `กำลังเชื่อมต่อเครื่องสแกนหมายเลข #${machineNo}${rangeLabel}...`
          : `กำลังเชื่อมต่อเครื่องสแกนทุกเครื่องที่เปิดใช้งาน${rangeLabel}...`,
      });
      trackedJobId = job.jobId;
    } catch {
      // Concurrency handled inside executeScannerReaderSync
    }

    try {
      const pauseIfHrHistoricalEligible =
        req.user!.role === 'RESPONSIBLE_STAFF' &&
        (previewRange.canonicalImportType === 'DATE_RANGE' ||
          previewRange.canonicalImportType === 'CUSTOM_RANGE');

      const result = await executeScannerReaderSync({
        triggerMode: 'MANUAL_EXE_SYNC',
        actorUsername: actor,
        actorRole: req.user!.role,
        actorUserId: req.user!.id,
        machineNo,
        requestId: req.requestId,
        jobId: trackedJobId,
        ipAddress: req.ip || '127.0.0.1',
        rangeInput,
        pauseIfHrHistoricalEligible,
        onProgress: (step, processed, total, stage) => {
          if (trackedJobId) {
            updateCentralJobStep(trackedJobId, {
              ...(stage ? { stage } : {}),
              currentStep: step,
              ...(typeof processed === 'number' ? { processedCount: processed } : {}),
              ...(typeof total === 'number' ? { totalCount: total } : {}),
            });
          }
        },
      });

      if (trackedJobId) {
        if (result.status === 'FAILED') {
          failCentralJob(trackedJobId, {
            currentStep: 'ขั้นตอนจับคู่บุคลากรหรือประมวลผลเวลาปฏิบัติงานไม่สำเร็จ (ข้อมูลสแกนดิบถูกเก็บอย่างปลอดภัย)',
            errorCode:
              result.mappingSummary.errorCode ||
              result.attendanceProcessingSummary.errorCode ||
              'PIPELINE_FAILED',
            errorMessage:
              result.warningMessage || 'การประมวลผลหลังดึงข้อมูลเครื่องสแกนไม่สำเร็จ',
          });
        } else if (result.status === 'AWAITING_CONFIRMATION') {
          completeCentralJob(trackedJobId, {
            status: 'SUCCESS',
            currentStep: 'ดึงข้อมูลจากเครื่องสแกนเรียบร้อย รอเจ้าหน้าที่ยืนยันการจับคู่ข้อมูลย้อนหลัง',
            processedCount: Number(result.matchedInRange ?? result.totalRead ?? 0),
            totalCount: Number(result.totalReadFromDevice ?? result.totalRead ?? 0),
            resultSummary: result as unknown as Record<string, unknown>,
          });
        } else {
          completeCentralJob(trackedJobId, {
            status: result.status === 'PARTIAL_SUCCESS' ? 'PARTIAL_SUCCESS' : 'SUCCESS',
            currentStep:
              result.status === 'PARTIAL_SUCCESS'
                ? 'ดึงข้อมูลเสร็จสิ้นบางส่วน (บางเครื่องหรือบางช่วงเวลาไม่สำเร็จ กรุณาตรวจสอบรายละเอียด)'
                : 'ดึงข้อมูลจากเครื่องสแกน จับคู่บุคลากร และคำนวณเวลาเสร็จสมบูรณ์',
            processedCount: Number(result.matchedInRange ?? result.totalRead ?? 0),
            totalCount: Number(result.totalReadFromDevice ?? result.totalRead ?? 0),
            resultSummary: result as unknown as Record<string, unknown>,
          });
        }
      }

      res.json({
        jobId: trackedJobId,
        ...result,
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || 'SCANNER_SYNC_FAILED';
      const statusCode = (err as { statusCode?: number })?.statusCode;
      const rawMessage = err instanceof Error ? err.message : String(err);
      const message = sanitizeScannerErrorMessage(rawMessage);

      if (trackedJobId) {
        failCentralJob(trackedJobId, {
          currentStep: 'การดึงข้อมูลจากเครื่องสแกนไม่สำเร็จ',
          errorCode: code,
          errorMessage: message,
        });
      }

      const httpStatus = statusCode || (code.startsWith('INVALID_') ? 422 : 503);
      res.status(httpStatus).json({
        error: code,
        message,
        jobId: trackedJobId,
        failClosed: true,
        requestId: req.requestId,
      });
    }
  }
);

scannersRouter.post(
  '/scanners/sync/historical-confirm',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    const actionRaw = String(req.body?.action || '').trim().toUpperCase();
    if (actionRaw !== 'CONFIRM' && actionRaw !== 'DECLINE') {
      res.status(400).json({
        error: 'VALIDATION_ERROR',
        message: 'กรุณาระบุ action เป็น CONFIRM หรือ DECLINE',
        requestId: req.requestId,
      });
      return;
    }

    const rawMachineNo = req.body?.machineNo;
    const reqMachineNo =
      rawMachineNo !== undefined && rawMachineNo !== null && String(rawMachineNo).trim() !== ''
        ? Number(rawMachineNo)
        : rawMachineNo === null
          ? null
          : undefined;
    const reqDateFrom = req.body?.dateFrom ? String(req.body.dateFrom).trim() : undefined;
    const reqDateTo = req.body?.dateTo ? String(req.body.dateTo).trim() : undefined;

    let rec;
    try {
      rec = verifyAndAcquireHistoricalConfirmation({
        confirmationToken: req.body?.confirmationToken,
        operation: 'SCANNER_SYNC_HISTORICAL',
        userId: req.user!.id,
        username: req.user!.username,
        role: req.user!.role,
        action: actionRaw,
        confirmedCheckbox: req.body?.confirmedCheckbox,
        dateFrom: reqDateFrom,
        dateTo: reqDateTo,
        machineNo: reqMachineNo,
      });
    } catch (confErr: unknown) {
      if (confErr instanceof HistoricalConfirmationError) {
        await writeAuditLog({
          requestId: req.requestId,
          actorUsername: req.user!.username,
          actorRole: req.user!.role,
          ipAddress: req.ip || '127.0.0.1',
          action: 'SCANNER_SYNC_HISTORICAL_CONFIRM_DENIED',
          targetType: 'SCANNER',
          targetId: reqMachineNo ? String(reqMachineNo) : 'ALL',
          result: 'DENIED',
          errorCode: confErr.code,
          detail: {
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            actionType: 'SCANNER_SYNC_HISTORICAL_CONFIRM',
            requestedAction: actionRaw,
            errorCode: confErr.code,
            timestamp: new Date().toISOString(),
          },
        });
        res.status(confErr.statusCode).json({
          error: confErr.code,
          message: confErr.message,
          requestId: req.requestId,
        });
        return;
      }
      next(confErr);
      return;
    }

    const startedAt = Date.now();
    try {
      const effectivePolicy = await getSystemEffectiveDatePolicy();
      const effectiveGuard = applyEffectiveDateRangeGuard(
        rec.effectiveProcessFrom,
        rec.processTo,
        effectivePolicy,
        'PROCESS'
      );
      if (effectiveGuard.fullyExcluded) {
        completeHistoricalConfirmation(rec.challengeId);
        res.status(409).json({
          error: 'BEFORE_SYSTEM_EFFECTIVE_DATE',
          message: `ไม่สามารถประมวลผลหรือจับคู่ข้อมูลย้อนหลังก่อนวันเริ่มใช้งานระบบจริง (${effectivePolicy.effectiveDateThaiLabel}) ได้`,
          effectiveDate: effectivePolicy.effectiveDate,
          requestId: req.requestId,
        });
        return;
      }

      const guardedProcessFrom = effectiveGuard.effectiveFrom;
      const guardedProcessTo = effectiveGuard.effectiveTo;
      const confirmAction = actionRaw === 'CONFIRM';
      const mapStats = await resolveRawScanPersonnelMappings(
        guardedProcessFrom,
        guardedProcessTo,
        {
          machineNo: rec.machineNo,
          batchSize: 500,
          scopeDateFrom: guardedProcessFrom,
          scopeDateTo: guardedProcessTo,
          historicalMappingMode: confirmAction ? 'AUTHORIZED_SCOPE' : 'NONE',
          historicalScopeDateFrom: guardedProcessFrom,
          historicalScopeDateTo: guardedProcessTo,
          historicalMachineNo: rec.machineNo,
          historicalAllowedRawScanIds: confirmAction ? new Set(rec.eligibleRawScanIds) : undefined,
          historicalActor: req.user!.username,
        }
      );

      const attRes = await chunkedReprocessAttendanceRange({
        dateFrom: guardedProcessFrom,
        dateTo: guardedProcessTo,
        machineNo: rec.machineNo,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
        chunkDays: 14,
        skipMappingResolution: true,
      });

      const finalStatus: 'SUCCESS' | 'PARTIAL_SUCCESS' | 'FAILED' =
        attRes.status === 'FAILED'
          ? 'FAILED'
          : rec.scannerImportStatus === 'PARTIAL_SUCCESS' ||
              attRes.status === 'PARTIAL_SUCCESS' ||
              rec.failedCount > 0
            ? 'PARTIAL_SUCCESS'
            : 'SUCCESS';

      const warningParts: string[] = [];
      if (rec.warningMessage) warningParts.push(rec.warningMessage);
      if (attRes.batchesFailed > 0) {
        warningParts.push(
          attRes.status === 'FAILED'
            ? `การประมวลผลเวลาปฏิบัติงานล้มเหลว (${attRes.batchesFailed}/${attRes.batchesTotal} ช่วง)`
            : `ประมวลผลเวลาปฏิบัติงานสำเร็จ ${attRes.batchesCompleted}/${attRes.batchesTotal} ช่วง`
        );
      }
      const finalWarningMessage = warningParts.length > 0 ? warningParts.join(' · ') : null;
      const runErrorCode =
        attRes.batchesFailed > 0
          ? attRes.failedBatches[0]?.errorCode ||
            (attRes.status === 'FAILED' ? 'ATTENDANCE_PROCESSING_FAILED' : 'ATTENDANCE_BATCH_PARTIAL_FAILED')
          : null;

      if (rec.syncRunId) {
        await dbExecute(
          `UPDATE sync_runs
           SET finished_at = CURRENT_TIMESTAMP, status = ?,
               matched_scans_count = ?, unmatched_scans_count = ?, conflict_scans_count = ?,
               attendance_created_count = ?, attendance_updated_count = ?,
               error_code = ?, error_message = ?
           WHERE id = ?`,
          [
            finalStatus,
            mapStats.matchedCount,
            mapStats.unmatchedCount,
            mapStats.conflictCount,
            attRes.insertedCount,
            attRes.updatedCount,
            runErrorCode,
            finalWarningMessage,
            rec.syncRunId,
          ]
        );
      }

      if (rec.machineNo) {
        await dbExecute(
          `UPDATE scanner_devices
           SET last_sync_at = CURRENT_TIMESTAMP,
               ${finalStatus === 'FAILED' ? '' : 'last_success_at = CURRENT_TIMESTAMP,'}
               last_sync_status = ?, last_error_message = ?
           WHERE machine_no = ?`,
          [finalStatus, finalWarningMessage, rec.machineNo]
        );
      }

      const scopeCntRows = await dbQuery<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt
         FROM raw_scans
         WHERE canonical_bkk_time >= ? AND canonical_bkk_time <= ?${rec.machineNo ? ' AND machine_no = ?' : ''}`,
        rec.machineNo
          ? [`${rec.dateFrom} 00:00:00`, `${rec.dateTo} 23:59:59`, rec.machineNo]
          : [`${rec.dateFrom} 00:00:00`, `${rec.dateTo} 23:59:59`]
      );
      const totalRawInScope = Number(scopeCntRows[0]?.cnt ?? rec.existingRawInScopeCount + rec.newInserted);
      const existingRawInScopeCount = Math.max(0, totalRawInScope - rec.newInserted);

      completeHistoricalConfirmation(rec.challengeId);

      const failedMachinesCount = rec.machineResults.filter(
        (m) => String(m.status || '').toUpperCase() !== 'OK'
      ).length;
      const errorCount = rec.failedCount + failedMachinesCount + attRes.batchesFailed;
      const totalDurationMs = rec.durationMs + Math.max(0, Date.now() - startedAt);

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: confirmAction
          ? 'SCANNER_SYNC_HISTORICAL_CONFIRMED'
          : 'SCANNER_SYNC_HISTORICAL_DECLINED',
        targetType: 'SCANNER',
        targetId: rec.machineNo ? String(rec.machineNo) : 'ALL',
        result: finalStatus === 'FAILED' ? 'FAILURE' : finalStatus,
        errorCode: runErrorCode || undefined,
        detail: {
          actorUserId: req.user!.id,
          actorRole: req.user!.role,
          actionType: 'SCANNER_SYNC_HISTORICAL_CONFIRM',
          syncRunId: rec.syncRunId,
          syncMode: rec.syncMode,
          machineNo: rec.machineNo ?? 'ALL',
          dateFrom: rec.dateFrom,
          dateTo: rec.dateTo,
          passwordReauthVerified: true,
          historicalMappingConfirmed: confirmAction,
          totalRawInScope,
          newRawInserted: rec.newInserted,
          existingRawReprocessed: existingRawInScopeCount,
          normalMappedCount: mapStats.normalMappedCount,
          historicalMappedCount: mapStats.historicalMappedCount,
          unmatchedCount: mapStats.unmatchedCount,
          conflictCount: mapStats.conflictCount,
          attendanceProcessedCount: attRes.totalProcessed,
          manualEditsPreservedCount: attRes.manualEditsPreservedCount,
          resultStatus: finalStatus,
          timestamp: new Date().toISOString(),
        },
      });

      res.json({
        syncRunId: rec.syncRunId,
        status: finalStatus,
        requiresHistoricalConfirmation: false,
        historicalMappingConfirmed: confirmAction,
        hardwarePullExecuted: false,
        totalRead: rec.totalReadFromDevice,
        totalReadFromDevice: rec.totalReadFromDevice,
        totalRawInScope,
        matchedInRange: rec.matchedInRange,
        filteredOutCount: rec.filteredOutCount,
        newInserted: rec.newInserted,
        duplicatesSkipped: rec.duplicatesSkipped,
        existingRawReprocessedCount: mapStats.existingUnmappedReprocessed,
        existingRawInScopeCount,
        failedCount: rec.failedCount,
        errorCount,
        failedSamples: rec.failedSamples,
        matchedScansCount: mapStats.matchedCount,
        newlyMatchedScansCount: mapStats.newlyMatched,
        normalMappedCount: mapStats.normalMappedCount,
        historicalMappedCount: mapStats.historicalMappedCount,
        historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
        historicalEligibleRemainingCount: mapStats.historicalEligibleRemainingCount,
        unmatchedCount: mapStats.unmatchedCount,
        conflictScansCount: mapStats.conflictCount,
        unmatchedReasons: mapStats.unmatchedReasons,
        unmatchedSamples: mapStats.unmatchedSamples,
        attendanceCreatedCount: attRes.insertedCount,
        attendanceUpdatedCount: attRes.updatedCount,
        manualEditsPreservedCount: attRes.manualEditsPreservedCount,
        durationMs: totalDurationMs,
        affectedDates: rec.affectedDates,
        syncMode: rec.syncMode,
        canonicalImportType: rec.canonicalImportType,
        yearMonth: rec.yearMonth,
        filterFromBkk: rec.filterFromBkk,
        filterToBkk: rec.filterToBkk,
        filterStrategy: rec.filterStrategy,
        filterModeNotice: rec.filterModeNotice,
        exeLimitationWarning: rec.exeLimitationWarning,
        exeDaysArgUsed: rec.exeDaysArgUsed,
        machineResults: rec.machineResults,
        warningMessage: finalWarningMessage,
        scannerImportSummary: {
          status: rec.scannerImportStatus,
          totalReadFromDevice: rec.totalReadFromDevice,
          matchedInRange: rec.matchedInRange,
          filteredOutCount: rec.filteredOutCount,
          newInserted: rec.newInserted,
          duplicatesSkipped: rec.duplicatesSkipped,
          failedCount: rec.failedCount,
          failedSamples: rec.failedSamples,
          machineResults: rec.machineResults,
        },
        mappingSummary: {
          status: 'SUCCESS',
          totalEvaluated: mapStats.totalEvaluated,
          matchedCount: mapStats.matchedCount,
          newlyMatchedCount: mapStats.newlyMatched,
          normalMappedCount: mapStats.normalMappedCount,
          historicalMappedCount: mapStats.historicalMappedCount,
          historicalNewlyMatchedCount: mapStats.historicalNewlyMatchedCount,
          historicalEligibleRemainingCount: mapStats.historicalEligibleRemainingCount,
          existingRawReprocessedCount: mapStats.existingUnmappedReprocessed,
          existingRawInScopeCount,
          unmatchedCount: mapStats.unmatchedCount,
          conflictCount: mapStats.conflictCount,
          batchesProcessed: mapStats.batchesProcessed,
          unmatchedReasons: mapStats.unmatchedReasons,
          unmatchedSamples: mapStats.unmatchedSamples,
          errorCode: null,
          errorMessage: null,
        },
        attendanceProcessingSummary: {
          status: attRes.status,
          dateFrom: rec.effectiveProcessFrom,
          dateTo: rec.processTo,
          totalProcessed: attRes.totalProcessed,
          insertedCount: attRes.insertedCount,
          updatedCount: attRes.updatedCount,
          changedCount: attRes.changedCount,
          unchangedCount: attRes.unchangedCount,
          manualEditsPreservedCount: attRes.manualEditsPreservedCount,
          closedPeriodSkippedCount: attRes.closedPeriodSkippedCount,
          closedPeriodsSkipped: attRes.closedPeriodsSkipped,
          batchesTotal: attRes.batchesTotal,
          batchesCompleted: attRes.batchesCompleted,
          batchesFailed: attRes.batchesFailed,
          failedBatches: attRes.failedBatches,
          errorCode: runErrorCode,
          errorMessage: finalWarningMessage,
        },
      });
    } catch (err) {
      releaseHistoricalConfirmationOnError(rec.challengeId);
      next(err);
    }
  }
);

/**
 * Middleware อนุญาตให้ `/scanners/ingest` รับข้อมูลได้ทั้งจาก:
 * 1) `X-Scanner-Token` ที่ตรวจสอบด้วย Timing-Safe (`verifyScannerIngestToken`) สำหรับ `ScannerReader.exe`
 * 2) ผู้ใช้งานที่ล็อกอินด้วยสิทธิ์ `ADMIN` หรือ `RESPONSIBLE_STAFF`
 */
async function requireScannerTokenOrStaffAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const scannerTokenHeader = String(req.headers['x-scanner-token'] || '').trim();
  if (scannerTokenHeader) {
    const cfg = loadConfig();
    if (!verifyScannerIngestToken(scannerTokenHeader, cfg.scanner.ingestSharedToken)) {
      res.status(401).json({
        error: 'INVALID_SCANNER_TOKEN',
        message: 'รหัสโทเค็นของเครื่องสแกน (X-Scanner-Token) ไม่ถูกต้อง',
        requestId: req.requestId,
      });
      return;
    }
    req.user = {
      id: 0,
      username: 'scanner_exe_agent',
      displayName: 'ScannerReader.exe Agent',
      role: 'ADMIN',
      approvedPersonId: null,
      mustChangePassword: false,
      canSubmitDepartmentShift: false,
      jti: 'scanner-token-auth',
      exp: Math.floor(Date.now() / 1000) + 300,
    };
    next();
    return;
  }

  await requireAuth(req, res, async () => {
    await requireRoles('ADMIN', 'RESPONSIBLE_STAFF')(req, res, next);
  });
}

scannersRouter.post(
  '/scanners/ingest',
  requireScannerTokenOrStaffAuth,
  async (req, res) => {
    try {
      const events = req.body?.events;
      if (!Array.isArray(events) || events.length === 0) {
        res.status(400).json({
          error: 'INVALID_PAYLOAD',
          message: 'กรุณาส่ง events เป็น JSON Array ของข้อมูล 6 ฟิลด์ตามสัญญา EXE',
          requestId: req.requestId,
        });
        return;
      }

      const result = await ingestSixFieldEventsBatch(
        events,
        'EXE_JSON_INGEST',
        req.user!.username,
        null
      );

      await writeAuditLog({
        requestId: req.requestId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        ipAddress: req.ip || '127.0.0.1',
        action: 'RAW_SCANS_INGESTED',
        targetType: 'RAW_SCANS',
        targetId: String(result.syncRunId),
        result: 'SUCCESS',
        detail: result,
      });

      res.status(201).json({
        ...result,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(422).json({
        error: 'EXE_CONTRACT_VALIDATION_FAILED',
        message,
        requestId: req.requestId,
      });
    }
  }
);

scannersRouter.get(
  '/raw-scans',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const dateFrom = String(req.query.dateFrom || '').trim();
      const dateTo = String(req.query.dateTo || '').trim();
      const machineNo = String(req.query.machineNo || '').trim();
      const mappingState = String(req.query.mappingState || '').trim();
      const search = String(req.query.search || '').trim();
      const onlyMultiScan =
        String(req.query.onlyMultiScan || '').toLowerCase() === 'true' ||
        String(req.query.onlyMultiScan || '') === '1';

      const rawPageSizeStr = String(req.query.pageSize || '50').trim().toUpperCase();
      const isAllPageSize = rawPageSizeStr === 'ALL';
      const page = isAllPageSize
        ? 1
        : Math.max(1, Number.parseInt(String(req.query.page || '1'), 10) || 1);
      const rawPageSize = Number.parseInt(rawPageSizeStr, 10);
      const pageSize = isAllPageSize
        ? null
        : Number.isFinite(rawPageSize)
          ? Math.min(200, Math.max(1, rawPageSize))
          : 50;
      const offset = isAllPageSize ? 0 : (page - 1) * (pageSize as number);

      const sortKeyRaw = String(req.query.sortBy || 'canonical_bkk_time').trim();
      const sortDir = String(req.query.sortDir || 'DESC').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      const sortColumnMap: Record<string, string> = {
        id: 'rs.id',
        canonical_bkk_time: 'rs.canonical_bkk_time',
        machine_no: 'rs.machine_no',
        enroll_number: 'rs.enroll_number',
        mapping_state: "COALESCE(rsm.mapping_state, 'UNMATCHED')",
      };
      const sortColumn = sortColumnMap[sortKeyRaw] || 'rs.canonical_bkk_time';

      const conditions = ['1=1'];
      const params: unknown[] = [];

      if (dateFrom) {
        conditions.push('rs.canonical_bkk_time >= ?');
        params.push(`${dateFrom} 00:00:00`);
      }
      if (dateTo) {
        conditions.push('rs.canonical_bkk_time <= ?');
        params.push(`${dateTo} 23:59:59`);
      }
      if (machineNo) {
        conditions.push('rs.machine_no = ?');
        params.push(Number(machineNo));
      }
      if (mappingState) {
        conditions.push("COALESCE(rsm.mapping_state, 'UNMATCHED') = ?");
        params.push(mappingState);
      }
      if (search) {
        conditions.push(
          `(rs.enroll_number LIKE ? OR rsm.matched_person_id LIKE ? OR p.full_name LIKE ? OR EXISTS (
             SELECT 1 FROM personnel p2
             WHERE p2.fingle_id = rs.enroll_number
               AND (p2.person_id LIKE ? OR p2.full_name LIKE ?)
           ))`
        );
        params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
      }
      if (onlyMultiScan) {
        conditions.push(
          `EXISTS (
             SELECT 1 FROM raw_scans rs2
             WHERE rs2.enroll_number = rs.enroll_number
               AND SUBSTR(rs2.canonical_bkk_time, 1, 10) = SUBSTR(rs.canonical_bkk_time, 1, 10)
               AND rs2.id <> rs.id
           )`
        );
      }

      const whereSql = conditions.join(' AND ');
      const fromJoinSql = `
         FROM raw_scans rs
         LEFT JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
         LEFT JOIN personnel p ON p.person_id = rsm.matched_person_id
         LEFT JOIN attendance_raw_scan_usage u ON u.raw_scan_id = rs.id
         WHERE ${whereSql}`;

      const countRows = await dbQuery<{ totalCount: number; unmatchedCount: number }>(
        `SELECT COUNT(*) AS totalCount,
                SUM(CASE WHEN rsm.matched_person_id IS NULL THEN 1 ELSE 0 END) AS unmatchedCount
         ${fromJoinSql}`,
        params
      );
      const totalCount = Number(countRows[0]?.totalCount || 0);
      const unmatchedCount = Number(countRows[0]?.unmatchedCount || 0);
      const totalPages = isAllPageSize
        ? 1
        : Math.max(1, Math.ceil(totalCount / (pageSize as number)));

      const rawItems = isAllPageSize
        ? await dbQuery<Record<string, unknown>>(
            `SELECT rs.id, rs.event_dedup_key, rs.machine_no, rs.enroll_number,
                    rs.scan_date_time, rs.canonical_bkk_time, rs.verify_mode,
                    rs.in_out_mode, rs.work_code, rs.raw_payload_json, rs.sync_run_id, rs.imported_at,
                    rsm.matched_person_id,
                    COALESCE(rsm.mapping_state, 'UNMATCHED') AS mapping_state,
                    rsm.mapping_rule_note,
                    p.full_name, p.department_name,
                    u.usage_role,
                    u.attendance_id AS used_attendance_id,
                    u.work_date AS used_work_date,
                    u.shift_code AS used_shift_code
             ${fromJoinSql}
             ORDER BY ${sortColumn} ${sortDir}, rs.id DESC`,
            params
          )
        : await dbQuery<Record<string, unknown>>(
            `SELECT rs.id, rs.event_dedup_key, rs.machine_no, rs.enroll_number,
                    rs.scan_date_time, rs.canonical_bkk_time, rs.verify_mode,
                    rs.in_out_mode, rs.work_code, rs.raw_payload_json, rs.sync_run_id, rs.imported_at,
                    rsm.matched_person_id,
                    COALESCE(rsm.mapping_state, 'UNMATCHED') AS mapping_state,
                    rsm.mapping_rule_note,
                    p.full_name, p.department_name,
                    u.usage_role,
                    u.attendance_id AS used_attendance_id,
                    u.work_date AS used_work_date,
                    u.shift_code AS used_shift_code
             ${fromJoinSql}
             ORDER BY ${sortColumn} ${sortDir}, rs.id DESC
             LIMIT ? OFFSET ?`,
            [...params, pageSize, offset]
          );

      // Enrich unmatched scans with clear Thai diagnostic reasons and candidate owner info
      const unmatchedEnrolls = Array.from(
        new Set(
          rawItems
            .filter((it) => !it.matched_person_id && it.enroll_number)
            .map((it) => String(it.enroll_number).trim())
        )
      );
      const mappingByEnroll = new Map<
        string,
        Array<{
          person_id: string;
          full_name: string;
          department_name: string;
          effective_from: string;
          effective_to: string | null;
        }>
      >();

      if (unmatchedEnrolls.length > 0) {
        for (let i = 0; i < unmatchedEnrolls.length; i += 400) {
          const chunk = unmatchedEnrolls.slice(i, i + 400);
          const placeholders = chunk.map(() => '?').join(', ');
          const fmRows = await dbQuery<{
            fingle_id: string;
            person_id: string;
            full_name: string;
            department_name: string;
            effective_from: string;
            effective_to: string | null;
          }>(
            `SELECT fm.fingle_id, fm.person_id, COALESCE(p.full_name, fm.person_id) AS full_name,
                    COALESCE(p.department_name, '') AS department_name,
                    fm.effective_from, fm.effective_to
             FROM fingerprint_mappings fm
             LEFT JOIN personnel p ON p.person_id = fm.person_id
             WHERE fm.fingle_id IN (${placeholders})
             ORDER BY fm.effective_from ASC`,
            chunk
          );
          for (const fm of fmRows) {
            const list = mappingByEnroll.get(fm.fingle_id) || [];
            list.push(fm);
            mappingByEnroll.set(fm.fingle_id, list);
          }
        }
      }

      const items = rawItems.map((it) => {
        if (it.matched_person_id) {
          return {
            ...it,
            unmatched_reason_code: null,
            unmatched_reason_thai: null,
            candidate_person_id: null,
            candidate_full_name: null,
            candidate_effective_from: null,
          };
        }
        const enroll = String(it.enroll_number || '').trim();
        const scanYmd = String(it.canonical_bkk_time || it.scan_date_time || '').slice(0, 10);
        const candidates = mappingByEnroll.get(enroll) || [];
        const ruleNote = String(it.mapping_rule_note || '');

        if (ruleNote.includes('DUPLICATE_ACTIVE_MAPPING') || candidates.length > 1) {
          return {
            ...it,
            unmatched_reason_code: 'DUPLICATE_MAPPING_CONFLICT',
            unmatched_reason_thai: `รหัสสแกน ${enroll} ผูกซ้ำหลายคน (${candidates.map((c) => `${c.full_name} [${c.person_id}]`).join(', ')})`,
            candidate_person_id: candidates[0]?.person_id || null,
            candidate_full_name: candidates[0]?.full_name || null,
            candidate_effective_from: candidates[0]?.effective_from || null,
          };
        }

        if (candidates.length === 1) {
          const c = candidates[0];
          const effFrom = String(c.effective_from || '').slice(0, 10);
          const effTo = c.effective_to ? String(c.effective_to).slice(0, 10) : null;
          if (scanYmd && effFrom && scanYmd < effFrom) {
            return {
              ...it,
              unmatched_reason_code: 'BEFORE_EFFECTIVE_FROM',
              unmatched_reason_thai: `สแกนเกิดก่อนวันที่มีผลของรหัสสแกน (${c.full_name} · มีผลตั้งแต่ ${effFrom} — สามารถใช้การดึงข้อมูลเลือกช่วงวันที่ (DATE_RANGE) หรือประมวลผลข้อมูลเดิมเพื่อขอจับคู่ข้อมูลย้อนหลังตามสิทธิ์)`,
              candidate_person_id: c.person_id,
              candidate_full_name: c.full_name,
              candidate_effective_from: effFrom,
            };
          }
          if (scanYmd && effTo && scanYmd > effTo) {
            return {
              ...it,
              unmatched_reason_code: 'AFTER_EFFECTIVE_TO',
              unmatched_reason_thai: `สแกนเกิดหลังวันสิ้นสุดการถือครองรหัสสแกน (${c.full_name} · สิ้นสุด ${effTo})`,
              candidate_person_id: c.person_id,
              candidate_full_name: c.full_name,
              candidate_effective_from: effFrom,
            };
          }
        }

        return {
          ...it,
          unmatched_reason_code: 'NO_FINGERPRINT_MAPPING',
          unmatched_reason_thai: `ยังไม่มีบุคลากรที่ผูกรหัสสแกน ${enroll} ในทะเบียนบุคลากร`,
          candidate_person_id: null,
          candidate_full_name: null,
          candidate_effective_from: null,
        };
      });

      res.json({
        items,
        totalCount,
        unmatchedCount,
        page,
        pageSize: isAllPageSize ? 'ALL' : pageSize,
        totalPages,
      });
    } catch (err) {
      next(err);
    }
  }
);

scannersRouter.get(
  '/me/raw-scans',
  requireAuth,
  enforceOwnPersonMapping,
  async (req, res, next) => {
    try {
      const personId = req.user!.approvedPersonId!;
      const items = await dbQuery(
        `SELECT rs.id, rs.machine_no, rs.enroll_number, rs.scan_date_time, rs.canonical_bkk_time,
                rs.verify_mode, rs.in_out_mode, rs.work_code,
                COALESCE(rsm.mapping_state, 'MATCHED') AS mapping_state,
                rs.imported_at,
                u.usage_role,
                u.attendance_id AS used_attendance_id,
                u.work_date AS used_work_date,
                u.shift_code AS used_shift_code
         FROM raw_scans rs
         INNER JOIN raw_scan_mappings rsm ON rsm.raw_scan_id = rs.id
         LEFT JOIN attendance_raw_scan_usage u ON u.raw_scan_id = rs.id
         WHERE rsm.matched_person_id = ?
         ORDER BY rs.canonical_bkk_time DESC, rs.id DESC`,
        [personId]
      );
      res.json({ personId, items });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// HOTFIX #24: SCANNER TIME MANAGEMENT REST API (Modules 04-08)
// ============================================================================

function handleScannerTimeRouteError(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (err instanceof ScannerTimeError) {
    res.status(err.statusCode).json({
      error: err.code,
      message: err.message,
      detail: err.detail ?? undefined,
      failClosed: true,
      requestId: req.requestId,
    });
    return;
  }
  next(err);
}

async function requireAdminForScannerTimeSync(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (!req.user) {
    res.status(401).json({
      error: 'UNAUTHORIZED',
      message: 'กรุณาเข้าสู่ระบบก่อนดำเนินการ',
      requestId: req.requestId,
    });
    return;
  }
  if (req.user.role !== 'ADMIN') {
    const targetId = req.params.id ? String(req.params.id) : 'ALL';
    await writeAuditLog({
      requestId: req.requestId,
      actorUsername: req.user.username,
      actorRole: req.user.role,
      ipAddress: req.ip || '127.0.0.1',
      action: 'SCANNER_TIME_SYNC_DENIED',
      targetType: 'SCANNER_DEVICE_TIME',
      targetId,
      result: 'DENIED',
      errorCode: 'FORBIDDEN_ROLE',
      detail: {
        requiredRole: 'ADMIN',
        actualRole: req.user.role,
        message: 'เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่มีสิทธิ์ปรับตั้งเวลาเครื่องสแกน',
      },
    });
    res.status(403).json({
      error: 'FORBIDDEN_ROLE',
      message: 'เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้นที่มีสิทธิ์ปรับตั้งเวลาเครื่องสแกน',
      requestId: req.requestId,
    });
    return;
  }
  next();
}

scannersRouter.get(
  '/scanners/time/server-status',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const serverTimeStatus = await inspectServerTimeTrustReadOnly();
      res.json({
        serverTimeStatus,
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

function redactScannerTimeDataForRole(payload: any, role: string) {
  if (role === 'ADMIN' || !payload || typeof payload !== 'object') {
    return payload;
  }
  const redactDevice = (d: any) => {
    if (!d || typeof d !== 'object') return d;
    const { ipAddress: _ip, devicePort: _port, ...safe } = d;
    return safe;
  };
  return {
    ...payload,
    cliExecutablePath: undefined,
    devices: Array.isArray(payload.devices) ? payload.devices.map(redactDevice) : payload.devices,
    results: Array.isArray(payload.results)
      ? payload.results.map((r: any) => ({
          ...r,
          ipAddress: undefined,
          snapshot: r?.snapshot ? redactDevice(r.snapshot) : r?.snapshot,
        }))
      : payload.results,
    snapshot: payload.snapshot ? redactDevice(payload.snapshot) : payload.snapshot,
    history: Array.isArray(payload.history)
      ? payload.history.map((h: any) => ({
          ...h,
          detail:
            h?.detail && typeof h.detail === 'object'
              ? { ...h.detail, ipAddress: undefined, devicePort: undefined }
              : h?.detail,
        }))
      : payload.history,
  };
}

scannersRouter.get(
  '/scanners/time/status',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      const overview = await getScannerTimeManagementOverview();
      res.json({
        ...redactScannerTimeDataForRole(overview, req.user!.role),
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

scannersRouter.post(
  '/scanners/time/check-all',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      assertNoClientConnectionOverride(req.body);
      if (scannerSyncMutexLocked) {
        res.status(409).json({
          error: 'SCANNER_DEVICE_BUSY',
          message:
            'SCANNER_DEVICE_BUSY: ระบบกำลังดึงข้อมูลสแกนอยู่ในขณะนี้ กรุณารอให้รอบดึงข้อมูลเสร็จสิ้นก่อนตรวจสอบเวลา',
          failClosed: true,
          requestId: req.requestId,
        });
        return;
      }

      const result = await checkAllScannersTime({
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
      });

      res.json({
        ...redactScannerTimeDataForRole(result, req.user!.role),
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

scannersRouter.post(
  '/scanners/:id/time/check',
  requireAuth,
  requireRoles('ADMIN', 'RESPONSIBLE_STAFF'),
  async (req, res, next) => {
    try {
      assertNoClientConnectionOverride(req.body);
      if (scannerSyncMutexLocked) {
        res.status(409).json({
          error: 'SCANNER_DEVICE_BUSY',
          message:
            'SCANNER_DEVICE_BUSY: ระบบกำลังดึงข้อมูลสแกนอยู่ในขณะนี้ กรุณารอให้รอบดึงข้อมูลเสร็จสิ้นก่อนตรวจสอบเวลา',
          failClosed: true,
          requestId: req.requestId,
        });
        return;
      }

      const deviceId = Number(req.params.id);
      const result = await checkSingleScannerTime({
        deviceId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
      });

      res.json({
        ...redactScannerTimeDataForRole(result, req.user!.role),
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

scannersRouter.post(
  '/scanners/time/sync-all',
  requireAuth,
  requireAdminForScannerTimeSync,
  async (req, res, next) => {
    try {
      assertNoClientConnectionOverride(req.body);
      if (scannerSyncMutexLocked) {
        res.status(409).json({
          error: 'SCANNER_DEVICE_BUSY',
          message:
            'SCANNER_DEVICE_BUSY: ระบบกำลังดึงข้อมูลสแกนอยู่ในขณะนี้ กรุณารอให้รอบดึงข้อมูลเสร็จสิ้นก่อนปรับเวลา',
          failClosed: true,
          requestId: req.requestId,
        });
        return;
      }

      const acknowledgeBackwardAdjustment = Boolean(req.body?.acknowledgeBackwardAdjustment);
      const onlyDrifted =
        req.body?.onlyDrifted === undefined ? true : Boolean(req.body.onlyDrifted);
      const deviceIds = Array.isArray(req.body?.deviceIds)
        ? req.body.deviceIds.map((v: unknown) => Number(v)).filter((v: number) => Number.isInteger(v) && v > 0)
        : undefined;

      const result = await syncAllScannersTime({
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
        acknowledgeBackwardAdjustment,
        onlyDrifted,
        deviceIds,
      });

      res.json({
        ...result,
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

scannersRouter.post(
  '/scanners/:id/time/sync',
  requireAuth,
  requireAdminForScannerTimeSync,
  async (req, res, next) => {
    try {
      assertNoClientConnectionOverride(req.body);
      if (scannerSyncMutexLocked) {
        res.status(409).json({
          error: 'SCANNER_DEVICE_BUSY',
          message:
            'SCANNER_DEVICE_BUSY: ระบบกำลังดึงข้อมูลสแกนอยู่ในขณะนี้ กรุณารอให้รอบดึงข้อมูลเสร็จสิ้นก่อนปรับเวลา',
          failClosed: true,
          requestId: req.requestId,
        });
        return;
      }

      const deviceId = Number(req.params.id);
      const acknowledgeBackwardAdjustment = Boolean(req.body?.acknowledgeBackwardAdjustment);
      const confirmedBackwardOffsetSeconds =
        typeof req.body?.confirmedBackwardOffsetSeconds === 'number' &&
        Number.isFinite(req.body.confirmedBackwardOffsetSeconds)
          ? Math.round(req.body.confirmedBackwardOffsetSeconds)
          : undefined;
      const result = await syncSingleScannerTime({
        deviceId,
        actorUsername: req.user!.username,
        actorRole: req.user!.role,
        requestId: req.requestId,
        ipAddress: req.ip || '127.0.0.1',
        acknowledgeBackwardAdjustment,
        confirmedBackwardOffsetSeconds,
      });

      res.json({
        ...result,
        requestId: req.requestId,
      });
    } catch (err) {
      handleScannerTimeRouteError(err, req, res, next);
    }
  }
);

