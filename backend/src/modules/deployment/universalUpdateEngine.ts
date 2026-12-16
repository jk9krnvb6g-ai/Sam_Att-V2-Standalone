/**
 * ============================================================================
 * SAM-DEV V1.4 — Universal 3-Mode Update Engine & 21-Step Lifecycle Pipeline
 * ไฟล์: backend/src/modules/deployment/universalUpdateEngine.ts
 * ============================================================================
 * รองรับ 3 โหมดการอัปเดตอย่างเป็นเอกภาพ:
 * - Mode A (GITHUB_RELEASE): ตรวจสอบและสั่งอัปเดตจาก GitHub Release ผ่าน Approved Policy
 * - Mode B (ZIP_UPLOAD): อัปโหลดไฟล์ Release .zip ผ่าน Web UI (ป้องกัน ZIP-Slip, ตรวจ Manifest + Integrity + Detached Trust Anchor)
 * - Mode C (LOCAL_PACKAGE): สแกนและติดตั้งแพ็กเกจ .zip ออฟไลน์ใน <ApplicationRoot>\Update\Downloads
 *
 * หลักความปลอดภัย:
 * - autoUpdate = false เสมอ (ห้ามอัปเดตอัตโนมัติ)
 * - ห้ามเชื่อถือ Checksum ที่แนบมาภายใน ZIP เพียงอย่างเดียว ต้องเทียบกับ Detached External Trust Anchor
 *   ใน Update\Policy (approved-releases.json หรือไฟล์ .trust.json ที่เซ็น HMAC-SHA256 ด้วย release-trust.key)
 * - ไม่แตะต้อง Application อื่น, ไม่ลบ .env หรือ Certs, ไม่แก้ไข DB Schema อัตโนมัติ
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Readable } from 'stream';
import { loadConfig } from '../../config/env.ts';
import {
  assertNoSymlinkOrReparsePoint,
  assertPathWithinBase,
  resolveUnifiedRootPaths,
} from '../../config/rootResolver.ts';
import {
  enqueueBoundedDeployRequest,
  loadApprovedReleasePolicy,
  type ApprovedReleaseEntry,
} from './releasePolicy.ts';
import {
  createWebSubmissionDeployJob,
  generateDeployJobId,
  resolveSnapshotRootDir,
} from './jobStore.ts';
import {
  computeFileSha256Chunked,
  createZipError,
  inspectZipBuffer,
  inspectZipFile,
  type InspectedZipArchive,
  type InspectedZipEntry,
} from './zipUtil.ts';

export type UniversalUpdateMode = 'GITHUB_RELEASE' | 'ZIP_UPLOAD' | 'LOCAL_PACKAGE';

export interface CanonicalUpdateStepDefinition {
  stepNumber: number;
  id: string;
  titleThai: string;
  phase: 'SECURITY' | 'VALIDATION' | 'BACKUP' | 'ACTIVATION' | 'VERIFICATION';
}

export const CANONICAL_21_UPDATE_STEPS: readonly CanonicalUpdateStepDefinition[] = [
  { stepNumber: 1, id: 'AUTH_AND_REAUTH', titleThai: 'ยืนยันสิทธิ์ ADMIN และการยืนยันตัวตนซ้ำ', phase: 'SECURITY' },
  { stepNumber: 2, id: 'ACQUIRE_LIFECYCLE_LOCK', titleThai: 'ขอรับ Lifecycle Lock ป้องกันการรันซ้อน', phase: 'SECURITY' },
  { stepNumber: 3, id: 'SELECT_UPDATE_SOURCE', titleThai: 'ตรวจสอบแหล่งแพ็กเกจ (GitHub / Upload ZIP / Local Package)', phase: 'VALIDATION' },
  { stepNumber: 4, id: 'ISOLATE_STAGING_UNZIP', titleThai: 'ตรวจ ZIP-Slip และแยกแตกไฟล์ใน Staging แยกอิสระ', phase: 'VALIDATION' },
  { stepNumber: 5, id: 'VALIDATE_MANIFEST_SCHEMA', titleThai: 'ตรวจสอบโครงสร้าง application-manifest และ release-manifest', phase: 'VALIDATION' },
  { stepNumber: 6, id: 'VERIFY_PACKAGE_COUNTS_AND_SIZE', titleThai: 'ตรวจจำนวนไฟล์และขอบเขตขนาดแพ็กเกจ', phase: 'VALIDATION' },
  { stepNumber: 7, id: 'VERIFY_DETACHED_TRUST_ANCHOR', titleThai: 'ตรวจ Detached Trust Anchor (SHA-256 / HMAC / Approved Policy)', phase: 'SECURITY' },
  { stepNumber: 8, id: 'VERIFY_APPLICATION_IDENTITY', titleThai: 'ตรวจเอกลักษณ์โปรแกรม (SamAttV2Standalone) ป้องกันผิดแอป', phase: 'SECURITY' },
  { stepNumber: 9, id: 'CHECK_RUNTIME_AND_SERVICE_COMPAT', titleThai: 'ตรวจความเข้ากันได้ของ Private Node Runtime (>=22 <27)', phase: 'VALIDATION' },
  { stepNumber: 10, id: 'CHECK_DB_SCHEMA_GATE', titleThai: 'ตรวจ DB Schema Compatibility (App-Only Gate)', phase: 'VALIDATION' },
  { stepNumber: 11, id: 'VERIFY_CONFIG_AND_CERTS_PRESERVED', titleThai: 'ยืนยันการเก็บรักษา Config, .env, Certs และ Data', phase: 'SECURITY' },
  { stepNumber: 12, id: 'VERIFY_STAGING_INTEGRITY', titleThai: 'ตรวจความครบถ้วนไฟล์ Build และ ScannerSyncCli.exe ใน Staging', phase: 'VALIDATION' },
  { stepNumber: 13, id: 'CREATE_PRE_UPDATE_BACKUP', titleThai: 'สำรอง Snapshot ก่อนอัปเดตพร้อมค่า SHA-256', phase: 'BACKUP' },
  { stepNumber: 14, id: 'STOP_ONLY_SAM_ATT_SERVICE', titleThai: 'หยุดเฉพาะ Service SamAttV2Standalone (ไม่กระทบแอปอื่น)', phase: 'ACTIVATION' },
  { stepNumber: 15, id: 'ATOMIC_RELEASE_SWAP', titleThai: 'สลับโฟลเดอร์ App/Release สู่เวอร์ชันใหม่อย่างสมบูรณ์', phase: 'ACTIVATION' },
  { stepNumber: 16, id: 'VERIFY_BUNDLED_DEPENDENCIES', titleThai: 'ตรวจสอบ Dependencies แบบ Offline (ห้าม npm install หน้างาน)', phase: 'ACTIVATION' },
  { stepNumber: 17, id: 'START_ONLY_SAM_ATT_SERVICE', titleThai: 'เริ่มการทำงานเฉพาะ Service SamAttV2Standalone', phase: 'ACTIVATION' },
  { stepNumber: 18, id: 'PROBE_HTTPS_HEALTH_CHECK', titleThai: 'ทดสอบ HTTPS /api/Sam_Att/health และ Readiness จริง', phase: 'VERIFICATION' },
  { stepNumber: 19, id: 'VERIFY_POST_UPDATE_VERSION', titleThai: 'ยืนยันเวอร์ชันและ Release Manifest หลังสลับรุ่น', phase: 'VERIFICATION' },
  { stepNumber: 20, id: 'RECORD_HISTORY_AND_ROLLBACK_GUARD', titleThai: 'บันทึกประวัติอัปเดต (พร้อม Rollback ทันทีหากไม่ผ่าน)', phase: 'VERIFICATION' },
  { stepNumber: 21, id: 'RELEASE_LIFECYCLE_LOCK', titleThai: 'ปลด Lifecycle Lock และสรุปสถานะปลอดภัย', phase: 'VERIFICATION' },
] as const;

export interface DetachedTrustMetadata {
  schemaVersion: 1;
  applicationId: string;
  version: string;
  commitSha: string;
  archiveSha256: string;
  signer?: string;
  issuedAt?: string;
  hmacSha256: string;
}

export interface InspectedUpdatePackageReport {
  valid: boolean;
  mode: 'ZIP_UPLOAD' | 'LOCAL_PACKAGE';
  packageFileName: string;
  packagePath: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  entryCount: number;
  totalUncompressedBytes: number;
  applicationId: string | null;
  applicationName: string | null;
  serviceName: string | null;
  version: string | null;
  releaseTag: string | null;
  commitSha: string | null;
  minSchemaVersion: string | null;
  integrityManifestPresent: boolean;
  integrityVerifiedFileCount: number;
  trustAnchorStatus: 'APPROVED_POLICY_MATCH' | 'DETACHED_HMAC_TRUSTED' | 'UNTRUSTED_PACKAGE_ANCHOR';
  trustAnchorDetailThai: string;
  approvedReleaseMatch: ApprovedReleaseEntry | null;
  errors: Array<{ code: string; messageThai: string }>;
  warnings: string[];
}

export interface LocalPackageCatalogEntry {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
  hasDetachedTrustFile: boolean;
  sha256: string | null;
}

function getCanonicalEntriesByLowerPath(archive: InspectedZipArchive): {
  rootPrefix: string;
  byRelLower: Map<string, InspectedZipEntry>;
} {
  const byRelLower = new Map<string, InspectedZipEntry>();
  if (archive.entries.length === 0) {
    return { rootPrefix: '', byRelLower };
  }

  // Detect optional single top-level wrapper folder (e.g. Sam_Att-V2.0.0/application-manifest.json)
  const firstSegments = new Set<string>();
  let hasRootLevelManifest = false;
  for (const e of archive.entries) {
    const parts = e.path.split('/');
    if (parts.length === 1) {
      if (
        e.path.toLowerCase() === 'application-manifest.json' ||
        e.path.toLowerCase() === 'release-manifest.json'
      ) {
        hasRootLevelManifest = true;
      }
    }
    firstSegments.add(parts[0]);
  }

  const rootPrefix =
    !hasRootLevelManifest && firstSegments.size === 1
      ? `${Array.from(firstSegments)[0]}/`
      : '';

  for (const entry of archive.entries) {
    const rel = rootPrefix && entry.path.startsWith(rootPrefix)
      ? entry.path.slice(rootPrefix.length)
      : entry.path;
    byRelLower.set(rel.toLowerCase(), entry);
  }

  return { rootPrefix, byRelLower };
}

function readJsonEntrySafe(entry: InspectedZipEntry | undefined): Record<string, unknown> | null {
  if (!entry) return null;
  try {
    const text = entry.content.toString('utf8').replace(/^\uFEFF/, '').trim();
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function computeDetachedPackageTrustHmac(
  payload: {
    applicationId: string;
    version: string;
    commitSha: string;
    archiveSha256: string;
  },
  trustKeySecret: string
): string {
  const canonical = JSON.stringify({
    schemaVersion: 1,
    applicationId: payload.applicationId.trim().toLowerCase(),
    version: payload.version.trim(),
    commitSha: payload.commitSha.trim().toLowerCase(),
    archiveSha256: payload.archiveSha256.trim().toLowerCase(),
  });
  return crypto.createHmac('sha256', trustKeySecret).update(canonical).digest('hex');
}

function resolveTrustKeyFromPolicyDir(policyDir: string): string | null {
  const envKey = process.env.SAM_ATT_RELEASE_TRUST_KEY?.trim();
  if (envKey && envKey.length >= 16) {
    return envKey;
  }
  const keyFile = path.join(policyDir, 'release-trust.key');
  if (fs.existsSync(keyFile)) {
    assertNoSymlinkOrReparsePoint(keyFile, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (raw.length >= 16) return raw;
  }
  return null;
}

function verifyDetachedTrustAnchor(options: {
  archiveSha256: string;
  packageFileName: string;
  applicationId: string;
  version: string | null;
  commitSha: string | null;
  policyDir: string;
}): {
  trusted: boolean;
  status: InspectedUpdatePackageReport['trustAnchorStatus'];
  detailThai: string;
  approvedReleaseMatch: ApprovedReleaseEntry | null;
} {
  const policyStatus = loadApprovedReleasePolicy();
  const findMatchingRelease = (releases: ApprovedReleaseEntry[]): ApprovedReleaseEntry | undefined =>
    releases.find((entry) => {
      if (!entry.artifactSha256) return false;
      if (entry.artifactSha256.toLowerCase() !== options.archiveSha256.toLowerCase()) return false;
      if (options.commitSha && entry.commitSha.toLowerCase() !== options.commitSha.toLowerCase()) {
        return false;
      }
      return Boolean(entry.provenance && entry.provenance.trim().length >= 3);
    });

  if (policyStatus.policyValid) {
    const matchedApproved = findMatchingRelease(policyStatus.policy.approvedReleases);
    if (matchedApproved) {
      return {
        trusted: true,
        status: 'APPROVED_POLICY_MATCH',
        detailThai: `ตรงกับนโยบายรุ่นที่ผ่านการอนุมัติ (${matchedApproved.id} / Provenance: ${matchedApproved.provenance})`,
        approvedReleaseMatch: matchedApproved,
      };
    }
  }

  // Also check unified SAM-DEV V1.4 Update/Policy/approved-releases.json (written by controlled release promotion)
  const unifiedPolicyPath = path.join(options.policyDir, 'approved-releases.json');
  if (fs.existsSync(unifiedPolicyPath)) {
    assertNoSymlinkOrReparsePoint(unifiedPolicyPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    try {
      const raw = JSON.parse(fs.readFileSync(unifiedPolicyPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.autoUpdate !== true && Array.isArray(raw.approvedReleases)) {
        const validEntries: ApprovedReleaseEntry[] = [];
        for (const item of raw.approvedReleases) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
          const e = item as Record<string, unknown>;
          const id = String(e.id || '').trim();
          const version = String(e.version || '').trim();
          const commitSha = String(e.commitSha || '').trim().toLowerCase();
          const artifactSha256 = typeof e.artifactSha256 === 'string' ? e.artifactSha256.trim().toLowerCase() : '';
          const provenance = typeof e.provenance === 'string' ? e.provenance.trim() : '';
          if (id && version && /^[a-f0-9]{40}$/.test(commitSha) && /^[a-f0-9]{64}$/.test(artifactSha256) && provenance.length >= 3) {
            validEntries.push({
              id,
              version,
              releaseTag: String(e.releaseTag || `v${version}`).trim(),
              commitSha,
              artifactSha256,
              minSchemaVersion: String(e.minSchemaVersion || '006').trim(),
              publishedAt: typeof e.publishedAt === 'string' ? e.publishedAt : new Date(0).toISOString(),
              provenance,
              notesThai: typeof e.notesThai === 'string' ? e.notesThai : '',
              rollbackAllowed: e.rollbackAllowed !== false,
            });
          }
        }
        const matchedUnified = findMatchingRelease(validEntries);
        if (matchedUnified) {
          return {
            trusted: true,
            status: 'APPROVED_POLICY_MATCH',
            detailThai: `ตรงกับนโยบายรุ่นที่ผ่านการอนุมัติใน Update\\Policy (${matchedUnified.id} / Provenance: ${matchedUnified.provenance})`,
            approvedReleaseMatch: matchedUnified,
          };
        }
      }
    } catch {
      // Malformed unified policy fails closed and falls through
    }
  }

  // Fallback detached trust anchor: external .trust.json inside Update/Policy signed by external trust key
  const trustSidecarCandidates = [
    path.join(options.policyDir, `${options.packageFileName}.trust.json`),
    path.join(options.policyDir, `${options.archiveSha256.toLowerCase()}.trust.json`),
  ];
  const trustKey = resolveTrustKeyFromPolicyDir(options.policyDir);
  if (trustKey) {
    for (const sidecarPath of trustSidecarCandidates) {
      if (!fs.existsSync(sidecarPath)) continue;
      assertNoSymlinkOrReparsePoint(sidecarPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      try {
        const raw = JSON.parse(fs.readFileSync(sidecarPath, 'utf8').replace(/^\uFEFF/, '')) as Partial<DetachedTrustMetadata>;
        if (
          raw.schemaVersion === 1 &&
          typeof raw.archiveSha256 === 'string' &&
          raw.archiveSha256.toLowerCase() === options.archiveSha256.toLowerCase() &&
          typeof raw.commitSha === 'string' &&
          /^[a-f0-9]{40}$/i.test(raw.commitSha) &&
          typeof raw.version === 'string' &&
          raw.version.trim().length > 0 &&
          typeof raw.applicationId === 'string' &&
          typeof raw.hmacSha256 === 'string'
        ) {
          if (options.commitSha && raw.commitSha.toLowerCase() !== options.commitSha.toLowerCase()) {
            continue;
          }
          if (options.version && raw.version.trim() !== options.version.trim()) {
            continue;
          }
          const expectedHmac = computeDetachedPackageTrustHmac(
            {
              applicationId: raw.applicationId,
              version: raw.version,
              commitSha: raw.commitSha,
              archiveSha256: raw.archiveSha256,
            },
            trustKey
          );
          const actualBuf = Buffer.from(raw.hmacSha256.toLowerCase(), 'utf8');
          const expectedBuf = Buffer.from(expectedHmac.toLowerCase(), 'utf8');
          if (actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf)) {
            const syntheticApproved: ApprovedReleaseEntry = {
              id: `detached-${raw.version}-${raw.commitSha.slice(0, 8)}`,
              version: raw.version.trim(),
              releaseTag: `v${raw.version.trim()}`,
              commitSha: raw.commitSha.toLowerCase(),
              artifactSha256: raw.archiveSha256.toLowerCase(),
              minSchemaVersion: '006',
              publishedAt: raw.issuedAt || new Date().toISOString(),
              provenance: `detached-trust-anchor:${raw.signer || 'hospital-release-authority'}`,
              notesThai: 'รับรองด้วย Detached Trust Anchor ใน Update\\Policy',
              rollbackAllowed: true,
            };
            return {
              trusted: true,
              status: 'DETACHED_HMAC_TRUSTED',
              detailThai: `ผ่านการตรวจลายเซ็น HMAC-SHA256 จาก Detached Trust Anchor ภายนอก (${path.basename(sidecarPath)})`,
              approvedReleaseMatch: syntheticApproved,
            };
          }
        }
      } catch {
        // Ignore malformed candidate and fall through to fail-closed
      }
    }
  }

  return {
    trusted: false,
    status: 'UNTRUSTED_PACKAGE_ANCHOR',
    detailThai:
      'UNTRUSTED_PACKAGE_ANCHOR: ไม่พบหลักฐานรับรองภายนอกสำหรับไฟล์แพ็กเกจนี้ใน Update\\Policy (ห้ามเชื่อถือไฟล์ Checksum ที่แนบภายใน ZIP เอง)',
    approvedReleaseMatch: null,
  };
}

/**
 * ตรวจสอบแพ็กเกจ .zip สำหรับอัปเดตทั้ง Mode B (Upload) และ Mode C (Local)
 */
export function inspectUpdatePackageFile(options: {
  packagePath: string;
  mode: 'ZIP_UPLOAD' | 'LOCAL_PACKAGE';
  applicationRoot?: string;
}): InspectedUpdatePackageReport {
  const cfg = loadConfig();
  const explicitDiffersFromCfg = Boolean(
    options.applicationRoot &&
      path.resolve(options.applicationRoot) !== path.resolve(cfg.paths.samAttRoot)
  );
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options.applicationRoot || cfg.paths.samAttRoot,
    ...(explicitDiffersFromCfg
      ? { forceUnifiedMode: true }
      : {
          envOverrides: {
            deploymentsDir: cfg.paths.deploymentsDir,
            backupDir: cfg.paths.backupDir,
            configDir: cfg.paths.configDir,
            logsDir: cfg.paths.logsDir,
          },
        }),
  });

  const resolvedPkgPath = assertPathWithinBase(paths.updateDownloadsDir, options.packagePath, 'updatePackagePath');
  assertNoSymlinkOrReparsePoint(resolvedPkgPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const packageFileName = path.basename(resolvedPkgPath);

  if (!fs.existsSync(resolvedPkgPath)) {
    throw createZipError('PACKAGE_NOT_FOUND', `PACKAGE_NOT_FOUND: ไม่พบไฟล์แพ็กเกจ '${packageFileName}'`, 404);
  }

  const archive = inspectZipFile(resolvedPkgPath);
  const { byRelLower } = getCanonicalEntriesByLowerPath(archive);
  const errors: Array<{ code: string; messageThai: string }> = [];
  const warnings: string[] = [];

  const appManifest = readJsonEntrySafe(byRelLower.get('application-manifest.json'));
  const releaseManifest = readJsonEntrySafe(byRelLower.get('release-manifest.json'));
  const pkgJson = readJsonEntrySafe(byRelLower.get('package.json'));
  const integrityManifest = readJsonEntrySafe(byRelLower.get('file-integrity-manifest.json'));

  const applicationId = String(
    appManifest?.applicationId || releaseManifest?.applicationId || pkgJson?.name || ''
  ).trim() || null;
  const applicationName = String(
    appManifest?.applicationName || releaseManifest?.applicationName || ''
  ).trim() || null;
  const serviceName = String(
    appManifest?.serviceName || releaseManifest?.serviceName || ''
  ).trim() || null;

  const isSamAttId =
    (applicationId && /^(sam-att-v2-standalone|sam_att_v2_standalone)$/i.test(applicationId)) ||
    (serviceName && /^SamAttV2Standalone$/i.test(serviceName));

  if (!isSamAttId) {
    errors.push({
      code: 'WRONG_APPLICATION_PACKAGE',
      messageThai: `WRONG_APPLICATION_PACKAGE: แพ็กเกจนี้ไม่ใช่ของ Sam_Att V2 Standalone (applicationId=${applicationId || 'unknown'}, serviceName=${serviceName || 'unknown'})`,
    });
  }

  const version = String(
    releaseManifest?.version || appManifest?.version || pkgJson?.version || ''
  ).trim() || null;
  const releaseTag = String(
    releaseManifest?.releaseTag || (version ? `v${version}` : '')
  ).trim() || null;
  const rawCommit = String(releaseManifest?.commitSha || '').trim().toLowerCase();
  const commitSha = /^[a-f0-9]{40}$/.test(rawCommit) ? rawCommit : null;
  const minSchemaVersion = String(
    releaseManifest?.minSchemaVersion || appManifest?.minSchemaVersion || '006'
  ).trim();

  if (!appManifest && !releaseManifest) {
    errors.push({
      code: 'MISSING_RELEASE_MANIFEST',
      messageThai: 'MISSING_RELEASE_MANIFEST: ไม่พบไฟล์ application-manifest.json หรือ release-manifest.json ในแพ็กเกจ',
    });
  }

  // Verify internal file-integrity-manifest.json against actual entries in the ZIP
  let integrityVerifiedFileCount = 0;
  if (integrityManifest) {
    const fileHashes =
      (integrityManifest.files && typeof integrityManifest.files === 'object'
        ? (integrityManifest.files as Record<string, unknown>)
        : null) ||
      (integrityManifest.checksums && typeof integrityManifest.checksums === 'object'
        ? (integrityManifest.checksums as Record<string, unknown>)
        : null);

    if (!fileHashes) {
      errors.push({
        code: 'INVALID_INTEGRITY_MANIFEST',
        messageThai: 'INVALID_INTEGRITY_MANIFEST: รูปแบบ file-integrity-manifest.json ไม่ถูกต้อง',
      });
    } else {
      for (const [relPathRaw, expectedRaw] of Object.entries(fileHashes)) {
        const cleanRel = relPathRaw.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
        const expectedSha = typeof expectedRaw === 'string'
          ? expectedRaw.trim().toLowerCase()
          : (expectedRaw && typeof expectedRaw === 'object' && typeof (expectedRaw as { sha256?: unknown }).sha256 === 'string')
            ? String((expectedRaw as { sha256: string }).sha256).trim().toLowerCase()
            : '';
        const matchedEntry = byRelLower.get(cleanRel);
        if (!matchedEntry) {
          errors.push({
            code: 'TAMPERED_RELEASE_PACKAGE',
            messageThai: `TAMPERED_RELEASE_PACKAGE: ไฟล์ '${relPathRaw}' ที่ระบุใน file-integrity-manifest.json สูญหายจากแพ็กเกจ`,
          });
          continue;
        }
        if (!expectedSha || matchedEntry.sha256.toLowerCase() !== expectedSha) {
          errors.push({
            code: 'TAMPERED_RELEASE_PACKAGE',
            messageThai: `TAMPERED_RELEASE_PACKAGE: ค่า SHA-256 ของไฟล์ '${relPathRaw}' ไม่ตรงกับ manifest (ไฟล์ถูกแก้ไขหรือเสียหาย)`,
          });
          continue;
        }
        integrityVerifiedFileCount += 1;
      }
    }
  } else {
    warnings.push('ไม่พบ file-integrity-manifest.json ภายในแพ็กเกจ (ยังคงต้องผ่าน Detached Trust Anchor)');
  }

  // Reject any embedded approved-releases.json attempting to set autoUpdate=true
  const embeddedPolicyEntry =
    byRelLower.get('update/policy/approved-releases.json') ||
    byRelLower.get('approved-releases.json');
  if (embeddedPolicyEntry) {
    const embeddedPolicy = readJsonEntrySafe(embeddedPolicyEntry);
    if (embeddedPolicy && embeddedPolicy.autoUpdate === true) {
      errors.push({
        code: 'POLICY_AUTO_UPDATE_FORBIDDEN',
        messageThai:
          'POLICY_AUTO_UPDATE_FORBIDDEN: แพ็กเกจนี้มี approved-releases.json ที่ตั้งค่า autoUpdate=true ซึ่งต้องห้ามตามมาตรฐาน SAM-DEV V1.4',
      });
    }
  }

  // SAM-DEV V1.4 completeness advisory check when manifest declares SAM-DEV V1.4
  if (String(appManifest?.architectureStandard || '').toUpperCase().includes('SAM-DEV V1.4')) {
    const hasRuntimeManifest = byRelLower.has('runtime/node/runtime-manifest.json');
    const hasUpdateScript = byRelLower.has('scripts/update.ps1') || byRelLower.has('update.ps1');
    if (!hasRuntimeManifest) {
      warnings.push(
        'ไม่พบ Runtime/Node/runtime-manifest.json ในแพ็กเกจ (การอัปเดตจะยังคงใช้งาน Private Runtime เดิมบนเซิร์ฟเวอร์หากเข้ากันได้)'
      );
    }
    if (!hasUpdateScript) {
      warnings.push('ไม่พบสคริปต์ Update.ps1 ในแพ็กเกจ (ยังคงใช้เครื่องมือ Update\\Engine บนเซิร์ฟเวอร์)');
    }
  }

  // Verify external Detached Trust Anchor
  const policyDir = process.env.SAM_ATT_UPDATE_POLICY_DIR?.trim()
    ? path.resolve(process.env.SAM_ATT_UPDATE_POLICY_DIR.trim())
    : paths.updatePolicyDir;

  const trustCheck = verifyDetachedTrustAnchor({
    archiveSha256: archive.archiveSha256,
    packageFileName,
    applicationId: applicationId || 'unknown',
    version,
    commitSha,
    policyDir,
  });

  if (!trustCheck.trusted) {
    errors.push({
      code: 'UNTRUSTED_PACKAGE_ANCHOR',
      messageThai: trustCheck.detailThai,
    });
  }

  return {
    valid: errors.length === 0,
    mode: options.mode,
    packageFileName,
    packagePath: resolvedPkgPath,
    archiveSha256: archive.archiveSha256,
    archiveSizeBytes: archive.archiveSizeBytes,
    entryCount: archive.entryCount,
    totalUncompressedBytes: archive.totalUncompressedBytes,
    applicationId,
    applicationName,
    serviceName,
    version,
    releaseTag,
    commitSha,
    minSchemaVersion,
    integrityManifestPresent: Boolean(integrityManifest),
    integrityVerifiedFileCount,
    trustAnchorStatus: trustCheck.status,
    trustAnchorDetailThai: trustCheck.detailThai,
    approvedReleaseMatch: trustCheck.approvedReleaseMatch,
    errors,
    warnings,
  };
}

export function storeUploadedZipPackage(options: {
  originalFileName: string;
  zipBuffer: Buffer;
  applicationRoot?: string;
}): {
  fileName: string;
  storedPath: string;
  inspection: InspectedUpdatePackageReport;
} {
  const cfg = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options.applicationRoot || cfg.paths.samAttRoot,
    envOverrides: {
      deploymentsDir: cfg.paths.deploymentsDir,
      backupDir: cfg.paths.backupDir,
      configDir: cfg.paths.configDir,
      logsDir: cfg.paths.logsDir,
    },
  });

  const safeBaseName = path.basename(String(options.originalFileName || '').trim()).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeBaseName || !/\.zip$/i.test(safeBaseName)) {
    throw createZipError('INVALID_PACKAGE_FILENAME', 'INVALID_PACKAGE_FILENAME: กรุณาอัปโหลดไฟล์นามสกุล .zip เท่านั้น');
  }

  // Validate ZIP structure in memory BEFORE touching disk
  inspectZipBuffer(options.zipBuffer);

  assertNoSymlinkOrReparsePoint(paths.updateDownloadsDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  if (!fs.existsSync(paths.updateDownloadsDir)) {
    fs.mkdirSync(paths.updateDownloadsDir, { recursive: true, mode: 0o750 });
  }

  const destPath = assertPathWithinBase(paths.updateDownloadsDir, safeBaseName, 'uploadedZip');
  assertNoSymlinkOrReparsePoint(destPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  const tmpPath = `${destPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, options.zipBuffer, { mode: 0o640 });
  fs.renameSync(tmpPath, destPath);

  const inspection = inspectUpdatePackageFile({
    packagePath: destPath,
    mode: 'ZIP_UPLOAD',
    applicationRoot: paths.applicationRoot,
  });

  if (!inspection.valid) {
    // Clean up rejected/untrusted upload so invalid packages do not remain in Downloads
    const hasWrongAppOrTamper = inspection.errors.some(
      (e) => e.code === 'WRONG_APPLICATION_PACKAGE' || e.code === 'TAMPERED_RELEASE_PACKAGE'
    );
    if (hasWrongAppOrTamper && fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
  }

  return {
    fileName: safeBaseName,
    storedPath: destPath,
    inspection,
  };
}

export function listLocalDownloadPackages(applicationRoot?: string): {
  downloadsDir: string;
  policyDir: string;
  packages: LocalPackageCatalogEntry[];
} {
  const cfg = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: applicationRoot || cfg.paths.samAttRoot,
    envOverrides: {
      deploymentsDir: cfg.paths.deploymentsDir,
      backupDir: cfg.paths.backupDir,
      configDir: cfg.paths.configDir,
      logsDir: cfg.paths.logsDir,
    },
  });

  const policyDir = process.env.SAM_ATT_UPDATE_POLICY_DIR?.trim()
    ? path.resolve(process.env.SAM_ATT_UPDATE_POLICY_DIR.trim())
    : paths.updatePolicyDir;

  if (!fs.existsSync(paths.updateDownloadsDir)) {
    return {
      downloadsDir: paths.updateDownloadsDir,
      policyDir,
      packages: [],
    };
  }

  assertNoSymlinkOrReparsePoint(paths.updateDownloadsDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const entries = fs.readdirSync(paths.updateDownloadsDir);
  const packages: LocalPackageCatalogEntry[] = [];

  for (const name of entries) {
    if (!/\.zip$/i.test(name)) continue;
    const fullPath = path.join(paths.updateDownloadsDir, name);
    try {
      const st = fs.lstatSync(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      const sha256 = st.size <= 512 * 1024 * 1024 ? computeFileSha256Chunked(fullPath) : null;
      const hasDetachedTrustFile =
        fs.existsSync(path.join(policyDir, `${name}.trust.json`)) ||
        (sha256 ? fs.existsSync(path.join(policyDir, `${sha256}.trust.json`)) : false);
      packages.push({
        fileName: name,
        sizeBytes: st.size,
        modifiedAt: st.mtime.toISOString(),
        hasDetachedTrustFile,
        sha256,
      });
    } catch {
      // Skip unreadable file safely
    }
  }

  packages.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return {
    downloadsDir: paths.updateDownloadsDir,
    policyDir,
    packages,
  };
}

/**
 * สตรีมไฟล์แพ็กเกจ .zip ขนาดใหญ่ลงดิสก์โดยตรงพร้อมคำนวณ SHA-256 และบังคับขีดจำกัดขนาดสูงสุดแบบ Fail-Closed
 */
export async function storeUploadedZipStream(options: {
  originalFileName: string;
  stream: Readable;
  maxBytes: number;
  applicationRoot?: string;
}): Promise<{
  fileName: string;
  storedPath: string;
  bytesWritten: number;
  streamSha256: string;
  inspection: InspectedUpdatePackageReport;
}> {
  const cfg = loadConfig();
  const explicitDiffersFromCfg = Boolean(
    options.applicationRoot &&
      path.resolve(options.applicationRoot) !== path.resolve(cfg.paths.samAttRoot)
  );
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options.applicationRoot || cfg.paths.samAttRoot,
    ...(explicitDiffersFromCfg
      ? { forceUnifiedMode: true }
      : {
          envOverrides: {
            deploymentsDir: cfg.paths.deploymentsDir,
            backupDir: cfg.paths.backupDir,
            configDir: cfg.paths.configDir,
            logsDir: cfg.paths.logsDir,
          },
        }),
  });

  const safeBaseName = path
    .basename(String(options.originalFileName || '').trim())
    .replace(/[^A-Za-z0-9._-]/g, '_');
  if (!safeBaseName || !/\.zip$/i.test(safeBaseName)) {
    throw createZipError(
      'INVALID_PACKAGE_FILENAME',
      'INVALID_PACKAGE_FILENAME: กรุณาอัปโหลดไฟล์นามสกุล .zip เท่านั้น'
    );
  }

  assertNoSymlinkOrReparsePoint(paths.updateDownloadsDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  if (!fs.existsSync(paths.updateDownloadsDir)) {
    fs.mkdirSync(paths.updateDownloadsDir, { recursive: true, mode: 0o750 });
  }

  const destPath = assertPathWithinBase(paths.updateDownloadsDir, safeBaseName, 'uploadedZipStream');
  assertNoSymlinkOrReparsePoint(destPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  const tmpPath = `${destPath}.stream.tmp.${process.pid}.${Date.now()}`;

  const boundedMaxBytes = Math.max(1024 * 1024, Math.min(1024 * 1024 * 1024, options.maxBytes));
  const hash = crypto.createHash('sha256');
  let bytesWritten = 0;
  let headerBytes = Buffer.alloc(0);

  await new Promise<void>((resolve, reject) => {
    const outStream = fs.createWriteStream(tmpPath, { mode: 0o640 });
    let settled = false;

    const failAndCleanup = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        options.stream.unpipe();
      } catch {
        // ignore
      }
      outStream.destroy();
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
      reject(err);
    };

    options.stream.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytesWritten += bufChunk.length;
      if (bytesWritten > boundedMaxBytes) {
        failAndCleanup(
          createZipError(
            'ZIP_TOO_LARGE',
            `ZIP_TOO_LARGE: ไฟล์แพ็กเกจมีขนาดเกินขีดจำกัดสูงสุด (${Math.round(boundedMaxBytes / (1024 * 1024))} MB)`,
            413
          )
        );
        return;
      }
      if (headerBytes.length < 4) {
        headerBytes = Buffer.concat([headerBytes, bufChunk]).subarray(0, 4);
      }
      hash.update(bufChunk);
      if (!outStream.write(bufChunk)) {
        options.stream.pause();
        outStream.once('drain', () => {
          if (!settled) options.stream.resume();
        });
      }
    });

    options.stream.on('error', (err) => failAndCleanup(err));
    outStream.on('error', (err) => failAndCleanup(err));

    options.stream.on('end', () => {
      if (settled) return;
      outStream.end(() => {
        if (settled) return;
        settled = true;
        resolve();
      });
    });
  });

  if (
    bytesWritten < 22 ||
    headerBytes.length < 4 ||
    headerBytes[0] !== 0x50 ||
    headerBytes[1] !== 0x4b
  ) {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: ไฟล์ที่อัปโหลดไม่ใช่ไฟล์ .zip ที่สมบูรณ์', 400);
  }

  const streamSha256 = hash.digest('hex');
  fs.renameSync(tmpPath, destPath);

  let inspection: InspectedUpdatePackageReport;
  try {
    inspection = inspectUpdatePackageFile({
      packagePath: destPath,
      mode: 'ZIP_UPLOAD',
      applicationRoot: paths.applicationRoot,
    });
  } catch (err) {
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    throw err;
  }

  if (!inspection.valid) {
    const hasWrongAppOrTamper = inspection.errors.some(
      (e) => e.code === 'WRONG_APPLICATION_PACKAGE' || e.code === 'TAMPERED_RELEASE_PACKAGE'
    );
    if (hasWrongAppOrTamper && fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
  }

  return {
    fileName: safeBaseName,
    storedPath: destPath,
    bytesWritten,
    streamSha256,
    inspection,
  };
}

/**
 * โปรโมต Release ที่ผ่านการตรวจสอบแล้วเข้าสู่ Update/Policy/approved-releases.json อย่างปลอดภัย
 * โดยบังคับล็อก autoUpdate: false เสมอ และเขียนไฟล์แบบ Atomic
 */
export function promoteVerifiedReleaseToPolicy(options: {
  releaseId: string;
  version: string;
  releaseTag?: string;
  commitSha: string;
  artifactSha256: string;
  provenance: string;
  promotedBy: string;
  notes?: string;
  applicationRoot?: string;
}): {
  policyPath: string;
  promotedEntry: ApprovedReleaseEntry;
  totalApprovedCount: number;
  autoUpdate: false;
} {
  const releaseId = String(options.releaseId || '').trim();
  const version = String(options.version || '').trim();
  const commitSha = String(options.commitSha || '').trim().toLowerCase();
  const artifactSha256 = String(options.artifactSha256 || '').trim().toLowerCase();
  const provenance = String(options.provenance || '').trim();

  if (!releaseId || !/^[A-Za-z0-9._-]{2,80}$/.test(releaseId)) {
    throw createZipError('INVALID_RELEASE_ID', 'INVALID_RELEASE_ID: รหัสรุ่นต้องประกอบด้วย A-Z, 0-9, ., _, - เท่านั้น', 400);
  }
  if (!version || version.length > 64) {
    throw createZipError('INVALID_RELEASE_VERSION', 'INVALID_RELEASE_VERSION: กรุณาระบุเลขเวอร์ชันให้ถูกต้อง', 400);
  }
  if (!/^[a-f0-9]{40}$/.test(commitSha)) {
    throw createZipError('INVALID_COMMIT_SHA', 'INVALID_COMMIT_SHA: commitSha ต้องเป็นเลขฐานสิบหก 40 ตัวอักษร', 400);
  }
  if (!/^[a-f0-9]{64}$/.test(artifactSha256)) {
    throw createZipError('INVALID_ARTIFACT_SHA256', 'INVALID_ARTIFACT_SHA256: artifactSha256 ต้องเป็น SHA-256 64 ตัวอักษร', 400);
  }
  if (provenance.length < 3 || provenance.length > 200) {
    throw createZipError('INVALID_PROVENANCE', 'INVALID_PROVENANCE: กรุณาระบุแหล่งที่มาของ Release (Provenance) ให้ชัดเจน', 400);
  }

  const cfg = loadConfig();
  const explicitDiffersFromCfg = Boolean(
    options.applicationRoot &&
      path.resolve(options.applicationRoot) !== path.resolve(cfg.paths.samAttRoot)
  );
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options.applicationRoot || cfg.paths.samAttRoot,
    ...(explicitDiffersFromCfg
      ? { forceUnifiedMode: true }
      : {
          envOverrides: {
            deploymentsDir: cfg.paths.deploymentsDir,
            backupDir: cfg.paths.backupDir,
            configDir: cfg.paths.configDir,
            logsDir: cfg.paths.logsDir,
          },
        }),
  });

  const explicitPolicyPath =
    process.env.SAM_ATT_APPROVED_RELEASES_FILE?.trim() ||
    process.env.SAM_ATT_APPROVED_RELEASES_PATH?.trim();
  const policyPath = explicitPolicyPath
    ? path.resolve(explicitPolicyPath)
    : path.join(paths.updatePolicyDir, 'approved-releases.json');
  const policyDir = path.dirname(policyPath);
  assertNoSymlinkOrReparsePoint(policyDir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
  if (!fs.existsSync(policyDir)) {
    fs.mkdirSync(policyDir, { recursive: true, mode: 0o750 });
  }
  assertNoSymlinkOrReparsePoint(policyPath, 'SYMLINK_OR_JUNCTION_FORBIDDEN');

  let allowedRepository = cfg.github.repo;
  let allowedBranch = cfg.github.branch || 'main';
  let existingReleases: ApprovedReleaseEntry[] = [];

  if (fs.existsSync(policyPath)) {
    const parsed = JSON.parse(fs.readFileSync(policyPath, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    if (typeof parsed.allowedRepository === 'string' && parsed.allowedRepository.trim()) {
      allowedRepository = parsed.allowedRepository.trim();
    }
    if (typeof parsed.allowedBranch === 'string' && parsed.allowedBranch.trim()) {
      allowedBranch = parsed.allowedBranch.trim();
    }
    if (Array.isArray(parsed.approvedReleases)) {
      existingReleases = parsed.approvedReleases as ApprovedReleaseEntry[];
    }
  }

  const nowIso = new Date().toISOString();
  const promotedEntry: ApprovedReleaseEntry = {
    id: releaseId,
    version,
    releaseTag: options.releaseTag?.trim() || `v${version}`,
    commitSha,
    artifactSha256,
    minSchemaVersion: '007',
    publishedAt: nowIso,
    provenance,
    notesThai: options.notes?.trim() || `อนุมัติรุ่นผ่านระบบจัดการโดยผู้ดูแลระบบ (${options.promotedBy})`,
    rollbackAllowed: true,
    releaseCapability: 'SCANNER_TIME_CAPABLE',
    approvedAt: nowIso,
    approvedBy: options.promotedBy,
  };

  const filtered = existingReleases.filter(
    (entry) =>
      entry.id !== promotedEntry.id &&
      (entry.artifactSha256 || '').toLowerCase() !== artifactSha256
  );
  const nextReleases = [promotedEntry, ...filtered];

  // Strictly lock autoUpdate: false unconditionally
  const nextPolicyDoc = {
    schemaVersion: 1 as const,
    autoUpdate: false as const,
    allowedRepository,
    allowedBranch,
    updatedAt: nowIso,
    approvedReleases: nextReleases,
  };

  const tmpPolicy = `${policyPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPolicy, `${JSON.stringify(nextPolicyDoc, null, 2)}\n`, { mode: 0o640 });
  fs.renameSync(tmpPolicy, policyPath);

  return {
    policyPath,
    promotedEntry,
    totalApprovedCount: nextReleases.length,
    autoUpdate: false,
  };
}

/**
 * ส่งคำขอติดตั้งแพ็กเกจ Mode B / Mode C เข้าคิวแบบ Bounded Create-Only (`wx`) หลังจากผ่านทุกการตรวจ
 */
export function enqueueUniversalPackageUpdate(options: {
  mode: 'ZIP_UPLOAD' | 'LOCAL_PACKAGE';
  packageFileName: string;
  requestedBy: string;
  applicationRoot?: string;
}): {
  inspection: InspectedUpdatePackageReport;
  jobId: string;
  requestId: string;
  queueFilePath: string;
} {
  const inspection = inspectUpdatePackageFile({
    packagePath: options.packageFileName,
    mode: options.mode,
    applicationRoot: options.applicationRoot,
  });

  if (!inspection.valid || !inspection.approvedReleaseMatch) {
    const primary = inspection.errors[0] || {
      code: 'PACKAGE_VERIFICATION_FAILED',
      messageThai: 'แพ็กเกจไม่ผ่านการตรวจสอบความถูกต้องและความน่าเชื่อถือ',
    };
    throw createZipError(primary.code, primary.messageThai, 403);
  }

  const cfg = loadConfig();
  const jobId = generateDeployJobId('PKG');
  const approvedEntry = inspection.approvedReleaseMatch;
  const queued = enqueueBoundedDeployRequest({
    jobId,
    operation: 'UPDATE',
    approvedRelease: approvedEntry,
    repository: cfg.github.repo,
    branch: cfg.github.branch,
    snapshotDir: resolveSnapshotRootDir(),
    requestedBy: options.requestedBy,
  });

  createWebSubmissionDeployJob({
    jobId,
    jobType: 'APP_UPDATE',
    actorUsername: options.requestedBy,
    targetCommit: approvedEntry.commitSha,
  });

  return {
    inspection,
    jobId,
    requestId: queued.request.requestId,
    queueFilePath: queued.filePath,
  };
}
