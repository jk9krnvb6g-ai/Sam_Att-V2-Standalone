/**
 * ============================================================================
 * Central Release Selection & Ancestry Ordering Service (HOTFIX #24.4)
 * ไฟล์: backend/src/modules/deployment/releaseSelection.ts
 * ============================================================================
 * แหล่งความจริงเดียวสำหรับการคัดเลือกและจำแนกรุ่นในศูนย์อัปเดตระบบ:
 * - แยกชัดเจนระหว่าง:
 *   1. installedRelease & installedReleaseApproval
 *   2. informationalLatest (GitHub Latest — เพื่อดูข้อมูลเท่านั้น)
 *   3. approvedUpdateCandidate (รุ่นอนุมัติที่พิสูจน์แล้วว่าเป็น Forward Descendant จริง)
 *   4. historicalApprovedReleases (รุ่นประวัติศาสตร์/ก่อนหน้าสำหรับ Rollback)
 *   5. rollbackCandidates & lastKnownGood
 * - ห้ามเลือกจาก Array Index (เช่น approvedReleases[0]), !=, Version String หรือ Timestamp โดยเด็ดขาด
 * - พิสูจน์ลำดับ Commit ผ่าน Git Ancestry (`git merge-base --is-ancestor`) หรือ GitHub Compare API เท่านั้น
 *   หากไม่สามารถพิสูจน์ได้ ต้อง Fail-Closed เป็น `ORDERING_UNPROVABLE` เสมอ
 */
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { loadConfig, parseDotEnvContentLossless } from '../../config/env.ts';
import {
  inspectInstalledReleaseIdentity,
  type InstalledReleaseIdentityInspection,
} from '../../config/release.ts';
import {
  compareGitHubCommitsForOrdering,
  type GitHubVersionCheckResult,
} from './githubUpdateCenter.ts';
import type { AppSnapshotSummary, LastKnownGoodSnapshotInfo } from './jobStore.ts';
import {
  compareSchemaVersions,
  type ApprovedReleaseEntry,
  type ApprovedReleasePolicyStatus,
} from './releasePolicy.ts';

export type CommitAncestryRelation =
  | 'IDENTICAL'
  | 'FORWARD_DESCENDANT'
  | 'ANCESTOR_OLDER'
  | 'DIVERGED'
  | 'ORDERING_UNPROVABLE';

export type OrderingProofMethod = 'SHA_EQUAL' | 'GIT_MERGE_BASE' | 'GITHUB_COMPARE' | 'NONE';

export interface CommitAncestryProof {
  relation: CommitAncestryRelation;
  method: OrderingProofMethod;
  reasonCode: string | null;
  detailThai: string;
}

export interface BoundForwardAncestryProof {
  schemaVersion: 1;
  repository: string;
  installedCommitSha: string;
  targetCommitSha: string;
  relation: 'FORWARD_DESCENDANT';
  method: 'GIT_MERGE_BASE' | 'GITHUB_COMPARE';
  verifiedAt: string;
  proofDigest: string;
  hmacSignature?: string | null;
}

export type ReleaseCandidateClassification =
  | 'INSTALLED'
  | 'APPROVED_FORWARD_CANDIDATE'
  | 'HISTORICAL_OLDER'
  | 'DIVERGED'
  | 'UNPROVABLE'
  | 'POLICY_INELIGIBLE';

export interface EvaluatedApprovedRelease {
  release: ApprovedReleaseEntry;
  classification: ReleaseCandidateClassification;
  orderingRelation: CommitAncestryRelation;
  orderingMethod: OrderingProofMethod;
  eligibleForForwardUpdate: boolean;
  eligibleForRollback: boolean;
  ineligibleReasonCode: string | null;
  ineligibleReasonThai: string | null;
}

export interface RollbackCandidateSummary {
  snapshotName: string | null;
  snapshotDir: string | null;
  release: ApprovedReleaseEntry | null;
  commitSha: string | null;
  commitShort: string;
  eligible: boolean;
  reasonCode: string | null;
  reasonThai: string | null;
}

export interface CentralReleaseSelectionResult {
  installedRelease: {
    releaseId: string;
    version: string;
    commitSha: string;
    commitShort: string;
    manifestStatus: string;
    identityValid: boolean;
    source: string;
    capability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  };
  installedReleaseApproval: {
    approved: boolean;
    matchedRelease: ApprovedReleaseEntry | null;
    notesThai: string;
  };
  informationalLatest: {
    repository: string;
    branch: string;
    commitSha: string;
    commitShort: string;
    latestVersion: string | null;
    publishedAt: string | null;
    reachable: boolean;
    approved: boolean;
    informationalOnly: true;
    statusLabelThai: string;
  };
  approvedUpdateCandidate: ApprovedReleaseEntry | null;
  approvedUpdateAvailable: boolean;
  eligibleForwardCandidates: ApprovedReleaseEntry[];
  historicalApprovedReleases: EvaluatedApprovedRelease[];
  rollbackCandidates: RollbackCandidateSummary[];
  evaluatedReleases: EvaluatedApprovedRelease[];
  lastKnownGood: LastKnownGoodSnapshotInfo;
  selectionStatus:
    | 'FORWARD_UPDATE_AVAILABLE'
    | 'UP_TO_DATE'
    | 'NO_APPROVED_FORWARD_CANDIDATE'
    | 'ORDERING_UNPROVABLE'
    | 'POLICY_INVALID'
    | 'IDENTITY_INVALID';
  selectionReasonCode: string | null;
  selectionNoticeThai: string;
}

export type CustomAncestryProver = (params: {
  baseCommit: string;
  headCommit: string;
  cwd: string;
}) => Promise<CommitAncestryProof>;

const COMMIT_40_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_64_HEX_RE = /^[a-f0-9]{64}$/i;

function runGitExec(args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, timeout: 6000, windowsHide: true }, (err, stdout, stderr) => {
      const code =
        err && typeof (err as NodeJS.ErrnoException & { status?: number; code?: unknown }).code === 'number'
          ? Number((err as { code?: number }).code)
          : err
            ? 1
            : 0;
      resolve({
        code,
        stdout: String(stdout || '').trim(),
        stderr: String(stderr || '').trim(),
      });
    });
  });
}

async function gitCommitExistsInLocalRepo(commitSha: string, cwd: string): Promise<boolean> {
  if (!COMMIT_40_HEX_RE.test(commitSha)) return false;
  if (!fs.existsSync(path.join(cwd, '.git'))) return false;
  const res = await runGitExec(['cat-file', '-t', `${commitSha}^{commit}`], cwd);
  return res.code === 0 && res.stdout.toLowerCase() === 'commit';
}

export async function proveCommitAncestry(params: {
  baseCommit: string | null | undefined;
  headCommit: string | null | undefined;
  cwd?: string;
  githubCheck?: GitHubVersionCheckResult | null;
  allowGitHubCompare?: boolean;
  customProver?: CustomAncestryProver;
}): Promise<CommitAncestryProof> {
  const cwd = params.cwd || process.cwd();
  const base = String(params.baseCommit || '').trim().toLowerCase();
  const head = String(params.headCommit || '').trim().toLowerCase();

  if (!COMMIT_40_HEX_RE.test(base) || !COMMIT_40_HEX_RE.test(head)) {
    return {
      relation: 'ORDERING_UNPROVABLE',
      method: 'NONE',
      reasonCode: 'INVALID_OR_MISSING_COMMIT_SHA',
      detailThai: 'ไม่สามารถพิสูจน์ลำดับ Commit ได้เนื่องจาก Commit SHA ไม่ครบ 40 หลัก',
    };
  }

  if (base === head) {
    return {
      relation: 'IDENTICAL',
      method: 'SHA_EQUAL',
      reasonCode: null,
      detailThai: 'Commit ตรงกับรุ่นที่ติดตั้งอยู่ปัจจุบัน',
    };
  }

  if (params.customProver) {
    return params.customProver({ baseCommit: base, headCommit: head, cwd });
  }

  // 1. Prefer deterministic local Git ancestry when .git exists and knows both commits
  if (fs.existsSync(path.join(cwd, '.git'))) {
    const [baseExists, headExists] = await Promise.all([
      gitCommitExistsInLocalRepo(base, cwd),
      gitCommitExistsInLocalRepo(head, cwd),
    ]);
    if (baseExists && headExists) {
      const fwd = await runGitExec(['merge-base', '--is-ancestor', base, head], cwd);
      if (fwd.code === 0) {
        return {
          relation: 'FORWARD_DESCENDANT',
          method: 'GIT_MERGE_BASE',
          reasonCode: null,
          detailThai: 'พิสูจน์ผ่าน Git merge-base แล้วว่าเป็น Commit รุ่นใหม่ถัดจากรุ่นปัจจุบัน',
        };
      }
      const rev = await runGitExec(['merge-base', '--is-ancestor', head, base], cwd);
      if (rev.code === 0) {
        return {
          relation: 'ANCESTOR_OLDER',
          method: 'GIT_MERGE_BASE',
          reasonCode: 'DOWNGRADE_NOT_ALLOWED',
          detailThai: 'พิสูจน์ผ่าน Git merge-base แล้วว่าเป็น Commit เก่ากว่าที่ติดตั้งอยู่ปัจจุบัน',
        };
      }
      return {
        relation: 'DIVERGED',
        method: 'GIT_MERGE_BASE',
        reasonCode: 'HISTORY_DIVERGED',
        detailThai: 'Commit อยู่คนละสายประวัติ (Diverged) กับรุ่นที่ติดตั้งอยู่ปัจจุบัน',
      };
    }
  }

  // 2. Reuse existing GitHub Compare result if it directly compared base...head
  const gh = params.githubCheck;
  if (gh) {
    const ghCurrent = String(gh.currentCommit || '').trim().toLowerCase();
    const ghTarget = String(gh.targetCommit || '').trim().toLowerCase();
    if (ghCurrent === base && ghTarget === head) {
      if (!gh.githubReachable) {
        return {
          relation: 'ORDERING_UNPROVABLE',
          method: 'NONE',
          reasonCode: gh.githubErrorCode || 'GITHUB_UNREACHABLE',
          detailThai: 'ไม่สามารถเชื่อมต่อ GitHub เพื่อพิสูจน์ลำดับ Commit ได้ (Fail-Closed)',
        };
      }
      if (gh.compareStatus === 'ahead' && gh.commitsBehind > 0 && gh.commitsAhead === 0) {
        return {
          relation: 'FORWARD_DESCENDANT',
          method: 'GITHUB_COMPARE',
          reasonCode: null,
          detailThai: 'พิสูจน์ผ่าน GitHub Compare แล้วว่าเป็น Commit รุ่นใหม่ถัดจากรุ่นปัจจุบัน',
        };
      }
      if (gh.compareStatus === 'behind' || (gh.commitsAhead > 0 && gh.commitsBehind === 0)) {
        return {
          relation: 'ANCESTOR_OLDER',
          method: 'GITHUB_COMPARE',
          reasonCode: 'DOWNGRADE_NOT_ALLOWED',
          detailThai: 'พิสูจน์ผ่าน GitHub Compare แล้วว่าเป็น Commit เก่ากว่าที่ติดตั้งอยู่ปัจจุบัน',
        };
      }
      if (gh.compareStatus === 'identical') {
        return {
          relation: 'IDENTICAL',
          method: 'GITHUB_COMPARE',
          reasonCode: null,
          detailThai: 'GitHub Compare ยืนยันว่าเป็น Commit เดียวกับที่ติดตั้งอยู่ปัจจุบัน',
        };
      }
      if (gh.compareStatus === 'diverged') {
        return {
          relation: 'DIVERGED',
          method: 'GITHUB_COMPARE',
          reasonCode: 'HISTORY_DIVERGED',
          detailThai: 'GitHub Compare พบประวัติ Commit แยกสายจากรุ่นที่ติดตั้งอยู่ปัจจุบัน',
        };
      }
    }
    if (!gh.githubReachable) {
      return {
        relation: 'ORDERING_UNPROVABLE',
        method: 'NONE',
        reasonCode: gh.githubErrorCode || 'GITHUB_UNREACHABLE',
        detailThai: 'ไม่สามารถเชื่อมต่อ GitHub เพื่อพิสูจน์ลำดับ Commit ได้ (Fail-Closed)',
      };
    }
  }

  // 3. Query GitHub Compare API for base...head when allowed and .git cannot prove locally
  if (params.allowGitHubCompare !== false) {
    const cmp = await compareGitHubCommitsForOrdering(base, head);
    if (!cmp.reachable || cmp.status === 'not_found' || cmp.status === 'error') {
      return {
        relation: 'ORDERING_UNPROVABLE',
        method: cmp.reachable ? 'GITHUB_COMPARE' : 'NONE',
        reasonCode: cmp.errorCode || 'ORDERING_UNPROVABLE',
        detailThai: 'ไม่สามารถพิสูจน์ลำดับ Commit จากประวัติ Git หรือ GitHub Compare ได้ (Fail-Closed)',
      };
    }
    if (cmp.status === 'ahead') {
      return {
        relation: 'FORWARD_DESCENDANT',
        method: 'GITHUB_COMPARE',
        reasonCode: null,
        detailThai: 'พิสูจน์ผ่าน GitHub Compare แล้วว่าเป็น Commit รุ่นใหม่ถัดจากรุ่นปัจจุบัน',
      };
    }
    if (cmp.status === 'behind') {
      return {
        relation: 'ANCESTOR_OLDER',
        method: 'GITHUB_COMPARE',
        reasonCode: 'DOWNGRADE_NOT_ALLOWED',
        detailThai: 'พิสูจน์ผ่าน GitHub Compare แล้วว่าเป็น Commit เก่ากว่าที่ติดตั้งอยู่ปัจจุบัน',
      };
    }
    if (cmp.status === 'identical') {
      return {
        relation: 'IDENTICAL',
        method: 'GITHUB_COMPARE',
        reasonCode: null,
        detailThai: 'Commit ตรงกับรุ่นที่ติดตั้งอยู่ปัจจุบัน',
      };
    }
    if (cmp.status === 'diverged') {
      return {
        relation: 'DIVERGED',
        method: 'GITHUB_COMPARE',
        reasonCode: 'HISTORY_DIVERGED',
        detailThai: 'Commit อยู่คนละสายประวัติ (Diverged) กับรุ่นที่ติดตั้งอยู่ปัจจุบัน',
      };
    }
  }

  return {
    relation: 'ORDERING_UNPROVABLE',
    method: 'NONE',
    reasonCode: 'ORDERING_UNPROVABLE',
    detailThai: 'ยังไม่สามารถพิสูจน์ลำดับ Commit เทียบกับรุ่นปัจจุบันได้ กรุณากดตรวจสอบเวอร์ชันล่าสุดใหม่',
  };
}

export const DEFAULT_ANCESTRY_PROOF_MAX_AGE_MS = 60 * 60 * 1000; // 60 minutes

export type AncestrySigningContextSource =
  | 'EXPLICIT_SECRET_PARAM'
  | 'EXPLICIT_ENV_FILE:SAM_ATT_ANCESTRY_PROOF_SECRET'
  | 'EXPLICIT_ENV_FILE:JWT_SECRET'
  | 'EXPLICIT_ENV_FILE_MISSING_OR_INVALID'
  | 'PROCESS_ENV:SAM_ATT_ANCESTRY_PROOF_SECRET'
  | 'PROCESS_ENV:JWT_SECRET'
  | 'UNAVAILABLE';

export interface AncestrySigningContextResolution {
  secret: string | null;
  source: AncestrySigningContextSource;
  explicitEnvFileSupplied: boolean;
  envOverridePresent: boolean;
}

export interface AncestryVerificationDiagnostics {
  signingContextSource: AncestrySigningContextSource;
  explicitEnvFileSupplied: boolean;
  envOverridePresent: boolean;
  proofDigest: string | null;
  canonicalPayloadDigest: string | null;
  installedCommitSha: string | null;
  targetCommitSha: string;
}

function readDotEnvKeyFromFile(envFilePath: string, keyName: string): string | null {
  try {
    if (!envFilePath) return null;
    const trimmedPath = envFilePath.trim();
    if (!trimmedPath || !fs.existsSync(trimmedPath)) return null;
    const stat = fs.lstatSync(trimmedPath);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    const raw = fs.readFileSync(trimmedPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = parseDotEnvContentLossless(raw);
    const val = typeof parsed[keyName] === 'string' ? parsed[keyName].trim() : '';
    if (val.length >= 16) return val;
  } catch {
    return null;
  }
  return null;
}

/**
 * Deterministic Ancestry Proof Signing Secret Resolution Contract (CI #107 P0-01):
 * 1. Explicit JS `explicitSecret` parameter -> EXPLICIT_SECRET_PARAM (fail-closed if < 16 chars).
 * 2. When explicit `envFilePath` is supplied (non-empty):
 *    Resolve AUTHORITATIVELY from `envFilePath` only (reject symlinks, lossless parse):
 *    a. SAM_ATT_ANCESTRY_PROOF_SECRET (>= 16 chars)
 *    b. JWT_SECRET (>= 16 chars)
 *    c. Otherwise fail-closed (secret=null, source='EXPLICIT_ENV_FILE_MISSING_OR_INVALID').
 *       NEVER fall back to inherited process.env or ephemeral dev secrets.
 * 3. When NO explicit `envFilePath` is supplied:
 *    a. process.env.SAM_ATT_ANCESTRY_PROOF_SECRET (>= 16 chars)
 *    b. process.env.JWT_SECRET (>= 16 chars)
 *    c. Otherwise fail-closed (secret=null, source='UNAVAILABLE').
 *       NEVER fall back to random EPHEMERAL_DEV_JWT_SECRET.
 */
export function resolveAncestryProofSecretContext(
  envFilePath?: string | null,
  explicitSecret?: string | null
): AncestrySigningContextResolution {
  const normalizedEnvFile = typeof envFilePath === 'string' ? envFilePath.trim() : '';
  const explicitEnvFileSupplied = normalizedEnvFile.length > 0;
  const envAncestrySecret = process.env.SAM_ATT_ANCESTRY_PROOF_SECRET?.trim() || '';
  const envJwtSecret = process.env.JWT_SECRET?.trim() || '';
  const envOverridePresent = envAncestrySecret.length > 0 || envJwtSecret.length > 0;

  if (explicitSecret !== undefined) {
    const trimmed = typeof explicitSecret === 'string' ? explicitSecret.trim() : '';
    return {
      secret: trimmed.length >= 16 ? trimmed : null,
      source: trimmed.length >= 16 ? 'EXPLICIT_SECRET_PARAM' : 'UNAVAILABLE',
      explicitEnvFileSupplied,
      envOverridePresent,
    };
  }

  if (explicitEnvFileSupplied) {
    const fileAncestrySecret = readDotEnvKeyFromFile(normalizedEnvFile, 'SAM_ATT_ANCESTRY_PROOF_SECRET');
    if (fileAncestrySecret) {
      return {
        secret: fileAncestrySecret,
        source: 'EXPLICIT_ENV_FILE:SAM_ATT_ANCESTRY_PROOF_SECRET',
        explicitEnvFileSupplied: true,
        envOverridePresent,
      };
    }
    const fileJwtSecret = readDotEnvKeyFromFile(normalizedEnvFile, 'JWT_SECRET');
    if (fileJwtSecret) {
      return {
        secret: fileJwtSecret,
        source: 'EXPLICIT_ENV_FILE:JWT_SECRET',
        explicitEnvFileSupplied: true,
        envOverridePresent,
      };
    }
    return {
      secret: null,
      source: 'EXPLICIT_ENV_FILE_MISSING_OR_INVALID',
      explicitEnvFileSupplied: true,
      envOverridePresent,
    };
  }

  if (envAncestrySecret.length >= 16) {
    return {
      secret: envAncestrySecret,
      source: 'PROCESS_ENV:SAM_ATT_ANCESTRY_PROOF_SECRET',
      explicitEnvFileSupplied: false,
      envOverridePresent,
    };
  }
  if (envJwtSecret.length >= 16) {
    return {
      secret: envJwtSecret,
      source: 'PROCESS_ENV:JWT_SECRET',
      explicitEnvFileSupplied: false,
      envOverridePresent,
    };
  }
  return {
    secret: null,
    source: 'UNAVAILABLE',
    explicitEnvFileSupplied: false,
    envOverridePresent,
  };
}

export function resolveAncestryProofSecret(envFilePath?: string | null): string | null {
  return resolveAncestryProofSecretContext(envFilePath).secret;
}

function canonicalAncestryProofPayload(input: {
  repository: string;
  installedCommitSha: string;
  targetCommitSha: string;
  method: 'GIT_MERGE_BASE' | 'GITHUB_COMPARE';
  verifiedAt: string;
}): string {
  return JSON.stringify({
    schemaVersion: 1,
    repository: input.repository.trim(),
    installedCommitSha: input.installedCommitSha.trim().toLowerCase(),
    targetCommitSha: input.targetCommitSha.trim().toLowerCase(),
    relation: 'FORWARD_DESCENDANT',
    method: input.method,
    verifiedAt: input.verifiedAt.trim(),
  });
}

export function createBoundForwardAncestryProof(input: {
  repository: string;
  installedCommitSha: string;
  targetCommitSha: string;
  method: 'GIT_MERGE_BASE' | 'GITHUB_COMPARE';
  verifiedAt?: string;
  secret?: string | null;
  envFilePath?: string | null;
}): BoundForwardAncestryProof {
  const installed = String(input.installedCommitSha || '').trim().toLowerCase();
  const target = String(input.targetCommitSha || '').trim().toLowerCase();
  const repo = String(input.repository || '').trim();
  if (!COMMIT_40_HEX_RE.test(installed) || !COMMIT_40_HEX_RE.test(target) || installed === target || !repo) {
    throw Object.assign(
      new Error('INVALID_ANCESTRY_PROOF_INPUT: Forward ancestry proof requires distinct valid 40-hex installed and target commits.'),
      { code: 'INVALID_ANCESTRY_PROOF' }
    );
  }
  const verifiedAt = (input.verifiedAt || new Date().toISOString()).trim();
  const canonical = canonicalAncestryProofPayload({
    repository: repo,
    installedCommitSha: installed,
    targetCommitSha: target,
    method: input.method,
    verifiedAt,
  });
  const proofDigest = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').toLowerCase();
  const signingContext = resolveAncestryProofSecretContext(input.envFilePath, input.secret);
  const signingSecret = signingContext.secret;
  const hmacSignature =
    signingSecret && signingSecret.length >= 16
      ? crypto.createHmac('sha256', signingSecret).update(canonical, 'utf8').digest('hex').toLowerCase()
      : null;

  return {
    schemaVersion: 1,
    repository: repo,
    installedCommitSha: installed,
    targetCommitSha: target,
    relation: 'FORWARD_DESCENDANT',
    method: input.method,
    verifiedAt,
    proofDigest,
    hmacSignature,
  };
}

export function verifyBoundForwardAncestryProof(params: {
  proof: unknown;
  expectedRepository: string;
  expectedInstalledCommitSha: string;
  expectedTargetCommitSha: string;
  secret?: string | null;
  envFilePath?: string | null;
  requireHmac?: boolean;
  nowMs?: number;
  maxAgeMs?: number;
}): {
  ok: boolean;
  errorCode: string | null;
  message: string;
  proof: BoundForwardAncestryProof | null;
  diagnostics: AncestryVerificationDiagnostics;
} {
  const signingContext = resolveAncestryProofSecretContext(params.envFilePath, params.secret);
  const baseDiag = (proofDigestVal: string | null, canonicalDigestVal: string | null): AncestryVerificationDiagnostics => ({
    signingContextSource: signingContext.source,
    explicitEnvFileSupplied: signingContext.explicitEnvFileSupplied,
    envOverridePresent: signingContext.envOverridePresent,
    proofDigest: proofDigestVal,
    canonicalPayloadDigest: canonicalDigestVal,
    installedCommitSha: String(params.expectedInstalledCommitSha || '').trim().toLowerCase() || null,
    targetCommitSha: String(params.expectedTargetCommitSha || '').trim().toLowerCase(),
  });

  if (!params.proof || typeof params.proof !== 'object' || Array.isArray(params.proof)) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: 'INVALID_ANCESTRY_PROOF: Forward ancestry proof must be a structured cryptographic object (bare boolean values are rejected).',
      proof: null,
      diagnostics: baseDiag(null, null),
    };
  }
  const raw = params.proof as Record<string, unknown>;
  const installed = String(raw.installedCommitSha || '').trim().toLowerCase();
  const target = String(raw.targetCommitSha || '').trim().toLowerCase();
  const repo = String(raw.repository || '').trim();
  const relation = String(raw.relation || '').trim();
  const method = String(raw.method || '').trim();
  const verifiedAt = String(raw.verifiedAt || '').trim();
  const proofDigest = String(raw.proofDigest || '').trim().toLowerCase();
  const hmacSignature =
    typeof raw.hmacSignature === 'string' && raw.hmacSignature.trim()
      ? raw.hmacSignature.trim().toLowerCase()
      : null;

  if (
    raw.schemaVersion !== 1 ||
    relation !== 'FORWARD_DESCENDANT' ||
    (method !== 'GIT_MERGE_BASE' && method !== 'GITHUB_COMPARE') ||
    !COMMIT_40_HEX_RE.test(installed) ||
    !COMMIT_40_HEX_RE.test(target) ||
    !SHA256_64_HEX_RE.test(proofDigest)
  ) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: 'INVALID_ANCESTRY_PROOF: Malformed or incomplete forward ancestry proof payload.',
      proof: null,
      diagnostics: baseDiag(SHA256_64_HEX_RE.test(proofDigest) ? proofDigest : null, null),
    };
  }

  if (repo !== params.expectedRepository.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: `INVALID_ANCESTRY_PROOF: Proof repository '${repo}' does not match '${params.expectedRepository}'.`,
      proof: null,
      diagnostics: baseDiag(proofDigest, null),
    };
  }
  if (installed !== params.expectedInstalledCommitSha.trim().toLowerCase()) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: `INVALID_ANCESTRY_PROOF: Proof installedCommitSha '${installed}' does not match active installation '${params.expectedInstalledCommitSha}'.`,
      proof: null,
      diagnostics: baseDiag(proofDigest, null),
    };
  }
  if (target !== params.expectedTargetCommitSha.trim().toLowerCase()) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: `INVALID_ANCESTRY_PROOF: Proof targetCommitSha '${target}' does not match approved target '${params.expectedTargetCommitSha}'.`,
      proof: null,
      diagnostics: baseDiag(proofDigest, null),
    };
  }

  const ts = Date.parse(verifiedAt);
  const nowMs = params.nowMs ?? Date.now();
  const maxAgeMs = params.maxAgeMs ?? DEFAULT_ANCESTRY_PROOF_MAX_AGE_MS;
  if (!Number.isFinite(ts) || nowMs - ts > maxAgeMs || ts - nowMs > 5 * 60 * 1000) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: `INVALID_ANCESTRY_PROOF: Proof timestamp '${verifiedAt}' is invalid or expired.`,
      proof: null,
      diagnostics: baseDiag(proofDigest, null),
    };
  }

  const canonical = canonicalAncestryProofPayload({
    repository: repo,
    installedCommitSha: installed,
    targetCommitSha: target,
    method: method as 'GIT_MERGE_BASE' | 'GITHUB_COMPARE',
    verifiedAt,
  });
  const expectedDigest = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').toLowerCase();
  if (expectedDigest !== proofDigest) {
    return {
      ok: false,
      errorCode: 'INVALID_ANCESTRY_PROOF',
      message: 'INVALID_ANCESTRY_PROOF: Proof SHA-256 digest mismatch (tampered proof rejected).',
      proof: null,
      diagnostics: baseDiag(proofDigest, expectedDigest),
    };
  }

  const signingSecret = signingContext.secret;
  const mustVerifyHmac = params.requireHmac !== false;
  if (mustVerifyHmac) {
    if (!signingSecret || signingSecret.length < 16) {
      return {
        ok: false,
        errorCode: 'ORDERING_UNPROVABLE',
        message: `ORDERING_UNPROVABLE: Cannot cryptographically verify transferred ancestry proof because signing secret is unavailable (signingContextSource=${signingContext.source}).`,
        proof: null,
        diagnostics: baseDiag(proofDigest, expectedDigest),
      };
    }
    if (!hmacSignature || !SHA256_64_HEX_RE.test(hmacSignature)) {
      return {
        ok: false,
        errorCode: 'INVALID_ANCESTRY_PROOF',
        message: 'INVALID_ANCESTRY_PROOF: Transferred forward ancestry proof is missing a valid HMAC-SHA256 signature.',
        proof: null,
        diagnostics: baseDiag(proofDigest, expectedDigest),
      };
    }
    const expectedHmac = crypto.createHmac('sha256', signingSecret).update(canonical, 'utf8').digest('hex').toLowerCase();
    const validSig = crypto.timingSafeEqual(Buffer.from(hmacSignature, 'hex'), Buffer.from(expectedHmac, 'hex'));
    if (!validSig) {
      return {
        ok: false,
        errorCode: 'INVALID_ANCESTRY_PROOF',
        message: `INVALID_ANCESTRY_PROOF: HMAC-SHA256 signature verification failed for transferred ancestry proof (signingContextSource=${signingContext.source}, explicitEnvFileSupplied=${signingContext.explicitEnvFileSupplied}, envOverridePresent=${signingContext.envOverridePresent}).`,
        proof: null,
        diagnostics: baseDiag(proofDigest, expectedDigest),
      };
    }
  }

  return {
    ok: true,
    errorCode: null,
    message: 'Bound forward ancestry proof verified.',
    proof: {
      schemaVersion: 1,
      repository: repo,
      installedCommitSha: installed,
      targetCommitSha: target,
      relation: 'FORWARD_DESCENDANT',
      method: method as 'GIT_MERGE_BASE' | 'GITHUB_COMPARE',
      verifiedAt,
      proofDigest,
      hmacSignature,
    },
    diagnostics: baseDiag(proofDigest, expectedDigest),
  };
}

export interface ForwardUpdateVerificationOutcome {
  ok: boolean;
  initialInstall: boolean;
  errorCode: string | null;
  message: string;
  installedCommitSha: string | null;
  targetCommitSha: string;
  relation: CommitAncestryRelation | 'INITIAL_INSTALL';
  method: OrderingProofMethod | 'BOUND_PROOF' | 'INITIAL_INSTALL';
  boundProof: BoundForwardAncestryProof | null;
  diagnostics?: AncestryVerificationDiagnostics;
}

/**
 * Fail-Closed Forward-Only Update Verification (P0-03):
 * - Preserves initial installation when active AppDir has no existing installed app.
 * - Rejects missing/corrupt installed release identity with INVALID_INSTALLATION_IDENTITY.
 * - Rejects LEGACY_PRE_SCANNER_TIME target with DOWNGRADE_NOT_ALLOWED.
 * - Rejects identical commit with NO_UPDATE_AVAILABLE.
 * - Rejects older commit with DOWNGRADE_NOT_ALLOWED, diverged with HISTORY_DIVERGED,
 *   and unprovable ordering with ORDERING_UNPROVABLE.
 * - Absence of .git or Git exceptions NEVER authorize an update.
 */
export async function verifyForwardUpdateAncestryFailClosed(params: {
  appDir: string;
  targetCommitSha: string;
  allowedRepository: string;
  targetReleaseCapability?: string | null;
  gitRepoDir?: string | null;
  envFilePath?: string | null;
  passedProof?: unknown;
  explicitProofSupplied?: boolean;
  allowGitHubCompare?: boolean;
  customProver?: CustomAncestryProver;
  secret?: string | null;
}): Promise<ForwardUpdateVerificationOutcome> {
  const targetCommit = String(params.targetCommitSha || '').trim().toLowerCase();
  if (!COMMIT_40_HEX_RE.test(targetCommit)) {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'INVALID_COMMIT_SHA',
      message: `INVALID_COMMIT_SHA: Target commit '${params.targetCommitSha}' is not a valid 40-hex SHA.`,
      installedCommitSha: null,
      targetCommitSha: targetCommit,
      relation: 'ORDERING_UNPROVABLE',
      method: 'NONE',
      boundProof: null,
    };
  }

  if (String(params.targetReleaseCapability || '').trim().toUpperCase() === 'LEGACY_PRE_SCANNER_TIME') {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'DOWNGRADE_NOT_ALLOWED',
      message: 'DOWNGRADE_NOT_ALLOWED: Target release is classified LEGACY_PRE_SCANNER_TIME; forward updates refuse legacy downgrades (use Rollback instead).',
      installedCommitSha: null,
      targetCommitSha: targetCommit,
      relation: 'ANCESTOR_OLDER',
      method: 'NONE',
      boundProof: null,
    };
  }

  const resolvedAppDir = path.resolve(params.appDir);
  const appExists = fs.existsSync(resolvedAppDir);
  const hasPkg = appExists && fs.existsSync(path.join(resolvedAppDir, 'package.json'));
  const hasServer = appExists && fs.existsSync(path.join(resolvedAppDir, 'server.ts'));
  const hasManifest = appExists && fs.existsSync(path.join(resolvedAppDir, 'release-manifest.json'));
  const hasGit = appExists && fs.existsSync(path.join(resolvedAppDir, '.git'));

  // Preserve initial installation contract only when AppDir has no existing installation at all
  if (!appExists || (!hasPkg && !hasServer && !hasManifest && !hasGit)) {
    return {
      ok: true,
      initialInstall: true,
      errorCode: null,
      message: 'Initial installation detected (no pre-existing application in AppDir).',
      installedCommitSha: null,
      targetCommitSha: targetCommit,
      relation: 'INITIAL_INSTALL',
      method: 'INITIAL_INSTALL',
      boundProof: null,
    };
  }

  const identity = inspectInstalledReleaseIdentity(resolvedAppDir, { requireManifest: !hasGit });
  const installedCommit = String(identity.commitSha || '').trim().toLowerCase();
  if (!identity.identityValid || !COMMIT_40_HEX_RE.test(installedCommit)) {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'INVALID_INSTALLATION_IDENTITY',
      message: `INVALID_INSTALLATION_IDENTITY: Cannot verify currently installed release identity in '${resolvedAppDir}' (${identity.errorCode || identity.manifestStatus}). Forward update blocked fail-closed.`,
      installedCommitSha: null,
      targetCommitSha: targetCommit,
      relation: 'ORDERING_UNPROVABLE',
      method: 'NONE',
      boundProof: null,
    };
  }

  if (installedCommit === targetCommit) {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'NO_UPDATE_AVAILABLE',
      message: `NO_UPDATE_AVAILABLE: Installed commit '${installedCommit}' already matches target commit '${targetCommit}'.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'IDENTICAL',
      method: 'SHA_EQUAL',
      boundProof: null,
    };
  }

  const hasExplicitProof =
    params.explicitProofSupplied === true || (params.passedProof !== undefined && params.passedProof !== null);
  const gitCwd =
    params.gitRepoDir && fs.existsSync(path.join(path.resolve(params.gitRepoDir), '.git'))
      ? path.resolve(params.gitRepoDir)
      : resolvedAppDir;
  const hasLocalGit = fs.existsSync(path.join(gitCwd, '.git'));

  // Negative Case G: When an explicit proof artifact is supplied, verify it fail-closed FIRST.
  // Online GitHub Compare or external provers must NEVER mask a tampered/invalid/mismatched explicit proof.
  if (hasExplicitProof) {
    const check = verifyBoundForwardAncestryProof({
      proof: params.passedProof,
      expectedRepository: params.allowedRepository,
      expectedInstalledCommitSha: installedCommit,
      expectedTargetCommitSha: targetCommit,
      secret: params.secret,
      envFilePath: params.envFilePath,
      requireHmac: true,
    });
    if (!check.ok || !check.proof) {
      return {
        ok: false,
        initialInstall: false,
        errorCode: check.errorCode || 'INVALID_ANCESTRY_PROOF',
        message: check.message,
        installedCommitSha: installedCommit,
        targetCommitSha: targetCommit,
        relation: 'ORDERING_UNPROVABLE',
        method: 'NONE',
        boundProof: null,
        diagnostics: check.diagnostics,
      };
    }

    if (hasLocalGit) {
      let localGitProof: CommitAncestryProof;
      try {
        localGitProof = await proveCommitAncestry({
          baseCommit: installedCommit,
          headCommit: targetCommit,
          cwd: gitCwd,
          allowGitHubCompare: false,
          customProver: params.customProver,
        });
      } catch (err: unknown) {
        return {
          ok: false,
          initialInstall: false,
          errorCode: 'ORDERING_UNPROVABLE',
          message: `ORDERING_UNPROVABLE: Local git ancestry cross-check threw an error (${err instanceof Error ? err.message : String(err)}). Fail-closed.`,
          installedCommitSha: installedCommit,
          targetCommitSha: targetCommit,
          relation: 'ORDERING_UNPROVABLE',
          method: 'NONE',
          boundProof: null,
          diagnostics: check.diagnostics,
        };
      }

      if (localGitProof.relation === 'ANCESTOR_OLDER') {
        return {
          ok: false,
          initialInstall: false,
          errorCode: 'DOWNGRADE_NOT_ALLOWED',
          message: `DOWNGRADE_NOT_ALLOWED: Target commit '${targetCommit}' is older than installed commit '${installedCommit}'. Use Rollback instead.`,
          installedCommitSha: installedCommit,
          targetCommitSha: targetCommit,
          relation: 'ANCESTOR_OLDER',
          method: localGitProof.method,
          boundProof: null,
          diagnostics: check.diagnostics,
        };
      }

      if (localGitProof.relation === 'DIVERGED') {
        return {
          ok: false,
          initialInstall: false,
          errorCode: 'HISTORY_DIVERGED',
          message: `HISTORY_DIVERGED: Target commit '${targetCommit}' has diverged from installed commit '${installedCommit}'.`,
          installedCommitSha: installedCommit,
          targetCommitSha: targetCommit,
          relation: 'DIVERGED',
          method: localGitProof.method,
          boundProof: null,
          diagnostics: check.diagnostics,
        };
      }

      if (localGitProof.relation === 'IDENTICAL') {
        return {
          ok: false,
          initialInstall: false,
          errorCode: 'NO_UPDATE_AVAILABLE',
          message: `NO_UPDATE_AVAILABLE: Target commit '${targetCommit}' is identical to installed commit '${installedCommit}'.`,
          installedCommitSha: installedCommit,
          targetCommitSha: targetCommit,
          relation: 'IDENTICAL',
          method: localGitProof.method,
          boundProof: null,
          diagnostics: check.diagnostics,
        };
      }
    }

    return {
      ok: true,
      initialInstall: false,
      errorCode: null,
      message: `Verified bound cryptographic forward ancestry proof (${installedCommit.slice(0, 8)} -> ${targetCommit.slice(0, 8)}, origin=${check.proof.method}).`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'FORWARD_DESCENDANT',
      method: 'BOUND_PROOF',
      boundProof: check.proof,
      diagnostics: check.diagnostics,
    };
  }

  let liveProof: CommitAncestryProof;
  try {
    liveProof = await proveCommitAncestry({
      baseCommit: installedCommit,
      headCommit: targetCommit,
      cwd: gitCwd,
      allowGitHubCompare: params.allowGitHubCompare,
      customProver: params.customProver,
    });
  } catch (err: unknown) {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'ORDERING_UNPROVABLE',
      message: `ORDERING_UNPROVABLE: Ancestry check threw an error (${err instanceof Error ? err.message : String(err)}). Fail-closed.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'ORDERING_UNPROVABLE',
      method: 'NONE',
      boundProof: null,
    };
  }

  if (liveProof.relation === 'ANCESTOR_OLDER') {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'DOWNGRADE_NOT_ALLOWED',
      message: `DOWNGRADE_NOT_ALLOWED: Target commit '${targetCommit}' is older than installed commit '${installedCommit}'. Use Rollback instead.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'ANCESTOR_OLDER',
      method: liveProof.method,
      boundProof: null,
    };
  }

  if (liveProof.relation === 'DIVERGED') {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'HISTORY_DIVERGED',
      message: `HISTORY_DIVERGED: Target commit '${targetCommit}' has diverged from installed commit '${installedCommit}'.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'DIVERGED',
      method: liveProof.method,
      boundProof: null,
    };
  }

  if (liveProof.relation === 'IDENTICAL') {
    return {
      ok: false,
      initialInstall: false,
      errorCode: 'NO_UPDATE_AVAILABLE',
      message: `NO_UPDATE_AVAILABLE: Target commit '${targetCommit}' is identical to installed commit '${installedCommit}'.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'IDENTICAL',
      method: liveProof.method,
      boundProof: null,
    };
  }

  if (liveProof.relation === 'FORWARD_DESCENDANT') {
    const methodUsed: 'GIT_MERGE_BASE' | 'GITHUB_COMPARE' =
      liveProof.method === 'GIT_MERGE_BASE' ? 'GIT_MERGE_BASE' : 'GITHUB_COMPARE';
    const bound = createBoundForwardAncestryProof({
      repository: params.allowedRepository,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      method: methodUsed,
      secret: params.secret,
      envFilePath: params.envFilePath,
    });
    return {
      ok: true,
      initialInstall: false,
      errorCode: null,
      message: `Verified forward descendant (${installedCommit.slice(0, 8)} -> ${targetCommit.slice(0, 8)}) via ${methodUsed}.`,
      installedCommitSha: installedCommit,
      targetCommitSha: targetCommit,
      relation: 'FORWARD_DESCENDANT',
      method: methodUsed,
      boundProof: bound,
    };
  }

  return {
    ok: false,
    initialInstall: false,
    errorCode: 'ORDERING_UNPROVABLE',
    message: `ORDERING_UNPROVABLE: Cannot prove '${targetCommit}' is a forward descendant of installed '${installedCommit}' (.git absent or commits unreachable, and no valid cryptographic forward ancestry proof provided). Fail-closed.`,
    installedCommitSha: installedCommit,
    targetCommitSha: targetCommit,
    relation: 'ORDERING_UNPROVABLE',
    method: 'NONE',
    boundProof: null,
  };
}

function validateReleaseIntegrityAndCompatibility(params: {
  entry: ApprovedReleaseEntry;
  appliedSchemaVersions: string[];
}): { ok: boolean; reasonCode: string | null; reasonThai: string | null } {
  const { entry, appliedSchemaVersions } = params;
  if (!COMMIT_40_HEX_RE.test(entry.commitSha || '')) {
    return {
      ok: false,
      reasonCode: 'INVALID_COMMIT_SHA',
      reasonThai: `รุ่น '${entry.id}' ไม่มี Commit SHA 40 หลักที่ถูกต้อง`,
    };
  }
  if (!entry.artifactSha256 || !SHA256_64_HEX_RE.test(entry.artifactSha256)) {
    return {
      ok: false,
      reasonCode: 'MISSING_ARTIFACT_SHA256',
      reasonThai: `รุ่น '${entry.id}' ไม่มีค่า artifactSha256 64 หลัก`,
    };
  }
  if (!entry.provenance || entry.provenance.trim().length < 3) {
    return {
      ok: false,
      reasonCode: 'INVALID_RELEASE_PROVENANCE',
      reasonThai: `รุ่น '${entry.id}' ไม่มีข้อมูล provenance ที่ตรวจสอบได้`,
    };
  }
  if (!compareSchemaVersions(appliedSchemaVersions, entry.minSchemaVersion)) {
    return {
      ok: false,
      reasonCode: 'DB_SCHEMA_VERSION_TOO_LOW',
      reasonThai: `ฐานข้อมูลปัจจุบันยังไม่ถึง Schema ขั้นต่ำ (${entry.minSchemaVersion}) ที่รุ่น '${entry.id}' ต้องการ`,
    };
  }
  if (entry.releaseCapability === 'LEGACY_PRE_SCANNER_TIME') {
    return {
      ok: false,
      reasonCode: 'CAPABILITY_MISMATCH',
      reasonThai: `รุ่น '${entry.id}' เป็นรุ่นเก่า (LEGACY_PRE_SCANNER_TIME) ไม่สามารถใช้เป็นเป้าหมายอัปเดตไปข้างหน้าได้`,
    };
  }
  return { ok: true, reasonCode: null, reasonThai: null };
}

export async function resolveCentralReleaseSelection(params: {
  policyStatus: ApprovedReleasePolicyStatus;
  installedIdentity: InstalledReleaseIdentityInspection;
  appliedSchemaVersions: string[];
  availableSnapshots: AppSnapshotSummary[];
  lastKnownGood: LastKnownGoodSnapshotInfo;
  githubCheck?: GitHubVersionCheckResult | null;
  cwd?: string;
  allowGitHubCompare?: boolean;
  customProver?: CustomAncestryProver;
}): Promise<CentralReleaseSelectionResult> {
  const cfg = loadConfig();
  const cwd = params.cwd || process.cwd();
  const { policyStatus, installedIdentity, appliedSchemaVersions, availableSnapshots, lastKnownGood, githubCheck } = params;

  const installedCommit = COMMIT_40_HEX_RE.test(installedIdentity.commitSha || '')
    ? installedIdentity.commitSha.trim().toLowerCase()
    : 'unknown';
  const installedShort = installedCommit !== 'unknown' ? installedCommit.slice(0, 8) : 'unknown';

  const scannerCliPath = path.join(cwd, 'ScannerReader', 'ScannerTimeCli.exe');
  const installedCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' = fs.existsSync(scannerCliPath)
    ? 'SCANNER_TIME_CAPABLE'
    : 'LEGACY_PRE_SCANNER_TIME';

  const approvedList = policyStatus.policy.approvedReleases || [];
  const matchedInstalledEntry =
    installedCommit !== 'unknown'
      ? approvedList.find((r) => r.commitSha.toLowerCase() === installedCommit) || null
      : null;

  const ghTargetCommit =
    githubCheck && githubCheck.githubReachable && githubCheck.targetCommit !== 'unknown'
      ? githubCheck.targetCommit.trim().toLowerCase()
      : 'unknown';
  const ghTargetApproved =
    ghTargetCommit !== 'unknown' &&
    policyStatus.policyValid &&
    approvedList.some((r) => r.commitSha.toLowerCase() === ghTargetCommit);

  const informationalLatest = {
    repository: cfg.github.repo,
    branch: githubCheck?.branch || cfg.github.branch,
    commitSha: ghTargetCommit,
    commitShort: ghTargetCommit !== 'unknown' ? ghTargetCommit.slice(0, 8) : 'unknown',
    latestVersion: githubCheck?.latestVersion || null,
    publishedAt: githubCheck?.latestRelease?.publishedAt || githubCheck?.latestCommitDate || null,
    reachable: githubCheck ? githubCheck.githubReachable : false,
    approved: ghTargetApproved,
    informationalOnly: true as const,
    statusLabelThai:
      githubCheck && !githubCheck.githubReachable
        ? githubCheck.statusLabelThai
        : ghTargetApproved
          ? 'ตรงกับรุ่นที่ผ่านการอนุมัติในนโยบาย'
          : 'แสดงข้อมูลล่าสุดจาก GitHub เท่านั้น (ยังไม่ผ่านการอนุมัติใน approved-releases.json)',
  };

  const rollbackCandidates: RollbackCandidateSummary[] = availableSnapshots.map((snap) => {
    const snapCommit = snap.commitBefore ? String(snap.commitBefore).trim().toLowerCase() : null;
    const matchedRel =
      snapCommit && COMMIT_40_HEX_RE.test(snapCommit)
        ? approvedList.find((r) => r.commitSha.toLowerCase() === snapCommit && r.rollbackAllowed) || null
        : null;
    const eligible = snap.rollbackEligible !== false && Boolean(matchedRel);
    return {
      snapshotName: snap.snapshotName || null,
      snapshotDir: snap.snapshotDir || null,
      release: matchedRel,
      commitSha: snapCommit,
      commitShort: snapCommit ? snapCommit.slice(0, 8) : 'unknown',
      eligible,
      reasonCode: eligible ? null : snap.integrityStatus === 'INVALID' ? 'SNAPSHOT_INTEGRITY_INVALID' : 'ROLLBACK_NOT_APPROVED',
      reasonThai: eligible
        ? null
        : snap.ineligibleReason || 'Snapshot นี้ยังไม่ผ่านเงื่อนไขหรือไม่อยู่ในรุ่นที่อนุญาตให้ Rollback',
    };
  });

  if (!policyStatus.policyValid) {
    return {
      installedRelease: {
        releaseId: installedIdentity.releaseId,
        version: installedIdentity.version,
        commitSha: installedCommit,
        commitShort: installedShort,
        manifestStatus: installedIdentity.manifestStatus,
        identityValid: installedIdentity.identityValid,
        source: installedIdentity.source,
        capability: installedCapability,
      },
      installedReleaseApproval: {
        approved: false,
        matchedRelease: null,
        notesThai: policyStatus.policyError || 'ไฟล์นโยบาย approved-releases.json ไม่ถูกต้อง',
      },
      informationalLatest,
      approvedUpdateCandidate: null,
      approvedUpdateAvailable: false,
      eligibleForwardCandidates: [],
      historicalApprovedReleases: [],
      rollbackCandidates,
      evaluatedReleases: approvedList.map((entry) => ({
        release: entry,
        classification: 'POLICY_INELIGIBLE',
        orderingRelation: 'ORDERING_UNPROVABLE',
        orderingMethod: 'NONE',
        eligibleForForwardUpdate: false,
        eligibleForRollback: false,
        ineligibleReasonCode: 'POLICY_INVALID',
        ineligibleReasonThai: policyStatus.policyError || 'นโยบาย approved-releases.json ไม่ถูกต้อง',
      })),
      lastKnownGood,
      selectionStatus: 'POLICY_INVALID',
      selectionReasonCode: 'POLICY_INVALID',
      selectionNoticeThai: policyStatus.policyError || 'ไฟล์นโยบาย approved-releases.json ไม่ถูกต้อง ระบบระงับการอัปเดต',
    };
  }

  if (!installedIdentity.identityValid || installedCommit === 'unknown') {
    return {
      installedRelease: {
        releaseId: installedIdentity.releaseId,
        version: installedIdentity.version,
        commitSha: installedCommit,
        commitShort: installedShort,
        manifestStatus: installedIdentity.manifestStatus,
        identityValid: installedIdentity.identityValid,
        source: installedIdentity.source,
        capability: installedCapability,
      },
      installedReleaseApproval: {
        approved: Boolean(matchedInstalledEntry),
        matchedRelease: matchedInstalledEntry,
        notesThai: installedIdentity.errorMessage || 'ไม่สามารถยืนยันรุ่นที่ติดตั้งบนเครื่องปัจจุบันได้',
      },
      informationalLatest,
      approvedUpdateCandidate: null,
      approvedUpdateAvailable: false,
      eligibleForwardCandidates: [],
      historicalApprovedReleases: [],
      rollbackCandidates,
      evaluatedReleases: approvedList.map((entry) => ({
        release: entry,
        classification: 'POLICY_INELIGIBLE',
        orderingRelation: 'ORDERING_UNPROVABLE',
        orderingMethod: 'NONE',
        eligibleForForwardUpdate: false,
        eligibleForRollback: entry.rollbackAllowed && compareSchemaVersions(appliedSchemaVersions, entry.minSchemaVersion),
        ineligibleReasonCode: installedIdentity.errorCode || 'INVALID_INSTALLATION_IDENTITY',
        ineligibleReasonThai: installedIdentity.errorMessage || 'ไม่สามารถยืนยัน Commit SHA ของเครื่องปัจจุบันได้',
      })),
      lastKnownGood,
      selectionStatus: 'IDENTITY_INVALID',
      selectionReasonCode: installedIdentity.errorCode || 'INVALID_INSTALLATION_IDENTITY',
      selectionNoticeThai:
        installedIdentity.errorMessage ||
        'ไม่พบหรือข้อมูลรุ่นที่ติดตั้งปัจจุบันเสียหาย ระบบระงับการคัดเลือกรุ่นอัปเดตแบบ Fail-Closed',
    };
  }

  const repoMatch = policyStatus.policy.allowedRepository === cfg.github.repo;
  const branchMatch = policyStatus.policy.allowedBranch === cfg.github.branch;

  const evaluatedReleases: EvaluatedApprovedRelease[] = [];
  const rawForwardEntries: ApprovedReleaseEntry[] = [];
  let sawUnprovable = false;
  let unprovableReasonCode: string | null = null;

  for (const entry of approvedList) {
    const canRollbackEntry =
      entry.rollbackAllowed === true &&
      Boolean(entry.artifactSha256 && SHA256_64_HEX_RE.test(entry.artifactSha256)) &&
      Boolean(entry.provenance && entry.provenance.trim().length >= 3) &&
      compareSchemaVersions(appliedSchemaVersions, entry.minSchemaVersion);

    if (!repoMatch || !branchMatch) {
      evaluatedReleases.push({
        release: entry,
        classification: 'POLICY_INELIGIBLE',
        orderingRelation: 'ORDERING_UNPROVABLE',
        orderingMethod: 'NONE',
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: 'POLICY_REPO_OR_BRANCH_MISMATCH',
        ineligibleReasonThai: 'Repository หรือ Branch ในนโยบายไม่ตรงกับระบบปัจจุบัน',
      });
      continue;
    }

    const proof = await proveCommitAncestry({
      baseCommit: installedCommit,
      headCommit: entry.commitSha,
      cwd,
      githubCheck,
      allowGitHubCompare: params.allowGitHubCompare,
      customProver: params.customProver,
    });

    if (proof.relation === 'IDENTICAL') {
      evaluatedReleases.push({
        release: entry,
        classification: 'INSTALLED',
        orderingRelation: proof.relation,
        orderingMethod: proof.method,
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: 'NO_UPDATE_AVAILABLE',
        ineligibleReasonThai: 'รุ่นนี้ติดตั้งและทำงานอยู่บนเครื่องปัจจุบันแล้ว',
      });
      continue;
    }

    if (proof.relation === 'ANCESTOR_OLDER') {
      evaluatedReleases.push({
        release: entry,
        classification: 'HISTORICAL_OLDER',
        orderingRelation: proof.relation,
        orderingMethod: proof.method,
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: 'DOWNGRADE_NOT_ALLOWED',
        ineligibleReasonThai: 'เป็นรุ่นประวัติศาสตร์ที่เก่ากว่าเวอร์ชันปัจจุบัน (ใช้เฉพาะ Rollback เท่านั้น ห้ามใช้ Update)',
      });
      continue;
    }

    if (proof.relation === 'DIVERGED') {
      evaluatedReleases.push({
        release: entry,
        classification: 'DIVERGED',
        orderingRelation: proof.relation,
        orderingMethod: proof.method,
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: 'HISTORY_DIVERGED',
        ineligibleReasonThai: 'สายประวัติ Commit แยกสายจากรุ่นปัจจุบัน',
      });
      continue;
    }

    if (proof.relation === 'ORDERING_UNPROVABLE') {
      sawUnprovable = true;
      unprovableReasonCode = unprovableReasonCode || proof.reasonCode || 'ORDERING_UNPROVABLE';
      evaluatedReleases.push({
        release: entry,
        classification: 'UNPROVABLE',
        orderingRelation: proof.relation,
        orderingMethod: proof.method,
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: proof.reasonCode || 'ORDERING_UNPROVABLE',
        ineligibleReasonThai: proof.detailThai,
      });
      continue;
    }

    // proof.relation === 'FORWARD_DESCENDANT'
    const integrityCheck = validateReleaseIntegrityAndCompatibility({
      entry,
      appliedSchemaVersions,
    });
    if (!integrityCheck.ok) {
      evaluatedReleases.push({
        release: entry,
        classification: 'POLICY_INELIGIBLE',
        orderingRelation: proof.relation,
        orderingMethod: proof.method,
        eligibleForForwardUpdate: false,
        eligibleForRollback: canRollbackEntry,
        ineligibleReasonCode: integrityCheck.reasonCode,
        ineligibleReasonThai: integrityCheck.reasonThai,
      });
      continue;
    }

    evaluatedReleases.push({
      release: entry,
      classification: 'APPROVED_FORWARD_CANDIDATE',
      orderingRelation: proof.relation,
      orderingMethod: proof.method,
      eligibleForForwardUpdate: true,
      eligibleForRollback: canRollbackEntry,
      ineligibleReasonCode: null,
      ineligibleReasonThai: null,
    });
    rawForwardEntries.push(entry);
  }

  // If >1 forward candidates exist, deterministically prove the top forward candidate via pairwise ancestry
  let approvedUpdateCandidate: ApprovedReleaseEntry | null = null;
  let eligibleForwardCandidates: ApprovedReleaseEntry[] = [];
  let candidateOrderingAmbiguous = false;

  if (rawForwardEntries.length === 1) {
    approvedUpdateCandidate = rawForwardEntries[0];
    eligibleForwardCandidates = [rawForwardEntries[0]];
  } else if (rawForwardEntries.length > 1) {
    let best = rawForwardEntries[0];
    for (let i = 1; i < rawForwardEntries.length; i++) {
      const challenger = rawForwardEntries[i];
      const pairProof = await proveCommitAncestry({
        baseCommit: best.commitSha,
        headCommit: challenger.commitSha,
        cwd,
        githubCheck,
        allowGitHubCompare: params.allowGitHubCompare,
        customProver: params.customProver,
      });
      if (pairProof.relation === 'FORWARD_DESCENDANT') {
        best = challenger;
      } else if (pairProof.relation === 'ANCESTOR_OLDER' || pairProof.relation === 'IDENTICAL') {
        // best stays ahead of challenger
      } else {
        candidateOrderingAmbiguous = true;
        sawUnprovable = true;
        unprovableReasonCode = pairProof.reasonCode || 'ORDERING_UNPROVABLE';
        break;
      }
    }

    if (!candidateOrderingAmbiguous) {
      approvedUpdateCandidate = best;
      eligibleForwardCandidates = [...rawForwardEntries].sort((a, b) =>
        a.id === best.id ? -1 : b.id === best.id ? 1 : 0
      );
    } else {
      approvedUpdateCandidate = null;
      eligibleForwardCandidates = [];
      for (const item of evaluatedReleases) {
        if (item.classification === 'APPROVED_FORWARD_CANDIDATE') {
          item.classification = 'UNPROVABLE';
          item.eligibleForForwardUpdate = false;
          item.ineligibleReasonCode = unprovableReasonCode || 'ORDERING_UNPROVABLE';
          item.ineligibleReasonThai =
            'ไม่สามารถพิสูจน์ลำดับเปรียบเทียบระหว่างรุ่นที่อนุมัติหลายรุ่นได้ จึงระงับการแนะนำอัตโนมัติ (Fail-Closed)';
        }
      }
    }
  }

  const historicalApprovedReleases = evaluatedReleases.filter(
    (e) => e.classification === 'HISTORICAL_OLDER' || e.classification === 'INSTALLED'
  );

  const approvedUpdateAvailable = Boolean(approvedUpdateCandidate);
  let selectionStatus: CentralReleaseSelectionResult['selectionStatus'];
  let selectionReasonCode: string | null = null;
  let selectionNoticeThai: string;

  if (approvedUpdateAvailable && approvedUpdateCandidate) {
    selectionStatus = 'FORWARD_UPDATE_AVAILABLE';
    selectionNoticeThai = `พบรุ่นที่ผ่านการอนุมัติและใหม่กว่าปัจจุบัน: ${approvedUpdateCandidate.releaseTag} (${approvedUpdateCandidate.commitSha.slice(0, 8)})`;
  } else if (sawUnprovable) {
    selectionStatus = 'ORDERING_UNPROVABLE';
    selectionReasonCode = unprovableReasonCode || 'ORDERING_UNPROVABLE';
    selectionNoticeThai =
      'ไม่สามารถพิสูจน์ลำดับ Commit เทียบกับรุ่นที่ติดตั้งปัจจุบันได้ ระบบระงับการแนะนำอัปเดตแบบ Fail-Closed';
  } else if (matchedInstalledEntry && (!githubCheck || !githubCheck.hasUpdates)) {
    selectionStatus = 'UP_TO_DATE';
    selectionNoticeThai = `ระบบทำงานบนรุ่นที่ผ่านการอนุมัติล่าสุดแล้ว (${matchedInstalledEntry.releaseTag} · ${installedShort})`;
  } else {
    selectionStatus = 'NO_APPROVED_FORWARD_CANDIDATE';
    selectionReasonCode = githubCheck?.hasUpdates ? 'NO_APPROVED_FORWARD_CANDIDATE' : null;
    selectionNoticeThai =
      githubCheck?.hasUpdates
        ? 'GitHub มีการเปลี่ยนแปลงใหม่ แต่ยังไม่มีรุ่นที่ผ่านการอนุมัติและใหม่กว่ารุ่นปัจจุบันใน approved-releases.json (แสดงผลเป็นข้อมูลอ้างอิงเท่านั้น)'
        : 'ไม่มีรุ่นอัปเดตที่ผ่านการอนุมัติใหม่กว่าเวอร์ชันที่ติดตั้งอยู่ปัจจุบัน';
  }

  return {
    installedRelease: {
      releaseId: installedIdentity.releaseId,
      version: installedIdentity.version,
      commitSha: installedCommit,
      commitShort: installedShort,
      manifestStatus: installedIdentity.manifestStatus,
      identityValid: installedIdentity.identityValid,
      source: installedIdentity.source,
      capability: installedCapability,
    },
    installedReleaseApproval: {
      approved: Boolean(matchedInstalledEntry),
      matchedRelease: matchedInstalledEntry,
      notesThai: matchedInstalledEntry
        ? `รุ่นที่ติดตั้ง (${matchedInstalledEntry.releaseTag}) อยู่ในรายการที่ผ่านการอนุมัติแล้ว`
        : 'Commit ที่ติดตั้งปัจจุบันยังไม่มีรายการตรงกันใน approved-releases.json',
    },
    informationalLatest,
    approvedUpdateCandidate,
    approvedUpdateAvailable,
    eligibleForwardCandidates,
    historicalApprovedReleases,
    rollbackCandidates,
    evaluatedReleases,
    lastKnownGood,
    selectionStatus,
    selectionReasonCode,
    selectionNoticeThai,
  };
}
