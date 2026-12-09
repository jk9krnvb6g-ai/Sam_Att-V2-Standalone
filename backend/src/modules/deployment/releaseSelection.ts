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
import fs from 'fs';
import path from 'path';
import { loadConfig } from '../../config/env.ts';
import type { InstalledReleaseIdentityInspection } from '../../config/release.ts';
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
