/**
 * ============================================================================
 * ระบบ Isolated Staging, Integrity Verification & Atomic Activation
 * (SAM-DEV V1.2 Remediation: P0-01, P0-02, P0-03, P0-05)
 * ไฟล์: backend/src/modules/deployment/isolatedStaging.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - P0-01: รองรับการอัปเดตโดยที่ Active App Directory (D:\WebApps\Sam_Att\App) ไม่มี .git
 *          และตรวจสอบ Commit SHA-1 จริงกับ Release Manifest หลังติดตั้ง
 * - P0-02: สร้าง/ทดสอบ/คอมไพล์ใน Isolated Staging Directory นอก Active App
 *          และตรวจสอบ DB Read-Only Preflight จาก Candidate ก่อนแตะต้องบริการจริง
 * - P0-03: แยก Unprivileged Build/Stage (ห้ามรันภายใต้ NT AUTHORITY\SYSTEM / S-1-5-18)
 *          ออกจาก Privileged Activation Worker (ตรวจ Hash + Manifest ก่อน Activate เท่านั้น ห้ามรัน npm)
 * - P0-05: ตรวจสอบ artifactSha256 (64-hex), provenance, commitSha และ rollbackAllowed ใน approved-releases.json
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { writeReleaseManifest, readReleaseManifest } from '../../config/release.ts';
import { inspectMigrationsDetailedReadOnly } from '../../database/adapter.ts';
import {
  assertNoReparsePoint,
  assertPathConfinedInside,
  compareSchemaVersions,
  verifyApprovedReleaseForUpdate,
  verifyApprovedRollbackTarget,
  type ApprovedReleaseEntry,
  type ApprovedReleasePolicyStatus,
} from './releasePolicy.ts';

export interface StagedFileDigest {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
}

export interface StagedVerificationRecord {
  schemaVersion: 1;
  releaseId: string;
  approvedReleaseId: string;
  version: string;
  commitSha: string;
  artifactSha256: string;
  provenance: string;
  stagedAt: string;
  builtAsSystem: false;
  builderUsername: string;
  builderSid: string | null;
  activeAppHasGit: boolean;
  dbPreflightPassed: boolean;
  minSchemaVersion: string;
  fileCount: number;
  files: StagedFileDigest[];
}

export interface StageReleaseInput {
  releaseId?: string;
  policyStatus: ApprovedReleasePolicyStatus;
  approvedReleaseId: string;
  stagingRootDir: string;
  activeAppDir: string;
  sourceDirectory: string;
  artifactArchivePath: string;
  verifiedSourceCommitSha?: string;
  buildIdentity?: { username?: string; userSid?: string | null };
  runBuildSteps?: (stagedAppDir: string) => Promise<void> | void;
  runCandidateDbPreflight?: (stagedAppDir: string, minSchemaVersion: string) => Promise<{
    ok: boolean;
    pendingMigrations: string[];
    checksumMismatches: unknown[];
    appliedVersions: string[];
    errors: string[];
  }>;
}

export interface ActivationOutcome {
  ok: true;
  rolledBack: false;
  approvedRelease: ApprovedReleaseEntry;
  backupSnapshotDir: string;
  installedCommitSha: string;
  installedVersion: string;
  preservedFilesVerified: string[];
}

const COMMIT_40_HEX_RE = /^[a-f0-9]{40}$/i;
const SHA256_64_HEX_RE = /^[a-f0-9]{64}$/i;

function makeError(code: string, message: string, statusCode = 422): Error & { code: string; statusCode: number } {
  const err = new Error(message) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * P0-03: ห้าม Build / npm ci / Typecheck / Lint / Test / Vite Build ภายใต้บัญชี NT AUTHORITY\SYSTEM (S-1-5-18)
 */
export function assertNonSystemBuildIdentity(identity?: { username?: string; userSid?: string | null }): {
  username: string;
  userSid: string | null;
} {
  const rawUser = String(
    identity?.username ?? process.env.USERNAME ?? process.env.USER ?? 'builder'
  ).trim();
  const rawSid = identity?.userSid ? String(identity.userSid).trim().toUpperCase() : null;
  const upperUser = rawUser.toUpperCase();

  if (
    rawSid === 'S-1-5-18' ||
    upperUser === 'SYSTEM' ||
    upperUser === 'NT AUTHORITY\\SYSTEM' ||
    upperUser.endsWith('\\SYSTEM')
  ) {
    throw makeError(
      'BUILD_AS_SYSTEM_FORBIDDEN',
      `BUILD_AS_SYSTEM_FORBIDDEN: ห้ามรัน Build/Stage ภายใต้บัญชี ${rawUser || rawSid} ต้องใช้บัญชี Unprivileged Builder เท่านั้น`,
      403
    );
  }
  return { username: rawUser || 'unprivileged-builder', userSid: rawSid };
}

export function computeFileSha256(filePath: string): string {
  assertNoReparsePoint(filePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const st = fs.lstatSync(filePath);
  if (!st.isFile()) {
    throw makeError('NOT_A_REGULAR_FILE', `NOT_A_REGULAR_FILE: '${filePath}' ไม่ใช่ไฟล์ปกติ`, 400);
  }
  const data = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(data).digest('hex').toLowerCase();
}

export const REQUIRED_APPLICATION_SOURCE_FILES = [
  'package.json',
  'server.ts',
  'backend/src/config/env.ts',
  'backend/src/config/release.ts',
] as const;

export function assertRequiredSourceFilesPresent(
  rootDir: string,
  extraFiles: string[] = []
): void {
  const missing: string[] = [];
  for (const rel of [...REQUIRED_APPLICATION_SOURCE_FILES, ...extraFiles]) {
    const full = path.join(rootDir, ...rel.split('/'));
    if (!fs.existsSync(full)) {
      missing.push(rel);
    }
  }
  if (missing.length > 0) {
    throw makeError(
      'REQUIRED_SOURCE_FILE_MISSING',
      `REQUIRED_SOURCE_FILE_MISSING: ขาดไฟล์ต้นฉบับที่จำเป็นใน '${rootDir}': ${missing.join(', ')}`,
      422
    );
  }
}

export const DEFAULT_EXCLUDED_STAGE_TOP_DIRS = [
  'node_modules',
  '.git',
  '.github',
  'Config',
  'Certs',
  'Logs',
  'Tools',
  'tests',
] as const;

export function collectDirectoryDigests(
  rootDir: string,
  excludeTopDirs: Set<string> = new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS)
): StagedFileDigest[] {
  assertNoReparsePoint(rootDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const excludeTopLower = new Set(Array.from(excludeTopDirs).map((d) => d.toLowerCase()));
  const results: StagedFileDigest[] = [];

  function walk(currentDir: string, relPrefix: string, isTopLevel: boolean): void {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.isSymbolicLink()) {
        throw makeError(
          'SYMLINK_OR_JUNCTION_FORBIDDEN',
          `SYMLINK_OR_JUNCTION_FORBIDDEN: พบ Symlink ภายใน '${path.join(currentDir, ent.name)}'`,
          400
        );
      }
      if (isTopLevel && excludeTopLower.has(ent.name.toLowerCase())) {
        continue;
      }
      const full = path.join(currentDir, ent.name);
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(full, rel, false);
      } else if (ent.isFile()) {
        const buf = fs.readFileSync(full);
        results.push({
          relativePath: rel.replace(/\\/g, '/'),
          sha256: crypto.createHash('sha256').update(buf).digest('hex').toLowerCase(),
          sizeBytes: buf.length,
        });
      }
    }
  }

  walk(rootDir, '', true);
  return results;
}

function copyDirectoryTreeClean(
  srcDir: string,
  destDir: string,
  excludeTopDirs: Set<string> = new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS)
): void {
  assertNoReparsePoint(srcDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  fs.mkdirSync(destDir, { recursive: true });
  assertNoReparsePoint(destDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const excludeTopLower = new Set(Array.from(excludeTopDirs).map((d) => d.toLowerCase()));

  function copyWalk(curSrc: string, curDest: string, isTopLevel: boolean): void {
    const entries = fs.readdirSync(curSrc, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isSymbolicLink()) {
        throw makeError(
          'SYMLINK_OR_JUNCTION_FORBIDDEN',
          `SYMLINK_OR_JUNCTION_FORBIDDEN: ปฏิเสธการคัดลอก Symlink (${path.join(curSrc, ent.name)})`,
          400
        );
      }
      if (isTopLevel && excludeTopLower.has(ent.name.toLowerCase())) {
        continue;
      }
      const srcPath = path.join(curSrc, ent.name);
      const destPath = path.join(curDest, ent.name);
      if (ent.isDirectory()) {
        fs.mkdirSync(destPath, { recursive: true });
        copyWalk(srcPath, destPath, false);
      } else if (ent.isFile()) {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }

  copyWalk(srcDir, destDir, true);
}

/**
 * ลบเฉพาะไฟล์ Application ใน Active App โดยคง Config\, Certs\, Logs\, node_modules\ ไว้
 */
function syncVerifiedFilesPreservingProtected(srcAppDir: string, activeAppDir: string): void {
  const protectedTopLower = new Set(['config', 'certs', 'logs', 'node_modules']);
  assertNoReparsePoint(srcAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(activeAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  if (fs.existsSync(activeAppDir)) {
    for (const ent of fs.readdirSync(activeAppDir, { withFileTypes: true })) {
      if (protectedTopLower.has(ent.name.toLowerCase())) continue;
      const target = path.join(activeAppDir, ent.name);
      fs.rmSync(target, { recursive: true, force: true });
    }
  } else {
    fs.mkdirSync(activeAppDir, { recursive: true });
  }

  copyDirectoryTreeClean(srcAppDir, activeAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS));
}

function readSourceCommitSha(sourceDirectory: string, explicitCommit?: string): string {
  if (explicitCommit && COMMIT_40_HEX_RE.test(explicitCommit.trim())) {
    return explicitCommit.trim().toLowerCase();
  }
  const headPath = path.join(sourceDirectory, '.git', 'HEAD');
  if (fs.existsSync(headPath)) {
    const rawHead = fs.readFileSync(headPath, 'utf8').trim();
    if (COMMIT_40_HEX_RE.test(rawHead)) {
      return rawHead.toLowerCase();
    }
    if (rawHead.startsWith('ref:')) {
      const refRel = rawHead.slice(4).trim();
      const refPath = assertPathConfinedInside(
        path.join(sourceDirectory, '.git'),
        path.join(sourceDirectory, '.git', refRel),
        'PATH_TRAVERSAL_BLOCKED'
      );
      if (fs.existsSync(refPath)) {
        const sha = fs.readFileSync(refPath, 'utf8').trim();
        if (COMMIT_40_HEX_RE.test(sha)) {
          return sha.toLowerCase();
        }
      }
    }
  }
  const sourceManifest = readReleaseManifest(path.join(sourceDirectory, 'release-manifest.json'));
  if (sourceManifest?.commitSha && COMMIT_40_HEX_RE.test(sourceManifest.commitSha)) {
    return sourceManifest.commitSha.toLowerCase();
  }
  throw makeError(
    'SOURCE_COMMIT_UNVERIFIABLE',
    'SOURCE_COMMIT_UNVERIFIABLE: ไม่สามารถยืนยัน Commit SHA 40 หลักจากซอร์สโค้ดที่ Stage ได้',
    422
  );
}

/**
 * P0-01 + P0-02 + P0-03 + P0-05: Unprivileged Staging & Build Pipeline
 * - ห้ามรันภายใต้ SYSTEM
 * - ห้ามแตะต้อง Active App Directory ระหว่าง Stage/Build/Test
 * - ตรวจ Archive SHA-256 จริงเทียบกับ approvedReleases.artifactSha256
 * - ตรวจ Source Commit SHA จริงเทียบกับ approvedReleases.commitSha
 * - รัน Build/Test/Candidate DB Preflight ใน Staging และเขียน staged-verification.json + release-manifest.json
 */
export async function stageAndVerifyRelease(input: StageReleaseInput): Promise<{
  stagedReleaseDir: string;
  stagedAppDir: string;
  verificationPath: string;
  verification: StagedVerificationRecord;
}> {
  const builder = assertNonSystemBuildIdentity(input.buildIdentity);
  const approvedEntry = verifyApprovedReleaseForUpdate(input.policyStatus, input.approvedReleaseId);

  const resolvedActive = path.resolve(input.activeAppDir);
  const resolvedStagingRoot = path.resolve(input.stagingRootDir);
  const normalizedActive = resolvedActive.endsWith(path.sep) ? resolvedActive : resolvedActive + path.sep;
  if (
    resolvedStagingRoot === resolvedActive ||
    resolvedStagingRoot.toLowerCase().startsWith(normalizedActive.toLowerCase())
  ) {
    throw makeError(
      'STAGING_INSIDE_ACTIVE_APP_FORBIDDEN',
      'STAGING_INSIDE_ACTIVE_APP_FORBIDDEN: โฟลเดอร์ Staging ต้องแยกอยู่ภายนอก Active App Directory',
      400
    );
  }

  fs.mkdirSync(resolvedStagingRoot, { recursive: true });
  assertNoReparsePoint(resolvedStagingRoot, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(input.sourceDirectory, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(input.artifactArchivePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  // Verify actual artifact archive SHA-256 matches approved policy entry (NEVER trust unverified request values)
  const actualArtifactSha = computeFileSha256(input.artifactArchivePath);
  if (actualArtifactSha !== approvedEntry.artifactSha256!.toLowerCase()) {
    throw makeError(
      'ARTIFACT_SHA256_MISMATCH',
      `ARTIFACT_SHA256_MISMATCH: ค่า SHA-256 ของไฟล์ Artifact จริง (${actualArtifactSha}) ไม่ตรงกับ approved-releases.json (${approvedEntry.artifactSha256})`,
      403
    );
  }

  // Verify actual source commit SHA matches approved policy entry (independent of Active App having .git)
  const verifiedSourceCommit = readSourceCommitSha(input.sourceDirectory, input.verifiedSourceCommitSha);
  if (verifiedSourceCommit !== approvedEntry.commitSha.toLowerCase()) {
    throw makeError(
      'COMMIT_MISMATCH',
      `COMMIT_MISMATCH: Commit จากซอร์สโค้ด (${verifiedSourceCommit}) ไม่ตรงกับรุ่นที่อนุมัติ (${approvedEntry.commitSha})`,
      403
    );
  }

  const releaseFolderName = (input.releaseId || `${approvedEntry.id}_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const stagedReleaseDir = assertPathConfinedInside(
    resolvedStagingRoot,
    path.join(resolvedStagingRoot, releaseFolderName),
    'PATH_TRAVERSAL_BLOCKED'
  );
  const stagedAppDir = path.join(stagedReleaseDir, 'app');

  if (fs.existsSync(stagedReleaseDir)) {
    fs.rmSync(stagedReleaseDir, { recursive: true, force: true });
  }
  fs.mkdirSync(stagedAppDir, { recursive: true });

  // Copy source files into isolated staging/app (excluding .git, .github, Tools, tests, node_modules, and active protected secrets)
  copyDirectoryTreeClean(input.sourceDirectory, stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS));
  assertRequiredSourceFilesPresent(stagedAppDir);

  // Run build/typecheck/lint/test steps ONLY inside isolated staging directory
  if (input.runBuildSteps) {
    await input.runBuildSteps(stagedAppDir);
  }

  // Run candidate read-only database compatibility preflight
  if (input.runCandidateDbPreflight) {
    const dbCheck = await input.runCandidateDbPreflight(stagedAppDir, approvedEntry.minSchemaVersion);
    if (!dbCheck.ok || dbCheck.pendingMigrations.length > 0 || dbCheck.checksumMismatches.length > 0) {
      throw makeError(
        'CANDIDATE_DB_PREFLIGHT_FAILED',
        `CANDIDATE_DB_PREFLIGHT_FAILED: ${dbCheck.errors.join('; ') || 'Pending migrations or schema mismatch detected'}`,
        409
      );
    }
    if (!compareSchemaVersions(dbCheck.appliedVersions, approvedEntry.minSchemaVersion)) {
      throw makeError(
        'DB_SCHEMA_VERSION_TOO_LOW',
        `DB_SCHEMA_VERSION_TOO_LOW: ฐานข้อมูลยังไม่ถึง minSchemaVersion ${approvedEntry.minSchemaVersion}`,
        409
      );
    }
  } else {
    const candidateMigDir = path.join(stagedAppDir, 'database', 'migrations');
    if (fs.existsSync(candidateMigDir)) {
      const inspection = await inspectMigrationsDetailedReadOnly({ migrationsDir: candidateMigDir });
      if (inspection.checksumMismatches.length > 0) {
        throw makeError('MIGRATION_CHECKSUM_MISMATCH', 'Candidate migration checksum mismatch detected', 409);
      }
      if (inspection.pendingFiles.length > 0) {
        throw makeError(
          'DB_SCHEMA_CHANGE_BLOCKED',
          `Candidate migrations require DBA execution first: ${inspection.pendingFiles.join(', ')}`,
          409
        );
      }
      const appliedVersions = inspection.appliedMigrations.map((m) => m.version);
      if (!compareSchemaVersions(appliedVersions, approvedEntry.minSchemaVersion)) {
        throw makeError('DB_SCHEMA_VERSION_TOO_LOW', `Schema floor ${approvedEntry.minSchemaVersion} not satisfied`, 409);
      }
    }
  }

  // Derive version from staged package.json (fallback to approvedEntry.version)
  let pkgVersion = approvedEntry.version;
  const stagedPkgPath = path.join(stagedAppDir, 'package.json');
  if (fs.existsSync(stagedPkgPath)) {
    try {
      const pkgObj = JSON.parse(fs.readFileSync(stagedPkgPath, 'utf8')) as { version?: string };
      if (pkgObj.version) pkgVersion = String(pkgObj.version).trim();
    } catch {
      // keep approvedEntry.version
    }
  }

  // Write authoritative release-manifest.json derived from VERIFIED commit SHA & VERIFIED artifact SHA-256
  writeReleaseManifest(
    {
      serviceName: 'Sam_Att V2 Standalone',
      version: pkgVersion,
      releaseId: approvedEntry.id,
      commitSha: verifiedSourceCommit,
      buildTimestamp: new Date().toISOString(),
      provenance: `isolated-staging:${approvedEntry.provenance}:sha256=${actualArtifactSha}`,
    },
    path.join(stagedAppDir, 'release-manifest.json')
  );

  const fileDigests = collectDirectoryDigests(stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS));
  const verification: StagedVerificationRecord = {
    schemaVersion: 1,
    releaseId: releaseFolderName,
    approvedReleaseId: approvedEntry.id,
    version: pkgVersion,
    commitSha: verifiedSourceCommit,
    artifactSha256: actualArtifactSha,
    provenance: approvedEntry.provenance,
    stagedAt: new Date().toISOString(),
    builtAsSystem: false,
    builderUsername: builder.username,
    builderSid: builder.userSid,
    activeAppHasGit: fs.existsSync(path.join(resolvedActive, '.git')),
    dbPreflightPassed: true,
    minSchemaVersion: approvedEntry.minSchemaVersion,
    fileCount: fileDigests.length,
    files: fileDigests,
  };

  const verificationPath = path.join(stagedReleaseDir, 'staged-verification.json');
  const verificationJson = JSON.stringify(verification, null, 2) + '\n';
  fs.writeFileSync(verificationPath, verificationJson, 'utf8');
  const verificationSha = crypto.createHash('sha256').update(verificationJson, 'utf8').digest('hex').toLowerCase();
  fs.writeFileSync(`${verificationPath}.sha256`, `${verificationSha}  staged-verification.json\n`, 'utf8');

  return {
    stagedReleaseDir,
    stagedAppDir,
    verificationPath,
    verification,
  };
}

/**
 * P0-03 + P0-05: การตรวจรับรองก่อน Activate ของ Privileged Worker (ห้ามรัน npm/build ใดๆ ทั้งสิ้น)
 */
export function verifyStagedReleaseIntegrity(params: {
  stagedReleaseDir: string;
  policyStatus: ApprovedReleasePolicyStatus;
  approvedReleaseId: string;
}): {
  approvedEntry: ApprovedReleaseEntry;
  verification: StagedVerificationRecord;
  stagedAppDir: string;
} {
  const approvedEntry = verifyApprovedReleaseForUpdate(params.policyStatus, params.approvedReleaseId);
  const resolvedStageDir = path.resolve(params.stagedReleaseDir);
  assertNoReparsePoint(resolvedStageDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  const verificationPath = path.join(resolvedStageDir, 'staged-verification.json');
  const verificationShaPath = `${verificationPath}.sha256`;
  if (!fs.existsSync(verificationPath) || !fs.existsSync(verificationShaPath)) {
    throw makeError('STAGED_VERIFICATION_MISSING', 'STAGED_VERIFICATION_MISSING: ไม่พบ staged-verification.json หรือ .sha256', 403);
  }
  assertNoReparsePoint(verificationPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(verificationShaPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  const rawJson = fs.readFileSync(verificationPath, 'utf8');
  const actualVerificationSha = crypto.createHash('sha256').update(rawJson, 'utf8').digest('hex').toLowerCase();
  const expectedSidecar = fs.readFileSync(verificationShaPath, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() || '';
  if (!SHA256_64_HEX_RE.test(expectedSidecar) || actualVerificationSha !== expectedSidecar) {
    throw makeError(
      'STAGED_VERIFICATION_TAMPERED',
      'STAGED_VERIFICATION_TAMPERED: ค่า SHA-256 ของ staged-verification.json ไม่ตรงกับไฟล์ .sha256',
      403
    );
  }

  const verification = JSON.parse(rawJson) as StagedVerificationRecord;
  if ((verification.builtAsSystem as unknown) === true || /^(SYSTEM|NT AUTHORITY\\SYSTEM)$/i.test(String(verification.builderUsername || ''))) {
    throw makeError('BUILD_AS_SYSTEM_FORBIDDEN', 'BUILD_AS_SYSTEM_FORBIDDEN: ปฏิเสธ Staged Build ที่ระบุตัวตน SYSTEM', 403);
  }
  if (verification.approvedReleaseId !== approvedEntry.id) {
    throw makeError('RELEASE_NOT_APPROVED', 'STAGED_RELEASE_ID_MISMATCH: Release ID ไม่ตรงกับนโยบายที่อนุมัติ', 403);
  }
  if (String(verification.commitSha || '').toLowerCase() !== approvedEntry.commitSha.toLowerCase()) {
    throw makeError('COMMIT_MISMATCH', 'STAGED_COMMIT_MISMATCH: Commit ใน Staging ไม่ตรงกับ approved-releases.json', 403);
  }
  if (String(verification.artifactSha256 || '').toLowerCase() !== approvedEntry.artifactSha256!.toLowerCase()) {
    throw makeError('ARTIFACT_SHA256_MISMATCH', 'STAGED_ARTIFACT_SHA256_MISMATCH: Artifact SHA-256 ใน Staging ไม่ตรงกับ approved-releases.json', 403);
  }
  if (!verification.dbPreflightPassed) {
    throw makeError('DB_PREFLIGHT_FAILED', 'Staged verification reports dbPreflightPassed=false', 409);
  }

  const stagedAppDir = assertPathConfinedInside(resolvedStageDir, path.join(resolvedStageDir, 'app'), 'PATH_TRAVERSAL_BLOCKED');
  if (!fs.existsSync(stagedAppDir)) {
    throw makeError('STAGED_APP_MISSING', 'STAGED_APP_MISSING: ไม่พบโฟลเดอร์ app ภายใน Staging', 404);
  }

  for (const fileEntry of verification.files) {
    const cleanRel = String(fileEntry.relativePath || '').replace(/\\/g, '/');
    if (!cleanRel || cleanRel.startsWith('/') || cleanRel.includes('..')) {
      throw makeError('STAGED_PATH_TRAVERSAL_REJECTED', `Invalid staged relativePath '${cleanRel}'`, 403);
    }
    const targetFile = assertPathConfinedInside(stagedAppDir, path.join(stagedAppDir, cleanRel), 'STAGED_PATH_TRAVERSAL_REJECTED');
    if (!fs.existsSync(targetFile)) {
      throw makeError('STAGED_FILE_MISSING', `STAGED_FILE_MISSING: ขาดไฟล์ ${cleanRel} ใน Staging`, 403);
    }
    const actualHash = computeFileSha256(targetFile);
    if (actualHash !== fileEntry.sha256.toLowerCase()) {
      throw makeError(
        'STAGED_FILE_TAMPERED',
        `STAGED_FILE_TAMPERED: ไฟล์ ${cleanRel} ถูกแก้ไขหลังผ่านขั้นตอน Stage`,
        403
      );
    }
  }

  const manifest = readReleaseManifest(path.join(stagedAppDir, 'release-manifest.json'));
  if (!manifest || manifest.commitSha.toLowerCase() !== approvedEntry.commitSha.toLowerCase()) {
    throw makeError('MANIFEST_COMMIT_MISMATCH', 'release-manifest.json ใน Staging ไม่ตรงกับ commitSha ที่อนุมัติ', 403);
  }
  assertRequiredSourceFilesPresent(stagedAppDir);

  return { approvedEntry, verification, stagedAppDir };
}

function captureProtectedFilesHashes(samAttRootDir: string): Array<{ relPath: string; fullPath: string; sha256: string }> {
  const tracked: Array<{ relPath: string; fullPath: string; sha256: string }> = [];
  for (const rel of ['Config/.env', 'Certs/server.crt', 'Certs/server.key']) {
    const p = path.join(samAttRootDir, rel);
    if (fs.existsSync(p)) {
      tracked.push({ relPath: rel, fullPath: p, sha256: computeFileSha256(p) });
    }
  }
  return tracked;
}

/**
 * P0-01 + P0-02 + P0-05: Activation + Automatic Rollback Controller (Zero npm / zero Active .git)
 */
export async function activateVerifiedReleaseFromStaging(params: {
  samAttRootDir: string;
  activeAppDir: string;
  backupRootDir: string;
  stagedReleaseDir: string;
  policyStatus: ApprovedReleasePolicyStatus;
  approvedReleaseId: string;
  stopService?: () => Promise<void> | void;
  startService?: () => Promise<void> | void;
  healthCheck: (ctx: {
    activeAppDir: string;
    expectedVersion: string;
    expectedCommitSha: string;
  }) => Promise<{ healthy: boolean; reason?: string }>;
}): Promise<ActivationOutcome> {
  const { approvedEntry, verification, stagedAppDir } = verifyStagedReleaseIntegrity({
    stagedReleaseDir: params.stagedReleaseDir,
    policyStatus: params.policyStatus,
    approvedReleaseId: params.approvedReleaseId,
  });

  const protectedBefore = captureProtectedFilesHashes(params.samAttRootDir);
  const resolvedBackupRoot = path.resolve(params.backupRootDir);
  fs.mkdirSync(resolvedBackupRoot, { recursive: true });
  assertNoReparsePoint(resolvedBackupRoot, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  // Create pre-activation snapshot with SHA-256 manifest
  const snapName = `app_snapshot_${Date.now()}`;
  const snapDir = assertPathConfinedInside(resolvedBackupRoot, path.join(resolvedBackupRoot, snapName), 'PATH_TRAVERSAL_BLOCKED');
  const appSnapDir = path.join(snapDir, 'AppSnapshot');
  copyDirectoryTreeClean(params.activeAppDir, appSnapDir);
  const prevManifest = readReleaseManifest(path.join(params.activeAppDir, 'release-manifest.json'));
  const snapFiles = collectDirectoryDigests(appSnapDir);
  fs.writeFileSync(
    path.join(snapDir, 'backup-manifest.json'),
    JSON.stringify(
      {
        snapshotName: snapName,
        createdAt: new Date().toISOString(),
        commitBefore: prevManifest?.commitSha || 'unknown',
        commitHash: prevManifest?.commitSha || 'unknown',
        versionBefore: prevManifest?.version || '2.0.0',
        files: snapFiles,
      },
      null,
      2
    ),
    'utf8'
  );

  try {
    if (params.stopService) {
      await params.stopService();
    }

    syncVerifiedFilesPreservingProtected(stagedAppDir, params.activeAppDir);

    const installedManifest = readReleaseManifest(path.join(params.activeAppDir, 'release-manifest.json'));
    if (!installedManifest || installedManifest.commitSha.toLowerCase() !== approvedEntry.commitSha.toLowerCase()) {
      throw makeError(
        'INSTALLED_COMMIT_MISMATCH',
        `INSTALLED_COMMIT_MISMATCH: Commit หลังติดตั้ง (${installedManifest?.commitSha || 'missing'}) ไม่ตรงกับเป้าหมาย (${approvedEntry.commitSha})`,
        500
      );
    }

    // Verify Config/.env and Certs/* were untouched byte-for-byte
    for (const item of protectedBefore) {
      if (!fs.existsSync(item.fullPath) || computeFileSha256(item.fullPath) !== item.sha256) {
        throw makeError('CONFIG_OR_CERTS_MODIFIED', `Protected file '${item.relPath}' changed during activation`, 500);
      }
    }

    if (params.startService) {
      await params.startService();
    }

    const hc = await params.healthCheck({
      activeAppDir: params.activeAppDir,
      expectedVersion: verification.version,
      expectedCommitSha: approvedEntry.commitSha,
    });
    if (!hc.healthy) {
      throw makeError(
        'POST_DEPLOY_HEALTHCHECK_FAILED',
        `POST_DEPLOY_HEALTHCHECK_FAILED: ${hc.reason || 'Health check failed after activation'}`,
        502
      );
    }

    return {
      ok: true,
      rolledBack: false,
      approvedRelease: approvedEntry,
      backupSnapshotDir: snapDir,
      installedCommitSha: installedManifest.commitSha,
      installedVersion: installedManifest.version,
      preservedFilesVerified: protectedBefore.map((p) => p.relPath),
    };
  } catch (err: unknown) {
    // Automatic rollback preserving Config/.env & Certs/*
    if (params.stopService) {
      try {
        await params.stopService();
      } catch {
        // continue rollback
      }
    }
    syncVerifiedFilesPreservingProtected(appSnapDir, params.activeAppDir);
    for (const item of protectedBefore) {
      if (!fs.existsSync(item.fullPath) || computeFileSha256(item.fullPath) !== item.sha256) {
        throw makeError('CONFIG_OR_CERTS_CORRUPTED_DURING_ROLLBACK', `Protected file '${item.relPath}' altered`, 500);
      }
    }
    if (params.startService) {
      await params.startService();
    }

    const msg = err instanceof Error ? err.message : String(err);
    const wrapped = makeError(
      'ACTIVATION_ROLLED_BACK',
      `ACTIVATION_ROLLED_BACK: ย้อนกลับไปยัง ${prevManifest?.commitSha || 'snapshot'} สำเร็จหลังเกิดข้อผิดพลาด (${msg})`,
      502
    );
    (wrapped as Error & { causeErrorCode?: string; rolledBackToCommit?: string }).causeErrorCode =
      (err as { code?: string })?.code || 'ACTIVATION_FAILED';
    (wrapped as Error & { rolledBackToCommit?: string }).rolledBackToCommit = prevManifest?.commitSha || 'unknown';
    throw wrapped;
  }
}

export function verifyRollbackCandidateAgainstPolicy(params: {
  policyStatus: ApprovedReleasePolicyStatus;
  snapshotDir: string;
  requestedReleaseId?: string | null;
}): { approvedEntry: ApprovedReleaseEntry; snapshotCommit: string } {
  const resolvedSnap = path.resolve(params.snapshotDir);
  assertNoReparsePoint(resolvedSnap, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const manifestPath = fs.existsSync(path.join(resolvedSnap, 'snapshot-manifest.json'))
    ? path.join(resolvedSnap, 'snapshot-manifest.json')
    : path.join(resolvedSnap, 'backup-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw makeError('ROLLBACK_MANIFEST_MISSING', `ROLLBACK_MANIFEST_MISSING: ไม่พบ manifest ใน '${resolvedSnap}'`, 400);
  }
  assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
  const snapCommit = String(m.commitBefore || m.commitHash || '').trim().toLowerCase();
  const approvedEntry = verifyApprovedRollbackTarget(params.policyStatus, snapCommit, params.requestedReleaseId);
  return { approvedEntry, snapshotCommit: snapCommit };
}
