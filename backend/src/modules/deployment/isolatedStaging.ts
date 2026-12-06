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

export interface ArchiveEntryMetadata {
  entryName: string;
  compressedBytes?: number;
  uncompressedBytes?: number;
  isSymbolicLink?: boolean;
  isReparsePoint?: boolean;
}

export interface ArchiveSafetyLimits {
  maxEntryCount?: number;
  maxTotalUncompressedBytes?: number;
  maxSingleEntryBytes?: number;
  maxCompressionRatio?: number;
}

export const DEFAULT_ARCHIVE_SAFETY_LIMITS: Required<ArchiveSafetyLimits> = {
  maxEntryCount: 10000,
  maxTotalUncompressedBytes: 250 * 1024 * 1024, // 250 MB
  maxSingleEntryBytes: 50 * 1024 * 1024, // 50 MB
  maxCompressionRatio: 100, // 100:1 max compression ratio against zip bombs
};

/**
 * ตรวจสอบรายการไฟล์ภายใน Archive ก่อนแตกไฟล์ (Module 02.2 / HF23-11 / HF23-12):
 * - ป้องกัน ZIP Path Traversal (`../`, `..\`), Absolute Path (`/`, `\`, `C:\`), Null Byte (`\0`)
 * - ป้องกัน Symlink / Reparse Point ภายใน Archive
 * - ป้องกัน Zip Bomb / Archive Resource Exhaustion (จำนวนไฟล์, ขนาดรวม, อัตราส่วนบีบอัด)
 */
export function verifyArchiveEntriesSafety(
  entries: Array<string | ArchiveEntryMetadata>,
  limits?: ArchiveSafetyLimits
): { entryCount: number; totalUncompressedBytes: number } {
  const cfg = { ...DEFAULT_ARCHIVE_SAFETY_LIMITS, ...(limits || {}) };
  if (!Array.isArray(entries) || entries.length === 0) {
    throw makeError('ARCHIVE_EMPTY_OR_INVALID', 'ARCHIVE_EMPTY_OR_INVALID: ไม่พบรายการไฟล์ภายใน Archive', 422);
  }
  if (entries.length > cfg.maxEntryCount) {
    throw makeError(
      'ARCHIVE_RESOURCE_LIMIT_EXCEEDED',
      `ARCHIVE_RESOURCE_LIMIT_EXCEEDED: จำนวนไฟล์ใน Archive (${entries.length}) เกินขีดจำกัดสูงสุด (${cfg.maxEntryCount})`,
      422
    );
  }

  let totalUncompressedBytes = 0;

  for (const rawItem of entries) {
    const item: ArchiveEntryMetadata =
      typeof rawItem === 'string' ? { entryName: rawItem } : rawItem;
    const rawName = String(item.entryName || '');
    if (!rawName || rawName.includes('\0')) {
      throw makeError(
        'ARCHIVE_PATH_TRAVERSAL_REJECTED',
        'ARCHIVE_PATH_TRAVERSAL_REJECTED: พบชื่อไฟล์ว่างหรือมี Null Byte ใน Archive',
        400
      );
    }

    if (item.isSymbolicLink || item.isReparsePoint) {
      throw makeError(
        'SYMLINK_OR_JUNCTION_FORBIDDEN',
        `SYMLINK_OR_JUNCTION_FORBIDDEN: พบ Symlink หรือ Reparse Point ใน Archive (${rawName})`,
        400
      );
    }

    // Reject Windows drive letter / UNC / absolute root paths
    if (/^[a-zA-Z]:/.test(rawName) || rawName.startsWith('/') || rawName.startsWith('\\')) {
      throw makeError(
        'ARCHIVE_PATH_TRAVERSAL_REJECTED',
        `ARCHIVE_PATH_TRAVERSAL_REJECTED: ไม่อนุญาตให้มี Absolute Path ใน Archive (${rawName})`,
        400
      );
    }

    const normalized = rawName.replace(/\\/g, '/');
    const segments = normalized.split('/').filter(Boolean);
    if (segments.some((seg) => seg === '..' || seg === '.')) {
      throw makeError(
        'ARCHIVE_PATH_TRAVERSAL_REJECTED',
        `ARCHIVE_PATH_TRAVERSAL_REJECTED: ตรวจพบ Path Traversal ใน Archive (${rawName})`,
        400
      );
    }

    const uncomp = typeof item.uncompressedBytes === 'number' ? item.uncompressedBytes : 0;
    const comp = typeof item.compressedBytes === 'number' ? item.compressedBytes : 0;
    if (uncomp < 0 || comp < 0) {
      throw makeError('ARCHIVE_EMPTY_OR_INVALID', `Invalid byte size on archive entry '${rawName}'`, 422);
    }
    if (uncomp > cfg.maxSingleEntryBytes) {
      throw makeError(
        'ARCHIVE_RESOURCE_LIMIT_EXCEEDED',
        `ARCHIVE_RESOURCE_LIMIT_EXCEEDED: ไฟล์ '${rawName}' มีขนาดใหญ่เกินขีดจำกัด (${uncomp} > ${cfg.maxSingleEntryBytes})`,
        422
      );
    }
    if (comp > 0 && uncomp > 1024 * 1024 && uncomp / comp > cfg.maxCompressionRatio) {
      throw makeError(
        'ARCHIVE_RESOURCE_LIMIT_EXCEEDED',
        `ARCHIVE_RESOURCE_LIMIT_EXCEEDED: อัตราส่วนการบีบอัดของ '${rawName}' สูงผิดปกติ (Zip Bomb Protection)`,
        422
      );
    }
    totalUncompressedBytes += uncomp;
    if (totalUncompressedBytes > cfg.maxTotalUncompressedBytes) {
      throw makeError(
        'ARCHIVE_RESOURCE_LIMIT_EXCEEDED',
        `ARCHIVE_RESOURCE_LIMIT_EXCEEDED: ขนาดไฟล์รวมหลังคลายการบีบอัดเกินขีดจำกัด (${totalUncompressedBytes} > ${cfg.maxTotalUncompressedBytes})`,
        422
      );
    }
  }

  return { entryCount: entries.length, totalUncompressedBytes };
}

const FORBIDDEN_ARTIFACT_FILE_PATTERNS: RegExp[] = [
  /(^|\/)\.env(\.production|\.local)?$/i,
  /\.(pem|key|pfx|p12)$/i,
  /(^|\/)id_rsa$/i,
];

/**
 * ตรวจสอบว่าในโฟลเดอร์ที่แตกไฟล์ออกมาไม่มีไฟล์ลับหรือสคริปต์อันตรายที่ไม่ได้รับอนุญาต (HF23-10)
 */
export function assertNoForbiddenUnexpectedFilesInSource(
  rootDir: string,
  excludeTopDirs: Set<string> = new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS)
): void {
  const digests = collectDirectoryDigests(rootDir, excludeTopDirs);
  for (const d of digests) {
    if (FORBIDDEN_ARTIFACT_FILE_PATTERNS.some((re) => re.test(d.relativePath))) {
      throw makeError(
        'UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT',
        `UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT: พบไฟล์ต้องห้ามในชุดติดตั้ง (${d.relativePath})`,
        422
      );
    }
  }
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
export async function stageAndVerifyRelease(input: StageReleaseInput & {
  archiveEntries?: Array<string | ArchiveEntryMetadata>;
  archiveLimits?: ArchiveSafetyLimits;
}): Promise<{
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

  // If archive entry metadata list is provided, validate path traversal / reparse / zip bomb rules before extraction
  if (input.archiveEntries) {
    verifyArchiveEntriesSafety(input.archiveEntries, input.archiveLimits);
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
  assertNoForbiddenUnexpectedFilesInSource(stagedAppDir);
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
  assertNoForbiddenUnexpectedFilesInSource(stagedAppDir);
  assertRequiredSourceFilesPresent(stagedAppDir);

  return { approvedEntry, verification, stagedAppDir };
}

/**
 * ตรวจสอบความสมบูรณ์ของ Snapshot สำรองข้อมูลทุกไฟล์เทียบกับ backup-manifest.json / snapshot-manifest.json (Module 05 Stage 05 & Module 07 / HF23-29, HF23-42)
 */
export function verifyBackupSnapshotIntegrity(snapshotDir: string): {
  valid: boolean;
  manifestPath: string;
  appSnapshotDir: string;
  commitSha: string;
  version: string;
  releaseId: string;
  fileCount: number;
  errorCode: string | null;
  errorMessage: string | null;
} {
  const resolvedSnap = path.resolve(snapshotDir);
  try {
    assertNoReparsePoint(resolvedSnap, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const manifestPath = fs.existsSync(path.join(resolvedSnap, 'snapshot-manifest.json'))
      ? path.join(resolvedSnap, 'snapshot-manifest.json')
      : path.join(resolvedSnap, 'backup-manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return {
        valid: false,
        manifestPath,
        appSnapshotDir: path.join(resolvedSnap, 'AppSnapshot'),
        commitSha: 'unknown',
        version: '2.0.0',
        releaseId: 'unknown',
        fileCount: 0,
        errorCode: 'BACKUP_MANIFEST_MISSING',
        errorMessage: `ไม่พบไฟล์ backup-manifest.json หรือ snapshot-manifest.json ใน '${resolvedSnap}'`,
      };
    }
    assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

    const rawManifest = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    const sidecarPath = `${manifestPath}.sha256`;
    if (fs.existsSync(sidecarPath)) {
      assertNoReparsePoint(sidecarPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const expectedSha = fs.readFileSync(sidecarPath, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() || '';
      const actualSha = crypto.createHash('sha256').update(rawManifest, 'utf8').digest('hex').toLowerCase();
      if (!SHA256_64_HEX_RE.test(expectedSha) || actualSha !== expectedSha) {
        return {
          valid: false,
          manifestPath,
          appSnapshotDir: path.join(resolvedSnap, 'AppSnapshot'),
          commitSha: 'unknown',
          version: '2.0.0',
          releaseId: 'unknown',
          fileCount: 0,
          errorCode: 'BACKUP_MANIFEST_TAMPERED',
          errorMessage: 'ค่า SHA-256 ของ backup-manifest.json ไม่ตรงกับไฟล์ .sha256',
        };
      }
    }

    const parsed = JSON.parse(rawManifest) as Record<string, unknown>;
    const appSnapDir = fs.existsSync(path.join(resolvedSnap, 'AppSnapshot'))
      ? path.join(resolvedSnap, 'AppSnapshot')
      : fs.existsSync(path.join(resolvedSnap, 'App'))
        ? path.join(resolvedSnap, 'App')
        : fs.existsSync(path.join(resolvedSnap, 'dist'))
          ? resolvedSnap
          : path.join(resolvedSnap, 'AppSnapshot');
    if (!fs.existsSync(appSnapDir)) {
      return {
        valid: false,
        manifestPath,
        appSnapshotDir: appSnapDir,
        commitSha: String(parsed.commitBefore || parsed.commitHash || 'unknown'),
        version: String(parsed.versionBefore || parsed.version || '2.0.0'),
        releaseId: String(parsed.releaseId || parsed.snapshotName || path.basename(resolvedSnap)),
        fileCount: 0,
        errorCode: 'BACKUP_FILES_MISSING',
        errorMessage: `ไม่พบโฟลเดอร์ AppSnapshot ใน '${resolvedSnap}'`,
      };
    }
    assertNoReparsePoint(appSnapDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

    const files = Array.isArray(parsed.files) ? (parsed.files as Array<Record<string, unknown>>) : [];
    for (const f of files) {
      const rel = String(f.relativePath || f.path || '').replace(/\\/g, '/');
      const expectedSha = String(f.sha256 || '').trim().toLowerCase();
      if (!rel || rel.startsWith('/') || rel.includes('..') || !SHA256_64_HEX_RE.test(expectedSha)) {
        return {
          valid: false,
          manifestPath,
          appSnapshotDir: appSnapDir,
          commitSha: String(parsed.commitBefore || parsed.commitHash || 'unknown'),
          version: String(parsed.versionBefore || parsed.version || '2.0.0'),
          releaseId: String(parsed.releaseId || parsed.snapshotName || path.basename(resolvedSnap)),
          fileCount: files.length,
          errorCode: 'BACKUP_MANIFEST_INVALID_ENTRY',
          errorMessage: `รายการไฟล์ '${rel}' ใน Backup Manifest ไม่ถูกต้อง`,
        };
      }
      const targetFile = assertPathConfinedInside(appSnapDir, path.join(appSnapDir, rel), 'PATH_TRAVERSAL_BLOCKED');
      if (!fs.existsSync(targetFile)) {
        return {
          valid: false,
          manifestPath,
          appSnapshotDir: appSnapDir,
          commitSha: String(parsed.commitBefore || parsed.commitHash || 'unknown'),
          version: String(parsed.versionBefore || parsed.version || '2.0.0'),
          releaseId: String(parsed.releaseId || parsed.snapshotName || path.basename(resolvedSnap)),
          fileCount: files.length,
          errorCode: 'BACKUP_FILE_MISSING',
          errorMessage: `ขาดไฟล์ '${rel}' ใน Snapshot`,
        };
      }
      const actualFileSha = computeFileSha256(targetFile);
      if (actualFileSha !== expectedSha) {
        return {
          valid: false,
          manifestPath,
          appSnapshotDir: appSnapDir,
          commitSha: String(parsed.commitBefore || parsed.commitHash || 'unknown'),
          version: String(parsed.versionBefore || parsed.version || '2.0.0'),
          releaseId: String(parsed.releaseId || parsed.snapshotName || path.basename(resolvedSnap)),
          fileCount: files.length,
          errorCode: 'BACKUP_FILE_CORRUPTED',
          errorMessage: `ไฟล์ '${rel}' ใน Snapshot มีค่า SHA-256 ไม่ตรงกับ Manifest`,
        };
      }
    }

    const snapReleaseManifest = readReleaseManifest(path.join(appSnapDir, 'release-manifest.json'));
    const commitSha = String(
      parsed.commitBefore || parsed.commitHash || snapReleaseManifest?.commitSha || 'unknown'
    ).trim();
    const version = String(
      parsed.versionBefore || parsed.version || snapReleaseManifest?.version || '2.0.0'
    ).trim();
    const releaseId = String(
      parsed.releaseId || snapReleaseManifest?.releaseId || parsed.snapshotName || path.basename(resolvedSnap)
    ).trim();

    return {
      valid: true,
      manifestPath,
      appSnapshotDir: appSnapDir,
      commitSha,
      version,
      releaseId,
      fileCount: files.length,
      errorCode: null,
      errorMessage: null,
    };
  } catch (err: unknown) {
    return {
      valid: false,
      manifestPath: path.join(resolvedSnap, 'backup-manifest.json'),
      appSnapshotDir: path.join(resolvedSnap, 'AppSnapshot'),
      commitSha: 'unknown',
      version: '2.0.0',
      releaseId: 'unknown',
      fileCount: 0,
      errorCode: (err as { code?: string })?.code || 'BACKUP_VERIFICATION_FAILED',
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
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

const MAX_CONSECUTIVE_ACTIVATION_FAILURES_PER_COMMIT = 2;

function resolveActivationAttemptLedgerPath(backupRootDir: string): string {
  return path.join(path.resolve(backupRootDir), 'activation_attempt_ledger.json');
}

export function recordActivationFailureAttempt(backupRootDir: string, targetCommitSha: string, outcomeCode: string): number {
  const filePath = resolveActivationAttemptLedgerPath(backupRootDir);
  const key = targetCommitSha.trim().toLowerCase();
  let data: Record<string, { consecutiveFailures: number; lastFailedAt: string; lastOutcomeCode: string }> = {};
  try {
    if (fs.existsSync(filePath)) {
      data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch {
    data = {};
  }
  const prev = data[key]?.consecutiveFailures || 0;
  const next = prev + 1;
  data[key] = {
    consecutiveFailures: next,
    lastFailedAt: new Date().toISOString(),
    lastOutcomeCode: outcomeCode,
  };
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch {
    // ignore write error
  }
  return next;
}

export function clearActivationFailureAttempts(backupRootDir: string, targetCommitSha: string): void {
  const filePath = resolveActivationAttemptLedgerPath(backupRootDir);
  const key = targetCommitSha.trim().toLowerCase();
  try {
    if (!fs.existsSync(filePath)) return;
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (data && typeof data === 'object' && key in data) {
      delete data[key];
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
    }
  } catch {
    // ignore
  }
}

export function assertNoInfiniteUpdateRollbackLoop(
  backupRootDir: string,
  targetCommitSha: string,
  maxAttempts = MAX_CONSECUTIVE_ACTIVATION_FAILURES_PER_COMMIT
): void {
  const filePath = resolveActivationAttemptLedgerPath(backupRootDir);
  const key = targetCommitSha.trim().toLowerCase();
  try {
    if (!fs.existsSync(filePath)) return;
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<
      string,
      { consecutiveFailures?: number; lastOutcomeCode?: string }
    >;
    const count = Number(data?.[key]?.consecutiveFailures || 0);
    if (count >= maxAttempts) {
      throw makeError(
        'UPDATE_ROLLBACK_LOOP_BLOCKED',
        `UPDATE_ROLLBACK_LOOP_BLOCKED: รุ่นเป้าหมาย '${key.slice(0, 12)}' ล้มเหลวและย้อนกลับติดต่อกัน ${count} ครั้ง ระบบระงับการอัปเดตซ้ำอัตโนมัติเพื่อป้องกัน Infinite Update-Rollback Loop`,
        409
      );
    }
  } catch (err) {
    if ((err as { code?: string })?.code === 'UPDATE_ROLLBACK_LOOP_BLOCKED') throw err;
  }
}

/**
 * P0-01 + P0-02 + P0-05 + HF23 Module 05/06: Activation + Automatic Rollback Controller (Zero npm / zero Active .git)
 */
export async function activateVerifiedReleaseFromStaging(params: {
  samAttRootDir: string;
  activeAppDir: string;
  backupRootDir: string;
  stagedReleaseDir: string;
  policyStatus: ApprovedReleasePolicyStatus;
  approvedReleaseId: string;
  maxConsecutiveFailures?: number;
  corruptBackupAfterCreationForTest?: (snapDir: string) => void;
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

  const resolvedBackupRoot = path.resolve(params.backupRootDir);
  fs.mkdirSync(resolvedBackupRoot, { recursive: true });
  assertNoReparsePoint(resolvedBackupRoot, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  // Loop protection: prevent repeated update -> rollback loops on a broken target commit (HF23-40)
  assertNoInfiniteUpdateRollbackLoop(
    resolvedBackupRoot,
    approvedEntry.commitSha,
    params.maxConsecutiveFailures ?? MAX_CONSECUTIVE_ACTIVATION_FAILURES_PER_COMMIT
  );

  const protectedBefore = captureProtectedFilesHashes(params.samAttRootDir);

  // Preserve previous last_known_good.json before creating new pre-activation snapshot (HF23-31, HF23-39)
  const lkgPath = path.join(resolvedBackupRoot, 'last_known_good.json');
  const previousLkgRaw = fs.existsSync(lkgPath) ? fs.readFileSync(lkgPath, 'utf8') : null;

  // Stage 05: Create pre-activation snapshot with SHA-256 manifest + sidecar verification BEFORE stopping service (HF23-29)
  const snapName = `app_snapshot_${Date.now()}`;
  const snapDir = assertPathConfinedInside(resolvedBackupRoot, path.join(resolvedBackupRoot, snapName), 'PATH_TRAVERSAL_BLOCKED');
  const appSnapDir = path.join(snapDir, 'AppSnapshot');
  copyDirectoryTreeClean(params.activeAppDir, appSnapDir);
  const prevManifest = readReleaseManifest(path.join(params.activeAppDir, 'release-manifest.json'));
  const snapFiles = collectDirectoryDigests(appSnapDir);
  const manifestObj = {
    schemaVersion: 1,
    snapshotName: snapName,
    createdAt: new Date().toISOString(),
    releaseId: prevManifest?.releaseId || `v${prevManifest?.version || '2.0.0'}-${(prevManifest?.commitSha || 'unknown').slice(0, 8)}`,
    commitBefore: prevManifest?.commitSha || 'unknown',
    commitHash: prevManifest?.commitSha || 'unknown',
    versionBefore: prevManifest?.version || '2.0.0',
    fileCount: snapFiles.length,
    files: snapFiles,
  };
  const manifestJson = JSON.stringify(manifestObj, null, 2) + '\n';
  const manifestPath = path.join(snapDir, 'backup-manifest.json');
  fs.writeFileSync(manifestPath, manifestJson, 'utf8');
  const manifestSha = crypto.createHash('sha256').update(manifestJson, 'utf8').digest('hex').toLowerCase();
  fs.writeFileSync(`${manifestPath}.sha256`, `${manifestSha}  backup-manifest.json\n`, 'utf8');

  if (params.corruptBackupAfterCreationForTest) {
    params.corruptBackupAfterCreationForTest(snapDir);
  }

  // Verify pre-activation backup integrity before stopping service (Stage 05 Fail-Closed)
  const preActivationCheck = verifyBackupSnapshotIntegrity(snapDir);
  if (!preActivationCheck.valid) {
    throw makeError(
      'PRE_ACTIVATION_BACKUP_INVALID',
      `PRE_ACTIVATION_BACKUP_INVALID: การตรวจสอบความสมบูรณ์ของ Backup ก่อนอัปเดตล้มเหลว (${preActivationCheck.errorCode}: ${preActivationCheck.errorMessage})`,
      500
    );
  }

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

    // Update last_known_good.json only AFTER post-activation health check passes
    clearActivationFailureAttempts(resolvedBackupRoot, approvedEntry.commitSha);
    fs.writeFileSync(
      lkgPath,
      JSON.stringify(
        {
          snapshotName: snapName,
          snapshotDir: snapDir,
          commitSha: prevManifest?.commitSha || 'unknown',
          version: prevManifest?.version || '2.0.0',
          releaseId: manifestObj.releaseId,
          recordedAt: new Date().toISOString(),
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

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
    // Restore previous last_known_good.json so failed release never overwrites LKG (HF23-39)
    if (previousLkgRaw !== null) {
      try {
        fs.writeFileSync(lkgPath, previousLkgRaw, 'utf8');
      } catch {
        // ignore
      }
    }

    // Automatic rollback preserving Config/.env & Certs/* (Module 06)
    try {
      if (params.stopService) {
        try {
          await params.stopService();
        } catch {
          // continue rollback
        }
      }

      const snapCheckBeforeRestore = verifyBackupSnapshotIntegrity(snapDir);
      if (!snapCheckBeforeRestore.valid) {
        throw makeError(
          'ROLLBACK_SNAPSHOT_CORRUPTED',
          `ROLLBACK_SNAPSHOT_CORRUPTED: Snapshot สำหรับย้อนกลับอัตโนมัติเสียหาย (${snapCheckBeforeRestore.errorMessage})`,
          500
        );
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
      recordActivationFailureAttempt(resolvedBackupRoot, approvedEntry.commitSha, 'UPDATE_FAILED_ROLLBACK_SUCCESS');
      const wrapped = makeError(
        'ACTIVATION_ROLLED_BACK',
        `UPDATE_FAILED_ROLLBACK_SUCCESS: ACTIVATION_ROLLED_BACK: ย้อนกลับไปยัง ${prevManifest?.commitSha || 'snapshot'} สำเร็จหลังเกิดข้อผิดพลาด (${msg})`,
        502
      );
      (
        wrapped as Error & {
          causeErrorCode?: string;
          rolledBackToCommit?: string;
          outcomeCode?: string;
          rolledBack?: boolean;
        }
      ).causeErrorCode = (err as { code?: string })?.code || 'ACTIVATION_FAILED';
      (wrapped as Error & { rolledBackToCommit?: string }).rolledBackToCommit = prevManifest?.commitSha || 'unknown';
      (wrapped as Error & { outcomeCode?: string }).outcomeCode = 'UPDATE_FAILED_ROLLBACK_SUCCESS';
      (wrapped as Error & { rolledBack?: boolean }).rolledBack = true;
      throw wrapped;
    } catch (rbErr: unknown) {
      if ((rbErr as { code?: string })?.code === 'ACTIVATION_ROLLED_BACK') {
        throw rbErr;
      }
      recordActivationFailureAttempt(resolvedBackupRoot, approvedEntry.commitSha, 'RECOVERY_REQUIRED');
      const origMsg = err instanceof Error ? err.message : String(err);
      const rbMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
      const fatal = makeError(
        'RECOVERY_REQUIRED',
        `RECOVERY_REQUIRED: การอัปเดตล้มเหลว (${origMsg}) และการย้อนกลับอัตโนมัติล้มเหลว (${rbMsg}) กรุณาดำเนินการกู้คืนด้วย Rollback.bat ตามคู่มือ Disaster Recovery`,
        500
      );
      (fatal as Error & { outcomeCode?: string; rolledBack?: boolean; causeErrorCode?: string }).outcomeCode =
        'RECOVERY_REQUIRED';
      (fatal as Error & { rolledBack?: boolean }).rolledBack = false;
      (fatal as Error & { causeErrorCode?: string }).causeErrorCode =
        (err as { code?: string })?.code || 'ACTIVATION_FAILED';
      throw fatal;
    }
  }
}

const KNOWN_PRE_HF24_LEGACY_COMMITS = new Set([
  '7297ce867133bef666ff338a50318c9b7d1efa3b',
  '47d25d09755d508c5165796bdcc4493d18414dd5',
]);

const SCANNER_TIME_CAPABLE_MARKER_PATHS = [
  'ScannerReader/ScannerTimeCli.manifest.json',
  'ScannerReader/ScannerTimeCli.exe',
  'ScannerReader/ScannerTimeCli.dll',
  'ScannerReader/ScannerTimeCli.deps.json',
  'ScannerReader/ScannerTimeCli.runtimeconfig.json',
  'ScannerTimeCli/Program.cs',
  'ScannerTimeCli/ScannerTimeCli.csproj',
  'backend/src/modules/scanners/timeService.ts',
  'frontend/src/components/scanners/ScannerTimeManagementPanel.tsx',
] as const;

/**
 * Module 04 (HF242-R04 — P0):
 * Classify a snapshot or application directory into:
 * - LEGACY_PRE_SCANNER_TIME
 * - SCANNER_TIME_CAPABLE
 * - UNKNOWN_OR_UNTRUSTED
 *
 * CRITICAL SECURITY RULE:
 * Never classify a release as LEGACY_PRE_SCANNER_TIME solely because ScannerTimeCli.manifest.json is missing!
 * If any ScannerTimeCli.* file, timeService.ts, or ScannerTimeManagementPanel.tsx exists on disk or in the verified
 * backup-manifest.json file list, or if version/releaseId/policy indicates HF24+ (v2.1.16+), it MUST be classified
 * as SCANNER_TIME_CAPABLE and require full ScannerTimeCli manifest + win-x86 PE + SHA-256 verification.
 */
export function classifyReleaseScannerTimeCapability(params: {
  snapshotDir?: string;
  appDir?: string;
  policyStatus?: ApprovedReleasePolicyStatus;
  approvedEntry?: ApprovedReleaseEntry | null;
}): {
  ok: boolean;
  classification: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  reasonCode: string;
  commitSha: string;
  version: string;
  releaseId: string;
  message: string;
} {
  let targetAppDir = params.appDir ? path.resolve(params.appDir) : '';
  let manifestParsed: Record<string, unknown> | null = null;

  if (params.snapshotDir) {
    const resolvedSnap = path.resolve(params.snapshotDir);
    if (!fs.existsSync(resolvedSnap) || !fs.statSync(resolvedSnap).isDirectory()) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'SNAPSHOT_DIR_NOT_FOUND',
        commitSha: '',
        version: '',
        releaseId: '',
        message: `Snapshot directory '${resolvedSnap}' does not exist.`,
      };
    }
    assertNoReparsePoint(resolvedSnap, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const candAppSnap = fs.existsSync(path.join(resolvedSnap, 'AppSnapshot'))
      ? path.join(resolvedSnap, 'AppSnapshot')
      : fs.existsSync(path.join(resolvedSnap, 'App'))
        ? path.join(resolvedSnap, 'App')
        : resolvedSnap;
    if (!targetAppDir) {
      targetAppDir = candAppSnap;
    }

    const manifestPath = fs.existsSync(path.join(resolvedSnap, 'snapshot-manifest.json'))
      ? path.join(resolvedSnap, 'snapshot-manifest.json')
      : path.join(resolvedSnap, 'backup-manifest.json');
    const sidecarPath = `${manifestPath}.sha256`;

    if (!fs.existsSync(manifestPath)) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'BACKUP_MANIFEST_OR_CHECKSUM_MISSING',
        commitSha: '',
        version: '',
        releaseId: '',
        message: `Snapshot '${resolvedSnap}' is missing backup-manifest.json or snapshot-manifest.json.`,
      };
    }
    assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const rawManifest = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');

    if (fs.existsSync(sidecarPath)) {
      assertNoReparsePoint(sidecarPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const expectedSha = fs.readFileSync(sidecarPath, 'utf8').trim().split(/\s+/)[0]?.toLowerCase() || '';
      const actualSha = crypto.createHash('sha256').update(rawManifest, 'utf8').digest('hex').toLowerCase();
      if (!SHA256_64_HEX_RE.test(expectedSha) || actualSha !== expectedSha) {
        return {
          ok: false,
          classification: 'UNKNOWN_OR_UNTRUSTED',
          reasonCode: 'SNAPSHOT_MANIFEST_CHECKSUM_MISMATCH',
          commitSha: '',
          version: '',
          releaseId: '',
          message: 'backup-manifest.json SHA-256 sidecar verification failed.',
        };
      }
    }
    try {
      manifestParsed = JSON.parse(rawManifest) as Record<string, unknown>;
    } catch {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'INVALID_SNAPSHOT_MANIFEST_JSON',
        commitSha: '',
        version: '',
        releaseId: '',
        message: 'Failed to parse backup-manifest.json.',
      };
    }
  }

  if (!targetAppDir || !fs.existsSync(targetAppDir) || !fs.statSync(targetAppDir).isDirectory()) {
    return {
      ok: false,
      classification: 'UNKNOWN_OR_UNTRUSTED',
      reasonCode: 'APP_DIRECTORY_MISSING',
      commitSha: '',
      version: '',
      releaseId: '',
      message: `Target application directory '${targetAppDir}' does not exist.`,
    };
  }
  assertNoReparsePoint(targetAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  let commitSha = '';
  let version = '';
  let releaseId = '';

  if (manifestParsed) {
    const rawSha = typeof manifestParsed.commitSha === 'string' ? manifestParsed.commitSha.trim().toLowerCase() : '';
    const rawHash = typeof manifestParsed.commitHash === 'string' ? manifestParsed.commitHash.trim().toLowerCase() : '';
    const rawBefore = typeof manifestParsed.commitBefore === 'string' ? manifestParsed.commitBefore.trim().toLowerCase() : '';
    if (rawSha && rawHash && rawSha !== rawHash) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'CONFLICTING_COMMIT_METADATA',
        commitSha: '',
        version: '',
        releaseId: '',
        message: `Conflicting commitSha '${rawSha}' and commitHash '${rawHash}' in backup-manifest.json.`,
      };
    }
    commitSha = rawSha || rawHash || rawBefore;
    version = String(manifestParsed.version || manifestParsed.versionBefore || '').trim();
    releaseId = String(manifestParsed.releaseId || manifestParsed.snapshotName || '').trim();
  }

  const embeddedManifest = readReleaseManifest(path.join(targetAppDir, 'release-manifest.json'));
  if (embeddedManifest) {
    const embSha = String(embeddedManifest.commitSha || '').trim().toLowerCase();
    if (commitSha && embSha && COMMIT_40_HEX_RE.test(commitSha) && COMMIT_40_HEX_RE.test(embSha) && commitSha !== embSha) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'SNAPSHOT_IDENTITY_MISMATCH',
        commitSha,
        version,
        releaseId,
        message: `Snapshot manifest commit '${commitSha}' conflicts with embedded release-manifest.json commit '${embSha}'.`,
      };
    }
    if (!commitSha && embSha) commitSha = embSha;
    if (!version && embeddedManifest.version) version = embeddedManifest.version;
    if (!releaseId && embeddedManifest.releaseId) releaseId = embeddedManifest.releaseId;
  }

  if (!COMMIT_40_HEX_RE.test(commitSha)) {
    return {
      ok: false,
      classification: 'UNKNOWN_OR_UNTRUSTED',
      reasonCode: 'UNVERIFIED_RELEASE_COMMIT',
      commitSha: '',
      version,
      releaseId,
      message: 'Cannot classify release capability without a verified 40-hex commit SHA.',
    };
  }

  let matchedApproved = params.approvedEntry || null;
  if (!matchedApproved && params.policyStatus?.policyValid) {
    matchedApproved =
      params.policyStatus.policy.approvedReleases.find((r) => r.commitSha.toLowerCase() === commitSha) || null;
  }
  if (matchedApproved) {
    if (!version) version = matchedApproved.version;
    if (!releaseId) releaseId = matchedApproved.id;
  }

  const hasMarkerOnDisk = SCANNER_TIME_CAPABLE_MARKER_PATHS.some((rel) =>
    fs.existsSync(path.join(targetAppDir, ...rel.split('/')))
  );

  let hasMarkerInManifest = false;
  if (manifestParsed && Array.isArray(manifestParsed.files)) {
    for (const f of manifestParsed.files as Array<Record<string, unknown>>) {
      const rel = String(f.relativePath || f.path || '').replace(/\\/g, '/');
      if (/(ScannerTimeCli|scanners\/timeService\.ts|ScannerTimeManagementPanel\.tsx)/i.test(rel)) {
        hasMarkerInManifest = true;
        break;
      }
    }
  }

  let isModernVersionOrId = /(hf24|hotfix[-_]?24|2\.1\.(1[6-9]|[2-9]\d))/i.test(releaseId);
  const verMatch = /^2\.1\.(\d+)/.exec(version);
  if (verMatch && Number(verMatch[1]) >= 16) {
    isModernVersionOrId = true;
  }

  if (
    hasMarkerOnDisk ||
    hasMarkerInManifest ||
    isModernVersionOrId ||
    matchedApproved?.releaseCapability === 'SCANNER_TIME_CAPABLE'
  ) {
    return {
      ok: true,
      classification: 'SCANNER_TIME_CAPABLE',
      reasonCode: 'SCANNER_TIME_CAPABLE_VERIFIED',
      commitSha,
      version,
      releaseId,
      message: 'Release is classified as SCANNER_TIME_CAPABLE.',
    };
  }

  const hasCoreAppFiles =
    (fs.existsSync(path.join(targetAppDir, 'package.json')) && fs.existsSync(path.join(targetAppDir, 'server.ts'))) ||
    fs.existsSync(path.join(targetAppDir, 'dist'));
  const hasVerifiedManifestFiles = Boolean(
    manifestParsed && (Array.isArray(manifestParsed.files) ? manifestParsed.files.length > 0 : Boolean(manifestParsed.commitBefore || manifestParsed.commitHash))
  );
  const isKnownPreHf24 = KNOWN_PRE_HF24_LEGACY_COMMITS.has(commitSha);

  if (
    hasCoreAppFiles &&
    (hasVerifiedManifestFiles || isKnownPreHf24 || matchedApproved !== null)
  ) {
    return {
      ok: true,
      classification: 'LEGACY_PRE_SCANNER_TIME',
      reasonCode: 'LEGACY_PRE_SCANNER_TIME_VERIFIED',
      commitSha,
      version,
      releaseId,
      message: 'Release is a verified pre-HF24 legacy release (LEGACY_PRE_SCANNER_TIME).',
    };
  }

  return {
    ok: false,
    classification: 'UNKNOWN_OR_UNTRUSTED',
    reasonCode: 'UNTRUSTED_OR_UNCLASSIFIED_RELEASE',
    commitSha,
    version,
    releaseId,
    message: 'Release could not be authoritatively classified as SCANNER_TIME_CAPABLE or LEGACY_PRE_SCANNER_TIME.',
  };
}

function assertPe32X86Executable(filePath: string, errorCode: string): void {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 256 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
    throw makeError(errorCode, `${errorCode}: '${filePath}' is not a valid PE executable (missing MZ header).`, 422);
  }
  const peOffset = buf.readInt32LE(0x3c);
  if (peOffset < 0 || peOffset + 6 > buf.length) {
    throw makeError(errorCode, `${errorCode}: '${filePath}' has an invalid PE header offset.`, 422);
  }
  if (buf[peOffset] !== 0x50 || buf[peOffset + 1] !== 0x45 || buf[peOffset + 2] !== 0x00 || buf[peOffset + 3] !== 0x00) {
    throw makeError(errorCode, `${errorCode}: '${filePath}' is missing PE\\0\\0 signature.`, 422);
  }
  const machine = buf.readUInt16LE(peOffset + 4);
  if (machine !== 0x014c) {
    throw makeError(
      errorCode,
      `${errorCode}: '${filePath}' is not a 32-bit x86 executable (expected 0x014C, got 0x${machine.toString(16).toUpperCase()}).`,
      422
    );
  }
}

export function verifyScannerTimeCliArtifactsForRelease(
  appDir: string,
  releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED',
  errorCode = 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
): void {
  if (releaseCapability === 'UNKNOWN_OR_UNTRUSTED') {
    throw makeError(errorCode, `${errorCode}: Cannot verify scanner artifacts for UNKNOWN_OR_UNTRUSTED release.`, 403);
  }
  const resolvedAppDir = path.resolve(appDir);
  assertNoReparsePoint(resolvedAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const scannerReaderDir = path.join(resolvedAppDir, 'ScannerReader');

  if (releaseCapability === 'LEGACY_PRE_SCANNER_TIME') {
    for (const rel of [
      'ScannerReader/ScannerTimeCli.manifest.json',
      'ScannerReader/ScannerTimeCli.exe',
      'ScannerReader/ScannerTimeCli.dll',
      'ScannerReader/ScannerTimeCli.deps.json',
      'ScannerReader/ScannerTimeCli.runtimeconfig.json',
    ]) {
      if (fs.existsSync(path.join(resolvedAppDir, ...rel.split('/')))) {
        throw makeError(
          errorCode,
          `${errorCode}: Release classified as LEGACY_PRE_SCANNER_TIME contains unexpected partial artifact '${rel}'.`,
          422
        );
      }
    }
    const syncExe = path.join(scannerReaderDir, 'ScannerSyncCli.exe');
    if (fs.existsSync(syncExe)) {
      assertPe32X86Executable(syncExe, errorCode);
    }
    return;
  }

  // SCANNER_TIME_CAPABLE: require full ScannerTimeCli.manifest.json + 4 files + SHA-256 + 32-bit x86 PE header
  const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw makeError(
      errorCode,
      `${errorCode}: Missing ScannerTimeCli.manifest.json in SCANNER_TIME_CAPABLE release '${resolvedAppDir}'.`,
      422
    );
  }
  assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  let manifest: {
    targetArchitecture?: string;
    runtimeIdentifier?: string;
    peMachineTypeHex?: string;
    peMachineType?: string;
    files?: Record<string, { sha256?: string; sizeBytes?: number }>;
    runtimeArtifacts?: Record<string, { sha256?: string; sizeBytes?: number }>;
  };
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw makeError(errorCode, `${errorCode}: Invalid JSON in ScannerTimeCli.manifest.json (${String(err)})`, 422);
  }
  const arch = manifest.targetArchitecture || manifest.runtimeIdentifier || '';
  const peHex = (manifest.peMachineTypeHex || manifest.peMachineType || '').toUpperCase();
  const filesMap = manifest.files || manifest.runtimeArtifacts;
  if (arch !== 'win-x86' || peHex !== '0X014C' || !filesMap) {
    throw makeError(errorCode, `${errorCode}: ScannerTimeCli.manifest.json has invalid architecture or missing files map.`, 422);
  }

  for (const reqFile of [
    'ScannerTimeCli.exe',
    'ScannerTimeCli.dll',
    'ScannerTimeCli.deps.json',
    'ScannerTimeCli.runtimeconfig.json',
  ]) {
    const entry = filesMap[reqFile];
    if (!entry || !entry.sha256 || !SHA256_64_HEX_RE.test(entry.sha256)) {
      throw makeError(errorCode, `${errorCode}: Manifest missing valid SHA-256 entry for '${reqFile}'.`, 422);
    }
    const fullFile = path.join(scannerReaderDir, reqFile);
    if (!fs.existsSync(fullFile)) {
      throw makeError(errorCode, `${errorCode}: Required ScannerTimeCli artifact '${reqFile}' is missing.`, 422);
    }
    const actualSha = computeFileSha256(fullFile);
    if (actualSha !== entry.sha256.toLowerCase()) {
      throw makeError(
        errorCode,
        `${errorCode}: SHA-256 mismatch on '${reqFile}' (expected ${entry.sha256}, got ${actualSha}).`,
        422
      );
    }
  }
  assertPe32X86Executable(path.join(scannerReaderDir, 'ScannerTimeCli.exe'), errorCode);
  const syncExe = path.join(scannerReaderDir, 'ScannerSyncCli.exe');
  if (fs.existsSync(syncExe)) {
    assertPe32X86Executable(syncExe, errorCode);
  }
}

export function verifyRollbackDatabaseCompatibility(params: {
  releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  appliedSchemaVersions?: string[];
  minSchemaVersion?: string;
  targetSnapshotAppDir?: string;
  activeAppDir?: string;
  requireDatabaseVerification?: boolean;
}): {
  ok: true;
  releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  maxBackwardCompatibleMigration: string;
} {
  if (params.releaseCapability === 'UNKNOWN_OR_UNTRUSTED') {
    throw makeError(
      'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
      'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED: Cannot verify database compatibility for an UNKNOWN_OR_UNTRUSTED release.',
      409
    );
  }

  if (
    params.requireDatabaseVerification &&
    (!params.appliedSchemaVersions || params.appliedSchemaVersions.length === 0)
  ) {
    throw makeError(
      'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
      'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED: Database schema state could not be verified prior to rollback.',
      409
    );
  }

  let maxKnownBackwardCompatible = 7; // Migration 007 is additive and backward-compatible with HF20..HF24.3
  if (params.targetSnapshotAppDir) {
    const migDir = path.join(params.targetSnapshotAppDir, 'database', 'migrations');
    if (fs.existsSync(migDir)) {
      for (const f of fs.readdirSync(migDir)) {
        const m = /^(\d+)_/.exec(f);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > maxKnownBackwardCompatible) {
            maxKnownBackwardCompatible = n;
          }
        }
      }
    }
  }

  if (params.activeAppDir) {
    const activeMigDir = path.join(params.activeAppDir, 'database', 'migrations');
    if (fs.existsSync(activeMigDir)) {
      for (const f of fs.readdirSync(activeMigDir)) {
        const m = /^(\d+)_/.exec(f);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > maxKnownBackwardCompatible) {
            throw makeError(
              'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
              `ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED: Active application contains forward migration '${f}' (version ${n} > ${maxKnownBackwardCompatible}) incompatible with rollback target.`,
              409
            );
          }
        }
      }
    }
  }

  if (params.appliedSchemaVersions && params.appliedSchemaVersions.length > 0) {
    for (const vStr of params.appliedSchemaVersions) {
      const digits = String(vStr || '').replace(/\D+/g, '');
      const n = Number(digits);
      if (!digits || !Number.isFinite(n) || n <= 0) {
        throw makeError(
          'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
          `ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED: Unrecognized applied schema version '${vStr}'.`,
          409
        );
      }
      if (n > maxKnownBackwardCompatible) {
        throw makeError(
          'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED',
          `ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED: Database has applied schema version '${vStr}' (${n} > max backward-compatible ${maxKnownBackwardCompatible}) which is incompatible with ${params.releaseCapability}.`,
          409
        );
      }
    }
    if (params.minSchemaVersion && !compareSchemaVersions(params.appliedSchemaVersions, params.minSchemaVersion)) {
      throw makeError(
        'ROLLBACK_DB_INCOMPATIBLE',
        `ROLLBACK_DB_INCOMPATIBLE: Snapshot requires minSchemaVersion ${params.minSchemaVersion} which is not satisfied by current database.`,
        409
      );
    }
  }

  return {
    ok: true,
    releaseCapability: params.releaseCapability,
    maxBackwardCompatibleMigration: String(maxKnownBackwardCompatible).padStart(3, '0'),
  };
}

export function verifyRollbackCandidateAgainstPolicy(params: {
  policyStatus: ApprovedReleasePolicyStatus;
  snapshotDir: string;
  requestedReleaseId?: string | null;
  appliedSchemaVersions?: string[];
  requireDatabaseVerification?: boolean;
}): {
  approvedEntry: ApprovedReleaseEntry;
  approvedRelease: ApprovedReleaseEntry;
  snapshotCommit: string;
  commitSha: string;
  releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  integrityCheck: ReturnType<typeof verifyBackupSnapshotIntegrity>;
} {
  const resolvedSnap = path.resolve(params.snapshotDir);
  assertNoReparsePoint(resolvedSnap, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const integrityCheck = verifyBackupSnapshotIntegrity(resolvedSnap);
  if (!integrityCheck.valid) {
    throw makeError(
      integrityCheck.errorCode === 'BACKUP_MANIFEST_MISSING' ? 'ROLLBACK_MANIFEST_MISSING' : 'ROLLBACK_SNAPSHOT_CORRUPTED',
      `${integrityCheck.errorCode || 'ROLLBACK_SNAPSHOT_CORRUPTED'}: ${integrityCheck.errorMessage}`,
      400
    );
  }
  const snapCommit = integrityCheck.commitSha.trim().toLowerCase();
  const approvedEntry = verifyApprovedRollbackTarget(params.policyStatus, snapCommit, params.requestedReleaseId);

  const capResult = classifyReleaseScannerTimeCapability({
    snapshotDir: resolvedSnap,
    appDir: integrityCheck.appSnapshotDir,
    policyStatus: params.policyStatus,
    approvedEntry,
  });
  if (!capResult.ok || capResult.classification === 'UNKNOWN_OR_UNTRUSTED') {
    throw makeError(
      'ROLLBACK_SCANNER_ARTIFACT_TAMPERED',
      `ROLLBACK_SCANNER_ARTIFACT_TAMPERED: ${capResult.reasonCode}: ${capResult.message}`,
      403
    );
  }

  verifyScannerTimeCliArtifactsForRelease(
    integrityCheck.appSnapshotDir,
    capResult.classification,
    'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
  );

  verifyRollbackDatabaseCompatibility({
    releaseCapability: capResult.classification,
    appliedSchemaVersions: params.appliedSchemaVersions,
    minSchemaVersion: approvedEntry.minSchemaVersion,
    targetSnapshotAppDir: integrityCheck.appSnapshotDir,
    requireDatabaseVerification: params.requireDatabaseVerification,
  });

  return {
    approvedEntry,
    approvedRelease: approvedEntry,
    snapshotCommit: snapCommit,
    commitSha: snapCommit,
    releaseCapability: capResult.classification,
    integrityCheck,
  };
}


