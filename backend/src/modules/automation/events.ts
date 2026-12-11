/**
 * ============================================================================
 * Real-Time Event-Driven Workflow Bus & Canonical Pipeline Model
 * File: backend/src/modules/automation/events.ts
 * ============================================================================
 * Master Hotfix #03 — Phase 3:
 * - Emits authentic, sequence-ordered server workflow events (NEVER inferred from
 *   progressPercent on the frontend).
 * - Covers all 13 canonical event types (`JOB_CREATED`..`JOB_BLOCKED`) and all
 *   6 canonical pipeline stages (`Preflight` -> `Completion`) with honest
 *   `NOT_APPLICABLE` marking for tasks that do not execute a stage.
 * - Scrubs potential secrets/tokens/PII from event summaries before emission.
 */
import crypto from 'crypto';
import { nowBkkString } from '../../utils/crypto.ts';

export const ALL_WORKFLOW_EVENT_TYPES = [
  'JOB_CREATED',
  'JOB_QUEUED',
  'JOB_STARTED',
  'STAGE_STARTED',
  'STAGE_PROGRESS',
  'STAGE_COMPLETED',
  'STAGE_FAILED',
  'STAGE_SKIPPED',
  'JOB_RETRYING',
  'JOB_COMPLETED',
  'JOB_FAILED',
  'JOB_CANCELLED',
  'JOB_BLOCKED',
] as const;

export type WorkflowEventType = (typeof ALL_WORKFLOW_EVENT_TYPES)[number];

export type CanonicalPipelineStageId =
  | 'preflight'
  | 'acquisition'
  | 'deduplication'
  | 'matching'
  | 'calculation'
  | 'completion';

export type WorkflowStageStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'SKIPPED'
  | 'NOT_APPLICABLE';

export interface CanonicalStageDescriptor {
  stageId: CanonicalPipelineStageId;
  order: number;
  labelEn: string;
  labelThai: string;
  descriptionThai: string;
}

export const CANONICAL_PIPELINE_STAGES: readonly CanonicalStageDescriptor[] = [
  {
    stageId: 'preflight',
    order: 1,
    labelEn: 'Preflight',
    labelThai: 'ตรวจความพร้อม',
    descriptionThai: 'ตรวจสอบสิทธิ์ ล็อกความปลอดภัย ช่วงวันที่ และงวดปิดรอบ',
  },
  {
    stageId: 'acquisition',
    order: 2,
    labelEn: 'Data Acquisition',
    labelThai: 'รับเข้าข้อมูล',
    descriptionThai: 'ดึงข้อมูลจากเครื่องสแกน ฐานข้อมูล หรือแหล่งข้อมูลที่อนุญาต',
  },
  {
    stageId: 'deduplication',
    order: 3,
    labelEn: 'Deduplication',
    labelThai: 'คัดกรองข้อมูลซ้ำ',
    descriptionThai: 'ตรวจสอบและแยกข้อมูลสแกนซ้ำหรือรหัสซ้ำซ้อน',
  },
  {
    stageId: 'matching',
    order: 4,
    labelEn: 'Matching',
    labelThai: 'จับคู่บุคลากรและเวร',
    descriptionThai: 'จับคู่รหัสสแกนกับทะเบียนบุคลากรและตารางเวรปฏิบัติงาน',
  },
  {
    stageId: 'calculation',
    order: 5,
    labelEn: 'Calculation',
    labelThai: 'ประมวลผลและวิเคราะห์',
    descriptionThai: 'คำนวณเวลาปฏิบัติงาน ตรวจเงื่อนไขสาย/ขาด และสรุปผลวิเคราะห์',
  },
  {
    stageId: 'completion',
    order: 6,
    labelEn: 'Completion',
    labelThai: 'สรุปและบันทึก Audit',
    descriptionThai: 'ยืนยันสถานะ บันทึกประวัติตรวจสอบ และแจ้งผลขั้นตอนถัดไป',
  },
] as const;

export interface WorkflowStageSnapshot {
  stageId: CanonicalPipelineStageId;
  order: number;
  labelEn: string;
  labelThai: string;
  status: WorkflowStageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  itemCount: number | null;
  summary: string | null;
  errorCode: string | null;
}

export interface WorkflowEventRecord {
  eventId: string;
  sequence: number;
  eventType: WorkflowEventType;
  jobId: string;
  ruleKey: string;
  stageId: CanonicalPipelineStageId | null;
  stageLabel: string | null;
  status: string;
  timestamp: string;
  durationMs: number | null;
  itemCount: number | null;
  errorCode: string | null;
  summary: string | null;
}

/**
 * Per-task applicable stage definitions.
 * Any canonical stage not listed here is honestly marked `NOT_APPLICABLE`.
 */
const TASK_APPLICABLE_STAGES: Record<string, readonly CanonicalPipelineStageId[]> = {
  SCANNER_SYNC: ['preflight', 'acquisition', 'deduplication', 'completion'],
  ATTENDANCE_PROCESS: ['preflight', 'acquisition', 'deduplication', 'matching', 'calculation', 'completion'],
  DATA_INTEGRITY_CHECK: ['preflight', 'acquisition', 'deduplication', 'matching', 'completion'],
  HOLIDAY_SOURCE_CHECK: ['preflight', 'acquisition', 'calculation', 'completion'],
  SYSTEM_HEALTH_CHECK: ['preflight', 'acquisition', 'calculation', 'completion'],
  BACKUP_STATUS_CHECK: ['preflight', 'acquisition', 'calculation', 'completion'],
  SCANNER_CONNECTIVITY_CHECK: ['preflight', 'acquisition', 'completion'],
  RAW_DATA_DEDUP_CHECK: ['preflight', 'acquisition', 'deduplication', 'completion'],
  PERSONNEL_SHIFT_MATCH_CHECK: ['preflight', 'acquisition', 'matching', 'completion'],
  SCANNER_CLOCK_DRIFT_CHECK: ['preflight', 'acquisition', 'calculation', 'completion'],
  HR_EXCEPTION_SUMMARY: ['preflight', 'acquisition', 'calculation', 'completion'],
  AUTOMATION_FAILURE_NOTIFY: ['preflight', 'calculation', 'completion'],
};

const SENSITIVE_TEXT_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]'],
  [/\b(?:password|passwd|secret|token|jwt|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED_SECRET]'],
  [/\b\d{13}\b/g, '[REDACTED_ID]'], // Thai 13-digit national ID protection
];

export function sanitizeEventText(raw: string | null | undefined, maxLen = 280): string | null {
  if (raw === null || raw === undefined) return null;
  let text = String(raw).replace(/[\r\n\t]+/g, ' ').trim();
  if (!text) return null;
  for (const [pattern, replacement] of SENSITIVE_TEXT_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function getApplicableStagesForTask(ruleKey: string): CanonicalPipelineStageId[] {
  const normalized = String(ruleKey || '').trim().toUpperCase();
  const list = TASK_APPLICABLE_STAGES[normalized];
  if (list) {
    return [...list];
  }
  return ['preflight', 'acquisition', 'completion'];
}

export function buildInitialJobStages(ruleKey: string): WorkflowStageSnapshot[] {
  const applicable = new Set(getApplicableStagesForTask(ruleKey));
  return CANONICAL_PIPELINE_STAGES.map((stage) => ({
    stageId: stage.stageId,
    order: stage.order,
    labelEn: stage.labelEn,
    labelThai: stage.labelThai,
    status: applicable.has(stage.stageId) ? 'PENDING' : 'NOT_APPLICABLE',
    startedAt: null,
    finishedAt: null,
    durationMs: null,
    itemCount: null,
    summary: applicable.has(stage.stageId) ? null : 'ไม่ใช้ขั้นตอนนี้ในงานประเภทนี้',
    errorCode: null,
  }));
}

export function getCanonicalStageLabel(stageId: CanonicalPipelineStageId | null): string | null {
  if (!stageId) return null;
  const found = CANONICAL_PIPELINE_STAGES.find((s) => s.stageId === stageId);
  return found ? `${found.labelEn} (${found.labelThai})` : stageId;
}

const MAX_RETAINED_WORKFLOW_EVENTS = 500;
let sequenceCounter = 0;
let eventRingBuffer: WorkflowEventRecord[] = [];
type WorkflowEventListener = (event: WorkflowEventRecord) => void;
const listeners = new Set<WorkflowEventListener>();

export function emitWorkflowEvent(input: {
  eventType: WorkflowEventType;
  jobId: string;
  ruleKey: string;
  stageId?: CanonicalPipelineStageId | null;
  status: string;
  durationMs?: number | null;
  itemCount?: number | null;
  errorCode?: string | null;
  summary?: string | null;
}): WorkflowEventRecord {
  sequenceCounter += 1;
  const stageId = input.stageId ?? null;
  const event: WorkflowEventRecord = {
    eventId: `EVT-${sequenceCounter}-${crypto.randomBytes(3).toString('hex')}`,
    sequence: sequenceCounter,
    eventType: input.eventType,
    jobId: String(input.jobId || 'SYSTEM'),
    ruleKey: String(input.ruleKey || 'UNKNOWN').trim().toUpperCase(),
    stageId,
    stageLabel: getCanonicalStageLabel(stageId),
    status: String(input.status || 'UNKNOWN').trim().toUpperCase(),
    timestamp: nowBkkString(),
    durationMs:
      typeof input.durationMs === 'number' && Number.isFinite(input.durationMs)
        ? Math.max(0, Math.round(input.durationMs))
        : null,
    itemCount:
      typeof input.itemCount === 'number' && Number.isFinite(input.itemCount)
        ? Math.max(0, Math.round(input.itemCount))
        : null,
    errorCode: input.errorCode ? sanitizeEventText(input.errorCode, 80) : null,
    summary: sanitizeEventText(input.summary, 280),
  };

  eventRingBuffer.push(event);
  if (eventRingBuffer.length > MAX_RETAINED_WORKFLOW_EVENTS) {
    eventRingBuffer = eventRingBuffer.slice(-MAX_RETAINED_WORKFLOW_EVENTS);
  }

  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Never allow an individual SSE subscriber failure to break engine execution
    }
  }

  return event;
}

export function subscribeWorkflowEvents(listener: WorkflowEventListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLatestWorkflowEventSequence(): number {
  return sequenceCounter;
}

export function getWorkflowEventSubscriberCount(): number {
  return listeners.size;
}

export function listWorkflowEvents(options?: {
  sinceSequence?: number;
  jobId?: string;
  limit?: number;
}): WorkflowEventRecord[] {
  let list = eventRingBuffer;
  if (typeof options?.sinceSequence === 'number' && Number.isFinite(options.sinceSequence)) {
    list = list.filter((evt) => evt.sequence > options.sinceSequence!);
  }
  if (options?.jobId) {
    const targetJobId = options.jobId.trim();
    list = list.filter((evt) => evt.jobId === targetJobId);
  }
  const lim = Math.max(1, Math.min(200, Number(options?.limit || 80)));
  return list.slice(-lim).map((e) => ({ ...e }));
}

export function resetWorkflowEventBusForTests(): void {
  sequenceCounter = 0;
  eventRingBuffer = [];
  listeners.clear();
}
