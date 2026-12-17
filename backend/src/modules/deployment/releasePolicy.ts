/**
 * ============================================================================
 * นโยบายรุ่นที่ผ่านการอนุมัติและคิวคำขออัปเดตแบบมีขอบเขต (SAM-DEV V1.2 Release Policy & Bounded Queue)
 * ไฟล์: backend/src/modules/deployment/releasePolicy.ts
 * ============================================================================
 * หลักการความปลอดภัย:
 * - autoUpdate ต้องเป็น false เสมอ (ห้ามอัปเดตอัตโนมัติโดยไม่มี ADMIN อนุมัติและยืนยันตัวตน)
 * - อนุญาตเฉพาะ Repository, Branch, Commit SHA 40 หลัก, artifactSha256 64 หลัก และ provenance
 *   ที่ระบุไว้ใน approved-releases.json เท่านั้น (ห้ามอนุมัติ main/latest อัตโนมัติ)
 * - คิวคำขออัปเดต (Bounded Request Queue) แยกสิทธิ์ตามโฟลเดอร์ (P0-04):
 *   Web เขียนแบบ Create-Only (`wx`) ลงใน requests/pending เท่านั้น ห้ามแก้หรือเขียนทับ Replay Ledger
 *   Worker (`NT AUTHORITY\SYSTEM`) เป็นผู้ย้าย pending -> processing -> processed/rejected และบันทึก Ledger แต่เพียงผู้เดียว
 * - หาก Replay Ledger เสียหาย (Corrupt JSON / Invalid Schema) ต้องหยุดแบบ Fail-Closed (`CORRUPT_REPLAY_LEDGER`)
 * - ตรวจจับและปฏิเสธ Symlink/Junction (Reparse Point) และ Path Traversal ทุกจุด
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DEFAULT_PRODUCTION_DEPLOYMENTS_DIR, isAutomatedTestRuntime, loadConfig } from '../../config/env.ts';
import type { BoundForwardAncestryProof } from './releaseSelection.ts';

export type ReleaseScannerTimeCapability =
  | 'LEGACY_PRE_SCANNER_TIME'
  | 'SCANNER_TIME_CAPABLE'
  | 'UNKNOWN_OR_UNTRUSTED';

export interface ApprovedReleaseEntry {
  id: string;
  version: string;
  releaseTag: string;
  commitSha: string;
  artifactSha256: string | null;
  minSchemaVersion: string;
  publishedAt: string;
  provenance: string;
  notesThai: string;
  rollbackAllowed: boolean;
  releaseCapability?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  artifactUrl?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
}

export interface ApprovedReleasePolicyDocument {
  schemaVersion: 1;
  autoUpdate: false;
  allowedRepository: string;
  allowedBranch: string;
  updatedAt: string;
  approvedReleases: ApprovedReleaseEntry[];
}

export interface ApprovedReleasePolicyStatus {
  policyPresent: boolean;
  policyPath: string;
  policyValid: boolean;
  policyError: string | null;
  policy: ApprovedReleasePolicyDocument;
}

export type BoundedQueueOperation = 'UPDATE' | 'ROLLBACK';

export interface BoundedDeployRequest {
  schemaVersion: 1;
  requestId: string;
  jobId: string;
  operation: BoundedQueueOperation;
  approvedReleaseId: string;
  repository: string;
  branch: string;
  targetCommitSha: string;
  expectedVersion: string;
  expectedArtifactSha256: string | null;
  snapshotDir: string | null;
  requestedBy: string;
  requestedAt: string;
  expiresAt?: string;
  nonce: string;
  ancestryProof?: BoundForwardAncestryProof;
  requestHash: string;
}

export interface ReplayLedgerEntry {
  requestId: string;
  nonce: string;
  recordedAt: string;
  outcome?: string;
}

export interface UpdateWorkerHeartbeatRecord {
  schemaVersion: 1;
  architectureStandard?: string;
  serviceName: string;
  workerStatus: 'ONLINE' | 'BUSY' | 'OFFLINE' | 'ERROR';
  lastHeartbeatAt: string;
  pid: number;
  activeJobId: string | null;
  activeRequestId: string | null;
  message?: string | null;
  applicationRoot?: string | null;
  workerScriptPath?: string | null;
  lastExecutionResult?: string | null;
  policyValid?: boolean | null;
  autoUpdate?: boolean | null;
  securityBoundaryOk?: boolean | null;
}

export interface UpdateWorkerHeartbeatStatus {
  heartbeatPath: string;
  heartbeatPresent: boolean;
  workerOnline: boolean;
  workerStatus: 'ONLINE' | 'BUSY' | 'OFFLINE' | 'STANDBY_ON_DEMAND' | 'STALE';
  lastHeartbeatAt: string | null;
  ageSeconds: number | null;
  activeJobId: string | null;
  activeRequestId: string | null;
  interruptedProcessingCount: number;
  detail: string;
  taskName: string;
  reasonCode: string;
  messageThai: string;
  workerFilesPresent: boolean;
  workerScriptPath: string | null;
  taskRegistered: boolean | null;
  registrationStatePath: string | null;
  lastExecutionResult: string | null;
  securityBoundaryOk: boolean | null;
  policyValid: boolean | null;
  architectureStandard: string;
}

export const MAX_PENDING_QUEUE_SIZE = 5;
export const MAX_REQUEST_PAYLOAD_BYTES = 16 * 1024; // 16 KB
export const DEFAULT_REQUEST_EXPIRATION_MS = 15 * 60 * 1000; // 15 minutes
export const DEFAULT_WORKER_HEARTBEAT_TTL_MS = 10 * 60 * 1000; // 10 minutes

const COMMIT_40_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_64_HEX_RE = /^[a-f0-9]{64}$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{3,80}$/;
const SAFE_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SAFE_BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const SHELL_METACHAR_RE = /[;&|`$<>!\r\n\0]/;

function createPolicyError(code: string, message: string, statusCode = 403): Error & { code: string; statusCode: number } {
  const err = new Error(message) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * บังคับว่าเว็บแอปพลิเคชันไม่มีสิทธิ์แก้ไขหรืออนุมัติรุ่นใน approved-releases.json เอง (HF23-08)
 */
export function assertApprovedReleasePolicyReadOnlyForWeb(actionDescription = 'modify approved-releases.json'): never {
  throw createPolicyError(
    'POLICY_MUTATION_FORBIDDEN',
    `POLICY_MUTATION_FORBIDDEN: ไม่อนุญาตให้ Web Application แก้ไขไฟล์ approved-releases.json หรืออนุมัติรุ่นด้วยตนเอง (${actionDescription})`,
    403
  );
}

/**
 * ตรวจสอบว่าพาธหรือโฟลเดอร์แม่ตั้งแต่ระดับบนลงมาไม่มี Symlink / Windows Junction (Reparse Point)
 */
export function assertNoReparsePoint(
  targetPath: string,
  errorCode = 'SYMLINK_OR_JUNCTION_FORBIDDEN'
): void {
  const resolved = path.resolve(targetPath);
  const parsed = path.parse(resolved);
  const rel = resolved.slice(parsed.root.length);
  const segments = rel.split(/[\\/]+/).filter(Boolean);

  let cursor = parsed.root;
  if (cursor && fs.existsSync(cursor)) {
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) {
        throw createPolicyError(errorCode, `${errorCode}: Symlink or junction forbidden at '${cursor}'`, 400);
      }
    } catch (err) {
      if ((err as { code?: string })?.code === errorCode) throw err;
    }
  }

  for (const seg of segments) {
    cursor = path.join(cursor, seg);
    if (!fs.existsSync(cursor)) {
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cursor);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }
    if (st.isSymbolicLink()) {
      throw createPolicyError(
        errorCode,
        `${errorCode}: พบ Symlink หรือ Junction ที่ไม่ได้รับอนุญาต (${cursor})`,
        400
      );
    }
  }
}

export function assertPathConfinedInside(
  baseDir: string,
  candidatePath: string,
  errorCode = 'PATH_TRAVERSAL_BLOCKED'
): string {
  assertNoReparsePoint(baseDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const resolvedBase = path.resolve(baseDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const normalizedBase = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
  if (
    resolvedCandidate !== resolvedBase &&
    !resolvedCandidate.toLowerCase().startsWith(normalizedBase.toLowerCase())
  ) {
    throw createPolicyError(errorCode, `${errorCode}: พาธ '${candidatePath}' อยู่นอก '${resolvedBase}'`, 400);
  }
  assertNoReparsePoint(resolvedCandidate, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  return resolvedCandidate;
}

export function resolveApprovedReleasesPolicyPath(cwd: string = process.cwd()): string {
  const custom = process.env.SAM_ATT_APPROVED_RELEASES_FILE?.trim();
  if (custom) {
    return path.resolve(custom);
  }

  const explicitPolicyDir = process.env.SAM_ATT_UPDATE_POLICY_DIR?.trim();
  if (explicitPolicyDir) {
    return path.join(path.resolve(explicitPolicyDir), 'approved-releases.json');
  }

  const joinPathFor = (baseDir: string, ...parts: string[]): string =>
    /^[A-Za-z]:\\/.test(baseDir) ? path.win32.join(baseDir, ...parts) : path.join(baseDir, ...parts);

  const envDeployDir = process.env.SAM_ATT_DEPLOYMENTS_DIR?.trim();
  if (envDeployDir) {
    const unifiedPolicyPath = joinPathFor(envDeployDir, 'Policy', 'approved-releases.json');
    if (fs.existsSync(unifiedPolicyPath)) {
      return unifiedPolicyPath;
    }
    const directPolicyPath = joinPathFor(envDeployDir, 'approved-releases.json');
    if (fs.existsSync(directPolicyPath)) {
      return directPolicyPath;
    }
    if (process.env.SAM_ATT_UNIFIED_ROOT === 'true' || /[\\/]Update$/i.test(envDeployDir)) {
      return unifiedPolicyPath;
    }
  }

  const envRoot = process.env.SAM_ATT_ROOT?.trim();
  if (envRoot) {
    const rootPolicyPath = joinPathFor(envRoot, 'Update', 'Policy', 'approved-releases.json');
    if (fs.existsSync(rootPolicyPath) || process.env.SAM_ATT_UNIFIED_ROOT === 'true') {
      return rootPolicyPath;
    }
  }

  if (!isAutomatedTestRuntime()) {
    const cfg = loadConfig();
    const unifiedFromCfg = joinPathFor(cfg.paths.deploymentsDir, 'Policy', 'approved-releases.json');
    if (fs.existsSync(unifiedFromCfg)) {
      return unifiedFromCfg;
    }
    const rootFromCfg = joinPathFor(cfg.paths.samAttRoot, 'Update', 'Policy', 'approved-releases.json');
    if (fs.existsSync(rootFromCfg)) {
      return rootFromCfg;
    }
    const prodDeployDir = envDeployDir || DEFAULT_PRODUCTION_DEPLOYMENTS_DIR;
    const prodPolicyPath = joinPathFor(prodDeployDir, 'approved-releases.json');
    if (fs.existsSync(prodPolicyPath)) {
      return prodPolicyPath;
    }
    if (/[\\/]Update$/i.test(cfg.paths.deploymentsDir)) {
      return unifiedFromCfg;
    }
  }

  return path.join(cwd, 'approved-releases.json');
}

export function loadApprovedReleasePolicy(cwd: string = process.cwd()): ApprovedReleasePolicyStatus {
  const cfg = loadConfig();
  const policyPath = resolveApprovedReleasesPolicyPath(cwd);
  const fallbackPolicy: ApprovedReleasePolicyDocument = {
    schemaVersion: 1,
    autoUpdate: false,
    allowedRepository: cfg.github.repo,
    allowedBranch: cfg.github.branch,
    updatedAt: new Date(0).toISOString(),
    approvedReleases: [],
  };

  if (!fs.existsSync(policyPath)) {
    return {
      policyPresent: false,
      policyPath,
      policyValid: true,
      policyError: null,
      policy: fallbackPolicy,
    };
  }

  try {
    assertNoReparsePoint(policyPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const raw = JSON.parse(fs.readFileSync(policyPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        policyPresent: true,
        policyPath,
        policyValid: false,
        policyError: 'INVALID_POLICY_JSON: approved-releases.json ต้องเป็น JSON Object',
        policy: fallbackPolicy,
      };
    }

    if (raw.autoUpdate === true) {
      return {
        policyPresent: true,
        policyPath,
        policyValid: false,
        policyError: 'POLICY_AUTO_UPDATE_FORBIDDEN: นโยบาย SAM-DEV V1.2 ห้ามตั้งค่า autoUpdate=true',
        policy: fallbackPolicy,
      };
    }

    const allowedRepository =
      typeof raw.allowedRepository === 'string' && raw.allowedRepository.trim()
        ? raw.allowedRepository.trim()
        : cfg.github.repo;
    if (allowedRepository !== cfg.github.repo) {
      return {
        policyPresent: true,
        policyPath,
        policyValid: false,
        policyError: `POLICY_REPO_MISMATCH: allowedRepository '${allowedRepository}' ไม่ตรงกับ '${cfg.github.repo}'`,
        policy: fallbackPolicy,
      };
    }

    const allowedBranch =
      typeof raw.allowedBranch === 'string' && raw.allowedBranch.trim()
        ? raw.allowedBranch.trim()
        : cfg.github.branch;

    const rawEntries = Array.isArray(raw.approvedReleases) ? raw.approvedReleases : [];
    const approvedReleases: ApprovedReleaseEntry[] = [];
    for (const item of rawEntries) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return {
          policyPresent: true,
          policyPath,
          policyValid: false,
          policyError: 'POLICY_INVALID_ENTRY: รายการใน approvedReleases ไม่ถูกต้อง',
          policy: fallbackPolicy,
        };
      }
      const entry = item as Record<string, unknown>;
      const id = String(entry.id || '').trim();
      const version = String(entry.version || '').trim();
      const releaseTag = String(entry.releaseTag || version).trim();
      const commitSha = String(entry.commitSha || '').trim();
      const artifactSha256 =
        typeof entry.artifactSha256 === 'string' && entry.artifactSha256.trim()
          ? entry.artifactSha256.trim().toLowerCase()
          : null;
      const minSchemaVersion = String(entry.minSchemaVersion || '006').trim();
      const provenance = typeof entry.provenance === 'string' ? entry.provenance.trim() : '';

      if (!SAFE_ID_RE.test(id) || !version || !COMMIT_40_HEX_RE.test(commitSha)) {
        return {
          policyPresent: true,
          policyPath,
          policyValid: false,
          policyError: `POLICY_INVALID_RELEASE_ENTRY: '${id || 'unknown'}' ต้องมี id, version และ commitSha 40 หลัก`,
          policy: fallbackPolicy,
        };
      }
      if (/^(main|master|latest|head)$/i.test(id) || /^(main|master|latest|head)$/i.test(releaseTag)) {
        return {
          policyPresent: true,
          policyPath,
          policyValid: false,
          policyError: `FLOATING_REF_NOT_APPROVED: รุ่นที่อนุมัติ '${id}' ห้ามใช้ชื่อ Branch/Tag แบบ Floating เช่น main หรือ latest`,
          policy: fallbackPolicy,
        };
      }
      if (artifactSha256 && !SHA256_64_HEX_RE.test(artifactSha256)) {
        return {
          policyPresent: true,
          policyPath,
          policyValid: false,
          policyError: `POLICY_INVALID_ARTIFACT_SHA256: '${id}' มีค่า artifactSha256 ไม่ถูกต้อง`,
          policy: fallbackPolicy,
        };
      }
      const rawCap = typeof entry.releaseCapability === 'string' ? entry.releaseCapability.trim().toUpperCase() : '';
      const releaseCapability =
        rawCap === 'LEGACY_PRE_SCANNER_TIME' || rawCap === 'SCANNER_TIME_CAPABLE'
          ? (rawCap as 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE')
          : undefined;
      approvedReleases.push({
        id,
        version,
        releaseTag,
        commitSha: commitSha.toLowerCase(),
        artifactSha256,
        minSchemaVersion,
        publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : new Date(0).toISOString(),
        provenance,
        notesThai: typeof entry.notesThai === 'string' ? entry.notesThai : '',
        rollbackAllowed: entry.rollbackAllowed !== false,
        ...(releaseCapability ? { releaseCapability } : {}),
        artifactUrl:
          typeof entry.artifactUrl === 'string' && /^https:\/\//i.test(entry.artifactUrl.trim())
            ? entry.artifactUrl.trim()
            : null,
        approvedAt: typeof entry.approvedAt === 'string' ? entry.approvedAt.trim() : null,
        approvedBy: typeof entry.approvedBy === 'string' ? entry.approvedBy.trim() : null,
      });
    }

    return {
      policyPresent: true,
      policyPath,
      policyValid: true,
      policyError: null,
      policy: {
        schemaVersion: 1,
        autoUpdate: false,
        allowedRepository,
        allowedBranch,
        updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
        approvedReleases,
      },
    };
  } catch (err: unknown) {
    return {
      policyPresent: true,
      policyPath,
      policyValid: false,
      policyError: `POLICY_READ_ERROR: ${err instanceof Error ? err.message : String(err)}`,
      policy: fallbackPolicy,
    };
  }
}

/**
 * ตรวจสอบนโยบายก่อนสั่ง Update (P0-05):
 * - นโยบายต้อง valid และ autoUpdate === false
 * - ต้องพบรุ่นที่อนุมัติ (ห้ามใช้ 'main' / 'latest' อัตโนมัติ)
 * - ต้องมี commitSha (40-hex), artifactSha256 (64-hex non-null), และ provenance (non-empty)
 */
export function verifyApprovedReleaseForUpdate(
  policyStatus: ApprovedReleasePolicyStatus,
  approvedReleaseId: string
): ApprovedReleaseEntry {
  if (!policyStatus.policyValid) {
    throw createPolicyError(
      'POLICY_INVALID',
      policyStatus.policyError || 'ไฟล์นโยบาย approved-releases.json ไม่ถูกต้อง',
      409
    );
  }
  const cleanId = String(approvedReleaseId || '').trim();
  if (!cleanId || /^(main|master|latest|head)$/i.test(cleanId)) {
    throw createPolicyError(
      'RELEASE_NOT_APPROVED',
      'ไม่พบรุ่นที่เลือกในรายการรุ่นที่ผ่านการอนุมัติ (ห้ามใช้ main หรือ latest โดยตรง)',
      403
    );
  }
  const approvedEntry = policyStatus.policy.approvedReleases.find((r) => r.id === cleanId);
  if (!approvedEntry) {
    throw createPolicyError(
      'RELEASE_NOT_APPROVED',
      'ไม่พบรุ่นที่เลือกในรายการรุ่นที่ผ่านการอนุมัติ (approved-releases.json)',
      403
    );
  }
  if (!COMMIT_40_HEX_RE.test(approvedEntry.commitSha)) {
    throw createPolicyError(
      'INVALID_COMMIT_SHA',
      `รุ่น '${approvedEntry.id}' ไม่มีรหัส Commit SHA 40 หลักที่สมบูรณ์`,
      403
    );
  }
  if (!approvedEntry.artifactSha256 || !SHA256_64_HEX_RE.test(approvedEntry.artifactSha256)) {
    throw createPolicyError(
      'MISSING_ARTIFACT_SHA256',
      `รุ่น '${approvedEntry.id}' ไม่มีค่า artifactSha256 (64 hex) สำหรับตรวจรับรองความถูกต้องของไฟล์ Artifact`,
      403
    );
  }
  if (!approvedEntry.provenance || approvedEntry.provenance.trim().length < 3) {
    throw createPolicyError(
      'INVALID_RELEASE_PROVENANCE',
      `รุ่น '${approvedEntry.id}' ไม่มีข้อมูล provenance ที่ตรวจสอบได้`,
      403
    );
  }
  return approvedEntry;
}

/**
 * ตรวจสอบนโยบายก่อนสั่ง Rollback (P0-05):
 * - Snapshot commit ต้องจับคู่ได้กับรุ่นที่ได้รับอนุมัติใน approved-releases.json และ rollbackAllowed === true เท่านั้น
 * - ห้ามสร้าง approvedRelease ปลอมจาก metadata ของ snapshot ที่ไม่ได้รับอนุมัติ
 */
export function verifyApprovedRollbackTarget(
  policyStatus: ApprovedReleasePolicyStatus,
  snapshotCommit: string | null | undefined,
  requestedReleaseId?: string | null
): ApprovedReleaseEntry {
  if (!policyStatus.policyValid) {
    throw createPolicyError(
      'POLICY_INVALID',
      policyStatus.policyError || 'ไฟล์นโยบาย approved-releases.json ไม่ถูกต้อง',
      409
    );
  }
  const normalizedCommit = String(snapshotCommit || '').trim().toLowerCase();
  if (!COMMIT_40_HEX_RE.test(normalizedCommit)) {
    throw createPolicyError(
      'ROLLBACK_NOT_APPROVED',
      'Snapshot ที่เลือกไม่มี Commit SHA 40 หลักที่สามารถเทียบกับ approved-releases.json ได้',
      403
    );
  }
  const candidates = policyStatus.policy.approvedReleases.filter(
    (r) => r.commitSha.toLowerCase() === normalizedCommit
  );
  if (candidates.length === 0) {
    throw createPolicyError(
      'ROLLBACK_NOT_APPROVED',
      `Commit '${normalizedCommit}' ของ Snapshot นี้ไม่อยู่ในรายการรุ่นที่ผ่านการอนุมัติ (approved-releases.json)`,
      403
    );
  }
  const chosen = requestedReleaseId
    ? candidates.find((c) => c.id === requestedReleaseId.trim())
    : candidates.find((c) => c.rollbackAllowed) || candidates[0];

  if (!chosen || chosen.rollbackAllowed !== true) {
    throw createPolicyError(
      'ROLLBACK_NOT_APPROVED',
      `รุ่น '${chosen?.id || normalizedCommit}' ไม่อนุญาตให้ Rollback ตามนโยบาย (rollbackAllowed=false)`,
      403
    );
  }
  if (!chosen.artifactSha256 || !SHA256_64_HEX_RE.test(chosen.artifactSha256)) {
    throw createPolicyError(
      'MISSING_ARTIFACT_SHA256',
      `รุ่น Rollback '${chosen.id}' ไม่มีค่า artifactSha256 (64 hex) ใน approved-releases.json`,
      403
    );
  }
  if (!chosen.provenance || chosen.provenance.trim().length < 3) {
    throw createPolicyError(
      'INVALID_RELEASE_PROVENANCE',
      `รุ่น Rollback '${chosen.id}' ไม่มีข้อมูล provenance ใน approved-releases.json`,
      403
    );
  }
  return chosen;
}

export function compareSchemaVersions(appliedVersions: string[], minSchemaVersion: string): boolean {
  const reqNum = Number(String(minSchemaVersion || '0').replace(/\D+/g, ''));
  if (!Number.isFinite(reqNum) || reqNum <= 0) return true;
  const maxApplied = appliedVersions.reduce((acc, v) => {
    const n = Number(String(v || '0').replace(/\D+/g, ''));
    return Number.isFinite(n) && n > acc ? n : acc;
  }, 0);
  return maxApplied >= reqNum;
}

export function resolveDeployRequestsBaseDir(): string {
  const custom = process.env.SAM_ATT_DEPLOY_REQUESTS_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  const customJobs = process.env.SAM_ATT_DEPLOY_JOBS_DIR?.trim();
  if (customJobs) {
    return path.join(path.dirname(path.resolve(customJobs)), 'requests');
  }
  const cfg = loadConfig();
  if (!isAutomatedTestRuntime() && (cfg.nodeEnv === 'production' || fs.existsSync(cfg.paths.deploymentsDir))) {
    const joinFn = /^[A-Za-z]:\\/.test(cfg.paths.deploymentsDir) ? path.win32.join : path.join;
    return joinFn(cfg.paths.deploymentsDir, 'requests');
  }
  return path.resolve(process.cwd(), 'logs', 'deploy_requests');
}

export function resolveWorkerHeartbeatPath(): string {
  const custom = process.env.SAM_ATT_WORKER_HEARTBEAT_PATH?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  const reqBase = resolveDeployRequestsBaseDir();
  const updateStateHbPath = path.join(path.dirname(reqBase), 'state', 'worker_heartbeat.json');

  const candidates: string[] = [updateStateHbPath];
  const envRoot = process.env.SAM_ATT_ROOT?.trim();
  if (envRoot) {
    const rootStateHb = path.join(path.resolve(envRoot), 'State', 'worker_heartbeat.json');
    if (!candidates.includes(rootStateHb)) {
      candidates.push(rootStateHb);
    }
  }
  if (!isAutomatedTestRuntime()) {
    const cfg = loadConfig();
    const cfgStateHb = path.join(cfg.paths.samAttRoot, 'State', 'worker_heartbeat.json');
    if (!candidates.includes(cfgStateHb)) {
      candidates.push(cfgStateHb);
    }
  }

  const existing = candidates
    .filter((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    })
    .map((candidate) => {
      try {
        return { candidate, mtimeMs: fs.statSync(candidate).mtimeMs };
      } catch {
        return { candidate, mtimeMs: 0 };
      }
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  if (existing.length > 0) {
    return existing[0].candidate;
  }
  return updateStateHbPath;
}

function inspectWorkerEvidencePaths(reqBase: string): {
  workerFilesPresent: boolean;
  workerScriptPath: string | null;
  taskRegistered: boolean | null;
  registrationStatePath: string | null;
} {
  const updateDir = path.dirname(reqBase);
  const envRoot = process.env.SAM_ATT_ROOT?.trim();
  const scriptCandidates: string[] = [
    path.join(updateDir, 'Engine', 'UpdateWorker.ps1'),
    path.join(updateDir, 'worker', 'UpdateWorker.ps1'),
  ];
  if (envRoot) {
    scriptCandidates.unshift(path.join(path.resolve(envRoot), 'Update', 'Engine', 'UpdateWorker.ps1'));
  } else if (!isAutomatedTestRuntime()) {
    const cfg = loadConfig();
    scriptCandidates.unshift(path.join(cfg.paths.samAttRoot, 'Update', 'Engine', 'UpdateWorker.ps1'));
  }

  let workerScriptPath: string | null = null;
  let workerFilesPresent = false;
  for (const candidate of scriptCandidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        workerScriptPath = candidate;
        workerFilesPresent = true;
        break;
      }
    } catch {
      // ignore inaccessible candidate
    }
  }
  if (!workerScriptPath && scriptCandidates.length > 0) {
    workerScriptPath = scriptCandidates[0];
  }

  const regCandidates: string[] = [];
  if (envRoot) {
    regCandidates.push(path.join(path.resolve(envRoot), 'State', 'worker-registration.json'));
  } else if (!isAutomatedTestRuntime()) {
    const cfg = loadConfig();
    regCandidates.push(path.join(cfg.paths.samAttRoot, 'State', 'worker-registration.json'));
  }
  regCandidates.push(path.join(updateDir, 'state', 'worker-registration.json'));

  let registrationStatePath: string | null = regCandidates[0] || null;
  let taskRegistered: boolean | null = null;
  for (const regCandidate of regCandidates) {
    try {
      if (fs.existsSync(regCandidate) && fs.statSync(regCandidate).isFile()) {
        registrationStatePath = regCandidate;
        const parsed = JSON.parse(fs.readFileSync(regCandidate, 'utf8').replace(/^\uFEFF/, '')) as {
          registered?: unknown;
        };
        if (typeof parsed.registered === 'boolean') {
          taskRegistered = parsed.registered;
        }
        break;
      }
    } catch {
      // ignore parse failure and continue
    }
  }

  return {
    workerFilesPresent,
    workerScriptPath,
    taskRegistered,
    registrationStatePath,
  };
}

export function writeUpdateWorkerHeartbeat(input: {
  workerStatus: 'ONLINE' | 'BUSY' | 'OFFLINE' | 'ERROR';
  activeJobId?: string | null;
  activeRequestId?: string | null;
  message?: string | null;
  pid?: number;
  heartbeatAt?: string;
  lastExecutionResult?: string | null;
  securityBoundaryOk?: boolean | null;
  policyValid?: boolean | null;
}): UpdateWorkerHeartbeatRecord {
  const hbPath = resolveWorkerHeartbeatPath();
  const hbDir = path.dirname(hbPath);
  if (!fs.existsSync(hbDir)) {
    fs.mkdirSync(hbDir, { recursive: true });
  }
  assertNoReparsePoint(hbDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const record: UpdateWorkerHeartbeatRecord = {
    schemaVersion: 1,
    architectureStandard: 'SAM-DEV V1.4',
    serviceName: 'SamAttUpdateWorker',
    workerStatus: input.workerStatus,
    lastHeartbeatAt: input.heartbeatAt || new Date().toISOString(),
    pid: typeof input.pid === 'number' ? input.pid : process.pid,
    activeJobId: input.activeJobId ?? null,
    activeRequestId: input.activeRequestId ?? null,
    message: input.message ?? null,
    lastExecutionResult: input.lastExecutionResult ?? null,
    securityBoundaryOk: input.securityBoundaryOk ?? null,
    policyValid: input.policyValid ?? null,
  };
  const tmpPath = `${hbPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, hbPath);
  return record;
}

export function getUpdateWorkerHeartbeatStatus(options?: {
  maxAgeMs?: number;
}): UpdateWorkerHeartbeatStatus {
  const hbPath = resolveWorkerHeartbeatPath();
  const maxAgeMs = options?.maxAgeMs ?? DEFAULT_WORKER_HEARTBEAT_TTL_MS;
  const reqBase = resolveDeployRequestsBaseDir();
  const evidence = inspectWorkerEvidencePaths(reqBase);
  const processingDir = path.join(reqBase, 'processing');
  let interruptedProcessingCount = 0;
  try {
    if (fs.existsSync(processingDir)) {
      interruptedProcessingCount = fs
        .readdirSync(processingDir)
        .filter((f) => f.endsWith('.json') && !f.endsWith('.result.json')).length;
    }
  } catch {
    interruptedProcessingCount = 0;
  }

  if (!fs.existsSync(hbPath)) {
    let reasonCode = 'WORKER_HEARTBEAT_MISSING';
    let detailMsg =
      'ไม่พบไฟล์ Heartbeat ของ SamAttUpdateWorker — Worker ยังไม่เคยรันหรือยังไม่ได้ลงทะเบียน Scheduled Task';

    if (!evidence.workerFilesPresent) {
      reasonCode = 'WORKER_FILES_MISSING';
      detailMsg =
        'ไม่พบไฟล์ SamAttUpdateWorker ใน Update\\Engine (UpdateWorker.ps1 สูญหาย) — กรุณารัน Repair Install ก่อนลงทะเบียน Worker';
    } else if (evidence.taskRegistered !== true) {
      reasonCode = 'WORKER_TASK_NOT_REGISTERED';
      detailMsg =
        'พบไฟล์ Worker แล้ว แต่ยังไม่ได้ลงทะเบียน Scheduled Task SamAttUpdateWorker — กรุณารัน scripts\\Register_UpdateWorker.ps1 -Action Register';
    } else if (process.env.SAM_ATT_REQUIRE_WORKER_HEARTBEAT === 'true') {
      reasonCode = 'UPDATE_WORKER_OFFLINE';
      detailMsg = 'ไม่พบไฟล์ Heartbeat ของ SamAttUpdateWorker (UPDATE_WORKER_OFFLINE)';
    }

    return {
      heartbeatPath: hbPath,
      heartbeatPresent: false,
      workerOnline: false,
      workerStatus: 'OFFLINE',
      lastHeartbeatAt: null,
      ageSeconds: null,
      activeJobId: null,
      activeRequestId: null,
      interruptedProcessingCount,
      detail: detailMsg,
      taskName: 'SamAttUpdateWorker',
      reasonCode,
      messageThai: detailMsg,
      workerFilesPresent: evidence.workerFilesPresent,
      workerScriptPath: evidence.workerScriptPath,
      taskRegistered: evidence.taskRegistered,
      registrationStatePath: evidence.registrationStatePath,
      lastExecutionResult: null,
      securityBoundaryOk: null,
      policyValid: null,
      architectureStandard: 'SAM-DEV V1.4',
    };
  }

  try {
    assertNoReparsePoint(hbPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const parsedRaw = JSON.parse(fs.readFileSync(hbPath, 'utf8').replace(/^\uFEFF/, '')) as unknown;
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      const detailMsg = 'ไฟล์ Heartbeat ของ SamAttUpdateWorker มีโครงสร้างไม่ถูกต้อง (ต้องเป็น JSON Object)';
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt: null,
        ageSeconds: null,
        activeJobId: null,
        activeRequestId: null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_HEARTBEAT_INVALID',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult: null,
        securityBoundaryOk: null,
        policyValid: null,
        architectureStandard: 'SAM-DEV V1.4',
      };
    }

    const raw = parsedRaw as Partial<UpdateWorkerHeartbeatRecord> & { taskName?: unknown };
    const serviceName = typeof raw.serviceName === 'string' ? raw.serviceName.trim() : '';
    const taskNameField = typeof raw.taskName === 'string' ? raw.taskName.trim() : '';
    if (
      serviceName !== 'SamAttUpdateWorker' ||
      (taskNameField.length > 0 && taskNameField !== 'SamAttUpdateWorker')
    ) {
      const detailMsg = `ตัวตนของ Update Worker ไม่ถูกต้อง (คาดหวัง SamAttUpdateWorker แต่ได้รับ '${serviceName || taskNameField || 'empty'}')`;
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt: typeof raw.lastHeartbeatAt === 'string' ? raw.lastHeartbeatAt : null,
        ageSeconds: null,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_IDENTITY_INVALID',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult: typeof raw.lastExecutionResult === 'string' ? raw.lastExecutionResult : null,
        securityBoundaryOk: typeof raw.securityBoundaryOk === 'boolean' ? raw.securityBoundaryOk : null,
        policyValid: typeof raw.policyValid === 'boolean' ? raw.policyValid : null,
        architectureStandard:
          typeof raw.architectureStandard === 'string' && raw.architectureStandard.trim()
            ? raw.architectureStandard.trim()
            : 'SAM-DEV V1.4',
      };
    }

    const lastHeartbeatAt = typeof raw.lastHeartbeatAt === 'string' ? raw.lastHeartbeatAt : null;
    const ts = lastHeartbeatAt ? Date.parse(lastHeartbeatAt) : NaN;
    const ageMs = Number.isFinite(ts) ? Math.max(0, Date.now() - ts) : Infinity;
    const ageSeconds = Number.isFinite(ageMs) ? Math.round(ageMs / 1000) : null;
    const rawStatus = typeof raw.workerStatus === 'string' ? raw.workerStatus : '';
    const lastExecutionResult =
      typeof raw.lastExecutionResult === 'string' ? raw.lastExecutionResult : null;
    const securityBoundaryOk =
      typeof raw.securityBoundaryOk === 'boolean' ? raw.securityBoundaryOk : null;
    const policyValid = typeof raw.policyValid === 'boolean' ? raw.policyValid : null;
    const architectureStandard =
      typeof raw.architectureStandard === 'string' && raw.architectureStandard.trim()
        ? raw.architectureStandard.trim()
        : 'SAM-DEV V1.4';

    if (
      rawStatus !== 'ONLINE' &&
      rawStatus !== 'BUSY' &&
      rawStatus !== 'OFFLINE' &&
      rawStatus !== 'ERROR'
    ) {
      const detailMsg = `สถานะในไฟล์ Heartbeat ไม่ถูกต้อง ('${rawStatus || 'empty'}')`;
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt,
        ageSeconds,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_HEARTBEAT_INVALID',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult,
        securityBoundaryOk,
        policyValid,
        architectureStandard,
      };
    }

    if (rawStatus === 'OFFLINE' || rawStatus === 'ERROR') {
      const detailMsg = raw.message || `SamAttUpdateWorker อยู่ในสถานะ ${rawStatus}`;
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt,
        ageSeconds,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'UPDATE_WORKER_OFFLINE',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult,
        securityBoundaryOk,
        policyValid,
        architectureStandard,
      };
    }

    if (securityBoundaryOk === false) {
      const detailMsg =
        raw.message || 'SamAttUpdateWorker ไม่ผ่านการตรวจสอบ Security Boundary Audit — ระงับการรับคำขออัปเดต';
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt,
        ageSeconds,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_SECURITY_BOUNDARY_FAILED',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult,
        securityBoundaryOk,
        policyValid,
        architectureStandard,
      };
    }

    if (!Number.isFinite(ts)) {
      const detailMsg = 'ไฟล์ Heartbeat ของ SamAttUpdateWorker ขาด lastHeartbeatAt ที่ถูกต้อง';
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'OFFLINE',
        lastHeartbeatAt,
        ageSeconds: null,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_HEARTBEAT_INVALID',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult,
        securityBoundaryOk,
        policyValid,
        architectureStandard,
      };
    }

    if (!Number.isFinite(ageMs) || ageMs > maxAgeMs) {
      const detailMsg = `Heartbeat ของ SamAttUpdateWorker หมดอายุ (${ageSeconds ?? 'unknown'} วินาที > ${Math.round(
        maxAgeMs / 1000
      )} วินาที)`;
      return {
        heartbeatPath: hbPath,
        heartbeatPresent: true,
        workerOnline: false,
        workerStatus: 'STALE',
        lastHeartbeatAt,
        ageSeconds,
        activeJobId: raw.activeJobId ?? null,
        activeRequestId: raw.activeRequestId ?? null,
        interruptedProcessingCount,
        detail: detailMsg,
        taskName: 'SamAttUpdateWorker',
        reasonCode: 'WORKER_HEARTBEAT_STALE',
        messageThai: detailMsg,
        workerFilesPresent: evidence.workerFilesPresent,
        workerScriptPath: evidence.workerScriptPath,
        taskRegistered: evidence.taskRegistered,
        registrationStatePath: evidence.registrationStatePath,
        lastExecutionResult,
        securityBoundaryOk,
        policyValid,
        architectureStandard,
      };
    }

    const detailMsg =
      raw.message ||
      `SamAttUpdateWorker พร้อมทำงาน (Heartbeat ล่าสุดเมื่อ ${ageSeconds ?? 0} วินาทีที่แล้ว)`;
    return {
      heartbeatPath: hbPath,
      heartbeatPresent: true,
      workerOnline: true,
      workerStatus: rawStatus === 'BUSY' ? 'BUSY' : 'ONLINE',
      lastHeartbeatAt,
      ageSeconds,
      activeJobId: raw.activeJobId ?? null,
      activeRequestId: raw.activeRequestId ?? null,
      interruptedProcessingCount,
      detail: detailMsg,
      taskName: 'SamAttUpdateWorker',
      reasonCode: rawStatus === 'BUSY' ? 'WORKER_BUSY' : 'WORKER_ONLINE',
      messageThai: detailMsg,
      workerFilesPresent: evidence.workerFilesPresent,
      workerScriptPath: evidence.workerScriptPath,
      taskRegistered: evidence.taskRegistered,
      registrationStatePath: evidence.registrationStatePath,
      lastExecutionResult,
      securityBoundaryOk,
      policyValid,
      architectureStandard,
    };
  } catch (err: unknown) {
    const detailMsg = `ไม่สามารถอ่าน Worker Heartbeat ได้: ${err instanceof Error ? err.message : String(err)}`;
    return {
      heartbeatPath: hbPath,
      heartbeatPresent: true,
      workerOnline: false,
      workerStatus: 'OFFLINE',
      lastHeartbeatAt: null,
      ageSeconds: null,
      activeJobId: null,
      activeRequestId: null,
      interruptedProcessingCount,
      detail: detailMsg,
      taskName: 'SamAttUpdateWorker',
      reasonCode: 'WORKER_HEARTBEAT_READ_ERROR',
      messageThai: detailMsg,
      workerFilesPresent: evidence.workerFilesPresent,
      workerScriptPath: evidence.workerScriptPath,
      taskRegistered: evidence.taskRegistered,
      registrationStatePath: evidence.registrationStatePath,
      lastExecutionResult: null,
      securityBoundaryOk: null,
      policyValid: null,
      architectureStandard: 'SAM-DEV V1.4',
    };
  }
}

export function ensureDeployQueueDirectories(): {
  baseDir: string;
  pendingDir: string;
  processingDir: string;
  processedDir: string;
  rejectedDir: string;
  ledgerDir: string;
  ledgerPath: string;
  workerLedgerPath: string;
  legacyLedgerPath: string;
} {
  const baseDir = resolveDeployRequestsBaseDir();
  assertNoReparsePoint(baseDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const pendingDir = path.join(baseDir, 'pending');
  const processingDir = path.join(baseDir, 'processing');
  const processedDir = path.join(baseDir, 'processed');
  const rejectedDir = path.join(baseDir, 'rejected');
  const ledgerDir = path.join(baseDir, 'ledger');

  for (const dir of [baseDir, pendingDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    assertNoReparsePoint(dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  }

  for (const dir of [processingDir, processedDir, rejectedDir, ledgerDir]) {
    if (fs.existsSync(dir)) {
      assertNoReparsePoint(dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    } else if (isAutomatedTestRuntime()) {
      // In isolated tests (non-WinSW privilege split tests), ensure subdirectories exist cleanly
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  return {
    baseDir,
    pendingDir,
    processingDir,
    processedDir,
    rejectedDir,
    ledgerDir,
    ledgerPath: path.join(ledgerDir, 'replay_ledger.json'),
    workerLedgerPath: path.join(ledgerDir, 'worker_executed_ledger.json'),
    legacyLedgerPath: path.join(baseDir, 'replay_ledger.json'),
  };
}

/**
 * อ่าน Replay Ledger แบบ Fail-Closed (P0-04):
 * - หากไม่มีไฟล์: คืน { entries: [] }
 * - หากพบ Symlink หรือ JSON เสียหาย หรือ Schema ไม่ถูกต้อง: โยน CORRUPT_REPLAY_LEDGER ทันที (ห้ามกลืน Error)
 */
export function readReplayLedger(ledgerPath: string): { entries: ReplayLedgerEntry[] } {
  if (!fs.existsSync(ledgerPath)) {
    return { entries: [] };
  }
  assertNoReparsePoint(ledgerPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  let rawText: string;
  try {
    rawText = fs.readFileSync(ledgerPath, 'utf8').replace(/^\uFEFF/, '').trim();
  } catch (err: unknown) {
    throw createPolicyError(
      'CORRUPT_REPLAY_LEDGER',
      `CORRUPT_REPLAY_LEDGER: ไม่สามารถอ่านไฟล์ Replay Ledger ได้ (${err instanceof Error ? err.message : String(err)})`,
      409
    );
  }

  if (!rawText) {
    throw createPolicyError(
      'CORRUPT_REPLAY_LEDGER',
      `CORRUPT_REPLAY_LEDGER: ไฟล์ Replay Ledger (${ledgerPath}) ว่างเปล่า`,
      409
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (err: unknown) {
    throw createPolicyError(
      'CORRUPT_REPLAY_LEDGER',
      `CORRUPT_REPLAY_LEDGER: รูปแบบ JSON ใน Replay Ledger เสียหาย (${err instanceof Error ? err.message : String(err)})`,
      409
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createPolicyError(
      'CORRUPT_REPLAY_LEDGER',
      'CORRUPT_REPLAY_LEDGER: โครงสร้าง Replay Ledger ต้องเป็น JSON Object',
      409
    );
  }

  const entriesRaw = (parsed as { entries?: unknown }).entries;
  if (!Array.isArray(entriesRaw)) {
    throw createPolicyError(
      'CORRUPT_REPLAY_LEDGER',
      'CORRUPT_REPLAY_LEDGER: Replay Ledger ต้องมีอาร์เรย์ entries',
      409
    );
  }

  const normalizedEntries: ReplayLedgerEntry[] = [];
  for (const item of entriesRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw createPolicyError(
        'CORRUPT_REPLAY_LEDGER',
        'CORRUPT_REPLAY_LEDGER: พบรายการที่ไม่ถูกต้องใน entries ของ Replay Ledger',
        409
      );
    }
    const obj = item as Record<string, unknown>;
    if (typeof obj.requestId !== 'string' || !obj.requestId.trim() || typeof obj.nonce !== 'string' || !obj.nonce.trim()) {
      throw createPolicyError(
        'CORRUPT_REPLAY_LEDGER',
        'CORRUPT_REPLAY_LEDGER: รายการใน Replay Ledger ขาด requestId หรือ nonce',
        409
      );
    }
    normalizedEntries.push({
      requestId: obj.requestId.trim(),
      nonce: obj.nonce.trim(),
      recordedAt: typeof obj.recordedAt === 'string' ? obj.recordedAt : new Date(0).toISOString(),
      outcome: typeof obj.outcome === 'string' ? obj.outcome : undefined,
    });
  }

  return { entries: normalizedEntries };
}

function collectQueueDirectoryReplayIds(dirPath: string): Array<{ requestId: string; nonce: string | null }> {
  if (!fs.existsSync(dirPath)) return [];
  assertNoReparsePoint(dirPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const results: Array<{ requestId: string; nonce: string | null }> = [];
  let files: string[] = [];
  try {
    files = fs.readdirSync(dirPath).filter((f) => f.endsWith('.json') && !f.endsWith('.result.json'));
  } catch {
    return [];
  }
  for (const fname of files) {
    const baseId = fname.replace(/\.json$/i, '');
    let parsedId = baseId;
    let parsedNonce: string | null = null;
    try {
      const fullPath = path.join(dirPath, fname);
      assertNoReparsePoint(fullPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const raw = JSON.parse(fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      if (typeof raw?.requestId === 'string' && raw.requestId.trim()) {
        parsedId = raw.requestId.trim();
      }
      if (typeof raw?.nonce === 'string' && raw.nonce.trim()) {
        parsedNonce = raw.nonce.trim();
      }
    } catch {
      // Keep baseId from filename even if file was malformed
    }
    results.push({ requestId: parsedId, nonce: parsedNonce });
  }
  return results;
}

export function getDeployQueueSummary(): {
  baseDir: string;
  pendingCount: number;
  processingCount: number;
  processedCount: number;
  rejectedCount: number;
  pendingRequestIds: string[];
} {
  const baseDir = resolveDeployRequestsBaseDir();
  const countJson = (dirPath: string): string[] => {
    try {
      if (!fs.existsSync(dirPath)) return [];
      return fs.readdirSync(dirPath).filter((f) => f.endsWith('.json') && !f.endsWith('.result.json')).sort();
    } catch {
      return [];
    }
  };
  const pendingFiles = countJson(path.join(baseDir, 'pending'));
  return {
    baseDir,
    pendingCount: pendingFiles.length,
    processingCount: countJson(path.join(baseDir, 'processing')).length,
    processedCount: countJson(path.join(baseDir, 'processed')).length,
    rejectedCount: countJson(path.join(baseDir, 'rejected')).length,
    pendingRequestIds: pendingFiles.map((f) => f.replace(/\.json$/i, '')),
  };
}

export function computeBoundedDeployRequestHash(corePayload: {
  schemaVersion: 1;
  requestId: string;
  jobId: string;
  operation: BoundedQueueOperation;
  approvedReleaseId: string;
  repository: string;
  branch: string;
  targetCommitSha: string;
  expectedVersion: string;
  expectedArtifactSha256: string | null;
  snapshotDir: string | null;
  requestedBy: string;
  requestedAt: string;
  expiresAt?: string;
  nonce: string;
  ancestryProof?: BoundForwardAncestryProof;
}): string {
  const ordered: Record<string, unknown> = {
    schemaVersion: 1,
    requestId: corePayload.requestId,
    jobId: corePayload.jobId,
    operation: corePayload.operation,
    approvedReleaseId: corePayload.approvedReleaseId,
    repository: corePayload.repository,
    branch: corePayload.branch,
    targetCommitSha: corePayload.targetCommitSha,
    expectedVersion: corePayload.expectedVersion,
    expectedArtifactSha256: corePayload.expectedArtifactSha256 ?? null,
    snapshotDir: corePayload.snapshotDir ?? null,
    requestedBy: corePayload.requestedBy,
    requestedAt: corePayload.requestedAt,
  };
  if (typeof corePayload.expiresAt === 'string' && corePayload.expiresAt.trim()) {
    ordered.expiresAt = corePayload.expiresAt;
  }
  ordered.nonce = corePayload.nonce;
  if (corePayload.ancestryProof && typeof corePayload.ancestryProof === 'object') {
    ordered.ancestryProof = {
      schemaVersion: 1,
      repository: corePayload.ancestryProof.repository,
      installedCommitSha: corePayload.ancestryProof.installedCommitSha,
      targetCommitSha: corePayload.ancestryProof.targetCommitSha,
      relation: corePayload.ancestryProof.relation,
      method: corePayload.ancestryProof.method,
      verifiedAt: corePayload.ancestryProof.verifiedAt,
      proofDigest: corePayload.ancestryProof.proofDigest,
      hmacSignature: corePayload.ancestryProof.hmacSignature ?? null,
    };
  }
  return crypto.createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}

/**
 * ตรวจสอบโครงสร้างและความปลอดภัยของไฟล์คำขอ (HF23-13, HF23-14, HF23-15, HF23-16):
 * - ตรวจขนาด Payload ไม่เกิน 16 KB
 * - ป้องกัน Shell Metacharacter Injection และ Path Traversal ในทุกฟิลด์
 * - ตรวจความถูกต้องของ requestHash และวันหมดอายุ expiresAt
 */
export function validateBoundedDeployRequestSchema(
  rawPayloadOrText: string | Record<string, unknown>,
  options?: { nowMs?: number; checkExpiration?: boolean }
): BoundedDeployRequest {
  let rawText = '';
  let parsed: Record<string, unknown>;
  if (typeof rawPayloadOrText === 'string') {
    rawText = rawPayloadOrText;
    if (Buffer.byteLength(rawText, 'utf8') > MAX_REQUEST_PAYLOAD_BYTES) {
      throw createPolicyError(
        'REQUEST_PAYLOAD_TOO_LARGE',
        `REQUEST_PAYLOAD_TOO_LARGE: ขนาดคำขอเกินขีดจำกัด ${MAX_REQUEST_PAYLOAD_BYTES} bytes`,
        413
      );
    }
    try {
      const obj = JSON.parse(rawText.replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        throw new Error('Request payload must be a JSON object');
      }
      parsed = obj as Record<string, unknown>;
    } catch (err: unknown) {
      throw createPolicyError(
        'INVALID_REQUEST_SCHEMA',
        `INVALID_REQUEST_SCHEMA: รูปแบบ JSON ของคำขอไม่ถูกต้อง (${err instanceof Error ? err.message : String(err)})`,
        400
      );
    }
  } else {
    if (!rawPayloadOrText || typeof rawPayloadOrText !== 'object' || Array.isArray(rawPayloadOrText)) {
      throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: คำขอต้องเป็น JSON Object', 400);
    }
    parsed = rawPayloadOrText;
    rawText = JSON.stringify(parsed);
    if (Buffer.byteLength(rawText, 'utf8') > MAX_REQUEST_PAYLOAD_BYTES) {
      throw createPolicyError(
        'REQUEST_PAYLOAD_TOO_LARGE',
        `REQUEST_PAYLOAD_TOO_LARGE: ขนาดคำขอเกินขีดจำกัด ${MAX_REQUEST_PAYLOAD_BYTES} bytes`,
        413
      );
    }
  }

  const requestId = String(parsed.requestId || '').trim();
  const jobId = String(parsed.jobId || '').trim();
  const operation = String(parsed.operation || '').trim() as BoundedQueueOperation;
  const approvedReleaseId = String(parsed.approvedReleaseId || '').trim();
  const repository = String(parsed.repository || '').trim();
  const branch = String(parsed.branch || '').trim();
  const targetCommitSha = String(parsed.targetCommitSha || '').trim().toLowerCase();
  const expectedVersion = String(parsed.expectedVersion || '').trim();
  const expectedArtifactSha256 =
    typeof parsed.expectedArtifactSha256 === 'string' && parsed.expectedArtifactSha256.trim()
      ? parsed.expectedArtifactSha256.trim().toLowerCase()
      : null;
  const snapshotDir =
    typeof parsed.snapshotDir === 'string' && parsed.snapshotDir.trim() ? parsed.snapshotDir.trim() : null;
  const requestedBy = String(parsed.requestedBy || '').trim();
  const requestedAt = String(parsed.requestedAt || '').trim();
  const expiresAt =
    typeof parsed.expiresAt === 'string' && parsed.expiresAt.trim() ? parsed.expiresAt.trim() : undefined;
  const nonce = String(parsed.nonce || '').trim();
  const requestHash = String(parsed.requestHash || '').trim().toLowerCase();

  // Check shell metacharacters across all string fields
  for (const [fieldName, fieldVal] of Object.entries({
    requestId,
    jobId,
    operation,
    approvedReleaseId,
    repository,
    branch,
    targetCommitSha,
    expectedVersion,
    expectedArtifactSha256: expectedArtifactSha256 || '',
    snapshotDir: snapshotDir || '',
    requestedBy,
    requestedAt,
    expiresAt: expiresAt || '',
    nonce,
  })) {
    if (SHELL_METACHAR_RE.test(fieldVal)) {
      throw createPolicyError(
        'SHELL_INJECTION_REJECTED',
        `SHELL_INJECTION_REJECTED: ฟิลด์ '${fieldName}' มีอักขระควบคุมหรือ Shell Metacharacter ที่ไม่อนุญาต`,
        400
      );
    }
  }

  if (parsed.schemaVersion !== 1) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: schemaVersion ต้องเป็น 1', 400);
  }
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) {
    throw createPolicyError('INVALID_REQUEST_ID', 'INVALID_REQUEST_ID: รูปแบบ requestId ไม่ปลอดภัย', 400);
  }
  if (!/^[a-zA-Z0-9_-]{6,80}$/.test(jobId)) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: รูปแบบ jobId ไม่ถูกต้อง', 400);
  }
  if (operation !== 'UPDATE' && operation !== 'ROLLBACK') {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: operation ต้องเป็น UPDATE หรือ ROLLBACK', 400);
  }
  if (!SAFE_ID_RE.test(approvedReleaseId) || /^(main|master|latest|head)$/i.test(approvedReleaseId)) {
    throw createPolicyError('RELEASE_NOT_APPROVED', 'RELEASE_NOT_APPROVED: approvedReleaseId ไม่ถูกต้อง', 403);
  }
  if (!SAFE_REPO_RE.test(repository)) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: repository ไม่ถูกต้อง', 400);
  }
  if (!SAFE_BRANCH_RE.test(branch) || branch.includes('..')) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: branch ไม่ถูกต้อง', 400);
  }
  if (!COMMIT_40_HEX_RE.test(targetCommitSha)) {
    throw createPolicyError('INVALID_COMMIT_SHA', 'INVALID_COMMIT_SHA: targetCommitSha ต้องเป็น SHA-1 40 หลัก', 400);
  }
  if (!expectedVersion || expectedVersion.length > 40) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: expectedVersion ไม่ถูกต้อง', 400);
  }
  if (!expectedArtifactSha256 || !SHA256_64_HEX_RE.test(expectedArtifactSha256)) {
    throw createPolicyError(
      'MISSING_ARTIFACT_SHA256',
      'MISSING_ARTIFACT_SHA256: ต้องระบุ expectedArtifactSha256 64 หลัก',
      403
    );
  }
  if (snapshotDir && (snapshotDir.includes('..') || snapshotDir.includes('\0'))) {
    throw createPolicyError('PATH_TRAVERSAL_BLOCKED', 'PATH_TRAVERSAL_BLOCKED: snapshotDir มีลำดับพาธย้อนกลับ (..)', 400);
  }
  if (!requestedBy || requestedBy.length > 80) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: requestedBy ไม่ถูกต้อง', 400);
  }
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(nonce)) {
    throw createPolicyError('INVALID_NONCE', 'INVALID_NONCE: รูปแบบ nonce ไม่ถูกต้อง', 400);
  }
  if (!Number.isFinite(Date.parse(requestedAt))) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: requestedAt ไม่ใช่เวลา ISO ที่ถูกต้อง', 400);
  }
  if (expiresAt !== undefined && !Number.isFinite(Date.parse(expiresAt))) {
    throw createPolicyError('INVALID_REQUEST_SCHEMA', 'INVALID_REQUEST_SCHEMA: expiresAt ไม่ใช่เวลา ISO ที่ถูกต้อง', 400);
  }

  let normalizedAncestryProof: BoundForwardAncestryProof | undefined;
  if (parsed.ancestryProof !== undefined && parsed.ancestryProof !== null) {
    if (typeof parsed.ancestryProof !== 'object' || Array.isArray(parsed.ancestryProof)) {
      throw createPolicyError(
        'INVALID_ANCESTRY_PROOF',
        'INVALID_ANCESTRY_PROOF: ancestryProof ต้องเป็นออบเจ็กต์ที่ผูกค่าทางคริปโตกราฟี (ไม่อนุญาตค่า Boolean)',
        400
      );
    }
    const ap = parsed.ancestryProof as Record<string, unknown>;
    const apRepo = String(ap.repository || '').trim();
    const apInstalled = String(ap.installedCommitSha || '').trim().toLowerCase();
    const apTarget = String(ap.targetCommitSha || '').trim().toLowerCase();
    const apRelation = String(ap.relation || '').trim();
    const apMethod = String(ap.method || '').trim();
    const apVerifiedAt = String(ap.verifiedAt || '').trim();
    const apDigest = String(ap.proofDigest || '').trim().toLowerCase();
    const apHmac = typeof ap.hmacSignature === 'string' && ap.hmacSignature.trim() ? ap.hmacSignature.trim().toLowerCase() : null;
    for (const [fName, fVal] of Object.entries({
      apRepo,
      apInstalled,
      apTarget,
      apRelation,
      apMethod,
      apVerifiedAt,
      apDigest,
      apHmac: apHmac || '',
    })) {
      if (SHELL_METACHAR_RE.test(fVal)) {
        throw createPolicyError(
          'SHELL_INJECTION_REJECTED',
          `SHELL_INJECTION_REJECTED: ฟิลด์ ancestryProof.${fName} มีอักขระควบคุมที่ไม่อนุญาต`,
          400
        );
      }
    }
    if (
      ap.schemaVersion !== 1 ||
      apRelation !== 'FORWARD_DESCENDANT' ||
      (apMethod !== 'GIT_MERGE_BASE' && apMethod !== 'GITHUB_COMPARE') ||
      !COMMIT_40_HEX_RE.test(apInstalled) ||
      !COMMIT_40_HEX_RE.test(apTarget) ||
      apTarget !== targetCommitSha ||
      !SHA256_64_HEX_RE.test(apDigest) ||
      (apHmac !== null && !SHA256_64_HEX_RE.test(apHmac)) ||
      !Number.isFinite(Date.parse(apVerifiedAt))
    ) {
      throw createPolicyError(
        'INVALID_ANCESTRY_PROOF',
        'INVALID_ANCESTRY_PROOF: โครงสร้าง ancestryProof ในคำขอไม่ถูกต้องหรือไม่ตรงกับ targetCommitSha',
        400
      );
    }
    normalizedAncestryProof = {
      schemaVersion: 1,
      repository: apRepo,
      installedCommitSha: apInstalled,
      targetCommitSha: apTarget,
      relation: 'FORWARD_DESCENDANT',
      method: apMethod as 'GIT_MERGE_BASE' | 'GITHUB_COMPARE',
      verifiedAt: apVerifiedAt,
      proofDigest: apDigest,
      hmacSignature: apHmac,
    };
  }

  const computedHash = computeBoundedDeployRequestHash({
    schemaVersion: 1,
    requestId,
    jobId,
    operation,
    approvedReleaseId,
    repository,
    branch,
    targetCommitSha,
    expectedVersion,
    expectedArtifactSha256,
    snapshotDir,
    requestedBy,
    requestedAt,
    expiresAt,
    nonce,
    ...(normalizedAncestryProof ? { ancestryProof: normalizedAncestryProof } : {}),
  });

  if (!SHA256_64_HEX_RE.test(requestHash) || computedHash !== requestHash) {
    throw createPolicyError(
      'REQUEST_HASH_MISMATCH',
      'REQUEST_HASH_MISMATCH: ค่า requestHash ของคำขอไม่ตรงกับเนื้อหา (อาจถูกแก้ไขระหว่างทาง)',
      400
    );
  }

  if (options?.checkExpiration !== false && expiresAt) {
    const nowMs = options?.nowMs ?? Date.now();
    if (Date.parse(expiresAt) <= nowMs) {
      throw createPolicyError(
        'REQUEST_EXPIRED',
        `REQUEST_EXPIRED: คำขอ '${requestId}' หมดอายุแล้ว (${expiresAt})`,
        409
      );
    }
  }

  return {
    schemaVersion: 1,
    requestId,
    jobId,
    operation,
    approvedReleaseId,
    repository,
    branch,
    targetCommitSha,
    expectedVersion,
    expectedArtifactSha256,
    snapshotDir,
    requestedBy,
    requestedAt,
    ...(expiresAt ? { expiresAt } : {}),
    nonce,
    ...(normalizedAncestryProof ? { ancestryProof: normalizedAncestryProof } : {}),
    requestHash,
  };
}

/**
 * กู้คืนคำขอที่ค้างอยู่ใน processing/ จากกรณีที่ Worker ถูกขัดจังหวะหรือหยุดกะทันหัน (HF23-22, HF23-24)
 */
export function recoverInterruptedWorkerRequests(): {
  recoveredCount: number;
  recoveredRequestIds: string[];
  recoveredJobIds: string[];
} {
  const dirs = ensureDeployQueueDirectories();
  const recoveredRequestIds: string[] = [];
  const recoveredJobIds: string[] = [];

  if (!fs.existsSync(dirs.processingDir)) {
    return { recoveredCount: 0, recoveredRequestIds, recoveredJobIds };
  }

  const processingFiles = fs
    .readdirSync(dirs.processingDir)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.result.json'))
    .sort();

  for (const fname of processingFiles) {
    const srcPath = path.join(dirs.processingDir, fname);
    const reqIdFromFile = fname.replace(/\.json$/i, '');
    let jobId: string | null = null;
    try {
      const raw = JSON.parse(fs.readFileSync(srcPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      if (typeof raw?.jobId === 'string' && raw.jobId.trim()) {
        jobId = raw.jobId.trim();
      }
    } catch {
      // ignore malformed JSON in interrupted file
    }

    if (!fs.existsSync(dirs.rejectedDir)) {
      fs.mkdirSync(dirs.rejectedDir, { recursive: true });
    }
    const destReqPath = path.join(dirs.rejectedDir, fname);
    const destResultPath = path.join(dirs.rejectedDir, `${reqIdFromFile}.result.json`);
    try {
      if (fs.existsSync(destReqPath)) {
        fs.unlinkSync(destReqPath);
      }
      fs.renameSync(srcPath, destReqPath);
      fs.writeFileSync(
        destResultPath,
        JSON.stringify(
          {
            requestId: reqIdFromFile,
            jobId,
            status: 'REJECTED',
            reasonCode: 'WORKER_INTERRUPTED_RECOVERY_REQUIRED',
            detail:
              'ตรวจพบคำขอค้างอยู่ในสถานะกำลังประมวลผลจากการทำงานรอบก่อนที่ถูกขัดจังหวะ ระบบย้ายเข้าสถานะ REJECTED เพื่อป้องกันการทำงานซ้ำซ้อนโดยไม่ปลอดภัย',
            completedAt: new Date().toISOString(),
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      recoveredRequestIds.push(reqIdFromFile);
      if (jobId) {
        recoveredJobIds.push(jobId);
        const jobsDir = process.env.SAM_ATT_DEPLOY_JOBS_DIR?.trim()
          ? path.resolve(process.env.SAM_ATT_DEPLOY_JOBS_DIR.trim())
          : path.join(path.dirname(dirs.baseDir), 'state', 'deploy_jobs');
        const webSubDir = process.env.SAM_ATT_WEB_SUBMISSIONS_DIR?.trim()
          ? path.resolve(process.env.SAM_ATT_WEB_SUBMISSIONS_DIR.trim())
          : path.join(path.dirname(jobsDir), 'web_submissions');
        const candidateJobFiles = [
          path.join(jobsDir, `job_${jobId}.json`),
          path.join(jobsDir, `${jobId}.json`),
          path.join(jobsDir, 'latest_job.json'),
          path.join(webSubDir, `job_${jobId}.json`),
          path.join(webSubDir, `${jobId}.json`),
          path.join(webSubDir, 'latest_job.json'),
        ];
        for (const jobFilePath of candidateJobFiles) {
          if (!fs.existsSync(jobFilePath)) continue;
          try {
            const jobObj = JSON.parse(fs.readFileSync(jobFilePath, 'utf8')) as Record<string, unknown>;
            if (
              jobObj &&
              jobObj.jobId === jobId &&
              (jobObj.status === 'PENDING' || jobObj.status === 'RUNNING')
            ) {
              jobObj.status = 'FAILED';
              jobObj.errorCode = 'WORKER_INTERRUPTED_RECOVERY_REQUIRED';
              jobObj.errorMessage =
                'WORKER_INTERRUPTED_RECOVERY_REQUIRED: คำขอค้างอยู่ใน processing/ จากรอบก่อนที่ถูกขัดจังหวะ กรุณาตรวจสอบสถานะระบบก่อนสั่งใหม่';
              jobObj.completedAt = new Date().toISOString();
              fs.writeFileSync(jobFilePath, JSON.stringify(jobObj, null, 2) + '\n', 'utf8');
            }
          } catch {
            // ignore job file update errors
          }
        }
      }
    } catch {
      // ignore if file was concurrently moved
    }
  }

  return {
    recoveredCount: recoveredRequestIds.length,
    recoveredRequestIds,
    recoveredJobIds,
  };
}

/**
 * ส่งคำขอเข้าคิว pending แบบ Least-Privilege Create-Only (`wx`):
 * - ตรวจ replay จาก Worker replay ledgers (แบบ Read-Only!) + pending/processing/processed/rejected
 * - ตรวจขนาดคิว pending ไม่เกิน MAX_PENDING_QUEUE_SIZE
 * - เขียนเฉพาะไฟล์ใหม่ใน requests/pending/<requestId>.json ด้วย O_CREAT|O_EXCL ('wx') โดยไม่ใช้ rename/unlink
 * - ไม่เขียนหรือแก้ไข replay_ledger.json จากฝั่ง Web (Worker เป็นผู้เขียน Ledger แต่เพียงผู้เดียว)
 */
export function enqueueBoundedDeployRequest(input: {
  requestId?: string;
  jobId: string;
  operation: BoundedQueueOperation;
  approvedRelease: ApprovedReleaseEntry;
  repository: string;
  branch: string;
  snapshotDir?: string | null;
  requestedBy: string;
  nonce?: string;
  expiresAt?: string;
  expiresInMs?: number;
  maxPendingQueueSize?: number;
  ancestryProof?: BoundForwardAncestryProof;
}): { request: BoundedDeployRequest; filePath: string } {
  const dirs = ensureDeployQueueDirectories();
  const requestId = (input.requestId || `req_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`).trim();
  const nonce = (input.nonce || crypto.randomBytes(12).toString('hex')).trim();

  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) {
    throw createPolicyError('INVALID_REQUEST_ID', 'INVALID_REQUEST_ID: รูปแบบ requestId ไม่ปลอดภัย', 400);
  }
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(nonce)) {
    throw createPolicyError('INVALID_NONCE', 'INVALID_NONCE: รูปแบบ nonce ไม่ถูกต้อง', 400);
  }

  // P0-05 Guard before queuing: ensure commit & artifactSha256 & provenance are strictly valid
  if (!COMMIT_40_HEX_RE.test(input.approvedRelease.commitSha)) {
    throw createPolicyError('INVALID_COMMIT_SHA', 'INVALID_COMMIT_SHA: targetCommitSha ต้องเป็น SHA-1 40 หลัก', 400);
  }
  if (!input.approvedRelease.artifactSha256 || !SHA256_64_HEX_RE.test(input.approvedRelease.artifactSha256)) {
    throw createPolicyError(
      'MISSING_ARTIFACT_SHA256',
      'MISSING_ARTIFACT_SHA256: คำขออัปเดตหรือย้อนกลับต้องระบุ artifactSha256 64 หลักจาก approved-releases.json เท่านั้น',
      403
    );
  }

  // Read-only Replay protection checks across Worker Ledgers + Queue State Dirs
  // (Fail-Closed on CORRUPT_REPLAY_LEDGER)
  for (const ledgerFile of [dirs.ledgerPath, dirs.workerLedgerPath, dirs.legacyLedgerPath]) {
    const ledger = readReplayLedger(ledgerFile);
    if (ledger.entries.some((e) => e.requestId === requestId || e.nonce === nonce)) {
      throw createPolicyError('REPLAY_DETECTED', 'REPLAY_DETECTED: คำขออัปเดตหรือ Nonce นี้ถูกบันทึกใน Replay Ledger แล้ว', 409);
    }
  }

  for (const queueDir of [dirs.pendingDir, dirs.processingDir, dirs.processedDir, dirs.rejectedDir]) {
    const seen = collectQueueDirectoryReplayIds(queueDir);
    if (seen.some((item) => item.requestId === requestId || item.nonce === nonce)) {
      throw createPolicyError('REPLAY_DETECTED', 'REPLAY_DETECTED: พบคำขอหรือ Nonce ซ้ำในคิวคำขอ', 409);
    }
  }

  // Bounded Queue Capacity Limit (HF23-13)
  const maxPending = input.maxPendingQueueSize ?? MAX_PENDING_QUEUE_SIZE;
  const currentPending = collectQueueDirectoryReplayIds(dirs.pendingDir);
  if (currentPending.length >= maxPending) {
    throw createPolicyError(
      'QUEUE_FULL',
      `QUEUE_FULL: คิวคำขออัปเดตเต็ม (${currentPending.length}/${maxPending}) กรุณารอให้ Worker ประมวลผลรายการเดิมให้เสร็จก่อน`,
      429
    );
  }

  // Path traversal & symlink/junction guard for pending queue write
  const filePath = assertPathConfinedInside(
    dirs.pendingDir,
    path.join(dirs.pendingDir, `${requestId}.json`),
    'PATH_TRAVERSAL_BLOCKED'
  );

  const nowMs = Date.now();
  const requestedAt = new Date(nowMs).toISOString();
  const expiresAt =
    input.expiresAt ||
    new Date(nowMs + (typeof input.expiresInMs === 'number' ? input.expiresInMs : DEFAULT_REQUEST_EXPIRATION_MS)).toISOString();

  const corePayload = {
    schemaVersion: 1 as const,
    requestId,
    jobId: input.jobId,
    operation: input.operation,
    approvedReleaseId: input.approvedRelease.id,
    repository: input.repository,
    branch: input.branch,
    targetCommitSha: input.approvedRelease.commitSha.toLowerCase(),
    expectedVersion: input.approvedRelease.version,
    expectedArtifactSha256: input.approvedRelease.artifactSha256.toLowerCase(),
    snapshotDir: input.snapshotDir || null,
    requestedBy: input.requestedBy,
    requestedAt,
    expiresAt,
    nonce,
    ...(input.ancestryProof ? { ancestryProof: input.ancestryProof } : {}),
  };
  const requestHash = computeBoundedDeployRequestHash(corePayload);

  const fullRequest: BoundedDeployRequest = {
    ...corePayload,
    requestHash,
  };

  // Validate full schema & payload size before writing (checkExpiration=false at enqueue so tests can create pre-expired requests if needed)
  validateBoundedDeployRequestSchema(fullRequest as unknown as Record<string, unknown>, {
    checkExpiration: false,
  });

  // Atomic Create-Only write (flag: 'wx' = O_CREAT | O_EXCL): compatible with NetworkService:(RX,W) without Modify/Delete
  try {
    fs.writeFileSync(filePath, JSON.stringify(fullRequest, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'EEXIST') {
      throw createPolicyError('REPLAY_DETECTED', 'REPLAY_DETECTED: มีไฟล์คำขอ requestId นี้อยู่แล้ว', 409);
    }
    throw err;
  }

  return { request: fullRequest, filePath };
}


