/**
 * ============================================================================
 * SAM-DEV V1.4 — Encrypted Backup & Read-Only Restore Preview Engine
 * ไฟล์: backend/src/modules/deployment/backupEngine.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - รองรับ AES-256-GCM Authenticated Encryption รูปแบบ `SAMATT_ENC_V1\0` + IV(12) + Tag(16) + Ciphertext
 *   เข้ากันได้ 100% กับ `Backup.ps1` และ `Restore.ps1`
 * - ป้องกันการซ้อนไฟล์ Backup ซ้ำซ้อน (Anti-Recursion Exclusion Filter)
 * - ตรวจนับไฟล์ Backup ใน Backups\Application, Backups\Database, Backups\Full และ External Path
 * - Verify (.sha256 + AES-GCM + ZIP-Slip + Manifest) และ Dry-Run Restore Preview แบบ Read-Only 100%
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { loadConfig } from '../../config/env.ts';
import {
  assertNoSymlinkOrReparsePoint,
  assertPathWithinBase,
  resolveUnifiedRootPaths,
} from '../../config/rootResolver.ts';
import { inspectZipBuffer } from './zipUtil.ts';

export const SAMATT_ENC_MAGIC = Buffer.from('SAMATT_ENC_V1\0', 'ascii'); // 14 bytes
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;

export type BackupCategory = 'APPLICATION' | 'DATABASE' | 'FULL' | 'EXTERNAL';

export interface UnifiedBackupArchiveItem {
  category: BackupCategory;
  fileName: string;
  relativePath: string;
  sizeBytes: number;
  modifiedAt: string;
  ageHours: number;
  encrypted: boolean;
  hasSha256Companion: boolean;
  checksumMatch: boolean | null;
}

export interface UnifiedBackupInventoryReport {
  checkedAt: string;
  backupsRoot: string;
  externalDestination: string | null;
  encryptionEnabled: boolean;
  encryptionKeyConfigured: boolean;
  retentionCount: number;
  counts: {
    application: number;
    database: number;
    full: number;
    external: number;
    total: number;
  };
  items: UnifiedBackupArchiveItem[];
}

export interface BackupVerificationReport {
  verified: boolean;
  readOnly: true;
  liveSystemModified: false;
  fileName: string;
  category: BackupCategory;
  sizeBytes: number;
  sha256: string;
  sha256CompanionPresent: boolean;
  sha256CompanionMatch: boolean | null;
  encrypted: boolean;
  decryptionVerified: boolean | null;
  zipValid: boolean | null;
  zipEntryCount: number | null;
  manifest: Record<string, unknown> | null;
  errors: Array<{ code: string; messageThai: string }>;
}

export interface RestorePreviewReport {
  readOnly: true;
  dryRunOnly: true;
  autoRestoreEnabled: false;
  liveSystemModified: false;
  mode: 'RestoreApplication' | 'RestoreConfig' | 'RestoreDatabase' | 'RestoreFull' | 'Rollback';
  fileName: string;
  verification: BackupVerificationReport;
  impactSummaryThai: string;
  plannedSteps: string[];
  manualCliCommand: string;
}

export function createBackupError(code: string, message: string, statusCode = 400): Error & { code: string; statusCode: number } {
  const err = new Error(message) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

/**
 * กรองโฟลเดอร์ที่ห้ามนำมารวมใน Full Backup เพื่อป้องกันการสำรองซ้อนตัวเอง (Anti-Recursion)
 */
export function isExcludedFromFullBackupRelativePath(relPath: string): boolean {
  const normalized = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  if (!normalized) return false;
  const blockedPrefixes = [
    'backups/',
    'update/downloads/',
    'update/staging/',
    'logs/',
    '.git/',
    'node_modules/.cache/',
    '.cache/',
  ];
  if (blockedPrefixes.some((p) => normalized === p.slice(0, -1) || normalized.startsWith(p))) {
    return true;
  }
  return normalized.includes('/node_modules/.cache/') || normalized.endsWith('/.cache');
}

function parseHexAesKey(hexKey: string): Buffer {
  const clean = String(hexKey || '').trim();
  if (!/^[a-fA-F0-9]{64}$/.test(clean)) {
    throw createBackupError(
      'INVALID_BACKUP_ENCRYPTION_KEY',
      'INVALID_BACKUP_ENCRYPTION_KEY: คีย์เข้ารหัส Backup ต้องเป็นเลขฐาน 16 ความยาว 64 ตัวอักษร (256-bit)',
      400
    );
  }
  return Buffer.from(clean, 'hex');
}

export function encryptBackupBufferWithKey(plainBuf: Buffer, hexKey: string): Buffer {
  const key = parseHexAesKey(hexKey);
  const iv = crypto.randomBytes(GCM_IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([SAMATT_ENC_MAGIC, iv, authTag, ciphertext]);
}

export function decryptBackupBufferWithKey(encBuf: Buffer, hexKey: string): Buffer {
  const key = parseHexAesKey(hexKey);
  const minLen = SAMATT_ENC_MAGIC.length + GCM_IV_BYTES + GCM_TAG_BYTES;
  if (!Buffer.isBuffer(encBuf) || encBuf.length < minLen) {
    throw createBackupError('INVALID_ENCRYPTED_BACKUP', 'INVALID_ENCRYPTED_BACKUP: ขนาดไฟล์เข้ารหัสไม่ถูกต้อง');
  }
  const magic = encBuf.subarray(0, SAMATT_ENC_MAGIC.length);
  if (!magic.equals(SAMATT_ENC_MAGIC)) {
    throw createBackupError('INVALID_ENCRYPTED_BACKUP', 'INVALID_ENCRYPTED_BACKUP: ส่วนหัว SAMATT_ENC_V1 ไม่ถูกต้อง');
  }
  const ivStart = SAMATT_ENC_MAGIC.length;
  const tagStart = ivStart + GCM_IV_BYTES;
  const cipherStart = tagStart + GCM_TAG_BYTES;
  const iv = encBuf.subarray(ivStart, tagStart);
  const tag = encBuf.subarray(tagStart, cipherStart);
  const ciphertext = encBuf.subarray(cipherStart);

  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw createBackupError(
      'BACKUP_INTEGRITY_TAMPERED',
      'BACKUP_INTEGRITY_TAMPERED: การถอดรหัส AES-256-GCM ล้มเหลว (คีย์ไม่ถูกต้องหรือไฟล์ถูกแก้ไข)',
      400
    );
  }
}

export function resolveBackupKeyHex(applicationRoot?: string): string | null {
  const envHex = process.env.SAM_ATT_BACKUP_ENCRYPTION_KEY?.trim();
  if (envHex && /^[a-fA-F0-9]{64}$/.test(envHex)) {
    return envHex;
  }
  const cfg = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: applicationRoot || cfg.paths.samAttRoot,
    envOverrides: {
      certsDir: cfg.paths.certsDir,
      backupDir: cfg.paths.backupDir,
      deploymentsDir: cfg.paths.deploymentsDir,
    },
  });
  const keyFile =
    process.env.SAM_ATT_BACKUP_ENCRYPTION_KEY_PATH?.trim() ||
    path.join(paths.certsDir, 'backup-archive.key');
  if (fs.existsSync(keyFile)) {
    assertNoSymlinkOrReparsePoint(keyFile, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const content = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[a-fA-F0-9]{64}$/.test(content)) {
      return content;
    }
  }
  return null;
}

function readCompanionSha256Hex(filePath: string): string | null {
  const candidates = [`${filePath}.sha256`, `${filePath}.sha256.txt`];
  for (const c of candidates) {
    if (!fs.existsSync(c)) continue;
    try {
      assertNoSymlinkOrReparsePoint(c, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      const raw = fs.readFileSync(c, 'utf8').replace(/^\uFEFF/, '').trim();
      const match = raw.match(/^([a-fA-F0-9]{64})(?:\s|$)/);
      if (match) return match[1].toLowerCase();
    } catch {
      return null;
    }
  }
  return null;
}

export function listUnifiedBackups(options?: {
  applicationRoot?: string;
  externalDestination?: string;
}): UnifiedBackupInventoryReport {
  const cfg = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: options?.applicationRoot || cfg.paths.samAttRoot,
    envOverrides: {
      backupDir: cfg.paths.backupDir,
      deploymentsDir: cfg.paths.deploymentsDir,
      certsDir: cfg.paths.certsDir,
    },
  });
  const externalDestination =
    options?.externalDestination?.trim() || process.env.SAM_ATT_EXTERNAL_BACKUP_DIR?.trim() || null;

  const targets: Array<{ category: BackupCategory; dir: string; prefix: string }> = [
    { category: 'APPLICATION', dir: paths.backupsAppDir, prefix: 'Application' },
    { category: 'DATABASE', dir: paths.backupsDbDir, prefix: 'Database' },
    { category: 'FULL', dir: paths.backupsFullDir, prefix: 'Full' },
  ];
  if (externalDestination && fs.existsSync(externalDestination)) {
    targets.push({ category: 'EXTERNAL', dir: externalDestination, prefix: 'External' });
  }

  const items: UnifiedBackupArchiveItem[] = [];
  const counts = { application: 0, database: 0, full: 0, external: 0, total: 0 };

  for (const target of targets) {
    if (!fs.existsSync(target.dir)) continue;
    try {
      assertNoSymlinkOrReparsePoint(target.dir, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      for (const name of fs.readdirSync(target.dir)) {
        if (/\.sha256(\.txt)?$/i.test(name)) continue;
        if (!/\.(zip|enc|sql|sql\.gz|dump|bak)$/i.test(name)) continue;
        const fullPath = path.join(target.dir, name);
        const st = fs.lstatSync(fullPath);
        if (st.isSymbolicLink() || !st.isFile()) continue;

        const expectedSha = readCompanionSha256Hex(fullPath);
        let checksumMatch: boolean | null = null;
        if (expectedSha && st.size <= 64 * 1024 * 1024) {
          const actualSha = crypto.createHash('sha256').update(fs.readFileSync(fullPath)).digest('hex');
          checksumMatch = actualSha === expectedSha;
        }

        const ageHours = Number(((Date.now() - st.mtimeMs) / 3_600_000).toFixed(1));
        items.push({
          category: target.category,
          fileName: name,
          relativePath: `${target.prefix}/${name}`,
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString(),
          ageHours,
          encrypted: /\.enc$/i.test(name),
          hasSha256Companion: Boolean(expectedSha),
          checksumMatch,
        });

        if (target.category === 'APPLICATION') counts.application += 1;
        else if (target.category === 'DATABASE') counts.database += 1;
        else if (target.category === 'FULL') counts.full += 1;
        else if (target.category === 'EXTERNAL') counts.external += 1;
      }
    } catch {
      // Fail-soft per directory if permissions prevent reading
    }
  }

  items.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  counts.total = items.length;

  return {
    checkedAt: new Date().toISOString(),
    backupsRoot: paths.backupsDir,
    externalDestination,
    encryptionEnabled: process.env.SAM_ATT_BACKUP_ENCRYPTION_ENABLED?.trim().toLowerCase() !== 'false',
    encryptionKeyConfigured: Boolean(resolveBackupKeyHex(paths.applicationRoot)),
    retentionCount: Math.max(1, Number(process.env.SAM_ATT_BACKUP_RETENTION_COUNT || 10)),
    counts,
    items: items.slice(0, 50),
  };
}

function resolveBackupArchivePath(relativeOrName: string, applicationRoot?: string): {
  resolvedPath: string;
  category: BackupCategory;
} {
  const cfg = loadConfig();
  const paths = resolveUnifiedRootPaths({
    applicationRoot: applicationRoot || cfg.paths.samAttRoot,
    envOverrides: {
      backupDir: cfg.paths.backupDir,
      deploymentsDir: cfg.paths.deploymentsDir,
      certsDir: cfg.paths.certsDir,
    },
  });

  const cleanInput = String(relativeOrName || '').trim().replace(/\\/g, '/');
  if (!cleanInput) {
    throw createBackupError('INVALID_BACKUP_PATH', 'INVALID_BACKUP_PATH: กรุณาระบุชื่อไฟล์สำรอง');
  }

  // Allow subpaths inside backupsDir like Application/foo.zip or Full/bar.zip.enc
  const candidate = assertPathWithinBase(paths.backupsDir, cleanInput, 'backupArchivePath');
  if (fs.existsSync(candidate)) {
    assertNoSymlinkOrReparsePoint(candidate, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
    const lower = cleanInput.toLowerCase();
    const category: BackupCategory = lower.startsWith('database/')
      ? 'DATABASE'
      : lower.startsWith('full/')
        ? 'FULL'
        : 'APPLICATION';
    return { resolvedPath: candidate, category };
  }

  // Search standard folders by filename only
  const baseName = path.basename(cleanInput);
  for (const [category, dir] of [
    ['FULL', paths.backupsFullDir],
    ['APPLICATION', paths.backupsAppDir],
    ['DATABASE', paths.backupsDbDir],
  ] as const) {
    const p = assertPathWithinBase(dir, baseName, 'backupArchiveFile');
    if (fs.existsSync(p)) {
      assertNoSymlinkOrReparsePoint(p, 'SYMLINK_OR_JUNCTION_FORBIDDEN');
      return { resolvedPath: p, category };
    }
  }

  throw createBackupError('BACKUP_ARCHIVE_NOT_FOUND', `BACKUP_ARCHIVE_NOT_FOUND: ไม่พบไฟล์สำรอง '${cleanInput}'`, 404);
}

/**
 * ตรวจสอบความถูกต้องของไฟล์สำรอง (Read-Only):
 * 1. SHA-256 companion check
 * 2. AES-256-GCM decryption & tag check (หากลงท้ายด้วย .enc)
 * 3. ZIP-Slip / CRC-32 / backup-manifest.json inspection (หากภายในเป็น ZIP)
 */
export function verifyBackupArchiveFile(options: {
  archiveRelativePath: string;
  applicationRoot?: string;
  hexKeyOverride?: string;
}): BackupVerificationReport {
  const { resolvedPath, category } = resolveBackupArchivePath(options.archiveRelativePath, options.applicationRoot);
  const fileName = path.basename(resolvedPath);
  const rawBuf = fs.readFileSync(resolvedPath);
  const actualSha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
  const expectedSha = readCompanionSha256Hex(resolvedPath);
  const errors: Array<{ code: string; messageThai: string }> = [];

  const sha256CompanionPresent = Boolean(expectedSha);
  const sha256CompanionMatch = expectedSha ? actualSha256 === expectedSha : null;
  if (sha256CompanionPresent && sha256CompanionMatch === false) {
    errors.push({
      code: 'CHECKSUM_MISMATCH',
      messageThai: 'CHECKSUM_MISMATCH: ค่า SHA-256 ของไฟล์สำรองไม่ตรงกับไฟล์ .sha256',
    });
  }

  const encrypted = /\.enc$/i.test(fileName) || rawBuf.subarray(0, SAMATT_ENC_MAGIC.length).equals(SAMATT_ENC_MAGIC);
  let decryptionVerified: boolean | null = null;
  let plainBuf: Buffer = rawBuf;

  if (encrypted) {
    const hexKey = options.hexKeyOverride || resolveBackupKeyHex(options.applicationRoot);
    if (!hexKey) {
      decryptionVerified = false;
      errors.push({
        code: 'MISSING_BACKUP_ENCRYPTION_KEY',
        messageThai: 'MISSING_BACKUP_ENCRYPTION_KEY: ไม่พบคีย์สำหรับถอดรหัสไฟล์สำรองใน Certs\\backup-archive.key',
      });
    } else {
      try {
        plainBuf = decryptBackupBufferWithKey(rawBuf, hexKey);
        decryptionVerified = true;
      } catch (err: unknown) {
        decryptionVerified = false;
        errors.push({
          code: 'BACKUP_INTEGRITY_TAMPERED',
          messageThai: err instanceof Error ? err.message : 'การถอดรหัส AES-256-GCM ล้มเหลว',
        });
      }
    }
  }

  let zipValid: boolean | null = null;
  let zipEntryCount: number | null = null;
  let manifest: Record<string, unknown> | null = null;

  const isZipPayload =
    (!encrypted || decryptionVerified === true) &&
    plainBuf.length >= 4 &&
    plainBuf.readUInt32LE(0) === 0x04034b50;

  if (isZipPayload) {
    try {
      const archive = inspectZipBuffer(plainBuf);
      zipValid = true;
      zipEntryCount = archive.entryCount;
      for (const e of archive.entries) {
        if (path.posix.basename(e.path).toLowerCase() === 'backup-manifest.json') {
          const parsed = JSON.parse(e.content.toString('utf8').replace(/^\uFEFF/, ''));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            manifest = parsed as Record<string, unknown>;
          }
          break;
        }
      }
    } catch (err: unknown) {
      zipValid = false;
      errors.push({
        code: 'BACKUP_ZIP_INVALID',
        messageThai: err instanceof Error ? err.message : 'โครงสร้างไฟล์ ZIP ใน Backup ไม่สมบูรณ์',
      });
    }
  }

  return {
    verified: errors.length === 0,
    readOnly: true,
    liveSystemModified: false,
    fileName,
    category,
    sizeBytes: rawBuf.length,
    sha256: actualSha256,
    sha256CompanionPresent,
    sha256CompanionMatch,
    encrypted,
    decryptionVerified,
    zipValid,
    zipEntryCount,
    manifest,
    errors,
  };
}

/**
 * แสดงผลกระทบและขั้นตอนจำลองการกู้คืน (Dry-Run Restore Preview) โดยไม่มีการเขียนทับระบบจริง
 */
export function previewRestorePlan(options: {
  archiveRelativePath: string;
  mode: RestorePreviewReport['mode'];
  applicationRoot?: string;
}): RestorePreviewReport {
  const verification = verifyBackupArchiveFile({
    archiveRelativePath: options.archiveRelativePath,
    applicationRoot: options.applicationRoot,
  });

  const plannedSteps = [
    `1. ตรวจสอบไฟล์สำรอง ${verification.fileName} (SHA-256 + ${verification.encrypted ? 'AES-256-GCM Decryption + ' : ''}ZIP-Slip)`,
    '2. แยกแตกไฟล์ลงโฟลเดอร์ชั่วคราว (Isolated Staging) เพื่อตรวจสอบ Manifest และความครบถ้วน',
    options.mode === 'RestoreConfig'
      ? '3. กู้คืนเฉพาะโฟลเดอร์ Config\\ และ Certs\\ (ไม่แก้ไขโปรแกรมหรือฐานข้อมูล)'
      : options.mode === 'RestoreDatabase'
        ? '3. ตรวจสอบ SQL Script และรันการนำเข้าฐานข้อมูลผ่าน MariaDB Client โดยผู้ดูแลระบบเท่านั้น'
        : options.mode === 'RestoreFull'
          ? '3. หยุดเฉพาะ Service SamAttV2Standalone -> กู้คืน App + Config + Certs -> ทดสอบ Health Check'
          : '3. หยุดเฉพาะ Service SamAttV2Standalone -> สลับโฟลเดอร์ App/Release -> ทดสอบ Health Check',
    '4. บันทึกผลการกู้คืนลง Logs\\ และเริ่มให้บริการ SamAttV2Standalone',
  ];

  const impactSummaryThai = verification.verified
    ? `พร้อมสำหรับ Dry-Run Preview (${options.mode}): ตรวจสอบความถูกต้องของ ${verification.fileName} ผ่านแล้ว (ยังไม่แก้ไขระบบจริง — ต้องรัน .\\Restore.ps1 บนเซิร์ฟเวอร์พร้อม -ConfirmRestore)`
    : `ไฟล์สำรอง ${verification.fileName} ไม่ผ่านการตรวจสอบ (${verification.errors.map((e) => e.code).join(', ')}) ห้ามใช้กู้คืนจนกว่าจะตรวจสอบใหม่`;

  return {
    readOnly: true,
    dryRunOnly: true,
    autoRestoreEnabled: false,
    liveSystemModified: false,
    mode: options.mode,
    fileName: verification.fileName,
    verification,
    impactSummaryThai,
    plannedSteps,
    manualCliCommand: `.\\Restore.ps1 -Mode ${options.mode} -ArchivePath "${options.archiveRelativePath}" -ConfirmRestore`,
  };
}
