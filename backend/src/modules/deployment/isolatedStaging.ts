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
import type { BoundForwardAncestryProof } from './releaseSelection.ts';

export interface StagedFileDigest {
  relativePath: string;
  sha256: string;
  sizeBytes: number;
}

export type PackageDeploymentMode =
  | 'SOURCE_BUILD'
  | 'VERIFIED_PREBUILT'
  | 'VERIFIED_SELF_CONTAINED';

export interface PackageModeClassification {
  mode: PackageDeploymentMode;
  prebuilt: boolean;
  selfContained: boolean;
  hasSourceMarkers: boolean;
  commitSha: string | null;
  version: string | null;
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
  packageMode?: PackageDeploymentMode;
  prebuiltVerified?: boolean;
  selfContained?: boolean;
  fileIntegrityManifestVerified?: boolean;
  metadataVerificationMode?: 'MODERN_AUTHORITATIVE' | 'LEGACY_COMPATIBILITY_AUTHORIZED';
  provenanceVerified?: boolean;
  scannerManifestVerified?: boolean;
  ancestryProof?: BoundForwardAncestryProof | null;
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
  requireFrontendBuildMarkers?: boolean;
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

export const PREBUILT_EXCLUDED_STAGE_TOP_DIRS = [
  '.git',
  '.github',
  'Config',
  'Certs',
  'Logs',
  'Tools',
  'tests',
] as const;

export const REQUIRED_PREBUILT_BASE_FILES = [
  'package.json',
  'server.ts',
  'release-manifest.json',
  'approved-releases.json',
  'build-provenance.json',
  'file-integrity-manifest.json',
  'dist/index.html',
  'backend/src/app.ts',
  'backend/src/server.ts',
  'backend/src/config/env.ts',
  'backend/src/config/release.ts',
  'backend/src/database/adapter.ts',
  'backend/src/database/cli-preflight.ts',
  'backend/src/modules/deployment/cli-stage.ts',
  'backend/src/modules/deployment/isolatedStaging.ts',
  'backend/src/modules/deployment/releasePolicy.ts',
  'Config/application.config.example.json',
  'Config/winsw-sam-att.template.xml',
] as const;

export const REQUIRED_SELF_CONTAINED_FILES = [
  'Runtime/Node/node.exe',
  'Runtime/Node/runtime-manifest.json',
  'Service/WinSW/SamAttV2Standalone.exe',
  'dependency-manifest.json',
] as const;

export const REQUIRED_PREBUILT_RUNTIME_MODULES = [
  'dotenv',
  'express',
  'mysql2',
  'tsx',
] as const;

export function extractLocalDistAssetRefs(distIndexHtml: string): string[] {
  const html = String(distIndexHtml || '');
  const refs = new Set<string>();
  const attrRe = /<(?:script|link)\b[^>]*(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(html)) !== null) {
    const rawVal = String(match[1] ?? match[2] ?? '').trim();
    if (!rawVal) continue;
    const lower = rawVal.toLowerCase();
    if (
      lower.startsWith('http://') ||
      lower.startsWith('https://') ||
      lower.startsWith('//') ||
      lower.startsWith('data:') ||
      lower.startsWith('blob:') ||
      lower.startsWith('mailto:') ||
      rawVal.startsWith('#')
    ) {
      continue;
    }
    const cleanTarget = rawVal.split('#')[0].split('?')[0].trim();
    if (!cleanTarget) continue;
    let rel = cleanTarget.replace(/\\/g, '/');
    if (rel.startsWith('/Sam_Att/')) {
      rel = rel.slice('/Sam_Att/'.length);
    } else if (rel.startsWith('./')) {
      rel = rel.slice(2);
    } else if (rel.startsWith('/')) {
      rel = rel.slice(1);
    }
    if (!rel) continue;
    if (
      rel.includes('\0') ||
      rel.split('/').some((seg) => seg === '..' || seg === '.') ||
      /^[a-zA-Z]:/.test(rel)
    ) {
      throw makeError(
        'PREBUILT_DIST_ASSET_MISSING',
        `PREBUILT_DIST_ASSET_MISSING: Unsafe local asset reference '${rawVal}' in dist/index.html`,
        422
      );
    }
    refs.add(rel);
  }
  return Array.from(refs).sort();
}

export function assertDistBundleComplete(rootDir: string): {
  indexHtmlPath: string;
  verifiedAssets: string[];
} {
  const resolvedRoot = path.resolve(rootDir);
  const distDir = assertPathConfinedInside(
    resolvedRoot,
    path.join(resolvedRoot, 'dist'),
    'PREBUILT_DIST_INDEX_MISSING'
  );
  const indexHtmlPath = assertPathConfinedInside(
    distDir,
    path.join(distDir, 'index.html'),
    'PREBUILT_DIST_INDEX_MISSING'
  );
  if (!fs.existsSync(indexHtmlPath)) {
    throw makeError(
      'PREBUILT_DIST_INDEX_MISSING',
      `PREBUILT_DIST_INDEX_MISSING: Missing prebuilt frontend entrypoint 'dist/index.html' in '${rootDir}'`,
      422
    );
  }
  assertNoReparsePoint(distDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(indexHtmlPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const st = fs.lstatSync(indexHtmlPath);
  if (!st.isFile() || st.size <= 0) {
    throw makeError(
      'PREBUILT_DIST_INDEX_MISSING',
      `PREBUILT_DIST_INDEX_MISSING: 'dist/index.html' is empty or not a regular file in '${rootDir}'`,
      422
    );
  }
  const html = fs.readFileSync(indexHtmlPath, 'utf8');
  if (!/(<html|<script|<div)/i.test(html)) {
    throw makeError(
      'PREBUILT_DIST_INDEX_MISSING',
      `PREBUILT_DIST_INDEX_MISSING: 'dist/index.html' does not appear to be valid HTML in '${rootDir}'`,
      422
    );
  }
  const assetRefs = extractLocalDistAssetRefs(html);
  for (const assetRel of assetRefs) {
    const assetPath = assertPathConfinedInside(
      distDir,
      path.join(distDir, ...assetRel.split('/')),
      'PREBUILT_DIST_ASSET_MISSING'
    );
    if (!fs.existsSync(assetPath)) {
      throw makeError(
        'PREBUILT_DIST_ASSET_MISSING',
        `PREBUILT_DIST_ASSET_MISSING: dist/index.html references missing asset '${assetRel}'`,
        422
      );
    }
    assertNoReparsePoint(assetPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const assetSt = fs.lstatSync(assetPath);
    if (!assetSt.isFile() || assetSt.size <= 0) {
      throw makeError(
        'PREBUILT_DIST_ASSET_MISSING',
        `PREBUILT_DIST_ASSET_MISSING: Referenced dist asset '${assetRel}' is empty or not a regular file`,
        422
      );
    }
  }
  return { indexHtmlPath, verifiedAssets: assetRefs };
}

export function verifyFileIntegrityManifest(
  rootDir: string,
  options?: { requireSelfContainedEntries?: boolean }
): { fileCount: number; verifiedPaths: string[] } {
  const resolvedRoot = path.resolve(rootDir);
  const manifestPath = assertPathConfinedInside(
    resolvedRoot,
    path.join(resolvedRoot, 'file-integrity-manifest.json'),
    'INVALID_INTEGRITY_MANIFEST'
  );
  if (!fs.existsSync(manifestPath)) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      `INVALID_INTEGRITY_MANIFEST: Missing file-integrity-manifest.json in '${rootDir}'`,
      422
    );
  }
  assertNoReparsePoint(manifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  let parsed: Record<string, unknown>;
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '');
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error('Root must be JSON object');
    }
    parsed = obj as Record<string, unknown>;
  } catch (err: unknown) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      `INVALID_INTEGRITY_MANIFEST: Malformed file-integrity-manifest.json (${err instanceof Error ? err.message : String(err)})`,
      422
    );
  }
  if (parsed.schemaVersion !== 1 || parsed.algorithm !== 'SHA-256') {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      'INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json must declare schemaVersion=1 and algorithm="SHA-256"',
      422
    );
  }
  const filesObj = parsed.files;
  if (!filesObj || typeof filesObj !== 'object' || Array.isArray(filesObj)) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      'INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json "files" must be a non-empty object',
      422
    );
  }
  const entries = Object.entries(filesObj as Record<string, unknown>);
  if (entries.length === 0) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      'INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json contains zero file entries',
      422
    );
  }
  if (typeof parsed.fileCount === 'number' && parsed.fileCount !== entries.length) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      `INVALID_INTEGRITY_MANIFEST: fileCount (${parsed.fileCount}) does not match files entry count (${entries.length})`,
      422
    );
  }

  const entryMap = new Map<string, string>();
  for (const [rawRel, rawHash] of entries) {
    const cleanRel = String(rawRel || '').replace(/\\/g, '/');
    if (
      !cleanRel ||
      cleanRel.includes('\0') ||
      cleanRel.startsWith('/') ||
      /^[a-zA-Z]:/.test(cleanRel) ||
      cleanRel.split('/').some((seg) => seg === '..' || seg === '.')
    ) {
      throw makeError(
        'INVALID_INTEGRITY_MANIFEST',
        `INVALID_INTEGRITY_MANIFEST: Invalid path '${rawRel}' in file-integrity-manifest.json`,
        422
      );
    }
    if (FORBIDDEN_ARTIFACT_FILE_PATTERNS.some((re) => re.test(cleanRel))) {
      throw makeError(
        'UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT',
        `UNEXPECTED_FORBIDDEN_FILE_IN_ARTIFACT: Forbidden secret path '${cleanRel}' listed in file-integrity-manifest.json`,
        422
      );
    }
    const expectedHash = typeof rawHash === 'string' ? rawHash.trim().toLowerCase() : '';
    if (!SHA256_64_HEX_RE.test(expectedHash)) {
      throw makeError(
        'INVALID_INTEGRITY_MANIFEST',
        `INVALID_INTEGRITY_MANIFEST: Invalid SHA-256 digest for '${cleanRel}' in file-integrity-manifest.json`,
        422
      );
    }
    const fullTarget = assertPathConfinedInside(
      resolvedRoot,
      path.join(resolvedRoot, ...cleanRel.split('/')),
      'INVALID_INTEGRITY_MANIFEST'
    );
    if (!fs.existsSync(fullTarget)) {
      throw makeError(
        'PREBUILT_INTEGRITY_HASH_MISMATCH',
        `PREBUILT_INTEGRITY_HASH_MISMATCH: Listed file '${cleanRel}' is missing from '${rootDir}'`,
        403
      );
    }
    const actualHash = computeFileSha256(fullTarget);
    if (actualHash !== expectedHash) {
      throw makeError(
        'PREBUILT_INTEGRITY_HASH_MISMATCH',
        `PREBUILT_INTEGRITY_HASH_MISMATCH: SHA-256 mismatch for '${cleanRel}' (expected ${expectedHash}, got ${actualHash})`,
        403
      );
    }
    entryMap.set(cleanRel, expectedHash);
  }

  const mandatoryEntries = [
    'package.json',
    'server.ts',
    'release-manifest.json',
    'approved-releases.json',
    'build-provenance.json',
    'dist/index.html',
    'Config/application.config.example.json',
    'Config/winsw-sam-att.template.xml',
  ];
  if (options?.requireSelfContainedEntries) {
    mandatoryEntries.push(
      'Runtime/Node/node.exe',
      'Runtime/Node/runtime-manifest.json',
      'Service/WinSW/SamAttV2Standalone.exe',
      'dependency-manifest.json'
    );
  }
  const missingManifestEntries = mandatoryEntries.filter((rel) => !entryMap.has(rel));
  if (missingManifestEntries.length > 0) {
    throw makeError(
      'INVALID_INTEGRITY_MANIFEST',
      `INVALID_INTEGRITY_MANIFEST: file-integrity-manifest.json missing mandatory entries: ${missingManifestEntries.join(', ')}`,
      422
    );
  }

  return {
    fileCount: entries.length,
    verifiedPaths: Array.from(entryMap.keys()),
  };
}

export function verifyPrivateRuntimeManifest(rootDir: string): {
  nodeVersion: string;
  nodeArch: string;
  nodeExeSha256: string;
  winswSha256: string | null;
} {
  const resolvedRoot = path.resolve(rootDir);
  const nodeExePath = path.join(resolvedRoot, 'Runtime', 'Node', 'node.exe');
  const runtimeManifestPath = path.join(resolvedRoot, 'Runtime', 'Node', 'runtime-manifest.json');
  const rootRuntimeManifestPath = path.join(resolvedRoot, 'runtime-manifest.json');
  const winswPath = path.join(resolvedRoot, 'Service', 'WinSW', 'SamAttV2Standalone.exe');

  if (!fs.existsSync(nodeExePath) || !fs.existsSync(runtimeManifestPath) || !fs.existsSync(winswPath)) {
    throw makeError(
      'PRIVATE_RUNTIME_MISSING',
      `PRIVATE_RUNTIME_MISSING: Self-contained package '${rootDir}' is missing Runtime/Node/node.exe, Runtime/Node/runtime-manifest.json, or Service/WinSW/SamAttV2Standalone.exe`,
      422
    );
  }
  assertNoReparsePoint(nodeExePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(runtimeManifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(winswPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  let manifestObj: Record<string, unknown>;
  try {
    const rawBytes = fs.readFileSync(runtimeManifestPath);
    if (rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf) {
      throw new Error('UTF-8 BOM forbidden in runtime-manifest.json');
    }
    const parsed = JSON.parse(rawBytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('runtime-manifest.json must be JSON object');
    }
    manifestObj = parsed as Record<string, unknown>;
  } catch (err: unknown) {
    throw makeError(
      'PRIVATE_RUNTIME_HASH_MISMATCH',
      `PRIVATE_RUNTIME_HASH_MISMATCH: Invalid Runtime/Node/runtime-manifest.json (${err instanceof Error ? err.message : String(err)})`,
      422
    );
  }

  const expectedNodeSha = String(
    manifestObj.nodeExeSha256 || manifestObj.nodeBinarySha256 || ''
  ).trim().toLowerCase();
  if (!SHA256_64_HEX_RE.test(expectedNodeSha)) {
    throw makeError(
      'PRIVATE_RUNTIME_HASH_MISMATCH',
      'PRIVATE_RUNTIME_HASH_MISMATCH: runtime-manifest.json missing valid nodeExeSha256',
      422
    );
  }
  const actualNodeSha = computeFileSha256(nodeExePath);
  if (actualNodeSha !== expectedNodeSha) {
    throw makeError(
      'PRIVATE_RUNTIME_HASH_MISMATCH',
      `PRIVATE_RUNTIME_HASH_MISMATCH: Runtime/Node/node.exe SHA-256 mismatch (expected ${expectedNodeSha}, got ${actualNodeSha})`,
      403
    );
  }

  const verifiedWinswSha = computeFileSha256(winswPath);
  const extractWinswSha = (obj: Record<string, unknown>, label: string): string => {
    const topSha =
      typeof obj.winswSha256 === 'string' && obj.winswSha256.trim()
        ? obj.winswSha256.trim().toLowerCase()
        : '';
    let nestedSha = '';
    if (obj.winsw !== undefined && obj.winsw !== null) {
      if (typeof obj.winsw !== 'object' || Array.isArray(obj.winsw)) {
        throw makeError(
          'PRIVATE_RUNTIME_HASH_MISMATCH',
          `PRIVATE_RUNTIME_HASH_MISMATCH: ${label} has malformed winsw section`,
          422
        );
      }
      const wObj = obj.winsw as Record<string, unknown>;
      nestedSha = typeof wObj.sha256 === 'string' ? wObj.sha256.trim().toLowerCase() : '';
      if (!SHA256_64_HEX_RE.test(nestedSha)) {
        throw makeError(
          'PRIVATE_RUNTIME_HASH_MISMATCH',
          `PRIVATE_RUNTIME_HASH_MISMATCH: ${label} winsw.sha256 missing or invalid 64-hex digest`,
          422
        );
      }
    }
    if (topSha && !SHA256_64_HEX_RE.test(topSha)) {
      throw makeError(
        'PRIVATE_RUNTIME_HASH_MISMATCH',
        `PRIVATE_RUNTIME_HASH_MISMATCH: ${label} winswSha256 is not a valid 64-hex digest`,
        422
      );
    }
    if (topSha && nestedSha && topSha !== nestedSha) {
      throw makeError(
        'PRIVATE_RUNTIME_HASH_MISMATCH',
        `PRIVATE_RUNTIME_HASH_MISMATCH: ${label} winswSha256 (${topSha}) disagrees with winsw.sha256 (${nestedSha})`,
        403
      );
    }
    return nestedSha || topSha;
  };

  const declaredWinswSha = extractWinswSha(manifestObj, 'Runtime/Node/runtime-manifest.json');
  if (declaredWinswSha && verifiedWinswSha !== declaredWinswSha) {
    throw makeError(
      'PRIVATE_RUNTIME_HASH_MISMATCH',
      `PRIVATE_RUNTIME_HASH_MISMATCH: Service/WinSW/SamAttV2Standalone.exe SHA-256 mismatch (expected ${declaredWinswSha}, got ${verifiedWinswSha})`,
      403
    );
  }
  if (fs.existsSync(rootRuntimeManifestPath)) {
    assertNoReparsePoint(rootRuntimeManifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const rootParsed = JSON.parse(fs.readFileSync(rootRuntimeManifestPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const rootNodeSha = String(rootParsed.nodeExeSha256 || rootParsed.nodeBinarySha256 || '').trim().toLowerCase();
    if (rootNodeSha && rootNodeSha !== actualNodeSha) {
      throw makeError(
        'PRIVATE_RUNTIME_HASH_MISMATCH',
        `PRIVATE_RUNTIME_HASH_MISMATCH: Root runtime-manifest.json disagrees with Runtime/Node/node.exe SHA-256`,
        403
      );
    }
    const rootWinswSha = extractWinswSha(rootParsed, 'runtime-manifest.json');
    if (rootWinswSha && rootWinswSha !== verifiedWinswSha) {
      throw makeError(
        'PRIVATE_RUNTIME_HASH_MISMATCH',
        `PRIVATE_RUNTIME_HASH_MISMATCH: Root runtime-manifest.json disagrees with Service/WinSW/SamAttV2Standalone.exe SHA-256`,
        403
      );
    }
  }

  return {
    nodeVersion: String(manifestObj.nodeVersion || ''),
    nodeArch: String(manifestObj.nodeArch || ''),
    nodeExeSha256: actualNodeSha,
    winswSha256: verifiedWinswSha,
  };
}

export function verifyProductionNodeModulesPresent(rootDir: string): { packages: string[] } {
  const resolvedRoot = path.resolve(rootDir);
  const nmDir = path.join(resolvedRoot, 'node_modules');
  if (!fs.existsSync(nmDir)) {
    throw makeError(
      'PREBUILT_RUNTIME_MODULES_MISSING',
      `PREBUILT_RUNTIME_MODULES_MISSING: Missing node_modules directory in self-contained package '${rootDir}'`,
      422
    );
  }
  assertNoReparsePoint(nmDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const verified: string[] = [];
  for (const pkg of REQUIRED_PREBUILT_RUNTIME_MODULES) {
    const pkgJsonPath = path.join(nmDir, pkg, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      throw makeError(
        'PREBUILT_RUNTIME_MODULES_MISSING',
        `PREBUILT_RUNTIME_MODULES_MISSING: Required runtime package '${pkg}' missing in '${nmDir}'`,
        422
      );
    }
    assertNoReparsePoint(pkgJsonPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    verified.push(pkg);
  }
  return { packages: verified };
}

export function classifyAndVerifyPackageMode(params: {
  packageRoot: string;
  expectedCommitSha?: string;
  requireFrontendBuildMarkers?: boolean;
}): PackageModeClassification {
  const resolvedRoot = path.resolve(params.packageRoot);
  if (!fs.existsSync(resolvedRoot)) {
    throw makeError('SOURCE_DIR_MISSING', `SOURCE_DIR_MISSING: Package root '${resolvedRoot}' not found`, 404);
  }
  assertNoReparsePoint(resolvedRoot, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  const releaseManifestPath = path.join(resolvedRoot, 'release-manifest.json');
  let rawReleaseManifest: Record<string, unknown> | null = null;
  if (fs.existsSync(releaseManifestPath)) {
    assertNoReparsePoint(releaseManifestPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    try {
      const parsed = JSON.parse(fs.readFileSync(releaseManifestPath, 'utf8').replace(/^\uFEFF/, ''));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('release-manifest.json must be a JSON object');
      }
      rawReleaseManifest = parsed as Record<string, unknown>;
    } catch (err: unknown) {
      throw makeError(
        'INVALID_RELEASE_MANIFEST',
        `INVALID_RELEASE_MANIFEST: Malformed release-manifest.json in '${resolvedRoot}' (${err instanceof Error ? err.message : String(err)})`,
        422
      );
    }
  }

  const hasViteConfig = fs.existsSync(path.join(resolvedRoot, 'vite.config.ts'));
  const hasRootIndex = fs.existsSync(path.join(resolvedRoot, 'index.html'));
  const hasSourceMarkers = hasViteConfig && hasRootIndex;

  if (rawReleaseManifest && rawReleaseManifest.prebuilt === true) {
    if (rawReleaseManifest.autoUpdate !== false) {
      throw makeError(
        'PREBUILT_AUTO_UPDATE_FORBIDDEN',
        'PREBUILT_AUTO_UPDATE_FORBIDDEN: Prebuilt release-manifest.json must explicitly set autoUpdate=false',
        403
      );
    }
    const manifestCommit = String(rawReleaseManifest.commitSha || '').trim().toLowerCase();
    if (!COMMIT_40_HEX_RE.test(manifestCommit)) {
      throw makeError(
        'COMMIT_MISMATCH',
        'COMMIT_MISMATCH: Prebuilt release-manifest.json missing valid 40-char commitSha',
        422
      );
    }
    if (params.expectedCommitSha && manifestCommit !== params.expectedCommitSha.trim().toLowerCase()) {
      throw makeError(
        'COMMIT_MISMATCH',
        `COMMIT_MISMATCH: Prebuilt release-manifest commitSha '${manifestCommit}' != expected '${params.expectedCommitSha}'`,
        403
      );
    }

    const provenancePath = path.join(resolvedRoot, 'build-provenance.json');
    if (!fs.existsSync(provenancePath)) {
      throw makeError(
        'PROVENANCE_REQUIRED',
        `PROVENANCE_REQUIRED: Prebuilt package '${resolvedRoot}' missing build-provenance.json`,
        422
      );
    }
    assertNoReparsePoint(provenancePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const provObj = JSON.parse(fs.readFileSync(provenancePath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    const provCommit = String(provObj.commitSha || provObj.sourceCommitSha || '').trim().toLowerCase();
    if (
      params.expectedCommitSha &&
      (!COMMIT_40_HEX_RE.test(provCommit) || provCommit !== params.expectedCommitSha.trim().toLowerCase())
    ) {
      throw makeError(
        'PROVENANCE_MISMATCH',
        `PROVENANCE_MISMATCH: build-provenance.json commit '${provCommit}' != expected '${params.expectedCommitSha}'`,
        403
      );
    }

    assertDistBundleComplete(resolvedRoot);

    const hasSelfContainedDirs =
      rawReleaseManifest.selfContained === true ||
      fs.existsSync(path.join(resolvedRoot, 'Runtime', 'Node')) ||
      fs.existsSync(path.join(resolvedRoot, 'Service', 'WinSW')) ||
      fs.existsSync(path.join(resolvedRoot, 'dependency-manifest.json'));

    verifyFileIntegrityManifest(resolvedRoot, {
      requireSelfContainedEntries: hasSelfContainedDirs,
    });

    if (hasSelfContainedDirs) {
      verifyPrivateRuntimeManifest(resolvedRoot);
      verifyProductionNodeModulesPresent(resolvedRoot);
    }

    const migrationsDir = path.join(resolvedRoot, 'database', 'migrations');
    if (!fs.existsSync(migrationsDir) || !fs.statSync(migrationsDir).isDirectory()) {
      throw makeError(
        'PREBUILT_MIGRATIONS_MISSING',
        `PREBUILT_MIGRATIONS_MISSING: Prebuilt package '${resolvedRoot}' is missing database/migrations directory`,
        422
      );
    }
    assertNoReparsePoint(migrationsDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const migrationSqlFiles = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.toLowerCase().endsWith('.sql'));
    if (migrationSqlFiles.length === 0) {
      throw makeError(
        'PREBUILT_MIGRATIONS_MISSING',
        `PREBUILT_MIGRATIONS_MISSING: Prebuilt package '${resolvedRoot}' has no .sql files in database/migrations`,
        422
      );
    }

    const scannerReaderDir = path.join(resolvedRoot, 'ScannerReader');
    if (fs.existsSync(scannerReaderDir)) {
      assertNoReparsePoint(scannerReaderDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const scannerManPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
      if (fs.existsSync(scannerManPath)) {
        assertNoReparsePoint(scannerManPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
        let scObj: Record<string, unknown>;
        try {
          const parsedSc = JSON.parse(fs.readFileSync(scannerManPath, 'utf8').replace(/^\uFEFF/, ''));
          if (!parsedSc || typeof parsedSc !== 'object' || Array.isArray(parsedSc)) {
            throw new Error('ScannerTimeCli.manifest.json must be JSON object');
          }
          scObj = parsedSc as Record<string, unknown>;
        } catch (err: unknown) {
          throw makeError(
            'SCANNER_MANIFEST_MISMATCH',
            `SCANNER_MANIFEST_MISMATCH: Malformed ScannerReader/ScannerTimeCli.manifest.json (${err instanceof Error ? err.message : String(err)})`,
            422
          );
        }
        const checkScannerFileHash = (fileName: string, expectedHash: string) => {
          const cleanName = String(fileName || '').replace(/\\/g, '/').replace(/^\/+/, '');
          const cleanHash = String(expectedHash || '').trim().toLowerCase();
          if (!cleanName || cleanName.includes('..') || !SHA256_64_HEX_RE.test(cleanHash)) {
            throw makeError(
              'SCANNER_MANIFEST_MISMATCH',
              `SCANNER_MANIFEST_MISMATCH: Invalid file entry '${fileName}' in ScannerTimeCli.manifest.json`,
              422
            );
          }
          const targetFile = assertPathConfinedInside(
            scannerReaderDir,
            path.join(scannerReaderDir, cleanName),
            'SCANNER_MANIFEST_MISMATCH'
          );
          if (!fs.existsSync(targetFile)) {
            throw makeError(
              'SCANNER_MANIFEST_MISMATCH',
              `SCANNER_MANIFEST_MISMATCH: Missing ScannerReader file '${cleanName}' declared in ScannerTimeCli.manifest.json`,
              422
            );
          }
          const actualHash = computeFileSha256(targetFile);
          if (actualHash !== cleanHash) {
            throw makeError(
              'SCANNER_MANIFEST_MISMATCH',
              `SCANNER_MANIFEST_MISMATCH: Hash mismatch for ScannerReader/${cleanName} (expected ${cleanHash}, got ${actualHash})`,
              403
            );
          }
        };
        if (Array.isArray(scObj.files)) {
          for (const entry of scObj.files) {
            if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
              const rec = entry as Record<string, unknown>;
              const fn = String(rec.fileName || rec.path || rec.name || '');
              const sh = String(rec.sha256 || '');
              if (fn && sh) checkScannerFileHash(fn, sh);
            }
          }
        } else if (scObj.files && typeof scObj.files === 'object') {
          for (const [fn, meta] of Object.entries(scObj.files as Record<string, unknown>)) {
            if (typeof meta === 'string') {
              checkScannerFileHash(fn, meta);
            } else if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
              const sh = String((meta as Record<string, unknown>).sha256 || '');
              if (sh) checkScannerFileHash(fn, sh);
            }
          }
        }
      }
    }

    assertRequiredSourceFilesPresent(resolvedRoot, ['dist/index.html', 'release-manifest.json']);

    return {
      mode: hasSelfContainedDirs ? 'VERIFIED_SELF_CONTAINED' : 'VERIFIED_PREBUILT',
      prebuilt: true,
      selfContained: hasSelfContainedDirs,
      hasSourceMarkers,
      commitSha: manifestCommit,
      version: typeof rawReleaseManifest.version === 'string' ? rawReleaseManifest.version.trim() : null,
    };
  }

  const mustRequireFrontendMarkers =
    params.requireFrontendBuildMarkers === true ||
    fs.existsSync(path.join(resolvedRoot, 'frontend'));
  assertRequiredSourceFilesPresent(
    resolvedRoot,
    mustRequireFrontendMarkers ? ['vite.config.ts', 'index.html'] : []
  );

  return {
    mode: 'SOURCE_BUILD',
    prebuilt: false,
    selfContained: false,
    hasSourceMarkers,
    commitSha:
      rawReleaseManifest && typeof rawReleaseManifest.commitSha === 'string'
        ? rawReleaseManifest.commitSha.trim().toLowerCase()
        : null,
    version:
      rawReleaseManifest && typeof rawReleaseManifest.version === 'string'
        ? rawReleaseManifest.version.trim()
        : null,
  };
}

export const APPROVED_CONFIG_TEMPLATE_FILES = [
  'Config/application.config.example.json',
  'Config/winsw-sam-att.template.xml',
] as const;

const APPROVED_CONFIG_TEMPLATE_LEAF_NAMES = new Set(
  APPROVED_CONFIG_TEMPLATE_FILES.map((rel) => path.posix.basename(rel).toLowerCase())
);

const TEMPLATE_FORBIDDEN_SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN\s+(?:RSA\s+|EC\s+|DSA\s+|OPENSSH\s+|ENCRYPTED\s+)?PRIVATE\s+KEY-----/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bgho_[A-Za-z0-9]{20,}\b/,
  /^\s*(?:SAM_ATT_DB_PASSWORD|DB_PASSWORD|JWT_SECRET|GITHUB_TOKEN|HOSOFFICE_PASSWORD|BACKUP_ENCRYPTION_KEY)\s*=\s*\S+/im,
];

const FORBIDDEN_TEMPLATE_CREDENTIAL_KEYS = new Set([
  'dbpassword',
  'password',
  'jwtsecret',
  'githubtoken',
  'privatekey',
  'hosofficepassword',
  'backupencryptionkey',
  'sam_att_db_password',
  'db_password',
  'jwt_secret',
  'github_token',
  'hosoffice_password',
  'backup_encryption_key',
]);

const FORBIDDEN_WINSW_ENV_NAMES = new Set([
  'SAM_ATT_DB_PASSWORD',
  'DB_PASSWORD',
  'JWT_SECRET',
  'GITHUB_TOKEN',
  'HOSOFFICE_PASSWORD',
  'BACKUP_ENCRYPTION_KEY',
]);

const BUILTIN_XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

function assertNoForbiddenJsonCredentials(rootValue: unknown, normRel: string): void {
  const stack: unknown[] = [rootValue];
  while (stack.length > 0) {
    const curr = stack.pop();
    if (!curr || typeof curr !== 'object') continue;
    if (Array.isArray(curr)) {
      for (const item of curr) {
        if (item && typeof item === 'object') {
          stack.push(item);
        }
      }
      continue;
    }
    for (const [key, val] of Object.entries(curr as Record<string, unknown>)) {
      if (FORBIDDEN_TEMPLATE_CREDENTIAL_KEYS.has(key.toLowerCase())) {
        const hasNonEmptyVal = val !== null && val !== undefined && !(typeof val === 'string' && val.length === 0);
        if (hasNonEmptyVal) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not embed credential field '${key}'`,
            403
          );
        }
      }
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }
}

function assertXmlEntitiesSafe(text: string, normRel: string): void {
  let idx = text.indexOf('&');
  while (idx !== -1) {
    const semi = text.indexOf(';', idx + 1);
    if (semi === -1) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains malformed XML character reference`,
        422
      );
    }
    const entity = text.slice(idx + 1, semi);
    const isNumericDec = /^#[0-9]+$/.test(entity);
    const isNumericHex = /^#x[0-9a-fA-F]+$/.test(entity);
    if (!BUILTIN_XML_ENTITIES.has(entity) && !isNumericDec && !isNumericHex) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains forbidden or undeclared XML entity reference '&${entity};'`,
        422
      );
    }
    idx = text.indexOf('&', semi + 1);
  }
}

function isXmlWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isXmlNameStart(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
}

function isXmlNameChar(ch: string): boolean {
  return (
    isXmlNameStart(ch) ||
    (ch >= '0' && ch <= '9') ||
    ch === '-' ||
    ch === '.' ||
    ch === ':'
  );
}

function validateSafeWinSwXmlTemplate(rawText: string, normRel: string): void {
  if (/<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)\b/i.test(rawText)) {
    throw makeError(
      'CONFIG_TEMPLATE_UNSAFE',
      `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not contain DTD or XML entity declarations`,
      422
    );
  }

  const len = rawText.length;
  let i = 0;
  let rootSeen = false;
  const tagStack: string[] = [];

  if (rawText.startsWith('<?xml') && (len === 5 || isXmlWhitespace(rawText[5]))) {
    const endDecl = rawText.indexOf('?>', 5);
    if (endDecl === -1) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' has an unclosed XML declaration`,
        422
      );
    }
    i = endDecl + 2;
  }

  while (i < len) {
    if (rawText[i] === '<') {
      if (rawText.startsWith('<!--', i)) {
        const endComment = rawText.indexOf('-->', i + 4);
        if (endComment === -1) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains an unclosed XML comment`,
            422
          );
        }
        const commentBody = rawText.slice(i + 4, endComment);
        if (commentBody.includes('--') || commentBody.endsWith('-')) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains malformed XML comment syntax`,
            422
          );
        }
        i = endComment + 3;
        continue;
      }

      if (rawText.startsWith('<?', i)) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains forbidden XML processing instruction`,
          422
        );
      }

      if (rawText.startsWith('<![CDATA[', i)) {
        if (tagStack.length === 0) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains CDATA outside root element`,
            422
          );
        }
        const endCdata = rawText.indexOf(']]>', i + 9);
        if (endCdata === -1) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unclosed CDATA section`,
            422
          );
        }
        i = endCdata + 3;
        continue;
      }

      if (rawText.startsWith('<!', i)) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains forbidden XML markup declaration`,
          422
        );
      }

      if (rawText.startsWith('</', i)) {
        i += 2;
        if (i >= len || !isXmlNameStart(rawText[i])) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains malformed XML closing tag`,
            422
          );
        }
        const nameStart = i;
        while (i < len && isXmlNameChar(rawText[i])) i += 1;
        const closeName = rawText.slice(nameStart, i);
        while (i < len && isXmlWhitespace(rawText[i])) i += 1;
        if (i >= len || rawText[i] !== '>') {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unclosed XML closing tag '</${closeName}'`,
            422
          );
        }
        i += 1;
        const expected = tagStack.pop();
        if (expected !== closeName) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' has mismatched XML closing tag '</${closeName}>' (expected '</${expected ?? 'none'}>')`,
            422
          );
        }
        continue;
      }

      // Opening or self-closing element tag
      i += 1;
      if (i >= len || !isXmlNameStart(rawText[i])) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains malformed XML opening tag`,
          422
        );
      }
      const tagStart = i;
      while (i < len && isXmlNameChar(rawText[i])) i += 1;
      const tagName = rawText.slice(tagStart, i);
      if (tagName.includes(':')) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not use XML namespace prefix on element '<${tagName}>'`,
          422
        );
      }

      if (tagStack.length === 0) {
        if (rootSeen) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must have a single XML root element`,
            422
          );
        }
        if (tagName !== 'service') {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must have exact root element <service> (found '<${tagName}>')`,
            422
          );
        }
        rootSeen = true;
      }

      const seenAttrs = new Set<string>();
      const attrEntries: Array<[string, string]> = [];
      let selfClosing = false;

      while (i < len) {
        const hadWs = i < len && isXmlWhitespace(rawText[i]);
        while (i < len && isXmlWhitespace(rawText[i])) i += 1;
        if (i >= len) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unclosed XML tag '<${tagName}'`,
            422
          );
        }
        if (rawText[i] === '>') {
          i += 1;
          break;
        }
        if (rawText[i] === '/' && i + 1 < len && rawText[i + 1] === '>') {
          selfClosing = true;
          i += 2;
          break;
        }
        if (!hadWs || !isXmlNameStart(rawText[i])) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains malformed XML attribute on '<${tagName}>'`,
            422
          );
        }
        const attrStart = i;
        while (i < len && isXmlNameChar(rawText[i])) i += 1;
        const attrName = rawText.slice(attrStart, i);
        const attrLower = attrName.toLowerCase();
        if (attrLower === 'xmlns' || attrLower.startsWith('xmlns:') || attrName.includes(':')) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unexpected XML namespace attribute '${attrName}' on '<${tagName}>'`,
            422
          );
        }
        if (seenAttrs.has(attrName)) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains duplicate XML attribute '${attrName}' on '<${tagName}>'`,
            422
          );
        }
        seenAttrs.add(attrName);

        while (i < len && isXmlWhitespace(rawText[i])) i += 1;
        if (i >= len || rawText[i] !== '=') {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' missing '=' for attribute '${attrName}' on '<${tagName}>'`,
            422
          );
        }
        i += 1;
        while (i < len && isXmlWhitespace(rawText[i])) i += 1;
        if (i >= len || (rawText[i] !== '"' && rawText[i] !== "'")) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' missing quoted value for attribute '${attrName}' on '<${tagName}>'`,
            422
          );
        }
        const quote = rawText[i];
        i += 1;
        const valStart = i;
        while (i < len && rawText[i] !== quote) {
          if (rawText[i] === '<') {
            throw makeError(
              'CONFIG_TEMPLATE_UNSAFE',
              `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unescaped '<' in attribute '${attrName}'`,
              422
            );
          }
          i += 1;
        }
        if (i >= len) {
          throw makeError(
            'CONFIG_TEMPLATE_UNSAFE',
            `CONFIG_TEMPLATE_UNSAFE: '${normRel}' has unclosed attribute value for '${attrName}'`,
            422
          );
        }
        const attrVal = rawText.slice(valStart, i);
        assertXmlEntitiesSafe(attrVal, normRel);
        attrEntries.push([attrName, attrVal]);
        i += 1;
      }

      if (tagName.toLowerCase() === 'env') {
        for (const [attrName, attrVal] of attrEntries) {
          if (attrName.toLowerCase() === 'name' && FORBIDDEN_WINSW_ENV_NAMES.has(attrVal.trim().toUpperCase())) {
            throw makeError(
              'CONFIG_TEMPLATE_UNSAFE',
              `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not embed secret environment variable '${attrVal.trim()}'`,
              403
            );
          }
        }
      }

      if (!selfClosing) {
        tagStack.push(tagName);
      }
      continue;
    }

    // Text node
    const nextLt = rawText.indexOf('<', i);
    const textEnd = nextLt === -1 ? len : nextLt;
    const textChunk = rawText.slice(i, textEnd);
    if (tagStack.length === 0) {
      if (textChunk.trim().length > 0) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains unexpected content outside XML root element`,
          422
        );
      }
    } else {
      if (textChunk.includes(']]>')) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' contains forbidden ']]>' sequence in XML text`,
          422
        );
      }
      assertXmlEntitiesSafe(textChunk, normRel);
    }
    i = textEnd;
  }

  if (!rootSeen || tagStack.length !== 0) {
    throw makeError(
      'CONFIG_TEMPLATE_UNSAFE',
      `CONFIG_TEMPLATE_UNSAFE: '${normRel}' is incomplete or has unclosed XML element(s): ${tagStack.join(', ')}`,
      422
    );
  }
}

export function assertApprovedConfigTemplateSafe(filePath: string, relPath: string): void {
  const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!(APPROVED_CONFIG_TEMPLATE_FILES as readonly string[]).includes(normRel)) {
    throw makeError(
      'CONFIG_TEMPLATE_NOT_APPROVED',
      `CONFIG_TEMPLATE_NOT_APPROVED: '${relPath}' is not an approved SAM-DEV V1.4 distribution template`,
      403
    );
  }
  assertNoReparsePoint(filePath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const st = fs.lstatSync(filePath);
  if (!st.isFile() || st.size <= 0 || st.size > 1024 * 1024) {
    throw makeError(
      'CONFIG_TEMPLATE_UNSAFE',
      `CONFIG_TEMPLATE_UNSAFE: Approved template '${normRel}' must be a non-empty regular file <= 1MB`,
      422
    );
  }
  const rawText = fs.readFileSync(filePath, 'utf8');
  if (rawText.includes('\0')) {
    throw makeError(
      'CONFIG_TEMPLATE_UNSAFE',
      `CONFIG_TEMPLATE_UNSAFE: Approved template '${normRel}' contains forbidden NUL byte`,
      422
    );
  }
  const cleanText = rawText.replace(/^\uFEFF/, '');
  for (const pat of TEMPLATE_FORBIDDEN_SECRET_PATTERNS) {
    if (pat.test(cleanText)) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: Approved template '${normRel}' failed secret-safety scan`,
        403
      );
    }
  }
  if (normRel === 'Config/application.config.example.json') {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(cleanText) as Record<string, unknown>;
    } catch {
      throw makeError('CONFIG_TEMPLATE_UNSAFE', `CONFIG_TEMPLATE_UNSAFE: '${normRel}' is not valid JSON`, 422);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw makeError('CONFIG_TEMPLATE_UNSAFE', `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must be a JSON object`, 422);
    }
    if (typeof parsed.architectureStandard !== 'string' || parsed.architectureStandard !== 'SAM-DEV V1.4') {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must declare exact string architectureStandard='SAM-DEV V1.4'`,
        422
      );
    }
    const updateObj = parsed.update;
    if (!updateObj || typeof updateObj !== 'object' || Array.isArray(updateObj)) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must define an update object`,
        422
      );
    }
    const autoUpdateVal = (updateObj as Record<string, unknown>).autoUpdate;
    if (typeof autoUpdateVal !== 'boolean' || autoUpdateVal !== false) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must keep strict boolean update.autoUpdate=false`,
        422
      );
    }
    if (/"(?:dbPassword|password|jwtSecret|githubToken|privateKey|hosofficePassword|backupEncryptionKey|sam_att_db_password|db_password|jwt_secret|github_token|hosoffice_password|backup_encryption_key)"\s*:\s*"[^"]+"/i.test(cleanText)) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not embed credential fields`,
        403
      );
    }
    assertNoForbiddenJsonCredentials(parsed, normRel);
  } else if (normRel === 'Config/winsw-sam-att.template.xml') {
    validateSafeWinSwXmlTemplate(cleanText, normRel);
    for (const token of ['{{SERVICE_ID}}', '{{APPLICATION_ROOT}}', '{{NODE_EXECUTABLE}}']) {
      if (!cleanText.includes(token)) {
        throw makeError(
          'CONFIG_TEMPLATE_UNSAFE',
          `CONFIG_TEMPLATE_UNSAFE: '${normRel}' is missing required placeholder '${token}'`,
          422
        );
      }
    }
    if (/<env\b[^>]*\bname\s*=\s*["'](?:SAM_ATT_DB_PASSWORD|DB_PASSWORD|JWT_SECRET|GITHUB_TOKEN|HOSOFFICE_PASSWORD|BACKUP_ENCRYPTION_KEY)["']/i.test(cleanText)) {
      throw makeError(
        'CONFIG_TEMPLATE_UNSAFE',
        `CONFIG_TEMPLATE_UNSAFE: '${normRel}' must not embed secret environment variables`,
        403
      );
    }
  }
}

export function copyApprovedConfigTemplates(
  srcDir: string,
  destDir: string,
  options?: { requireAll?: boolean }
): string[] {
  assertNoReparsePoint(srcDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  assertNoReparsePoint(destDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const srcConfigDir = path.join(path.resolve(srcDir), 'Config');
  const destConfigDir = path.join(path.resolve(destDir), 'Config');
  if (fs.existsSync(srcConfigDir)) {
    assertNoReparsePoint(srcConfigDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  }
  if (fs.existsSync(destConfigDir)) {
    assertNoReparsePoint(destConfigDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  }

  const copied: string[] = [];
  for (const relPath of APPROVED_CONFIG_TEMPLATE_FILES) {
    const srcFile = assertPathConfinedInside(srcConfigDir, path.join(path.resolve(srcDir), relPath), 'PATH_TRAVERSAL_BLOCKED');
    const dstFile = assertPathConfinedInside(destConfigDir, path.join(path.resolve(destDir), relPath), 'PATH_TRAVERSAL_BLOCKED');
    if (!fs.existsSync(srcFile)) {
      if (options?.requireAll) {
        throw makeError(
          'REQUIRED_CONFIG_TEMPLATE_MISSING',
          `REQUIRED_CONFIG_TEMPLATE_MISSING: Missing mandatory approved Config template '${relPath}' in '${srcDir}'`,
          422
        );
      }
      continue;
    }
    assertApprovedConfigTemplateSafe(srcFile, relPath);
    fs.mkdirSync(destConfigDir, { recursive: true });
    assertNoReparsePoint(destConfigDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    if (fs.existsSync(dstFile)) {
      assertNoReparsePoint(dstFile, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    }
    fs.copyFileSync(srcFile, dstFile);
    copied.push(relPath);
  }
  return copied;
}

export function assertNoUnauthorizedConfigFiles(rootDir: string): void {
  const cfgDir = path.join(path.resolve(rootDir), 'Config');
  if (!fs.existsSync(cfgDir)) return;
  assertNoReparsePoint(cfgDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const extras: string[] = [];
  for (const ent of fs.readdirSync(cfgDir, { withFileTypes: true })) {
    if (ent.isSymbolicLink()) {
      throw makeError(
        'SYMLINK_OR_JUNCTION_FORBIDDEN',
        `SYMLINK_OR_JUNCTION_FORBIDDEN: พบ Symlink ภายใน '${path.join(cfgDir, ent.name)}'`,
        400
      );
    }
    if (ent.isDirectory() || !APPROVED_CONFIG_TEMPLATE_LEAF_NAMES.has(ent.name.toLowerCase())) {
      extras.push(ent.name);
    }
  }
  if (extras.length > 0) {
    throw makeError(
      'FORBIDDEN_CONFIG_FILE_IN_STAGING',
      `FORBIDDEN_CONFIG_FILE_IN_STAGING: Unexpected or protected file(s) found under Config/: ${extras.join(', ')}`,
      403
    );
  }
}

export function collectDirectoryDigests(
  rootDir: string,
  excludeTopDirs: Set<string> = new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS),
  options?: { includeApprovedConfigTemplates?: boolean; forbidExtraConfigFiles?: boolean }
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

  if (options?.forbidExtraConfigFiles) {
    assertNoUnauthorizedConfigFiles(rootDir);
  }

  if (options?.includeApprovedConfigTemplates) {
    const seen = new Set(results.map((r) => r.relativePath.toLowerCase()));
    const cfgDir = path.join(path.resolve(rootDir), 'Config');
    if (fs.existsSync(cfgDir)) {
      assertNoReparsePoint(cfgDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      for (const tplRel of APPROVED_CONFIG_TEMPLATE_FILES) {
        if (seen.has(tplRel.toLowerCase())) continue;
        const full = assertPathConfinedInside(cfgDir, path.join(path.resolve(rootDir), tplRel), 'PATH_TRAVERSAL_BLOCKED');
        if (fs.existsSync(full)) {
          assertApprovedConfigTemplateSafe(full, tplRel);
          const buf = fs.readFileSync(full);
          results.push({
            relativePath: tplRel,
            sha256: crypto.createHash('sha256').update(buf).digest('hex').toLowerCase(),
            sizeBytes: buf.length,
          });
        }
      }
      results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    }
  }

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
function syncVerifiedFilesPreservingProtected(
  srcAppDir: string,
  activeAppDir: string,
  options?: { preserveSourceNodeModules?: boolean }
): void {
  const preserveSourceNm = Boolean(options?.preserveSourceNodeModules && fs.existsSync(path.join(srcAppDir, 'node_modules')));
  const protectedTopLower = preserveSourceNm
    ? new Set(['config', 'certs', 'logs'])
    : new Set(['config', 'certs', 'logs', 'node_modules']);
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

  const excludedTopDirs = preserveSourceNm
    ? new Set(PREBUILT_EXCLUDED_STAGE_TOP_DIRS)
    : new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS);
  copyDirectoryTreeClean(srcAppDir, activeAppDir, excludedTopDirs);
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

  // Classify deployment mode strictly from verified metadata + actual artifact contents (never filename)
  const sourceClassification = classifyAndVerifyPackageMode({
    packageRoot: input.sourceDirectory,
    expectedCommitSha: approvedEntry.commitSha,
    requireFrontendBuildMarkers: input.requireFrontendBuildMarkers,
  });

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

  const isPrebuiltMode =
    sourceClassification.mode === 'VERIFIED_PREBUILT' ||
    sourceClassification.mode === 'VERIFIED_SELF_CONTAINED';

  if (isPrebuiltMode) {
    // Copy prebuilt / self-contained tree preserving verified node_modules, Runtime, Service, dist, and approved Config templates
    copyDirectoryTreeClean(input.sourceDirectory, stagedAppDir, new Set(PREBUILT_EXCLUDED_STAGE_TOP_DIRS));
    copyApprovedConfigTemplates(input.sourceDirectory, stagedAppDir, { requireAll: true });
    assertNoForbiddenUnexpectedFilesInSource(stagedAppDir, new Set(PREBUILT_EXCLUDED_STAGE_TOP_DIRS));
    assertRequiredSourceFilesPresent(stagedAppDir, ['dist/index.html', 'release-manifest.json']);
    classifyAndVerifyPackageMode({
      packageRoot: stagedAppDir,
      expectedCommitSha: approvedEntry.commitSha,
    });
  } else {
    // Path A: Copy source files into isolated staging/app (excluding node_modules, .git, Config secrets, etc.)
    copyDirectoryTreeClean(input.sourceDirectory, stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS));
    copyApprovedConfigTemplates(input.sourceDirectory, stagedAppDir, { requireAll: false });
    assertNoForbiddenUnexpectedFilesInSource(stagedAppDir);
    const needFrontendSourceMarkers =
      input.requireFrontendBuildMarkers === true || fs.existsSync(path.join(stagedAppDir, 'frontend'));
    assertRequiredSourceFilesPresent(
      stagedAppDir,
      needFrontendSourceMarkers ? ['vite.config.ts', 'index.html'] : []
    );

    // Run build/typecheck/lint/test steps ONLY inside isolated staging directory for Path A source builds
    if (input.runBuildSteps) {
      await input.runBuildSteps(stagedAppDir);
    }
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

  // For Path A source builds, write authoritative release-manifest.json.
  // For Path B prebuilt packages, preserve the integrity-manifest-signed release-manifest.json byte-for-byte.
  if (!isPrebuiltMode) {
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
  }

  const fileDigests = collectDirectoryDigests(stagedAppDir, new Set(DEFAULT_EXCLUDED_STAGE_TOP_DIRS), {
    includeApprovedConfigTemplates: true,
    forbidExtraConfigFiles: true,
  });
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
    packageMode: sourceClassification.mode,
    prebuiltVerified: isPrebuiltMode,
    selfContained: sourceClassification.selfContained,
    fileIntegrityManifestVerified: isPrebuiltMode,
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
  if (verification.ancestryProof) {
    if (
      typeof verification.ancestryProof !== 'object' ||
      verification.ancestryProof.relation !== 'FORWARD_DESCENDANT' ||
      String(verification.ancestryProof.targetCommitSha || '').toLowerCase() !== approvedEntry.commitSha.toLowerCase()
    ) {
      throw makeError(
        'INVALID_ANCESTRY_PROOF',
        'INVALID_ANCESTRY_PROOF: ancestryProof ใน staged-verification.json ไม่ตรงกับรุ่นที่อนุมัติ',
        403
      );
    }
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
    if (cleanRel.toLowerCase().startsWith('config/')) {
      assertApprovedConfigTemplateSafe(targetFile, cleanRel);
    }
  }

  assertNoUnauthorizedConfigFiles(stagedAppDir);

  const manifest = readReleaseManifest(path.join(stagedAppDir, 'release-manifest.json'));
  if (!manifest || manifest.commitSha.toLowerCase() !== approvedEntry.commitSha.toLowerCase()) {
    throw makeError('MANIFEST_COMMIT_MISMATCH', 'release-manifest.json ใน Staging ไม่ตรงกับ commitSha ที่อนุมัติ', 403);
  }
  const declaredMode = verification.packageMode || 'SOURCE_BUILD';
  if (declaredMode === 'VERIFIED_PREBUILT' || declaredMode === 'VERIFIED_SELF_CONTAINED') {
    assertNoForbiddenUnexpectedFilesInSource(stagedAppDir, new Set(PREBUILT_EXCLUDED_STAGE_TOP_DIRS));
    const reVerified = classifyAndVerifyPackageMode({
      packageRoot: stagedAppDir,
      expectedCommitSha: approvedEntry.commitSha,
    });
    if (declaredMode === 'VERIFIED_SELF_CONTAINED' && reVerified.mode !== 'VERIFIED_SELF_CONTAINED') {
      throw makeError(
        'PRIVATE_RUNTIME_MISSING',
        'PRIVATE_RUNTIME_MISSING: Staged self-contained release lost verified self-contained artifacts',
        403
      );
    }
  } else {
    assertNoForbiddenUnexpectedFilesInSource(stagedAppDir);
    assertRequiredSourceFilesPresent(stagedAppDir);
  }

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

    syncVerifiedFilesPreservingProtected(stagedAppDir, params.activeAppDir, {
      preserveSourceNodeModules:
        verification.packageMode === 'VERIFIED_PREBUILT' ||
        verification.packageMode === 'VERIFIED_SELF_CONTAINED',
    });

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
  '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d',
  '47d25d09755d508c5165796bdcc4493d18414dd5',
]);

const KNOWN_MODERN_SCANNER_TIME_COMMITS = new Set([
  '21eefb38195e17f88b965cf9c18de22151b5cdd9',
  'aa301b784bf400768d84089b57c841699a5e614a',
  'bc229631826f8e86afdfe1be06f834f367b8c95a',
  '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49',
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
 * Module 04 & 05 (HF242-R04 & HF243-R05 — P0/P1):
 * Classify a snapshot or application directory into:
 * - LEGACY_PRE_SCANNER_TIME
 * - SCANNER_TIME_CAPABLE
 * - UNKNOWN_OR_UNTRUSTED
 *
 * CRITICAL SECURITY RULES:
 * 1. Never classify a release as LEGACY_PRE_SCANNER_TIME solely because ScannerTimeCli.manifest.json or
 *    ScannerTimeCli.* files are missing!
 * 2. If a snapshot claims a known pre-HF24 legacy commit SHA (e.g. 7297ce86... or 8b7eebea...) while containing
 *    modern HF24+ markers on disk or in backup-manifest.json, reject as CONFLICTING_CAPABILITY_EVIDENCE
 *    (UNKNOWN_OR_UNTRUSTED).
 */
export function classifyReleaseScannerTimeCapability(params: {
  snapshotDir?: string;
  snapshotPath?: string;
  appDir?: string;
  sourceCommitSha?: string;
  releaseId?: string;
  policyStatus?: ApprovedReleasePolicyStatus;
  approvedEntry?: ApprovedReleaseEntry | null;
}): {
  ok: boolean;
  classification: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  capabilityMode: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  reasonCode: string;
  commitSha: string;
  version: string;
  releaseId: string;
  message: string;
} {
  const directPathMode = Boolean(params.snapshotPath && !params.snapshotDir && !params.appDir);
  let targetAppDir = params.appDir ? path.resolve(params.appDir) : '';
  let manifestParsed: Record<string, unknown> | null = null;

  const snapDirInput = params.snapshotDir || params.snapshotPath;
  if (snapDirInput) {
    const resolvedSnap = path.resolve(snapDirInput);
    if (!fs.existsSync(resolvedSnap) || !fs.statSync(resolvedSnap).isDirectory()) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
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

    if (fs.existsSync(manifestPath)) {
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
            capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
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
          capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
          reasonCode: 'INVALID_SNAPSHOT_MANIFEST_JSON',
          commitSha: '',
          version: '',
          releaseId: '',
          message: 'Failed to parse backup-manifest.json.',
        };
      }
    } else if (!directPathMode) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'BACKUP_MANIFEST_OR_CHECKSUM_MISSING',
        commitSha: '',
        version: '',
        releaseId: '',
        message: `Snapshot '${resolvedSnap}' is missing backup-manifest.json or snapshot-manifest.json.`,
      };
    }
  }

  if (!targetAppDir || !fs.existsSync(targetAppDir) || !fs.statSync(targetAppDir).isDirectory()) {
    return {
      ok: false,
      classification: 'UNKNOWN_OR_UNTRUSTED',
      capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
      reasonCode: 'APP_DIRECTORY_MISSING',
      commitSha: '',
      version: '',
      releaseId: '',
      message: `Target application directory '${targetAppDir}' does not exist.`,
    };
  }
  assertNoReparsePoint(targetAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  let commitSha = (params.sourceCommitSha || '').trim().toLowerCase();
  let version = '';
  let releaseId = (params.releaseId || '').trim();

  if (manifestParsed) {
    const rawSha = typeof manifestParsed.commitSha === 'string' ? manifestParsed.commitSha.trim().toLowerCase() : '';
    const rawHash = typeof manifestParsed.commitHash === 'string' ? manifestParsed.commitSha === undefined && typeof manifestParsed.commitHash === 'string' ? manifestParsed.commitHash.trim().toLowerCase() : manifestParsed.commitHash.trim().toLowerCase() : '';
    const rawBefore = typeof manifestParsed.commitBefore === 'string' ? manifestParsed.commitBefore.trim().toLowerCase() : '';
    if (rawSha && rawHash && rawSha !== rawHash) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
        reasonCode: 'CONFLICTING_COMMIT_METADATA',
        commitSha: '',
        version: '',
        releaseId: '',
        message: `Conflicting commitSha '${rawSha}' and commitHash '${rawHash}' in backup-manifest.json.`,
      };
    }
    if (!commitSha) commitSha = rawSha || rawHash || rawBefore;
    version = String(manifestParsed.version || manifestParsed.versionBefore || '').trim();
    if (!releaseId) releaseId = String(manifestParsed.releaseId || manifestParsed.snapshotName || '').trim();
  }

  const embeddedManifest = readReleaseManifest(path.join(targetAppDir, 'release-manifest.json'));
  if (embeddedManifest) {
    const embSha = String(embeddedManifest.commitSha || '').trim().toLowerCase();
    if (commitSha && embSha && COMMIT_40_HEX_RE.test(commitSha) && COMMIT_40_HEX_RE.test(embSha) && commitSha !== embSha) {
      return {
        ok: false,
        classification: 'UNKNOWN_OR_UNTRUSTED',
        capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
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
      capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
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

  let hasMarkerOnDisk = SCANNER_TIME_CAPABLE_MARKER_PATHS.some((rel) =>
    fs.existsSync(path.join(targetAppDir, ...rel.split('/')))
  );

  if (!hasMarkerOnDisk) {
    const envTsPath = path.join(targetAppDir, 'backend', 'src', 'config', 'env.ts');
    if (fs.existsSync(envTsPath)) {
      try {
        const envText = fs.readFileSync(envTsPath, 'utf8');
        if (/SCANNER_TIME_CLI_EXE_PATH|timeCliExePath/.test(envText)) {
          hasMarkerOnDisk = true;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!hasMarkerOnDisk) {
    const routesTsPath = path.join(targetAppDir, 'backend', 'src', 'modules', 'scanners', 'routes.ts');
    if (fs.existsSync(routesTsPath)) {
      try {
        const routesText = fs.readFileSync(routesTsPath, 'utf8');
        if (/timeService|\/time\/overview/.test(routesText)) {
          hasMarkerOnDisk = true;
        }
      } catch {
        // ignore
      }
    }
  }
  if (!hasMarkerOnDisk) {
    const pkgPath = path.join(targetAppDir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkgObj = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
        const m = /^2\.1\.(\d+)/.exec(String(pkgObj.version || '').trim());
        if (m && Number(m[1]) >= 16) {
          hasMarkerOnDisk = true;
        }
      } catch {
        // ignore
      }
    }
  }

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

  const isKnownPreHf24 = KNOWN_PRE_HF24_LEGACY_COMMITS.has(commitSha);
  const isKnownModernHf24 = KNOWN_MODERN_SCANNER_TIME_COMMITS.has(commitSha);

  let isModernVersionOrId = /(hf24|hotfix[-_]?24|2\.1\.(1[6-9]|[2-9]\d))/i.test(releaseId);
  const verMatch = /^2\.1\.(\d+)/.exec(version);
  if (verMatch && Number(verMatch[1]) >= 16) {
    isModernVersionOrId = true;
  }

  if (
    (isKnownPreHf24 || matchedApproved?.releaseCapability === 'LEGACY_PRE_SCANNER_TIME') &&
    (hasMarkerOnDisk || hasMarkerInManifest || isModernVersionOrId)
  ) {
    const msg = `Snapshot claims pre-HF24 legacy commit '${commitSha}' but contains modern HF24+ ScannerTimeManagement markers.`;
    if (directPathMode) {
      throw makeError('CONFLICTING_CAPABILITY_EVIDENCE', `CONFLICTING_CAPABILITY_EVIDENCE: ${msg}`, 403);
    }
    return {
      ok: false,
      classification: 'UNKNOWN_OR_UNTRUSTED',
      capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
      reasonCode: 'CONFLICTING_CAPABILITY_EVIDENCE',
      commitSha,
      version,
      releaseId,
      message: msg,
    };
  }

  if (
    hasMarkerOnDisk ||
    hasMarkerInManifest ||
    isModernVersionOrId ||
    isKnownModernHf24 ||
    matchedApproved?.releaseCapability === 'SCANNER_TIME_CAPABLE'
  ) {
    return {
      ok: true,
      classification: 'SCANNER_TIME_CAPABLE',
      capabilityMode: 'SCANNER_TIME_CAPABLE',
      reasonCode: 'SCANNER_TIME_CAPABLE_VERIFIED',
      commitSha,
      version,
      releaseId,
      message: 'Release is classified as SCANNER_TIME_CAPABLE.',
    };
  }

  const hasCoreAppFiles =
    (fs.existsSync(path.join(targetAppDir, 'package.json')) && fs.existsSync(path.join(targetAppDir, 'server.ts'))) ||
    fs.existsSync(path.join(targetAppDir, 'package.json')) ||
    fs.existsSync(path.join(targetAppDir, 'dist'));
  const hasVerifiedManifestFiles = Boolean(
    manifestParsed && (Array.isArray(manifestParsed.files) ? manifestParsed.files.length > 0 : Boolean(manifestParsed.commitBefore || manifestParsed.commitHash))
  );

  if (
    hasCoreAppFiles &&
    (hasVerifiedManifestFiles || isKnownPreHf24 || matchedApproved !== null)
  ) {
    return {
      ok: true,
      classification: 'LEGACY_PRE_SCANNER_TIME',
      capabilityMode: 'LEGACY_PRE_SCANNER_TIME',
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
    capabilityMode: 'UNKNOWN_OR_UNTRUSTED',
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
  appDirOrParams:
    | string
    | {
        snapshotPath: string;
        sourceCommitSha?: string;
        releaseId?: string;
        releaseCapability?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
      },
  releaseCapabilityArg?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED',
  errorCode = 'ROLLBACK_SCANNER_ARTIFACT_TAMPERED'
): {
  verified: true;
  capabilityMode: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  scannerSyncCliVerified: boolean;
} {
  let appDir: string;
  let releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  let objectCallMode = false;

  if (typeof appDirOrParams === 'string') {
    appDir = appDirOrParams;
    releaseCapability = releaseCapabilityArg || 'UNKNOWN_OR_UNTRUSTED';
  } else {
    objectCallMode = true;
    appDir = appDirOrParams.snapshotPath;
    if (appDirOrParams.releaseCapability) {
      releaseCapability = appDirOrParams.releaseCapability;
    } else {
      const resolvedAppDirCheck = path.resolve(appDir);
      const isExplicitLegacyCommit =
        appDirOrParams.sourceCommitSha &&
        KNOWN_PRE_HF24_LEGACY_COMMITS.has(appDirOrParams.sourceCommitSha.trim().toLowerCase());
      const hasAnyScannerTimeCliFile = [
        'ScannerReader/ScannerTimeCli.manifest.json',
        'ScannerReader/ScannerTimeCli.exe',
        'ScannerReader/ScannerTimeCli.dll',
        'ScannerReader/ScannerTimeCli.deps.json',
        'ScannerReader/ScannerTimeCli.runtimeconfig.json',
      ].some((rel) => fs.existsSync(path.join(resolvedAppDirCheck, ...rel.split('/'))));
      if (isExplicitLegacyCommit && hasAnyScannerTimeCliFile) {
        throw makeError(
          'ROLLBACK_SCANNER_ARTIFACT_PARTIAL_CORRUPTION',
          'ROLLBACK_SCANNER_ARTIFACT_PARTIAL_CORRUPTION: Legacy pre-HF24 snapshot contains unexpected partial/orphan ScannerTimeCli.* artifact.',
          422
        );
      }
      const classified = classifyReleaseScannerTimeCapability({
        snapshotPath: appDirOrParams.snapshotPath,
        sourceCommitSha: appDirOrParams.sourceCommitSha,
        releaseId: appDirOrParams.releaseId,
      });
      releaseCapability = classified.classification;
    }
  }

  if (releaseCapability === 'UNKNOWN_OR_UNTRUSTED') {
    throw makeError(errorCode, `${errorCode}: Cannot verify scanner artifacts for UNKNOWN_OR_UNTRUSTED release.`, 403);
  }
  const resolvedAppDir = path.resolve(appDir);
  assertNoReparsePoint(resolvedAppDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const scannerReaderDir = path.join(resolvedAppDir, 'ScannerReader');

  if (releaseCapability === 'LEGACY_PRE_SCANNER_TIME') {
    const partialErrorCode = objectCallMode ? 'ROLLBACK_SCANNER_ARTIFACT_PARTIAL_CORRUPTION' : errorCode;
    for (const rel of [
      'ScannerReader/ScannerTimeCli.manifest.json',
      'ScannerReader/ScannerTimeCli.exe',
      'ScannerReader/ScannerTimeCli.dll',
      'ScannerReader/ScannerTimeCli.deps.json',
      'ScannerReader/ScannerTimeCli.runtimeconfig.json',
    ]) {
      if (fs.existsSync(path.join(resolvedAppDir, ...rel.split('/')))) {
        throw makeError(
          partialErrorCode,
          `${partialErrorCode}: Release classified as LEGACY_PRE_SCANNER_TIME contains unexpected partial artifact '${rel}'.`,
          422
        );
      }
    }
    const syncExe = path.join(scannerReaderDir, 'ScannerSyncCli.exe');
    let syncVerified = false;
    if (fs.existsSync(syncExe)) {
      assertPe32X86Executable(syncExe, errorCode);
      syncVerified = true;
    }
    return {
      verified: true,
      capabilityMode: 'LEGACY_PRE_SCANNER_TIME',
      scannerSyncCliVerified: syncVerified,
    };
  }

  // SCANNER_TIME_CAPABLE: require full ScannerTimeCli.manifest.json + 4 files + SHA-256 + 32-bit x86 PE header
  const missingCode = objectCallMode ? 'ROLLBACK_SCANNER_ARTIFACT_MISSING' : errorCode;
  const manifestPath = path.join(scannerReaderDir, 'ScannerTimeCli.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw makeError(
      missingCode,
      `${missingCode}: Missing ScannerTimeCli.manifest.json in SCANNER_TIME_CAPABLE release '${resolvedAppDir}'.`,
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
      throw makeError(missingCode, `${missingCode}: Required ScannerTimeCli artifact '${reqFile}' is missing.`, 422);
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
  let syncVerified = false;
  if (fs.existsSync(syncExe)) {
    assertPe32X86Executable(syncExe, errorCode);
    syncVerified = true;
  }
  return {
    verified: true,
    capabilityMode: 'SCANNER_TIME_CAPABLE',
    scannerSyncCliVerified: syncVerified,
  };
}

export interface Migration007CompatibilityAnalysis {
  ok: boolean;
  verified: boolean;
  reasonCode: string;
  message: string;
  normalizedSha256: string;
  additiveTables: string[];
  alteredColumns: Array<{ columnName: string; nullable: boolean; hasDefault: boolean }>;
  addedColumns: Array<{ columnName: string; nullable: boolean; hasDefault: boolean }>;
  allAlteredColumnsSafe: boolean;
  zeroDestructiveDdl: boolean;
  hasDestructiveStatements: boolean;
}

const EXPECTED_MIGRATION_007_NORMALIZED_SHA256 =
  '9fce37034f56e92ee739d8e71f06f230cf5f12366a6384cb936516f3d51652ac';

export function analyzeMigration007BackwardCompatibility(
  migration007FilePath?: string
): Migration007CompatibilityAnalysis {
  const resolvedPath =
    migration007FilePath ||
    path.resolve(process.cwd(), 'database', 'migrations', '007_smart_shift_and_holiday_management.sql');
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_007_FILE_MISSING',
      message: `Migration 007 file not found at '${resolvedPath}'.`,
      normalizedSha256: '',
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: false,
      hasDestructiveStatements: false,
    };
  }

  const rawSql = fs.readFileSync(resolvedPath, 'utf8').replace(/^\uFEFF/, '');
  const normSql = rawSql.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const normSha256 = crypto.createHash('sha256').update(normSql, 'utf8').digest('hex').toLowerCase();

  const uncommentedSql = normSql
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');

  if (/\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+COLUMN|TRUNCATE\s+TABLE|ALTER\s+COLUMN)\b/i.test(uncommentedSql)) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_007_DESTRUCTIVE_DDL_DETECTED',
      message: 'Migration 007 contains destructive DDL statements (DROP/RENAME/TRUNCATE).',
      normalizedSha256: normSha256,
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: false,
      hasDestructiveStatements: true,
    };
  }

  if (normSha256 !== EXPECTED_MIGRATION_007_NORMALIZED_SHA256) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_007_HASH_MISMATCH',
      message: `Migration 007 normalized SHA-256 '${normSha256}' does not match verified baseline '${EXPECTED_MIGRATION_007_NORMALIZED_SHA256}'.`,
      normalizedSha256: normSha256,
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: true,
      hasDestructiveStatements: false,
    };
  }

  const expectedTables = [
    'work_schedule_policies',
    'work_schedule_policy_history',
    'holiday_import_batches',
    'holiday_import_items',
    'holiday_sync_settings',
    'holiday_sync_runs',
  ];
  const additiveTables: string[] = [];
  const createTableRe = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = createTableRe.exec(uncommentedSql)) !== null) {
    additiveTables.push(m[1].toLowerCase());
  }

  for (const reqTable of expectedTables) {
    if (!additiveTables.includes(reqTable)) {
      return {
        ok: false,
        verified: false,
        reasonCode: 'MIGRATION_007_EXPECTED_TABLE_MISSING',
        message: `Migration 007 is missing expected additive table '${reqTable}'.`,
        normalizedSha256: normSha256,
        additiveTables,
        alteredColumns: [],
        addedColumns: [],
        allAlteredColumnsSafe: false,
        zeroDestructiveDdl: true,
        hasDestructiveStatements: false,
      };
    }
  }

  const alteredColumns: Array<{ columnName: string; nullable: boolean; hasDefault: boolean }> = [];
  const addColRe = /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+([^\r\n,;]+)/gi;
  while ((m = addColRe.exec(uncommentedSql)) !== null) {
    const columnName = m[1];
    const colDef = m[2].trim();
    const hasNotNull = /\bNOT\s+NULL\b/i.test(colDef);
    const hasDefault = /\bDEFAULT\b/i.test(colDef);
    const nullable = !hasNotNull;
    if (hasNotNull && !hasDefault) {
      return {
        ok: false,
        verified: false,
        reasonCode: 'MIGRATION_007_UNSAFE_NOT_NULL_COLUMN',
        message: `Column '${columnName}' in Migration 007 specifies NOT NULL without a DEFAULT value, breaking legacy inserts.`,
        normalizedSha256: normSha256,
        additiveTables,
        alteredColumns,
        addedColumns: alteredColumns,
        allAlteredColumnsSafe: false,
        zeroDestructiveDdl: true,
        hasDestructiveStatements: false,
      };
    }
    alteredColumns.push({ columnName, nullable, hasDefault });
  }

  if (alteredColumns.length === 0) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_007_ALTER_COLUMNS_UNVERIFIED',
      message: 'Could not verify ADD COLUMN statements in Migration 007.',
      normalizedSha256: normSha256,
      additiveTables,
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: true,
      hasDestructiveStatements: false,
    };
  }

  return {
    ok: true,
    verified: true,
    reasonCode: 'MIGRATION_007_ADDITIVE_BACKWARD_COMPATIBLE',
    message: `Migration 007 verified as strictly additive (${additiveTables.length} tables, ${alteredColumns.length} nullable/defaulted columns on hospital_holidays).`,
    normalizedSha256: normSha256,
    additiveTables,
    alteredColumns,
    addedColumns: alteredColumns,
    allAlteredColumnsSafe: true,
    zeroDestructiveDdl: true,
    hasDestructiveStatements: false,
  };
}

const EXPECTED_MIGRATION_008_NORMALIZED_SHA256 =
  'b66ac74ee11d46351cdcc4105092ca55554a25476c9a36cd3251cee6fabdfc5a';

export function analyzeMigration008BackwardCompatibility(
  migration008FilePath?: string
): Migration007CompatibilityAnalysis {
  const resolvedPath =
    migration008FilePath ||
    path.resolve(process.cwd(), 'database', 'migrations', '008_department_shift_submissions.sql');
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_008_FILE_MISSING',
      message: `Migration 008 file not found at '${resolvedPath}'.`,
      normalizedSha256: '',
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: false,
      hasDestructiveStatements: false,
    };
  }

  const rawSql = fs.readFileSync(resolvedPath, 'utf8').replace(/^\uFEFF/, '');
  const normSql = rawSql.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const normSha256 = crypto.createHash('sha256').update(normSql, 'utf8').digest('hex').toLowerCase();

  const uncommentedSql = normSql
    .split('\n')
    .filter((line) => !/^\s*--/.test(line))
    .join('\n');

  if (/\b(DROP\s+TABLE|DROP\s+COLUMN|RENAME\s+COLUMN|TRUNCATE\s+TABLE|ALTER\s+COLUMN)\b/i.test(uncommentedSql)) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_008_DESTRUCTIVE_DDL_DETECTED',
      message: 'Migration 008 contains destructive DDL statements (DROP/RENAME/TRUNCATE).',
      normalizedSha256: normSha256,
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: false,
      hasDestructiveStatements: true,
    };
  }

  if (normSha256 !== EXPECTED_MIGRATION_008_NORMALIZED_SHA256) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_008_HASH_MISMATCH',
      message: `Migration 008 normalized SHA-256 '${normSha256}' does not match verified baseline '${EXPECTED_MIGRATION_008_NORMALIZED_SHA256}'.`,
      normalizedSha256: normSha256,
      additiveTables: [],
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: true,
      hasDestructiveStatements: false,
    };
  }

  const expectedTables = [
    'departments',
    'shift_submission_batches',
    'shift_submission_items',
    'hr_shift_batch_runs',
  ];
  const additiveTables: string[] = [];
  const createTableRe = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = createTableRe.exec(uncommentedSql)) !== null) {
    additiveTables.push(m[1].toLowerCase());
  }

  for (const reqTable of expectedTables) {
    if (!additiveTables.includes(reqTable)) {
      return {
        ok: false,
        verified: false,
        reasonCode: 'MIGRATION_008_EXPECTED_TABLE_MISSING',
        message: `Migration 008 is missing expected additive table '${reqTable}'.`,
        normalizedSha256: normSha256,
        additiveTables,
        alteredColumns: [],
        addedColumns: [],
        allAlteredColumnsSafe: false,
        zeroDestructiveDdl: true,
        hasDestructiveStatements: false,
      };
    }
  }

  const alteredColumns: Array<{ columnName: string; nullable: boolean; hasDefault: boolean }> = [];
  const addColRe = /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+([^\r\n,;]+)/gi;
  while ((m = addColRe.exec(uncommentedSql)) !== null) {
    const columnName = m[1];
    const colDef = m[2].trim();
    const hasNotNull = /\bNOT\s+NULL\b/i.test(colDef);
    const hasDefault = /\bDEFAULT\b/i.test(colDef);
    const nullable = !hasNotNull;
    if (hasNotNull && !hasDefault) {
      return {
        ok: false,
        verified: false,
        reasonCode: 'MIGRATION_008_UNSAFE_NOT_NULL_COLUMN',
        message: `Column '${columnName}' in Migration 008 specifies NOT NULL without a DEFAULT value, breaking legacy inserts.`,
        normalizedSha256: normSha256,
        additiveTables,
        alteredColumns,
        addedColumns: alteredColumns,
        allAlteredColumnsSafe: false,
        zeroDestructiveDdl: true,
        hasDestructiveStatements: false,
      };
    }
    alteredColumns.push({ columnName, nullable, hasDefault });
  }

  if (alteredColumns.length === 0) {
    return {
      ok: false,
      verified: false,
      reasonCode: 'MIGRATION_008_ALTER_COLUMNS_UNVERIFIED',
      message: 'Could not verify ADD COLUMN statements in Migration 008.',
      normalizedSha256: normSha256,
      additiveTables,
      alteredColumns: [],
      addedColumns: [],
      allAlteredColumnsSafe: false,
      zeroDestructiveDdl: true,
      hasDestructiveStatements: false,
    };
  }

  return {
    ok: true,
    verified: true,
    reasonCode: 'MIGRATION_008_ADDITIVE_BACKWARD_COMPATIBLE',
    message: `Migration 008 verified as strictly additive (${additiveTables.length} tables, ${alteredColumns.length} nullable/defaulted columns on users).`,
    normalizedSha256: normSha256,
    additiveTables,
    alteredColumns,
    addedColumns: alteredColumns,
    allAlteredColumnsSafe: true,
    zeroDestructiveDdl: true,
    hasDestructiveStatements: false,
  };
}

export function verifyRollbackDatabaseCompatibility(params: {
  releaseCapability?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  targetCapabilityMode?: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE' | 'UNKNOWN_OR_UNTRUSTED';
  appliedSchemaVersions?: string[];
  appliedDatabaseMigrations?: string[];
  minSchemaVersion?: string;
  targetSnapshotAppDir?: string;
  targetMigrationsDir?: string;
  activeAppDir?: string;
  currentMigrationsDir?: string;
  targetCommitSha?: string;
  targetReleaseId?: string;
  migration007FilePath?: string;
  sqliteSandboxVerified?: boolean;
  sqliteSandboxProbeEvidence?: {
    engine: 'sqlite';
    legacyInsertWithout007ColumnsVerified: boolean;
    coreTablesQueryable: boolean;
  };
  mariadbCompatibilityVerified?: boolean;
  mariadbRuntimeProbeEvidence?: {
    engine: 'mysql';
    connectionVerified: boolean;
    checksumMismatchesCount: number;
    legacyQueriesVerified: boolean;
  };
  requireAppliedSchemaVersions?: boolean;
  requireMariaDbRuntimeVerification?: boolean;
  requireDatabaseVerification?: boolean;
}): {
  ok: true;
  compatible: true;
  releaseCapability: 'LEGACY_PRE_SCANNER_TIME' | 'SCANNER_TIME_CAPABLE';
  requiredSchemaFloor: string;
  targetMaxMigrationOnDisk: string;
  targetMaxMigration: string;
  currentMaxMigration: string;
  currentMigrationCount: number;
  discoveredCurrentMigrationNumbers: string[];
  maxBackwardCompatibleMigration: string;
  forwardMigration007BridgeUsed: boolean;
  forwardMigration008BridgeUsed: boolean;
  migration007BackwardCompatible: boolean;
  migration008BackwardCompatible: boolean;
  migration007Analysis: Migration007CompatibilityAnalysis | null;
  migration008Analysis: Migration007CompatibilityAnalysis | null;
  staticDdlAnalysisStatus: 'VERIFIED' | 'NOT_VERIFIED';
  sqliteSandboxVerificationStatus: 'VERIFIED' | 'NOT_VERIFIED';
  mariadbVerificationStatus: 'VERIFIED' | 'NOT_VERIFIED';
} {
  const directMigrationsMode = Boolean(
    params.currentMigrationsDir || params.targetMigrationsDir || params.appliedDatabaseMigrations
  );
  const schemaErrCode = directMigrationsMode
    ? 'ROLLBACK_DB_SCHEMA_INCOMPATIBLE'
    : 'ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED';

  const cap = params.releaseCapability || params.targetCapabilityMode || 'LEGACY_PRE_SCANNER_TIME';
  if (cap === 'UNKNOWN_OR_UNTRUSTED') {
    throw makeError(
      schemaErrCode,
      `${schemaErrCode}: Cannot verify database compatibility for an UNKNOWN_OR_UNTRUSTED release.`,
      409
    );
  }

  const effectiveAppliedVersions = params.appliedSchemaVersions || params.appliedDatabaseMigrations;

  if (
    (params.requireDatabaseVerification ||
      params.requireAppliedSchemaVersions ||
      params.requireMariaDbRuntimeVerification) &&
    (!effectiveAppliedVersions || effectiveAppliedVersions.length === 0)
  ) {
    throw makeError(
      schemaErrCode,
      `${schemaErrCode}: Database schema state (appliedSchemaVersions) could not be verified prior to rollback (fail-closed).`,
      409
    );
  }

  // Discover current migrations on disk
  const resolvedCurrentMigDir =
    params.currentMigrationsDir ||
    (params.activeAppDir
      ? path.join(params.activeAppDir, 'database', 'migrations')
      : path.resolve(process.cwd(), 'database', 'migrations'));

  const discoveredCurrentNumbers: number[] = [];
  if (fs.existsSync(resolvedCurrentMigDir)) {
    for (const f of fs.readdirSync(resolvedCurrentMigDir).sort()) {
      const m = /^(\d+)_/.exec(f);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > 0) {
          discoveredCurrentNumbers.push(n);
        }
      }
    }
  }
  discoveredCurrentNumbers.sort((a, b) => a - b);
  const currentMaxOnDisk =
    discoveredCurrentNumbers.length > 0
      ? discoveredCurrentNumbers[discoveredCurrentNumbers.length - 1]
      : 0;

  // Discover target migrations on disk
  const resolvedTargetMigDir =
    params.targetMigrationsDir ||
    (params.targetSnapshotAppDir ? path.join(params.targetSnapshotAppDir, 'database', 'migrations') : '');

  let targetMaxMigrationOnDisk = 0;
  let targetMigDirExists = false;
  if (resolvedTargetMigDir && fs.existsSync(resolvedTargetMigDir)) {
    targetMigDirExists = true;
    for (const f of fs.readdirSync(resolvedTargetMigDir)) {
      const m = /^(\d+)_/.exec(f);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > targetMaxMigrationOnDisk) {
          targetMaxMigrationOnDisk = n;
        }
      }
    }
  }

  let targetCommit = (params.targetCommitSha || '').trim().toLowerCase();
  let targetReleaseId = (params.targetReleaseId || '').trim();
  if ((!targetCommit || !targetReleaseId) && params.targetSnapshotAppDir) {
    const emb = readReleaseManifest(path.join(params.targetSnapshotAppDir, 'release-manifest.json'));
    if (emb) {
      if (!targetCommit && emb.commitSha) targetCommit = emb.commitSha.trim().toLowerCase();
      if (!targetReleaseId && emb.releaseId) targetReleaseId = emb.releaseId.trim();
    }
  }

  let requiredSchemaFloorNum = targetMaxMigrationOnDisk > 0 ? targetMaxMigrationOnDisk : 0;
  if (params.minSchemaVersion) {
    const digits = String(params.minSchemaVersion).replace(/\D+/g, '');
    const parsedMin = Number(digits);
    if (digits && Number.isFinite(parsedMin) && parsedMin > requiredSchemaFloorNum) {
      requiredSchemaFloorNum = parsedMin;
    }
  }

  if (targetCommit === '7297ce867133bef666ff338a50318c9b7d1efa3b' || /hf20/i.test(targetReleaseId)) {
    if (targetMaxMigrationOnDisk === 0) targetMaxMigrationOnDisk = 6;
    if (requiredSchemaFloorNum === 0) requiredSchemaFloorNum = 6;
  } else if (
    targetCommit === '8b7eebea6017c72a85c2b6d4c9a9d8e20159502d' ||
    targetCommit === 'bc229631826f8e86afdfe1be06f834f367b8c95a' ||
    targetCommit === '41d339787d45329d0a8c9b0e1f8a7fa0f3960a49' ||
    targetCommit === 'd2dbb7805c52e2a672c339f7a5c6a28a4098b5ce' ||
    /(hf23|hf24|2\.1\.(1[5-9]|[2-9]\d))/i.test(targetReleaseId) ||
    cap === 'SCANNER_TIME_CAPABLE'
  ) {
    if (targetMaxMigrationOnDisk < 7) targetMaxMigrationOnDisk = 7;
    if (requiredSchemaFloorNum < 7) requiredSchemaFloorNum = 7;
  }

  if (requiredSchemaFloorNum === 0) {
    requiredSchemaFloorNum = 6;
  }
  if (!targetMigDirExists && targetMaxMigrationOnDisk === 0) {
    targetMaxMigrationOnDisk = Math.max(requiredSchemaFloorNum, 6);
  } else if (targetMaxMigrationOnDisk === 0) {
    targetMaxMigrationOnDisk = requiredSchemaFloorNum;
  }

  // Locate Migration 007 SQL file for static DDL & nullability analysis
  const mig007Candidates: string[] = [];
  if (params.migration007FilePath) {
    mig007Candidates.push(params.migration007FilePath);
  }
  if (params.currentMigrationsDir) {
    mig007Candidates.push(
      path.join(params.currentMigrationsDir, '007_smart_shift_and_holiday_management.sql')
    );
  }
  if (params.activeAppDir) {
    mig007Candidates.push(
      path.join(params.activeAppDir, 'database', 'migrations', '007_smart_shift_and_holiday_management.sql')
    );
  }
  if (params.targetMigrationsDir) {
    mig007Candidates.push(
      path.join(params.targetMigrationsDir, '007_smart_shift_and_holiday_management.sql')
    );
  }
  if (params.targetSnapshotAppDir) {
    mig007Candidates.push(
      path.join(params.targetSnapshotAppDir, 'database', 'migrations', '007_smart_shift_and_holiday_management.sql')
    );
  }
  mig007Candidates.push(
    path.resolve(process.cwd(), 'database', 'migrations', '007_smart_shift_and_holiday_management.sql')
  );

  const resolvedMig007Path = mig007Candidates.find((p) => fs.existsSync(p));
  const mig007Analysis = resolvedMig007Path
    ? analyzeMigration007BackwardCompatibility(resolvedMig007Path)
    : null;

  // Inspect any >= 008 migration files in current/active dirs for unverified forward migrations
  const dirsToInspectForward: string[] = [];
  if (resolvedCurrentMigDir && fs.existsSync(resolvedCurrentMigDir)) {
    dirsToInspectForward.push(resolvedCurrentMigDir);
  }
  if (params.activeAppDir) {
    const activeMigDir = path.join(params.activeAppDir, 'database', 'migrations');
    if (fs.existsSync(activeMigDir) && !dirsToInspectForward.includes(activeMigDir)) {
      dirsToInspectForward.push(activeMigDir);
    }
  }
  for (const dirPath of dirsToInspectForward) {
    const sqlFiles = fs.readdirSync(dirPath).filter((f) => f.endsWith('.sql')).sort();
    const mig008Files = sqlFiles.filter((f) => /^0*8_/.test(f));
    if (mig008Files.length > 1) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Multiple 008_* migration files detected (${mig008Files.join(', ')}); cannot verify rollback compatibility.`,
        409
      );
    }
    for (const f of sqlFiles) {
      const m = /^(\d+)_/.exec(f);
      if (!m) continue;
      const n = Number(m[1]);
      if (n >= 9) {
        throw makeError(
          schemaErrCode,
          `${schemaErrCode}: Unverified forward migration '${f}' (version ${n}) detected; rollback blocked fail-closed.`,
          409
        );
      }
      if (n === 8) {
        if (f !== '008_department_shift_submissions.sql') {
          throw makeError(
            schemaErrCode,
            `${schemaErrCode}: Unverified migration 008 file '${f}' detected; rollback blocked fail-closed.`,
            409
          );
        }
        const check008 = analyzeMigration008BackwardCompatibility(path.join(dirPath, f));
        if (!check008.ok) {
          throw makeError(
            schemaErrCode,
            `${schemaErrCode}: Migration 008 backward-compatibility verification failed (${check008.message}).`,
            409
          );
        }
      }
    }
  }

  // Locate Migration 008 SQL file for static DDL & nullability analysis
  const mig008Candidates: string[] = [];
  if (params.currentMigrationsDir) {
    mig008Candidates.push(
      path.join(params.currentMigrationsDir, '008_department_shift_submissions.sql')
    );
  }
  if (params.activeAppDir) {
    mig008Candidates.push(
      path.join(params.activeAppDir, 'database', 'migrations', '008_department_shift_submissions.sql')
    );
  }
  if (params.targetMigrationsDir) {
    mig008Candidates.push(
      path.join(params.targetMigrationsDir, '008_department_shift_submissions.sql')
    );
  }
  if (params.targetSnapshotAppDir) {
    mig008Candidates.push(
      path.join(params.targetSnapshotAppDir, 'database', 'migrations', '008_department_shift_submissions.sql')
    );
  }
  mig008Candidates.push(
    path.resolve(process.cwd(), 'database', 'migrations', '008_department_shift_submissions.sql')
  );

  const resolvedMig008Path = mig008Candidates.find((p) => fs.existsSync(p));
  const mig008Analysis = resolvedMig008Path
    ? analyzeMigration008BackwardCompatibility(resolvedMig008Path)
    : null;

  let maxKnownBackwardCompatible = targetMaxMigrationOnDisk;
  if (targetMaxMigrationOnDisk <= 6 && mig007Analysis?.ok) {
    maxKnownBackwardCompatible = 7;
  }
  if (maxKnownBackwardCompatible >= 7 && mig008Analysis?.ok) {
    maxKnownBackwardCompatible = 8;
  }

  if (directMigrationsMode && currentMaxOnDisk < requiredSchemaFloorNum) {
    throw makeError(
      schemaErrCode,
      `${schemaErrCode}: Current schema on disk (${String(currentMaxOnDisk).padStart(3, '0')}) is below required schema floor (${String(requiredSchemaFloorNum).padStart(3, '0')}) for target release.`,
      409
    );
  }

  if (directMigrationsMode && currentMaxOnDisk > maxKnownBackwardCompatible) {
    throw makeError(
      schemaErrCode,
      `${schemaErrCode}: Current schema on disk (${String(currentMaxOnDisk).padStart(3, '0')}) exceeds max verified backward-compatible schema (${String(maxKnownBackwardCompatible).padStart(3, '0')}).`,
      409
    );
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
              schemaErrCode,
              `${schemaErrCode}: Active application contains forward migration '${f}' (version ${n} > ${maxKnownBackwardCompatible}) incompatible with rollback target.`,
              409
            );
          }
        }
      }
    }
  }

  let forwardMigration007BridgeUsed =
    (currentMaxOnDisk === 7 || currentMaxOnDisk === 8) && targetMaxMigrationOnDisk <= 6;
  let forwardMigration008BridgeUsed =
    currentMaxOnDisk === 8 && targetMaxMigrationOnDisk <= 7;
  let effectiveMaxApplied = currentMaxOnDisk;
  const hasAppliedVersions = Boolean(effectiveAppliedVersions && effectiveAppliedVersions.length > 0);

  if (hasAppliedVersions && effectiveAppliedVersions) {
    let maxApplied = 0;
    for (const vStr of effectiveAppliedVersions) {
      const mPrefix = /^(\d+)/.exec(String(vStr || '').trim());
      const digits = mPrefix ? mPrefix[1] : String(vStr || '').replace(/\D+/g, '');
      const n = Number(digits);
      if (!digits || !Number.isFinite(n) || n <= 0) {
        throw makeError(
          schemaErrCode,
          `${schemaErrCode}: Unrecognized applied schema version '${vStr}'.`,
          409
        );
      }
      if (n > maxApplied) maxApplied = n;
      if (n > maxKnownBackwardCompatible) {
        throw makeError(
          schemaErrCode,
          `${schemaErrCode}: Database has applied schema version '${vStr}' (${n} > max backward-compatible ${maxKnownBackwardCompatible}) which is incompatible with ${cap}.`,
          409
        );
      }
    }
    effectiveMaxApplied = maxApplied;

    if (params.minSchemaVersion && !compareSchemaVersions(effectiveAppliedVersions, params.minSchemaVersion)) {
      throw makeError(
        'ROLLBACK_DB_INCOMPATIBLE',
        `ROLLBACK_DB_INCOMPATIBLE: Snapshot requires minSchemaVersion ${params.minSchemaVersion} which is not satisfied by current database.`,
        409
      );
    }

    if (maxApplied < requiredSchemaFloorNum) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Database max applied schema version (${String(maxApplied).padStart(3, '0')}) is below required schema floor (${String(requiredSchemaFloorNum).padStart(3, '0')}) for target release.`,
        409
      );
    }

    if ((maxApplied === 7 || maxApplied === 8) && targetMaxMigrationOnDisk <= 6) {
      forwardMigration007BridgeUsed = true;
    }
    if (maxApplied === 8 && targetMaxMigrationOnDisk <= 7) {
      forwardMigration008BridgeUsed = true;
    }
  }

  const sqliteEvidenceVerified = Boolean(
    hasAppliedVersions &&
      params.sqliteSandboxProbeEvidence &&
      params.sqliteSandboxProbeEvidence.engine === 'sqlite' &&
      params.sqliteSandboxProbeEvidence.legacyInsertWithout007ColumnsVerified === true &&
      params.sqliteSandboxProbeEvidence.coreTablesQueryable === true
  );

  const mariadbEvidenceVerified = Boolean(
    hasAppliedVersions &&
      params.mariadbRuntimeProbeEvidence &&
      params.mariadbRuntimeProbeEvidence.engine === 'mysql' &&
      params.mariadbRuntimeProbeEvidence.connectionVerified === true &&
      params.mariadbRuntimeProbeEvidence.checksumMismatchesCount === 0 &&
      params.mariadbRuntimeProbeEvidence.legacyQueriesVerified === true
  );

  if (forwardMigration007BridgeUsed) {
    if (!mig007Analysis || !mig007Analysis.ok) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Cannot roll back from Schema 00${effectiveMaxApplied} to Schema 006 target because Migration 007 backward-compatibility analysis failed (${mig007Analysis?.message || '007 SQL missing'}).`,
        409
      );
    }
    if (params.requireMariaDbRuntimeVerification && !mariadbEvidenceVerified) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Schema 00${effectiveMaxApplied} -> HOTFIX #20 rollback requires verified MariaDB runtime compatibility evidence (caller-supplied boolean flags alone are not accepted; mariadbVerificationStatus=NOT_VERIFIED).`,
        409
      );
    }
  }
  if (forwardMigration008BridgeUsed) {
    if (!mig008Analysis || !mig008Analysis.ok) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Cannot roll back from Schema 008 to Schema 00${targetMaxMigrationOnDisk} target because Migration 008 backward-compatibility analysis failed (${mig008Analysis?.message || '008 SQL missing'}).`,
        409
      );
    }
    if (params.requireMariaDbRuntimeVerification && !mariadbEvidenceVerified) {
      throw makeError(
        schemaErrCode,
        `${schemaErrCode}: Schema 008 -> Schema 00${targetMaxMigrationOnDisk} rollback requires verified MariaDB runtime compatibility evidence (caller-supplied boolean flags alone are not accepted; mariadbVerificationStatus=NOT_VERIFIED).`,
        409
      );
    }
  } else if (params.requireMariaDbRuntimeVerification && !mariadbEvidenceVerified) {
    throw makeError(
      schemaErrCode,
      `${schemaErrCode}: Rollback requires verified MariaDB runtime compatibility evidence (mariadbVerificationStatus=NOT_VERIFIED).`,
      409
    );
  }

  const staticDdlVerified =
    Boolean(mig007Analysis?.ok) &&
    ((!forwardMigration008BridgeUsed && !mig008Analysis) || Boolean(mig008Analysis?.ok));

  return {
    ok: true,
    compatible: true,
    releaseCapability: cap,
    requiredSchemaFloor: String(requiredSchemaFloorNum).padStart(3, '0'),
    targetMaxMigrationOnDisk: String(targetMaxMigrationOnDisk).padStart(3, '0'),
    targetMaxMigration: String(targetMaxMigrationOnDisk).padStart(3, '0'),
    currentMaxMigration: String(effectiveMaxApplied).padStart(3, '0'),
    currentMigrationCount: discoveredCurrentNumbers.length,
    discoveredCurrentMigrationNumbers: discoveredCurrentNumbers.map((n) => String(n).padStart(3, '0')),
    maxBackwardCompatibleMigration: String(maxKnownBackwardCompatible).padStart(3, '0'),
    forwardMigration007BridgeUsed,
    forwardMigration008BridgeUsed,
    migration007BackwardCompatible: Boolean(mig007Analysis?.ok),
    migration008BackwardCompatible: Boolean(mig008Analysis?.ok),
    migration007Analysis: mig007Analysis,
    migration008Analysis: mig008Analysis,
    staticDdlAnalysisStatus: staticDdlVerified ? 'VERIFIED' : 'NOT_VERIFIED',
    sqliteSandboxVerificationStatus: sqliteEvidenceVerified ? 'VERIFIED' : 'NOT_VERIFIED',
    mariadbVerificationStatus: mariadbEvidenceVerified ? 'VERIFIED' : 'NOT_VERIFIED',
  };
}

export type LegacyRollbackEvidenceType =
  | 'SYNTHETIC_FIXTURE'
  | 'HISTORICAL_CHECKOUT_STATIC_VERIFICATION'
  | 'ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST';

export interface LegacyRollbackVerificationEvidenceReport {
  evidenceCategories: readonly LegacyRollbackEvidenceType[];
  highestVerifiedEvidenceType: LegacyRollbackEvidenceType | 'NONE';
  syntheticFixtureStatus: 'VERIFIED' | 'NOT_VERIFIED';
  historicalCheckoutStaticVerificationStatus: 'VERIFIED' | 'NOT_VERIFIED';
  actualHistoricalRollbackStatus: 'VERIFIED' | 'NOT_VERIFIED';
  verifiedHistoricalCommits: string[];
  fullLifecycleSteps: {
    historicalReleaseBuiltFromCheckout: boolean;
    historicalServiceActivated: boolean;
    historicalHealthCheckPassed: boolean;
    historicalLiveRollbackExecuted: boolean;
  };
}

export function classifyLegacyRollbackVerificationEvidence(params: {
  syntheticFixtureRollbackVerified?: boolean;
  historicalCheckoutStaticVerified?: boolean;
  verifiedHistoricalCommits?: string[];
  historicalReleaseBuiltFromCheckout?: boolean;
  historicalServiceActivated?: boolean;
  historicalHealthCheckPassed?: boolean;
  historicalLiveRollbackExecuted?: boolean;
}): LegacyRollbackVerificationEvidenceReport {
  const verifiedCommits = Array.isArray(params.verifiedHistoricalCommits)
    ? params.verifiedHistoricalCommits.filter((c) => /^[0-9a-f]{40}$/i.test(String(c || '').trim()))
    : [];
  const actualFullCycleVerified = Boolean(
    params.historicalReleaseBuiltFromCheckout &&
      params.historicalServiceActivated &&
      params.historicalHealthCheckPassed &&
      params.historicalLiveRollbackExecuted &&
      verifiedCommits.length > 0
  );
  const historicalStaticVerified = Boolean(
    params.historicalCheckoutStaticVerified && verifiedCommits.length > 0
  );
  const syntheticVerified = Boolean(params.syntheticFixtureRollbackVerified);

  let highestVerifiedEvidenceType: LegacyRollbackEvidenceType | 'NONE' = 'NONE';
  if (actualFullCycleVerified) {
    highestVerifiedEvidenceType = 'ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST';
  } else if (historicalStaticVerified) {
    highestVerifiedEvidenceType = 'HISTORICAL_CHECKOUT_STATIC_VERIFICATION';
  } else if (syntheticVerified) {
    highestVerifiedEvidenceType = 'SYNTHETIC_FIXTURE';
  }

  return {
    evidenceCategories: [
      'SYNTHETIC_FIXTURE',
      'HISTORICAL_CHECKOUT_STATIC_VERIFICATION',
      'ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST',
    ] as const,
    highestVerifiedEvidenceType,
    syntheticFixtureStatus: syntheticVerified ? 'VERIFIED' : 'NOT_VERIFIED',
    historicalCheckoutStaticVerificationStatus: historicalStaticVerified
      ? 'VERIFIED'
      : 'NOT_VERIFIED',
    actualHistoricalRollbackStatus: actualFullCycleVerified ? 'VERIFIED' : 'NOT_VERIFIED',
    verifiedHistoricalCommits: verifiedCommits,
    fullLifecycleSteps: {
      historicalReleaseBuiltFromCheckout: Boolean(params.historicalReleaseBuiltFromCheckout),
      historicalServiceActivated: Boolean(params.historicalServiceActivated),
      historicalHealthCheckPassed: Boolean(params.historicalHealthCheckPassed),
      historicalLiveRollbackExecuted: Boolean(params.historicalLiveRollbackExecuted),
    },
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
    targetCommitSha: snapCommit,
    targetReleaseId: approvedEntry.id,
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



