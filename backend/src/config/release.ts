/**
 * ============================================================================
 * แหล่งความจริงเดียวสำหรับข้อมูลรุ่นและการติดตั้ง (Single Source of Truth: Release Metadata)
 * ไฟล์: backend/src/config/release.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - อ่านเลขเวอร์ชันจาก package.json เป็นแหล่งอ้างอิงเดียว (SSOT: เช่น 2.0.0)
 * - อ่านและเขียนไฟล์ release-manifest.json เพื่อยืนยันรุ่นที่ติดตั้งบนเซิร์ฟเวอร์แม้ไม่มี .git
 * - ไม่ใช้ข้อความเวอร์ชันแบบฮาร์ดโค้ดที่ขัดแย้งกัน (เช่น 2.0.0-standalone)
 */
import fs from 'fs';
import path from 'path';

export interface ReleaseManifest {
  serviceName: string;
  version: string;
  releaseId: string;
  commitSha: string;
  buildTimestamp: string;
  provenance: string;
}

export type ReleaseManifestStatus = 'VALID' | 'INVALID' | 'MISSING' | 'MISSING_DEV_GIT';

export const RELEASE_CHANNEL = 'DEVELOPMENT_CANDIDATE' as const;
export const CANDIDATE_DESIGNATION = '2.0.0-iw-hf01' as const;

export interface InstalledReleaseMetadata {
  serviceName: string;
  version: string;
  releaseChannel: typeof RELEASE_CHANNEL;
  candidateDesignation: typeof CANDIDATE_DESIGNATION;
  releaseId: string;
  commitSha: string;
  commitShort: string;
  buildTimestamp: string | null;
  provenance: string;
  source: 'release-manifest' | 'git-head' | 'env' | 'package-only' | 'invalid-manifest';
  manifestPresent: boolean;
  manifestStatus?: ReleaseManifestStatus;
  identityValid?: boolean;
  identityErrorCode?: string | null;
  identityErrorMessage?: string | null;
  staleGitHeadIgnored?: boolean;
}

export interface InstalledReleaseIdentityInspection {
  manifestPath: string;
  manifestPresent: boolean;
  manifestStatus: ReleaseManifestStatus;
  identityValid: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  serviceName: string;
  version: string;
  releaseId: string;
  commitSha: string;
  commitShort: string;
  buildTimestamp: string | null;
  provenance: string;
  source: 'release-manifest' | 'git-head' | 'env' | 'package-only' | 'invalid-manifest';
  gitHeadCommit: string | null;
  staleGitHeadIgnored: boolean;
}

const VALID_HEX_COMMIT_RE = /^[a-f0-9]{7,40}$/i;
const VALID_40_HEX_COMMIT_RE = /^[a-f0-9]{40}$/i;

export function isValidGitCommitHex(val: string | null | undefined): val is string {
  return typeof val === 'string' && VALID_HEX_COMMIT_RE.test(val.trim());
}

export function isValidFullCommitSha(val: string | null | undefined): val is string {
  return typeof val === 'string' && VALID_40_HEX_COMMIT_RE.test(val.trim());
}

export function readPackageJsonVersion(cwd: string = process.cwd()): string {
  try {
    const pkgPath = path.join(cwd, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    }
  } catch {
    // fallback below
  }
  return '2.0.0';
}

export function resolveReleaseManifestPath(cwdOrFile?: string): string {
  const trimmed = String(cwdOrFile || '').trim();
  if (trimmed.toLowerCase().endsWith('.json')) {
    return path.resolve(trimmed);
  }
  if (trimmed && path.resolve(trimmed) !== path.resolve(process.cwd())) {
    return path.join(path.resolve(trimmed), 'release-manifest.json');
  }
  const custom = process.env.SAM_ATT_RELEASE_MANIFEST_PATH?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.join(trimmed || process.cwd(), 'release-manifest.json');
}

export function readReleaseManifest(cwdOrFile: string = process.cwd()): ReleaseManifest | null {
  try {
    const manifestPath = resolveReleaseManifestPath(cwdOrFile);
    if (!fs.existsSync(manifestPath)) {
      return null;
    }
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '')) as Partial<ReleaseManifest>;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    const pkgDir = String(cwdOrFile || '').trim().toLowerCase().endsWith('.json')
      ? path.dirname(manifestPath)
      : cwdOrFile;
    const pkgVersion = readPackageJsonVersion(pkgDir);
    const version =
      typeof raw.version === 'string' && raw.version.trim() ? raw.version.trim() : pkgVersion;
    const commitSha =
      typeof raw.commitSha === 'string' && isValidGitCommitHex(raw.commitSha)
        ? raw.commitSha.trim()
        : '';
    if (!commitSha) {
      return null;
    }
    return {
      serviceName:
        typeof raw.serviceName === 'string' && raw.serviceName.trim()
          ? raw.serviceName.trim()
          : 'Sam_Att V2 Standalone',
      version,
      releaseId:
        typeof raw.releaseId === 'string' && raw.releaseId.trim()
          ? raw.releaseId.trim()
          : `v${version}-${commitSha.slice(0, 8)}`,
      commitSha,
      buildTimestamp:
        typeof raw.buildTimestamp === 'string' && raw.buildTimestamp.trim()
          ? raw.buildTimestamp.trim()
          : new Date(0).toISOString(),
      provenance:
        typeof raw.provenance === 'string' && raw.provenance.trim()
          ? raw.provenance.trim()
          : 'release-manifest.json',
    };
  } catch {
    return null;
  }
}

export function writeReleaseManifest(
  manifest: ReleaseManifest,
  targetPath?: string
): string {
  const resolvedPath = targetPath ? path.resolve(targetPath) : resolveReleaseManifestPath();
  const dir = path.dirname(resolvedPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(resolvedPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return resolvedPath;
}

export function resolveGitHeadCommit(cwd: string = process.cwd()): string | null {
  try {
    const gitHeadPath = path.resolve(cwd, '.git', 'HEAD');
    if (!fs.existsSync(gitHeadPath)) {
      return null;
    }
    const headText = fs.readFileSync(gitHeadPath, 'utf8').trim();
    if (headText.startsWith('ref:')) {
      const refRel = headText.replace(/^ref:\s*/, '').trim();
      const refFile = path.resolve(cwd, '.git', refRel);
      if (fs.existsSync(refFile)) {
        const refVal = fs.readFileSync(refFile, 'utf8').trim();
        if (isValidGitCommitHex(refVal)) return refVal;
      }
      // Fallback to packed-refs when branch ref is packed
      const packedRefs = path.resolve(cwd, '.git', 'packed-refs');
      if (fs.existsSync(packedRefs)) {
        const lines = fs.readFileSync(packedRefs, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          if (!line || line.startsWith('#') || line.startsWith('^')) continue;
          const [sha, refName] = line.trim().split(/\s+/);
          if (refName === refRel && isValidGitCommitHex(sha)) {
            return sha;
          }
        }
      }
    } else if (isValidGitCommitHex(headText)) {
      return headText;
    }
  } catch {
    // ignore git read failure
  }
  return null;
}

/**
 * ตรวจสอบความถูกต้องของข้อมูลรุ่นที่ติดตั้ง (HOTFIX #23 Module 01.1 / HF23-06):
 * - หากมีไฟล์ release-manifest.json อยู่: ใช้ release-manifest.json เป็นแหล่งอ้างอิงหลักเสมอ
 *   (แม้มี .git/HEAD ที่เก่ากว่าก็จะไม่ทับค่าจาก release-manifest.json)
 * - หากไฟล์ release-manifest.json เสียหาย (Corrupt JSON / ขาด commitSha ที่ถูกต้อง):
 *   ตีความเป็น Invalid Installation Identity แบบ Fail-Closed ทันที (ห้าม fallback ไปหา .git/HEAD)
 * - หากไม่มีไฟล์ release-manifest.json:
 *   - ใน Production Mode (หรือเมื่อไม่มี .git/HEAD และไม่มี env commit): ตีความเป็น MISSING / INVALID_INSTALLATION_IDENTITY
 *   - ใน Development / Test Mode ที่มี .git/HEAD: อนุญาตให้อ่านจาก .git/HEAD พร้อมสถานะ MISSING_DEV_GIT
 */
export function inspectInstalledReleaseIdentity(
  cwdOrFile: string = process.cwd(),
  options?: { requireManifest?: boolean }
): InstalledReleaseIdentityInspection {
  const manifestPath = resolveReleaseManifestPath(cwdOrFile);
  const baseDir = String(cwdOrFile || '').trim().toLowerCase().endsWith('.json')
    ? path.dirname(manifestPath)
    : cwdOrFile || process.cwd();
  const pkgVersion = readPackageJsonVersion(baseDir);
  const gitHeadCommit = resolveGitHeadCommit(baseDir);
  const manifestExists = fs.existsSync(manifestPath);

  if (manifestExists) {
    try {
      const st = fs.lstatSync(manifestPath);
      if (st.isSymbolicLink()) {
        return {
          manifestPath,
          manifestPresent: true,
          manifestStatus: 'INVALID',
          identityValid: false,
          errorCode: 'INVALID_INSTALLATION_IDENTITY',
          errorMessage: 'Invalid Installation Identity: release-manifest.json ต้องไม่เป็น Symlink หรือ Junction',
          serviceName: 'Sam_Att V2 Standalone',
          version: pkgVersion,
          releaseId: 'INVALID_MANIFEST',
          commitSha: 'unknown',
          commitShort: 'unknown',
          buildTimestamp: null,
          provenance: 'invalid-release-manifest',
          source: 'invalid-manifest',
          gitHeadCommit,
          staleGitHeadIgnored: false,
        };
      }
      const rawText = fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, '').trim();
      const parsed = JSON.parse(rawText) as Partial<ReleaseManifest>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('release-manifest.json is not a valid JSON object');
      }
      const commitSha =
        typeof parsed.commitSha === 'string' && isValidGitCommitHex(parsed.commitSha)
          ? parsed.commitSha.trim()
          : '';
      const version =
        typeof parsed.version === 'string' && parsed.version.trim()
          ? parsed.version.trim()
          : '';
      if (!commitSha || !version) {
        return {
          manifestPath,
          manifestPresent: true,
          manifestStatus: 'INVALID',
          identityValid: false,
          errorCode: 'INVALID_INSTALLATION_IDENTITY',
          errorMessage:
            'Invalid Installation Identity: ไฟล์ release-manifest.json ขาดข้อมูล commitSha หรือ version ที่ถูกต้อง',
          serviceName: 'Sam_Att V2 Standalone',
          version: pkgVersion,
          releaseId: 'INVALID_MANIFEST',
          commitSha: 'unknown',
          commitShort: 'unknown',
          buildTimestamp: null,
          provenance: 'invalid-release-manifest',
          source: 'invalid-manifest',
          gitHeadCommit,
          staleGitHeadIgnored: false,
        };
      }
      const releaseId =
        typeof parsed.releaseId === 'string' && parsed.releaseId.trim()
          ? parsed.releaseId.trim()
          : `v${version}-${commitSha.slice(0, 8)}`;
      const staleGitHeadIgnored = Boolean(
        gitHeadCommit && gitHeadCommit.toLowerCase() !== commitSha.toLowerCase()
      );
      return {
        manifestPath,
        manifestPresent: true,
        manifestStatus: 'VALID',
        identityValid: true,
        errorCode: null,
        errorMessage: null,
        serviceName:
          typeof parsed.serviceName === 'string' && parsed.serviceName.trim()
            ? parsed.serviceName.trim()
            : 'Sam_Att V2 Standalone',
        version,
        releaseId,
        commitSha,
        commitShort: commitSha.slice(0, 8),
        buildTimestamp:
          typeof parsed.buildTimestamp === 'string' && parsed.buildTimestamp.trim()
            ? parsed.buildTimestamp.trim()
            : null,
        provenance:
          typeof parsed.provenance === 'string' && parsed.provenance.trim()
            ? parsed.provenance.trim()
            : 'release-manifest.json',
        source: 'release-manifest',
        gitHeadCommit,
        staleGitHeadIgnored,
      };
    } catch (err: unknown) {
      return {
        manifestPath,
        manifestPresent: true,
        manifestStatus: 'INVALID',
        identityValid: false,
        errorCode: 'INVALID_INSTALLATION_IDENTITY',
        errorMessage: `Invalid Installation Identity: ไฟล์ release-manifest.json เสียหาย (${
          err instanceof Error ? err.message : String(err)
        })`,
        serviceName: 'Sam_Att V2 Standalone',
        version: pkgVersion,
        releaseId: 'INVALID_MANIFEST',
        commitSha: 'unknown',
        commitShort: 'unknown',
        buildTimestamp: null,
        provenance: 'invalid-release-manifest',
        source: 'invalid-manifest',
        gitHeadCommit,
        staleGitHeadIgnored: false,
      };
    }
  }

  const requireManifest =
    options?.requireManifest === true ||
    process.env.SAM_ATT_REQUIRE_RELEASE_MANIFEST === 'true' ||
    (process.env.NODE_ENV === 'production' && !gitHeadCommit);

  if (!requireManifest && gitHeadCommit) {
    return {
      manifestPath,
      manifestPresent: false,
      manifestStatus: 'MISSING_DEV_GIT',
      identityValid: true,
      errorCode: null,
      errorMessage: null,
      serviceName: 'Sam_Att V2 Standalone',
      version: pkgVersion,
      releaseId: `v${pkgVersion}-${gitHeadCommit.slice(0, 8)}`,
      commitSha: gitHeadCommit,
      commitShort: gitHeadCommit.slice(0, 8),
      buildTimestamp: null,
      provenance: 'local-git-head',
      source: 'git-head',
      gitHeadCommit,
      staleGitHeadIgnored: false,
    };
  }

  const envCommit =
    process.env.SAM_ATT_COMMIT_SHA?.trim() ||
    process.env.SAM_ATT_INSTALLED_COMMIT?.trim() ||
    '';
  if (!requireManifest && isValidGitCommitHex(envCommit)) {
    return {
      manifestPath,
      manifestPresent: false,
      manifestStatus: 'MISSING_DEV_GIT',
      identityValid: true,
      errorCode: null,
      errorMessage: null,
      serviceName: 'Sam_Att V2 Standalone',
      version: pkgVersion,
      releaseId: `v${pkgVersion}-${envCommit.slice(0, 8)}`,
      commitSha: envCommit,
      commitShort: envCommit.slice(0, 8),
      buildTimestamp: null,
      provenance: 'environment',
      source: 'env',
      gitHeadCommit,
      staleGitHeadIgnored: false,
    };
  }

  return {
    manifestPath,
    manifestPresent: false,
    manifestStatus: 'MISSING',
    identityValid: false,
    errorCode: 'INVALID_INSTALLATION_IDENTITY',
    errorMessage:
      'Invalid Installation Identity: ไม่พบไฟล์ release-manifest.json สำหรับยืนยันรุ่นที่ติดตั้ง',
    serviceName: 'Sam_Att V2 Standalone',
    version: pkgVersion,
    releaseId: `v${pkgVersion}`,
    commitSha: 'unknown',
    commitShort: 'unknown',
    buildTimestamp: null,
    provenance: 'package.json',
    source: 'package-only',
    gitHeadCommit,
    staleGitHeadIgnored: false,
  };
}

export function getInstalledReleaseMetadata(cwd: string = process.cwd()): InstalledReleaseMetadata {
  const inspected = inspectInstalledReleaseIdentity(cwd);
  return {
    serviceName: inspected.serviceName,
    version: inspected.version,
    releaseChannel: RELEASE_CHANNEL,
    candidateDesignation: CANDIDATE_DESIGNATION,
    releaseId: inspected.releaseId,
    commitSha: inspected.commitSha,
    commitShort: inspected.commitShort,
    buildTimestamp: inspected.buildTimestamp,
    provenance: inspected.provenance,
    source: inspected.source,
    manifestPresent: inspected.manifestPresent,
    manifestStatus: inspected.manifestStatus,
    identityValid: inspected.identityValid,
    identityErrorCode: inspected.errorCode,
    identityErrorMessage: inspected.errorMessage,
    staleGitHeadIgnored: inspected.staleGitHeadIgnored,
  };
}

