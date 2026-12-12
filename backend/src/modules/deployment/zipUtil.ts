/**
 * ============================================================================
 * SAM-DEV V1.4 — Zero-Dependency Hardened ZIP Reader & Deterministic Writer
 * ไฟล์: backend/src/modules/deployment/zipUtil.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - สร้างและตรวจสอบไฟล์ .zip ด้วย Node.js Built-in (`node:zlib`) โดยไม่พึ่งพา Third-Party Dependencies
 * - ป้องกัน ZIP-Slip (Path Traversal), Symlink Entries, Duplicate Entries และ Zip-Bomb
 * - รองรับทั้ง Compression Method 0 (STORED) และ 8 (DEFLATED) พร้อมตรวจ CRC-32 และ SHA-256
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

export interface ZipEntryInput {
  path: string;
  content: Buffer | string;
  compress?: boolean;
}

export interface InspectedZipEntry {
  path: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  content: Buffer;
  sha256: string;
}

export interface InspectedZipArchive {
  archiveSha256: string;
  archiveSizeBytes: number;
  entryCount: number;
  totalUncompressedBytes: number;
  entries: InspectedZipEntry[];
  entryMap: Map<string, InspectedZipEntry>;
}

export interface ZipInspectionLimits {
  maxArchiveBytes?: number;
  maxEntries?: number;
  maxSingleFileBytes?: number;
  maxTotalUncompressedBytes?: number;
  maxCompressionRatio?: number;
}

const DEFAULT_LIMITS: Required<ZipInspectionLimits> = {
  maxArchiveBytes: 512 * 1024 * 1024,
  maxEntries: 50000,
  maxSingleFileBytes: 128 * 1024 * 1024,
  maxTotalUncompressedBytes: 1024 * 1024 * 1024,
  maxCompressionRatio: 200,
};

const WINDOWS_RESERVED_DEVICE_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createZipError(code: string, message: string, statusCode = 400): Error & { code: string; statusCode: number } {
  const err = new Error(message) as Error & { code: string; statusCode: number };
  err.code = code;
  err.statusCode = statusCode;
  return err;
}

export function normalizeAndValidateZipEntryPath(rawName: string): string {
  if (!rawName || typeof rawName !== 'string') {
    throw createZipError('ZIP_SLIP_REJECTED', 'ZIP_SLIP_REJECTED: Empty entry name in ZIP archive');
  }
  if (rawName.includes('\0')) {
    throw createZipError('ZIP_SLIP_REJECTED', `ZIP_SLIP_REJECTED: Null byte detected in entry '${rawName}'`);
  }
  const slashNormalized = rawName.replace(/\\/g, '/');
  if (slashNormalized.startsWith('/') || /^[A-Za-z]:/.test(slashNormalized) || slashNormalized.startsWith('//')) {
    throw createZipError('ZIP_SLIP_REJECTED', `ZIP_SLIP_REJECTED: Absolute or drive-prefixed path '${rawName}' forbidden`);
  }
  const trimmed = slashNormalized.replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }
  const segments = trimmed.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw createZipError(
        'ZIP_SLIP_REJECTED',
        `ZIP_SLIP_REJECTED: Unsafe traversal segment '${seg}' in ZIP entry '${rawName}'`
      );
    }
    if (/^[A-Za-z]:/.test(seg)) {
      throw createZipError('ZIP_SLIP_REJECTED', `ZIP_SLIP_REJECTED: Unsafe drive segment in '${rawName}'`);
    }
    if (seg.endsWith(' ') || seg.endsWith('.')) {
      throw createZipError('ZIP_SLIP_REJECTED', `ZIP_SLIP_REJECTED: Trailing space or dot in ZIP entry '${rawName}'`);
    }
    const baseName = seg.split('.')[0].toUpperCase();
    if (WINDOWS_RESERVED_DEVICE_NAMES.has(baseName)) {
      throw createZipError(
        'ZIP_SLIP_REJECTED',
        `ZIP_SLIP_REJECTED: Windows reserved device name '${seg}' in ZIP entry '${rawName}'`
      );
    }
  }
  return segments.join('/');
}

export function computeFileSha256Chunked(filePath: string): string {
  const resolved = path.resolve(filePath);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(resolved, 'r');
  try {
    const chunk = Buffer.allocUnsafe(65536);
    while (true) {
      const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (bytesRead <= 0) break;
      hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/**
 * สร้าง Buffer ของไฟล์ .zip แบบ Deterministic และผ่านมาตรฐาน .NET ZipFile / PowerShell Expand-Archive
 */
export function createDeterministicZipBuffer(entriesInput: ZipEntryInput[]): Buffer {
  const sorted = [...entriesInput].sort((a, b) => a.path.localeCompare(b.path));
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;

  // Fixed deterministic DOS timestamp (2026-01-01 00:00:00)
  const dosTime = 0x0000;
  const dosDate = 0x5c21;

  for (const item of sorted) {
    const cleanPath = normalizeAndValidateZipEntryPath(item.path);
    if (!cleanPath) continue;
    const key = cleanPath.toLowerCase();
    if (seen.has(key)) {
      throw createZipError('ZIP_DUPLICATE_ENTRY', `Duplicate ZIP entry '${cleanPath}'`);
    }
    seen.add(key);

    const plain = Buffer.isBuffer(item.content) ? item.content : Buffer.from(item.content, 'utf8');
    const crc = computeCrc32(plain);
    const shouldCompress = item.compress !== false && plain.length > 0;
    const compressed = shouldCompress ? zlib.deflateRawSync(plain, { level: 6 }) : plain;
    const method = shouldCompress ? 8 : 0;
    const nameBuf = Buffer.from(cleanPath, 'utf8');

    const localHeader = Buffer.allocUnsafe(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(plain.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.allocUnsafe(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4); // Unix/POSIX v2.0
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(plain.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file POSIX permissions
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, compressed);
    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(centralParts.length, 8);
  eocd.writeUInt16LE(centralParts.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * ตรวจสอบและแตกเนื้อหา ZIP ในหน่วยความจำอย่างปลอดภัย (ไม่เขียนลงดิสก์จนกว่าจะผ่านทุกด่าน)
 */
export function inspectZipBuffer(buf: Buffer, customLimits?: ZipInspectionLimits): InspectedZipArchive {
  const limits = { ...DEFAULT_LIMITS, ...(customLimits || {}) };
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: ไฟล์ ZIP ไม่สมบูรณ์หรือมีขนาดเล็กเกินไป');
  }
  if (buf.length > limits.maxArchiveBytes) {
    throw createZipError(
      'ZIP_TOO_LARGE',
      `ZIP_TOO_LARGE: ขนาดไฟล์ ZIP (${buf.length} bytes) เกินขีดจำกัด ${limits.maxArchiveBytes} bytes`,
      413
    );
  }

  // Locate End of Central Directory (EOCD)
  const minScan = Math.max(0, buf.length - (65535 + 22));
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minScan; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset < 0) {
    throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: ไม่พบ End of Central Directory (EOCD)');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (totalEntries > limits.maxEntries) {
    throw createZipError('ZIP_TOO_MANY_ENTRIES', `ZIP_TOO_MANY_ENTRIES: พบไฟล์เกิน ${limits.maxEntries} รายการ`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: โครงสร้าง Central Directory ผิดปกติ');
  }

  const entries: InspectedZipEntry[] = [];
  const entryMap = new Map<string, InspectedZipEntry>();
  const seenLower = new Set<string>();
  let totalUncompressedBytes = 0;
  let cursor = cdOffset;

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cursor + 46 > cdOffset + cdSize || buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: Central Directory Entry เสียหาย');
    }
    const flags = buf.readUInt16LE(cursor + 8);
    const method = buf.readUInt16LE(cursor + 10);
    const expectedCrc32 = buf.readUInt32LE(cursor + 16);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const externalAttr = buf.readUInt32LE(cursor + 38);
    const localOffset = buf.readUInt32LE(cursor + 42);

    if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw createZipError('INVALID_ZIP_ARCHIVE', 'INVALID_ZIP_ARCHIVE: ขอบเขตชื่อไฟล์ใน Central Directory เกินขนาด');
    }

    const rawName = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    // Reject encrypted ZIP entries (Bit 0 of general purpose bit flag) — Sam_Att uses AES-256-GCM envelope for backup encryption
    if ((flags & 0x0001) !== 0) {
      throw createZipError('ZIP_ENCRYPTED_ENTRY_UNSUPPORTED', `ZIP entry '${rawName}' uses legacy ZipCrypto flag`);
    }

    // Reject POSIX symbolic links (mode 0120000)
    const unixMode = (externalAttr >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw createZipError(
        'ZIP_SYMLINK_REJECTED',
        `ZIP_SYMLINK_REJECTED: ไม่อนุญาตให้มี Symbolic Link ('${rawName}') ในไฟล์ ZIP`
      );
    }

    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\');
    const cleanPath = normalizeAndValidateZipEntryPath(rawName);
    if (!cleanPath || isDirectory) {
      continue;
    }

    const lowerKey = cleanPath.toLowerCase();
    if (seenLower.has(lowerKey)) {
      throw createZipError('ZIP_DUPLICATE_ENTRY', `ZIP_DUPLICATE_ENTRY: พบไฟล์ซ้ำ '${cleanPath}' ในไฟล์ ZIP`);
    }
    seenLower.add(lowerKey);

    if (uncompressedSize > limits.maxSingleFileBytes) {
      throw createZipError(
        'ZIP_ENTRY_TOO_LARGE',
        `ZIP_ENTRY_TOO_LARGE: ไฟล์ '${cleanPath}' มีขนาดเกิน ${limits.maxSingleFileBytes} bytes`
      );
    }
    totalUncompressedBytes += uncompressedSize;
    if (totalUncompressedBytes > limits.maxTotalUncompressedBytes) {
      throw createZipError(
        'ZIP_BOMB_REJECTED',
        `ZIP_BOMB_REJECTED: ขนาดรวมหลังแตกไฟล์เกินขีดจำกัด ${limits.maxTotalUncompressedBytes} bytes`
      );
    }
    if (
      uncompressedSize > 1024 * 1024 &&
      (compressedSize === 0 || uncompressedSize / Math.max(1, compressedSize) > limits.maxCompressionRatio)
    ) {
      throw createZipError(
        'ZIP_BOMB_REJECTED',
        `ZIP_BOMB_REJECTED: อัตราการบีบอัดของ '${cleanPath}' ผิดปกติ`
      );
    }

    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw createZipError('INVALID_ZIP_ARCHIVE', `INVALID_ZIP_ARCHIVE: Local File Header สำหรับ '${cleanPath}' เสียหาย`);
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) {
      throw createZipError('INVALID_ZIP_ARCHIVE', `INVALID_ZIP_ARCHIVE: ข้อมูลไฟล์ '${cleanPath}' เกินขอบเขต Archive`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (method === 0) {
      content = Buffer.from(compressedSlice);
    } else if (method === 8) {
      try {
        content = zlib.inflateRawSync(compressedSlice, { maxOutputLength: limits.maxSingleFileBytes });
      } catch (err: unknown) {
        throw createZipError(
          'INVALID_ZIP_ARCHIVE',
          `INVALID_ZIP_ARCHIVE: ไม่สามารถคลายไฟล์ '${cleanPath}' (${err instanceof Error ? err.message : String(err)})`
        );
      }
    } else {
      throw createZipError(
        'UNSUPPORTED_ZIP_METHOD',
        `UNSUPPORTED_ZIP_METHOD: ไม่รองรับวิธีบีบอัดแบบ ${method} ในไฟล์ '${cleanPath}'`
      );
    }

    if (content.length !== uncompressedSize) {
      throw createZipError(
        'ZIP_SIZE_MISMATCH',
        `ZIP_SIZE_MISMATCH: ขนาดไฟล์ '${cleanPath}' ไม่ตรงกับ Header (${content.length} != ${uncompressedSize})`
      );
    }
    const actualCrc32 = computeCrc32(content);
    if (actualCrc32 !== expectedCrc32) {
      throw createZipError(
        'ZIP_CRC_MISMATCH',
        `ZIP_CRC_MISMATCH: ค่า CRC-32 ของ '${cleanPath}' ไม่ถูกต้อง`
      );
    }

    const entrySha256 = crypto.createHash('sha256').update(content).digest('hex');
    const item: InspectedZipEntry = {
      path: cleanPath,
      method,
      crc32: actualCrc32,
      compressedSize,
      uncompressedSize,
      content,
      sha256: entrySha256,
    };
    entries.push(item);
    entryMap.set(cleanPath, item);
  }

  const archiveSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return {
    archiveSha256,
    archiveSizeBytes: buf.length,
    entryCount: entries.length,
    totalUncompressedBytes,
    entries,
    entryMap,
  };
}

export function inspectZipFile(filePath: string, customLimits?: ZipInspectionLimits): InspectedZipArchive {
  const resolved = path.resolve(filePath);
  const stat = fs.lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw createZipError('ZIP_SYMLINK_REJECTED', `ZIP_SYMLINK_REJECTED: '${filePath}' must be a regular file`);
  }
  const maxBytes = customLimits?.maxArchiveBytes ?? DEFAULT_LIMITS.maxArchiveBytes;
  if (stat.size > maxBytes) {
    throw createZipError('ZIP_TOO_LARGE', `ZIP_TOO_LARGE: '${filePath}' exceeds max bytes (${maxBytes})`, 413);
  }
  const buf = fs.readFileSync(resolved);
  return inspectZipBuffer(buf, customLimits);
}
