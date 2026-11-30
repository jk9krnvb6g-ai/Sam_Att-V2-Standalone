/**
 * ============================================================================
 * นโยบายรุ่นที่ผ่านการอนุมัติและคิวคำขออัปเดตแบบมีขอบเขต (SAM-DEV V1.2 Release Policy & Bounded Queue)
 * ไฟล์: backend/src/modules/deployment/releasePolicy.ts
 * ============================================================================
 * หลักการความปลอดภัย:
 * - autoUpdate ต้องเป็น false เสมอ (ห้ามอัปเดตอัตโนมัติโดยไม่มี ADMIN อนุมัติและยืนยันตัวตน)
 * - อนุญาตเฉพาะ Repository, Branch และ Commit SHA 40 หลักที่ระบุไว้ใน approved-releases.json
 * - คิวคำขออัปเดต (Bounded Request Queue) รับเฉพาะ approvedReleaseId + operation ('UPDATE' | 'ROLLBACK')
 *   ห้ามรับ URL, Branch, Path หรือ CLI Arguments อิสระจากเว็บ API เด็ดขาด
 * - มี Replay Ledger และ Path Traversal Guard ป้องกันการใช้คำขอซ้ำหรือเขียนไฟล์นอกคิว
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

const COMMIT_40_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_64_HEX_RE = /^[a-f0-9]{64}$/i;
const SAFE_ID_RE = /^[a-zA-Z0-9._-]{3,80}$/;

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
    const raw = JSON.parse(fs.readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
    if (!raw || typeof raw !== 'object') {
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
      if (!item || typeof item !== 'object') {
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
          ? entry.artifactSha256.trim()
          : null;
      const minSchemaVersion = String(entry.minSchemaVersion || '006').trim();
      if (!SAFE_ID_RE.test(id) || !version || !COMMIT_40_HEX_RE.test(commitSha)) {
        return {
          policyPresent: true,
          policyPath,
          policyValid: false,
          policyError: `POLICY_INVALID_RELEASE_ENTRY: '${id || 'unknown'}' ต้องมี id, version และ commitSha 40 หลัก`,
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
        commitSha,
        artifactSha256,
        minSchemaVersion,
        publishedAt: typeof entry.publishedAt === 'string' ? entry.publishedAt : new Date(0).toISOString(),
        provenance: typeof entry.provenance === 'string' ? entry.provenance : 'github-release',
        notesThai: typeof entry.notesThai === 'string' ? entry.notesThai : '',
        rollbackAllowed: entry.rollbackAllowed !== false,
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
  processedDir: string;
  rejectedDir: string;
  ledgerPath: string;
} {
  const baseDir = resolveDeployRequestsBaseDir();
  const pendingDir = path.join(baseDir, 'pending');
  const processedDir = path.join(baseDir, 'processed');
  const rejectedDir = path.join(baseDir, 'rejected');
  for (const dir of [baseDir, pendingDir, processedDir, rejectedDir]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  return {
    baseDir,
    pendingDir,
    processedDir,
    rejectedDir,
    ledgerPath: path.join(baseDir, 'replay_ledger.json'),
  };
}

function readReplayLedger(ledgerPath: string): { entries: Array<{ requestId: string; nonce: string; recordedAt: string }> } {
  try {
    if (!fs.existsSync(ledgerPath)) {
      return { entries: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8')) as {
      entries?: Array<{ requestId: string; nonce: string; recordedAt: string }>;
    };
    return { entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
  } catch {
    return { entries: [] };
  }
}

export function getDeployQueueSummary(): {
  baseDir: string;
  pendingCount: number;
  processedCount: number;
  rejectedCount: number;
  pendingRequestIds: string[];
} {
  const baseDir = resolveDeployRequestsBaseDir();
  const countJson = (dirPath: string): string[] => {
    try {
      if (!fs.existsSync(dirPath)) return [];
      return fs.readdirSync(dirPath).filter((f) => f.endsWith('.json')).sort();
    } catch {
      return [];
    }
  };
  const pendingFiles = countJson(path.join(baseDir, 'pending'));
  return {
    baseDir,
    pendingCount: pendingFiles.length,
    processedCount: countJson(path.join(baseDir, 'processed')).length,
    rejectedCount: countJson(path.join(baseDir, 'rejected')).length,
    pendingRequestIds: pendingFiles.map((f) => f.replace(/\.json$/i, '')),
  };
}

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
    const err = new Error('INVALID_REQUEST_ID: รูปแบบ requestId ไม่ปลอดภัย');
    (err as Error & { code?: string }).code = 'INVALID_REQUEST_ID';
    throw err;
  }
  if (!/^[a-zA-Z0-9_-]{8,80}$/.test(nonce)) {
    const err = new Error('INVALID_NONCE: รูปแบบ nonce ไม่ถูกต้อง');
    (err as Error & { code?: string }).code = 'INVALID_NONCE';
    throw err;
  }

  // Replay protection check
  const ledger = readReplayLedger(dirs.ledgerPath);
  if (ledger.entries.some((e) => e.requestId === requestId || e.nonce === nonce)) {
    const err = new Error('REPLAY_DETECTED: คำขออัปเดตหรือ Nonce นี้ถูกใช้งานไปแล้ว');
    (err as Error & { code?: string }).code = 'REPLAY_DETECTED';
    throw err;
  }

  // Path traversal guard for pending queue write
  const pendingResolved = path.resolve(dirs.pendingDir);
  const filePath = path.resolve(pendingResolved, `${requestId}.json`);
  if (!filePath.startsWith(pendingResolved + path.sep)) {
    const err = new Error('PATH_TRAVERSAL_BLOCKED: พาธคิวคำขออยู่นอกโฟลเดอร์ที่อนุญาต');
    (err as Error & { code?: string }).code = 'PATH_TRAVERSAL_BLOCKED';
    throw err;
  }

  const requestedAt = new Date().toISOString();
  const corePayload = {
    schemaVersion: 1 as const,
    requestId,
    jobId: input.jobId,
    operation: input.operation,
    approvedReleaseId: input.approvedRelease.id,
    repository: input.repository,
    branch: input.branch,
    targetCommitSha: input.approvedRelease.commitSha,
    expectedVersion: input.approvedRelease.version,
    expectedArtifactSha256: input.approvedRelease.artifactSha256,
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

  const tmpPath = `${filePath}.tmp_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, JSON.stringify(fullRequest, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);

  const updatedLedger = {
    entries: [...ledger.entries.slice(-199), { requestId, nonce, recordedAt: requestedAt }],
  };
  const ledgerTmp = `${dirs.ledgerPath}.tmp_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(ledgerTmp, JSON.stringify(updatedLedger, null, 2) + '\n', 'utf8');
  fs.renameSync(ledgerTmp, dirs.ledgerPath);

  return { request: fullRequest, filePath };
}
