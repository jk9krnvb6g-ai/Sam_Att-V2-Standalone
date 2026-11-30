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

export interface InstalledReleaseMetadata {
  serviceName: string;
  version: string;
  releaseId: string;
  commitSha: string;
  commitShort: string;
  buildTimestamp: string | null;
  provenance: string;
  source: 'release-manifest' | 'git-head' | 'env' | 'package-only';
  manifestPresent: boolean;
}

const VALID_HEX_COMMIT_RE = /^[a-f0-9]{7,40}$/i;

export function isValidGitCommitHex(val: string | null | undefined): val is string {
  return typeof val === 'string' && VALID_HEX_COMMIT_RE.test(val.trim());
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

export function resolveReleaseManifestPath(cwdOrFile: string = process.cwd()): string {
  const trimmed = String(cwdOrFile || '').trim();
  if (trimmed.toLowerCase().endsWith('.json')) {
    return path.resolve(trimmed);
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
    const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<ReleaseManifest>;
    if (!raw || typeof raw !== 'object') {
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

export function getInstalledReleaseMetadata(cwd: string = process.cwd()): InstalledReleaseMetadata {
  const version = readPackageJsonVersion(cwd);
  const manifest = readReleaseManifest(cwd);
  if (manifest) {
    return {
      serviceName: manifest.serviceName,
      version,
      releaseId: manifest.releaseId,
      commitSha: manifest.commitSha,
      commitShort: manifest.commitSha.slice(0, 8),
      buildTimestamp: manifest.buildTimestamp,
      provenance: manifest.provenance,
      source: 'release-manifest',
      manifestPresent: true,
    };
  }

  const gitCommit = resolveGitHeadCommit(cwd);
  if (gitCommit) {
    return {
      serviceName: 'Sam_Att V2 Standalone',
      version,
      releaseId: `v${version}-${gitCommit.slice(0, 8)}`,
      commitSha: gitCommit,
      commitShort: gitCommit.slice(0, 8),
      buildTimestamp: null,
      provenance: 'local-git-head',
      source: 'git-head',
      manifestPresent: false,
    };
  }

  const envCommit =
    process.env.SAM_ATT_COMMIT_SHA?.trim() ||
    process.env.SAM_ATT_INSTALLED_COMMIT?.trim() ||
    '';
  if (isValidGitCommitHex(envCommit)) {
    return {
      serviceName: 'Sam_Att V2 Standalone',
      version,
      releaseId: `v${version}-${envCommit.slice(0, 8)}`,
      commitSha: envCommit,
      commitShort: envCommit.slice(0, 8),
      buildTimestamp: null,
      provenance: 'environment',
      source: 'env',
      manifestPresent: false,
    };
  }

  return {
    serviceName: 'Sam_Att V2 Standalone',
    version,
    releaseId: `v${version}`,
    commitSha: 'unknown',
    commitShort: 'unknown',
    buildTimestamp: null,
    provenance: 'package.json',
    source: 'package-only',
    manifestPresent: false,
  };
}
