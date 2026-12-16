/**
 * ============================================================================
 * Unified Backup & Recovery Status Inspector (IW-07)
 * File: backend/src/modules/deployment/backupStatus.ts
 * ============================================================================
 * SAM-DEV V1.3 Guardrails:
 * - Resolves backup root strictly from SAM-DEV configuration (`loadConfig().paths.backupDir`),
 *   removing inconsistent hard-coded `C:\SamAttBackups` assumptions.
 * - Strictly separates Application Snapshots (rollback-capable app bundles) from
 *   Database Backups (MySQL .sql / .sql.gz / .dump / .bak files).
 * - Never enables automatic database restore (`autoRestoreEnabled: false`).
 * - Never claims DB recovery readiness as VERIFIED from file presence alone
 *   (`recoveryVerified: false` unless explicitly backed by an independent restore drill).
 * - Detects missing, inaccessible, outdated (>48h), checksum-mismatched, and unverified backups.
 * - Preserves least-privilege security: never exposes SQL dump contents and degrades gracefully
 *   when web service account lacks read access to database dump contents.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { loadConfig } from '../../config/env.ts';
import { loadCentralConfiguration } from '../../config/centralConfig.ts';
import { inspectMigrationsDetailedReadOnly } from '../../database/adapter.ts';
import {
  listAvailableAppSnapshots,
  readLastKnownGoodSnapshotInfo,
  resolveSnapshotRootDir,
  type AppSnapshotSummary,
} from './jobStore.ts';
import { loadApprovedReleasePolicy } from './releasePolicy.ts';

export type BackupFileChecksumStatus =
  | 'VERIFIED_MATCH'
  | 'CHECKSUM_MISMATCH'
  | 'NO_CHECKSUM_FILE'
  | 'INVALID_CHECKSUM_FORMAT'
  | 'UNREADABLE_LEAST_PRIVILEGE'
  | 'SKIPPED_LARGE_FILE';

export type DatabaseBackupReadinessStatus =
  | 'NOT_CONFIGURED'
  | 'INACCESSIBLE'
  | 'NO_FILES_FOUND'
  | 'CHECKSUM_MISMATCH'
  | 'OUTDATED_UNVERIFIED'
  | 'UNVERIFIED_FILE_ONLY';

export interface DatabaseBackupFileReport {
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  ageHours: number;
  isOutdated: boolean;
  hasSha256Companion: boolean;
  checksumStatus: BackupFileChecksumStatus;
}

export interface BackupAndRecoveryStatusReport {
  checkedAt: string;
  readOnly: true;
  autoRestoreEnabled: false;
  separationPolicyThai: string;
  applicationSnapshots: {
    snapshotRoot: string;
    totalCount: number;
    verifiedRollbackEligibleCount: number;
    latestSnapshotAgeHours: number | null;
    rollbackReady: boolean;
    lastKnownGood: ReturnType<typeof readLastKnownGoodSnapshotInfo>;
    manualRollbackCommand: string;
    snapshots: AppSnapshotSummary[];
  };
  databaseBackups: {
    backupDir: string;
    configuredSource: 'ENV_SAM_ATT_BACKUP_DIR' | 'SAM_DEV_DEFAULT_PRODUCTION_BACKUP_DIR';
    directoryExists: boolean;
    directoryAccessible: boolean;
    accessErrorCode: string | null;
    outdatedThresholdHours: number;
    isOutdated: boolean;
    fileCount: number;
    verifiedChecksumCount: number;
    checksumMismatchCount: number;
    latestFileAgeHours: number | null;
    files: DatabaseBackupFileReport[];
    recoveryReadiness: DatabaseBackupReadinessStatus;
    recoveryVerified: false;
    dumpToolConfigured: boolean;
    dumpToolAvailable: boolean;
    dumpToolPath: string | null;
    dumpToolSource: 'ENV_SAM_ATT_DB_DUMP_PATH' | 'CENTRAL_CONFIG' | 'SYSTEM_PATH' | 'NOT_FOUND';
    dumpToolGuidanceThai: string | null;
    honestLimitationThai: string;
    manualRestoreGuidanceThai: string;
  };
}

const MAX_CHECKSUM_VERIFY_BYTES = 50 * 1024 * 1024; // 50 MB safety bound for synchronous web-thread verification
const DEFAULT_OUTDATED_HOURS = 48;

function extractExpectedSha256Hex(rawContent: string): string | null {
  const cleaned = String(rawContent || '').replace(/^\uFEFF/, '').trim();
  const match = cleaned.match(/^([a-fA-F0-9]{64})(?:\s|$)/);
  return match ? match[1].toLowerCase() : null;
}

function verifyCompanionChecksumSafely(
  dumpFilePath: string,
  companionFilePath: string,
  fileSizeBytes: number
): BackupFileChecksumStatus {
  let expectedHex: string | null = null;
  try {
    const companionRaw = fs.readFileSync(companionFilePath, 'utf8');
    expectedHex = extractExpectedSha256Hex(companionRaw);
    if (!expectedHex) {
      return 'INVALID_CHECKSUM_FORMAT';
    }
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || '');
    if (code === 'EACCES' || code === 'EPERM') {
      return 'UNREADABLE_LEAST_PRIVILEGE';
    }
    return 'INVALID_CHECKSUM_FORMAT';
  }

  if (fileSizeBytes > MAX_CHECKSUM_VERIFY_BYTES) {
    return 'SKIPPED_LARGE_FILE';
  }

  try {
    const fd = fs.openSync(dumpFilePath, 'r');
    try {
      const hash = crypto.createHash('sha256');
      const chunk = Buffer.allocUnsafe(64 * 1024);
      let bytesRead = 0;
      while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
        hash.update(chunk.subarray(0, bytesRead));
      }
      const actualHex = hash.digest('hex').toLowerCase();
      return actualHex === expectedHex ? 'VERIFIED_MATCH' : 'CHECKSUM_MISMATCH';
    } finally {
      fs.closeSync(fd);
    }
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || '');
    if (code === 'EACCES' || code === 'EPERM') {
      return 'UNREADABLE_LEAST_PRIVILEGE';
    }
    return 'UNREADABLE_LEAST_PRIVILEGE';
  }
}

function inspectDatabaseDumpToolAvailability(centralDumpPath: string): {
  dumpToolConfigured: boolean;
  dumpToolAvailable: boolean;
  dumpToolPath: string | null;
  dumpToolSource: 'ENV_SAM_ATT_DB_DUMP_PATH' | 'CENTRAL_CONFIG' | 'SYSTEM_PATH' | 'NOT_FOUND';
  dumpToolGuidanceThai: string | null;
} {
  const envDumpPath = process.env.SAM_ATT_DB_DUMP_PATH?.trim() || '';
  const explicitPath = envDumpPath || centralDumpPath.trim();
  const explicitSource: 'ENV_SAM_ATT_DB_DUMP_PATH' | 'CENTRAL_CONFIG' = envDumpPath
    ? 'ENV_SAM_ATT_DB_DUMP_PATH'
    : 'CENTRAL_CONFIG';

  if (explicitPath) {
    try {
      const st = fs.lstatSync(explicitPath);
      if (!st.isSymbolicLink() && st.isFile()) {
        return {
          dumpToolConfigured: true,
          dumpToolAvailable: true,
          dumpToolPath: explicitPath,
          dumpToolSource: explicitSource,
          dumpToolGuidanceThai: null,
        };
      }
      return {
        dumpToolConfigured: true,
        dumpToolAvailable: false,
        dumpToolPath: explicitPath,
        dumpToolSource: explicitSource,
        dumpToolGuidanceThai: `ไม่พบไฟล์เครื่องมือสำรองฐานข้อมูลที่ระบุ (${explicitPath}) หรือไฟล์เป็น Symlink — กรุณาตรวจสอบค่า SAM_ATT_DB_DUMP_PATH หรือ database.dumpExecutablePath`,
      };
    } catch {
      return {
        dumpToolConfigured: true,
        dumpToolAvailable: false,
        dumpToolPath: explicitPath,
        dumpToolSource: explicitSource,
        dumpToolGuidanceThai: `ไม่พบไฟล์เครื่องมือสำรองฐานข้อมูลที่ระบุ (${explicitPath}) — กรุณาตรวจสอบพาธ mariadb-dump.exe / mysqldump.exe บนเซิร์ฟเวอร์`,
      };
    }
  }

  const pathEnv = process.env.PATH || '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const candidateNames =
    process.platform === 'win32'
      ? ['mariadb-dump.exe', 'mysqldump.exe']
      : ['mariadb-dump', 'mysqldump'];

  for (const dir of pathDirs) {
    for (const bin of candidateNames) {
      const full = path.join(dir, bin);
      try {
        const st = fs.lstatSync(full);
        if (!st.isSymbolicLink() && st.isFile()) {
          return {
            dumpToolConfigured: false,
            dumpToolAvailable: true,
            dumpToolPath: full,
            dumpToolSource: 'SYSTEM_PATH',
            dumpToolGuidanceThai: null,
          };
        }
      } catch {
        // continue scanning PATH
      }
    }
  }

  return {
    dumpToolConfigured: false,
    dumpToolAvailable: false,
    dumpToolPath: null,
    dumpToolSource: 'NOT_FOUND',
    dumpToolGuidanceThai:
      'ไม่พบ mariadb-dump หรือ mysqldump ใน PATH และยังไม่ได้กำหนดพาธชัดเจน — กรุณากำหนด SAM_ATT_DB_DUMP_PATH ใน Config\\.env หรือ database.dumpExecutablePath ใน Config\\application.config.json (ระบบจะไม่ดาวน์โหลดเครื่องมืออัตโนมัติ)',
  };
}

export async function inspectBackupAndRecoveryStatus(options?: {
  outdatedThresholdHours?: number;
}): Promise<BackupAndRecoveryStatusReport> {
  const checkedAt = new Date().toISOString();
  const cfg = loadConfig();
  const centralCfg = loadCentralConfiguration();
  const dumpToolInfo = inspectDatabaseDumpToolAvailability(
    centralCfg.domains.database.dumpExecutablePath || ''
  );
  const outdatedThresholdHours = Math.max(
    1,
    Math.min(720, Number(options?.outdatedThresholdHours || DEFAULT_OUTDATED_HOURS))
  );

  // 1. Application Snapshots (outside replaceable App directory)
  const snapshotRoot = resolveSnapshotRootDir();
  const policyStatus = loadApprovedReleasePolicy();
  const dbInspection = await inspectMigrationsDetailedReadOnly().catch(() => null);
  const appliedSchemaVersions = dbInspection
    ? dbInspection.appliedMigrations.map((m) => m.version)
    : [];

  const availableSnapshots = listAvailableAppSnapshots(snapshotRoot, {
    policyStatus,
    appliedSchemaVersions,
  });
  const lastKnownGood = readLastKnownGoodSnapshotInfo(snapshotRoot);
  const verifiedSnapshots = availableSnapshots.filter((s) => s.rollbackEligible !== false);
  let latestSnapshotAgeHours: number | null = null;
  if (availableSnapshots.length > 0 && availableSnapshots[0].createdAt) {
    const ts = Date.parse(availableSnapshots[0].createdAt);
    if (Number.isFinite(ts)) {
      latestSnapshotAgeHours = Number(((Date.now() - ts) / 3_600_000).toFixed(1));
    }
  }

  // 2. Database Backups (resolved strictly via SAM-DEV config contract)
  const backupDir = cfg.paths.backupDir;
  const configuredSource: 'ENV_SAM_ATT_BACKUP_DIR' | 'SAM_DEV_DEFAULT_PRODUCTION_BACKUP_DIR' =
    process.env.SAM_ATT_BACKUP_DIR?.trim()
      ? 'ENV_SAM_ATT_BACKUP_DIR'
      : 'SAM_DEV_DEFAULT_PRODUCTION_BACKUP_DIR';

  let directoryExists = false;
  let directoryAccessible = false;
  let accessErrorCode: string | null = null;
  const files: DatabaseBackupFileReport[] = [];

  try {
    const dirStat = fs.statSync(backupDir);
    directoryExists = dirStat.isDirectory();
    if (!directoryExists) {
      accessErrorCode = 'NOT_A_DIRECTORY';
    }
  } catch (err: unknown) {
    const code = String((err as { code?: string })?.code || 'STAT_FAILED');
    if (code === 'ENOENT') {
      directoryExists = false;
      directoryAccessible = false;
      accessErrorCode = 'ENOENT';
    } else {
      directoryExists = true;
      directoryAccessible = false;
      accessErrorCode = code;
    }
  }

  if (directoryExists) {
    try {
      const rawEntries = fs.readdirSync(backupDir);
      directoryAccessible = true;
      const entrySet = new Set(rawEntries);
      for (const name of rawEntries) {
        if (!/\.(sql|sql\.gz|dump|bak)$/i.test(name)) continue;
        try {
          const fullPath = path.join(backupDir, name);
          const stat = fs.lstatSync(fullPath);
          if (stat.isSymbolicLink() || !stat.isFile()) continue;
          const ageHours = Number(((Date.now() - stat.mtimeMs) / 3_600_000).toFixed(1));
          const companionName = entrySet.has(`${name}.sha256`)
            ? `${name}.sha256`
            : entrySet.has(`${name}.sha256.txt`)
              ? `${name}.sha256.txt`
              : null;
          const hasSha256Companion = Boolean(companionName);
          const checksumStatus: BackupFileChecksumStatus = companionName
            ? verifyCompanionChecksumSafely(fullPath, path.join(backupDir, companionName), stat.size)
            : 'NO_CHECKSUM_FILE';

          files.push({
            name,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
            ageHours,
            isOutdated: ageHours > outdatedThresholdHours,
            hasSha256Companion,
            checksumStatus,
          });
        } catch {
          // Skip unreadable individual entry without failing overall inspection
        }
      }
      files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    } catch (err: unknown) {
      directoryAccessible = false;
      accessErrorCode = String((err as { code?: string })?.code || 'EACCES');
    }
  }

  const latestFileAgeHours = files.length > 0 ? files[0].ageHours : null;
  const isOutdated = latestFileAgeHours !== null && latestFileAgeHours > outdatedThresholdHours;
  const verifiedChecksumCount = files.filter((f) => f.checksumStatus === 'VERIFIED_MATCH').length;
  const checksumMismatchCount = files.filter((f) => f.checksumStatus === 'CHECKSUM_MISMATCH').length;

  let recoveryReadiness: DatabaseBackupReadinessStatus;
  if (!directoryExists) {
    recoveryReadiness = 'NOT_CONFIGURED';
  } else if (!directoryAccessible) {
    recoveryReadiness = 'INACCESSIBLE';
  } else if (files.length === 0) {
    recoveryReadiness = 'NO_FILES_FOUND';
  } else if (checksumMismatchCount > 0) {
    recoveryReadiness = 'CHECKSUM_MISMATCH';
  } else if (isOutdated) {
    recoveryReadiness = 'OUTDATED_UNVERIFIED';
  } else {
    recoveryReadiness = 'UNVERIFIED_FILE_ONLY';
  }

  const honestLimitationThai =
    recoveryReadiness === 'CHECKSUM_MISMATCH'
      ? `ตรวจพบไฟล์สำรองฐานข้อมูลที่ค่า SHA-256 ไม่ตรงกับไฟล์ .sha256 (${checksumMismatchCount} ไฟล์) ห้ามใช้กู้คืนจนกว่าจะตรวจสอบความสมบูรณ์ใหม่`
      : recoveryReadiness === 'INACCESSIBLE'
        ? `โฟลเดอร์สำรองฐานข้อมูล (${backupDir}) ไม่สามารถเข้าถึงได้จากบัญชีเซอร์วิส (${accessErrorCode || 'ACCESS_DENIED'}) — เป็นไปตามหลักสิทธิ์น้อยที่สุด กรุณาตรวจสอบผ่านบัญชีผู้ดูแลฐานข้อมูล`
        : recoveryReadiness === 'OUTDATED_UNVERIFIED'
          ? `ไฟล์สำรองฐานข้อมูลล่าสุดมีอายุ ${latestFileAgeHours} ชั่วโมง (เกินเกณฑ์ ${outdatedThresholdHours} ชั่วโมง) และยังไม่ผ่านการทดสอบ Restore Drill`
          : recoveryReadiness === 'UNVERIFIED_FILE_ONLY'
            ? 'ตรวจพบไฟล์สำรองฐานข้อมูลบนดิสก์ แต่การมีอยู่ของไฟล์ .sql หรือค่า Checksum เพียงอย่างเดียวยังไม่ยืนยันความสามารถในการกู้คืนจนกว่าจะผ่านการทดสอบ Restore Drill บนฐานข้อมูลทดสอบ'
            : recoveryReadiness === 'NO_FILES_FOUND'
              ? `พบโฟลเดอร์ ${backupDir} แต่ยังไม่พบไฟล์สำรองฐานข้อมูล (.sql/.sql.gz/.dump/.bak)`
              : `ยังไม่พบโฟลเดอร์สำรองฐานข้อมูล (${backupDir}) ในสภาพแวดล้อมปัจจุบัน`;

  return {
    checkedAt,
    readOnly: true,
    autoRestoreEnabled: false,
    separationPolicyThai:
      'ระบบแยกการสำรอง Application Snapshot (ไฟล์โปรแกรม) ออกจาก Database Backup (.sql ของ MySQL) อย่างเด็ดขาด และไม่อนุญาตการกู้คืนฐานข้อมูลอัตโนมัติผ่านหน้าเว็บ',
    applicationSnapshots: {
      snapshotRoot,
      totalCount: availableSnapshots.length,
      verifiedRollbackEligibleCount: verifiedSnapshots.length,
      latestSnapshotAgeHours,
      rollbackReady: verifiedSnapshots.length > 0,
      lastKnownGood,
      manualRollbackCommand: '.\\Update.ps1 -Rollback',
      snapshots: availableSnapshots.slice(0, 15),
    },
    databaseBackups: {
      backupDir,
      configuredSource,
      directoryExists,
      directoryAccessible,
      accessErrorCode,
      outdatedThresholdHours,
      isOutdated,
      fileCount: files.length,
      verifiedChecksumCount,
      checksumMismatchCount,
      latestFileAgeHours,
      files: files.slice(0, 15),
      recoveryReadiness,
      recoveryVerified: false,
      dumpToolConfigured: dumpToolInfo.dumpToolConfigured,
      dumpToolAvailable: dumpToolInfo.dumpToolAvailable,
      dumpToolPath: dumpToolInfo.dumpToolPath,
      dumpToolSource: dumpToolInfo.dumpToolSource,
      dumpToolGuidanceThai: dumpToolInfo.dumpToolGuidanceThai,
      honestLimitationThai,
      manualRestoreGuidanceThai:
        'การกู้คืนฐานข้อมูล MySQL ต้องดำเนินการโดยผู้ดูแลฐานข้อมูลผ่านเครื่องมือ MySQL CLI โดยตรวจสอบ SHA-256 และทดสอบบนฐานจำลองก่อนใช้งานจริงเสมอ (ห้ามกู้คืนอัตโนมัติ)',
    },
  };
}
