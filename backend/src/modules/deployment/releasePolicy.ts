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
  artifactUrl?: string | null;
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
  nonce: string;
  requestHash: string;
}

export interface ReplayLedgerEntry {
  requestId: string;
  nonce: string;
  recordedAt: string;
  outcome?: string;
}

const COMMIT_40_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_64_HEX_RE = /^[a-f0-9]{64}$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{3,80}$/;

function createPolicyError(code: string, message: string, statusCode = 403): Error & { code: string; statusCode: number } {
  const err = new Error(message) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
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
  if (!isAutomatedTestRuntime()) {
    const prodDeployDir = process.env.SAM_ATT_DEPLOYMENTS_DIR?.trim() || DEFAULT_PRODUCTION_DEPLOYMENTS_DIR;
    const prodPolicyPath = path.join(prodDeployDir, 'approved-releases.json');
    if (fs.existsSync(prodPolicyPath)) {
      return prodPolicyPath;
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
        artifactUrl:
          typeof entry.artifactUrl === 'string' && /^https:\/\//i.test(entry.artifactUrl.trim())
            ? entry.artifactUrl.trim()
            : null,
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

/**
 * ส่งคำขอเข้าคิว pending แบบ Least-Privilege Create-Only (`wx`):
 * - ตรวจ replay จาก Worker replay ledgers (แบบ Read-Only!) + pending/processing/processed/rejected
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

  // Path traversal & symlink/junction guard for pending queue write
  const filePath = assertPathConfinedInside(
    dirs.pendingDir,
    path.join(dirs.pendingDir, `${requestId}.json`),
    'PATH_TRAVERSAL_BLOCKED'
  );

  const requestedAt = new Date().toISOString();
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
    nonce,
  };
  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(corePayload))
    .digest('hex');

  const fullRequest: BoundedDeployRequest = {
    ...corePayload,
    requestHash,
  };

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

