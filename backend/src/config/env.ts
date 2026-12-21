/**
 * ============================================================================
 * โมดูลจัดการค่าตัวแปรสภาพแวดล้อมและการตรวจสอบความพร้อมก่อนเปิดระบบ (Environment & Fail-Closed Config Validator)
 * ไฟล์: backend/src/config/env.ts
 * ============================================================================
 * หน้าที่หลัก:
 * - อ่านค่าตัวแปรจากไฟล์ .env หรือ Environment Variables ของระบบปฏิบัติการ
 * - ยกเลิกการใช้ค่าคงที่ (Hardcoded Static Secrets) สำหรับ JWT_SECRET และ SCANNER_INGEST_SHARED_TOKEN (แก้ไข P0 ข้อ 03–04)
 * - ในโหมดพัฒนา/ทดสอบ (development/test) หากไม่ได้ตั้งค่า Secret จะสุ่มด้วย CSPRNG เฉพาะรอบการรันนั้น (Ephemeral Random Secret)
 * - ในโหมดใช้งานจริง (NODE_ENV=production) ฟังก์ชัน validateProductionConfig() จะตรวจสอบความพร้อมของ
 *   Environment Variables, TLS Certificate นอก Repository, รหัสผ่านฐานข้อมูล, Port และความแข็งแกร่งของ Secret
 *   หากไม่ผ่านแม้แต่ข้อเดียวจะหยุดการทำงานทันทีแบบ Fail-Closed ก่อนเปิดพอร์ตให้บริการ (แก้ไข P1 ข้อ 15)
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { generateCryptographicSecret } from '../utils/crypto.ts';
import {
  joinPlatformPath,
  resolveApplicationRoot,
  resolveUnifiedRootPaths,
  type ArchitectureLayoutMode,
} from './rootResolver.ts';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT_DIR = path.resolve(MODULE_DIR, '..', '..', '..');

export const DEFAULT_PRODUCTION_ROOT = 'D:\\WebApps\\Sam_Att';
export const DEFAULT_PRODUCTION_BACKUP_DIR = 'D:\\Backups\\Sam_Att';
export const DEFAULT_PRODUCTION_DEPLOYMENTS_DIR = 'D:\\Deployments\\Sam_Att';

export function isAutomatedTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === 'test' ||
    process.env.SAM_ATT_TEST_ISOLATION === 'true' ||
    process.execArgv.includes('--test') ||
    process.argv.some((arg) => arg.endsWith('.test.ts'))
  );
}

function resolveCanonicalPathWithExistingAncestor(targetPath: string): string {
  const absTarget = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let cursor = absTarget;

  while (true) {
    try {
      const realCursor =
        typeof fs.realpathSync.native === 'function'
          ? fs.realpathSync.native(cursor)
          : fs.realpathSync(cursor);
      return missingSegments.length > 0
        ? path.join(realCursor, ...missingSegments.reverse())
        : realCursor;
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return absTarget;
      }
      missingSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function isPathWithinTempDir(
  candidatePath: string,
  tmpDir: string = os.tmpdir(),
  platform: NodeJS.Platform = process.platform
): boolean {
  if (!candidatePath || !candidatePath.trim()) {
    return false;
  }
  const resolvedCandidate = resolveCanonicalPathWithExistingAncestor(candidatePath.trim());
  const resolvedTmp = resolveCanonicalPathWithExistingAncestor(tmpDir);

  if (platform === 'win32') {
    const winCandidate = path.win32.resolve(resolvedCandidate);
    const winTmp = path.win32.resolve(resolvedTmp);
    const rel = path.win32.relative(winTmp.toLowerCase(), winCandidate.toLowerCase());
    if (rel === '') return true;
    return !rel.startsWith('..') && !path.win32.isAbsolute(rel);
  }

  const rel = path.relative(resolvedTmp, resolvedCandidate);
  if (rel === '') return true;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

export function resolveDotEnvFilePath(): string {
  const explicitEnvPath = process.env.SAM_ATT_ENV_PATH?.trim();
  if (explicitEnvPath) {
    const resolved = path.resolve(explicitEnvPath);
    if (isAutomatedTestRuntime()) {
      if (!isPathWithinTempDir(resolved, os.tmpdir())) {
        throw new Error('UNSAFE_TEST_ENV_PATH: SAM_ATT_ENV_PATH must reside inside os.tmpdir() during automated tests');
      }
    }
    return resolved;
  }

  // Standard External Config path (<ApplicationRoot>/Config/.env) outside source App folder
  if (!isAutomatedTestRuntime()) {
    const resolvedRoot = resolveApplicationRoot({ fallbackRoot: DEFAULT_PRODUCTION_ROOT });
    const externalConfigEnv = joinPlatformPath(resolvedRoot, 'Config', '.env');
    if (fs.existsSync(externalConfigEnv)) {
      return externalConfigEnv;
    }
  }

  const cwdEnv = path.resolve(process.cwd(), '.env');
  const cwdPkg = path.resolve(process.cwd(), 'package.json');
  if (fs.existsSync(cwdEnv) || fs.existsSync(cwdPkg)) {
    return cwdEnv;
  }
  return path.join(PROJECT_ROOT_DIR, '.env');
}

/**
 * ฟอร์แมตค่าสำหรับบันทึกในไฟล์ .env อย่างปลอดภัย (FIX 06)
 * - หากค่ามีอักขระพิเศษ เช่น `#`, `$`, `&`, `"`, `'`, `\`, หรือช่องว่าง จะครอบด้วย Double Quotes (`"..."`)
 *   และ Escape เฉพาะ `\` และ `"` เพื่อป้องกันการถูกตัดข้อความที่เครื่องหมาย `#`
 */
export function formatEnvFileValue(rawVal: string): string {
  const val = String(rawVal ?? '');
  if (/[\r\n\0]/.test(val)) {
    throw new Error('INVALID_ENV_VALUE: Environment variable value must not contain newline or null byte');
  }
  if (val === '') return '';
  if (/[#$&"'\s\\;#]/.test(val)) {
    const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"${escaped}"`;
  }
  return val;
}

/**
 * แยกวิเคราะห์เนื้อหาไฟล์ .env แบบ Lossless 100% (FIX 06)
 * - รองรับรหัสผ่านที่มี `#`, `$`, `&`, `'`, `"`, และช่องว่าง ทั้งแบบครอบ Quotes และไม่ครอบ Quotes
 * - ไม่ตัดข้อความในรหัสผ่านที่ไม่ได้ครอบ Quotes เมื่อมี `#` ติดกับตัวอักษร (เช่น `P@ss#123$456&789`)
 * - ไม่ทำการขยายตัวแปร `$VAR` เพื่อรักษารหัสผ่านตรงตามต้นฉบับทุกตัวอักษร
 */
export function parseDotEnvContentLossless(rawContent: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = String(rawContent || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) {
      continue;
    }
    const match = trimmedLine.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }
    const key = match[1].trim();
    const rawVal = match[2];

    if (rawVal.length >= 2 && rawVal.startsWith('"') && rawVal.endsWith('"')) {
      const inner = rawVal.slice(1, -1);
      result[key] = inner.replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    } else if (rawVal.length >= 2 && rawVal.startsWith("'") && rawVal.endsWith("'")) {
      const inner = rawVal.slice(1, -1);
      result[key] = inner.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
    } else {
      result[key] = rawVal.trim();
    }
  }

  return result;
}

export function reloadEnvConfig(options: { override?: boolean } = {}): string | null {
  const override = Boolean(options.override);
  const envPath = resolveDotEnvFilePath();

  // ห้ามโหลดไฟล์ .env ของ Production เข้าสู่โปรเซส Automated Test เว้นแต่ระบุ SAM_ATT_ENV_PATH ชั่วคราวใน os.tmpdir()
  if (isAutomatedTestRuntime() && !process.env.SAM_ATT_ENV_PATH?.trim()) {
    if (!process.env.NODE_ENV) {
      process.env.NODE_ENV = 'test';
    }
    return null;
  }

  if (fs.existsSync(envPath)) {
    const rawText = fs.readFileSync(envPath, 'utf8');
    const parsed = parseDotEnvContentLossless(rawText);
    for (const [k, v] of Object.entries(parsed)) {
      if (override || process.env[k] === undefined) {
        process.env[k] = v;
      }
    }
  } else if (!isAutomatedTestRuntime()) {
    dotenv.config({ override, quiet: true });
  }
  return envPath;
}

if (!isAutomatedTestRuntime()) {
  reloadEnvConfig({ override: false });
} else if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = 'test';
}

export type DbEngineMode = 'mysql' | 'sqlite_sandbox';
export type DataMode = 'REAL' | 'DEMO';

export interface AppConfig {
  nodeEnv: string;
  dataMode: DataMode;
  hospitalName: string;
  hospitalProvince: string;
  host: string;
  port: number;
  previewHttpPort: number;
  publicBasePath: string;
  apiBasePath: string;
  tlsCertPath: string;
  tlsKeyPath: string;
  paths: {
    samAttRoot: string;
    appDir: string;
    configDir: string;
    logsDir: string;
    serviceDir: string;
    certsDir: string;
    backupDir: string;
    deploymentsDir: string;
    runtimeDir: string;
    runtimeNodeDir: string;
    dataDir: string;
    stateDir: string;
    updateDir: string;
    updateDownloadsDir: string;
    updatePolicyDir: string;
    toolsDir: string;
    docsDir: string;
    layoutMode: ArchitectureLayoutMode;
  };
  dbEngine: DbEngineMode;
  samAttDb: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    sqlitePath: string;
  };
  hosofficeDb: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    hrPersonTable: string;
    pushWriteUser: string;
    pushWritePassword: string;
  };
  auth: {
    jwtSecret: string;
    jwtSecretExplicitlyConfigured: boolean;
    sessionTtlMinutes: number;
    rateLimitWindowMinutes: number;
    rateLimitMaxAttempts: number;
  };
  scanner: {
    syncEnabled: boolean;
    autoSchedulerEnabled: boolean;
    readerExePath: string;
    timeCliExePath: string;
    timeoutMs: number;
    timeCliTimeoutMs: number;
    timeToleranceSeconds: number;
    serverTimeMaxSyncAgeSeconds: number;
    serverTimeTrustTtlMs: number;
    backwardDriftScopeMaxDeltaSeconds: number;
    maxBufferBytes: number;
    syncDays: number;
    maxRangeDays: number;
    previewMode: boolean;
    mysqlConnectionString: string;
    ingestSharedToken: string;
    ingestTokenExplicitlyConfigured: boolean;
  };
  hosofficePush: {
    livePushEnabled: boolean;
    targetTable: string;
  };
  github: {
    repo: string;
    branch: string;
    apiBaseUrl: string;
    token: string;
    tokenConfigured: boolean;
    tokenMaskedHint: string | null;
    timeoutMs: number;
    cacheTtlMs: number;
  };
  deployment: {
    webUpdateEnabled: boolean;
  };
}

export class ProductionConfigError extends Error {
  public readonly code = 'FAIL_CLOSED_CONFIG_INVALID';
  public readonly violations: string[];
  constructor(violations: string[]) {
    super(`Production Configuration Validation Failed (Fail-Closed): ${violations.join(' | ')}`);
    this.name = 'ProductionConfigError';
    this.violations = violations;
  }
}

export class TestIsolationViolationError extends Error {
  public readonly code = 'TEST_ISOLATION_VIOLATION';
  public readonly violations: string[];
  constructor(violations: string[]) {
    super(`Test Isolation Fail-Closed Guard Triggered: ${violations.join(' | ')}`);
    this.name = 'TestIsolationViolationError';
    this.violations = violations;
  }
}

/**
 * ตรวจสอบยืนยันว่า Automated Tests แยกขาดจากฐานข้อมูล Production (10.1.0.201 / samchuk_attendance_v2) อย่างสมบูรณ์
 * หากไม่สามารถยืนยันการแยกฐานข้อมูลได้ จะหยุดทำงานแบบ Fail-Closed ทันทีก่อนมีการเขียนข้อมูล
 */
export function assertTestEnvironmentIsolated(cfg: AppConfig = loadConfig()): void {
  const violations: string[] = [];
  if (cfg.nodeEnv !== 'test') {
    violations.push(`EXPECTED_NODE_ENV_TEST: found NODE_ENV='${cfg.nodeEnv}'`);
  }
  if (cfg.dbEngine !== 'sqlite_sandbox') {
    violations.push(`FORBIDDEN_TEST_DB_ENGINE: Automated tests must use 'sqlite_sandbox', found '${cfg.dbEngine}'`);
  }
  if (cfg.samAttDb.host === '10.1.0.201') {
    violations.push('FORBIDDEN_PRODUCTION_DB_HOST: Automated tests must never target production MySQL host 10.1.0.201');
  }
  const normalizedTmp = path.resolve(os.tmpdir());
  const normalizedSqlite = path.resolve(cfg.samAttDb.sqlitePath);
  if (!isPathWithinTempDir(normalizedSqlite, normalizedTmp)) {
    violations.push(
      `UNSAFE_TEST_SQLITE_PATH: Test SQLite path (${normalizedSqlite}) must reside inside os.tmpdir() (${normalizedTmp})`
    );
  }
  if (violations.length > 0) {
    throw new TestIsolationViolationError(violations);
  }
}

// Ephemeral CSPRNG secrets for non-production runtime only (never static constants!)
const EPHEMERAL_DEV_JWT_SECRET = generateCryptographicSecret(48);
const EPHEMERAL_DEV_SCANNER_TOKEN = generateCryptographicSecret(32);

const INVALID_SECRET_PLACEHOLDERS = new Set([
  '',
  'CHANGE_ME',
  'GENERATE_SECURE_RANDOM_SECRET_AT_DEPLOY',
  'GENERATE_SCANNER_INGEST_SECRET_AT_DEPLOY',
  'sam-att-v2-standalone-dev-hmac-secret-change-in-prod-98f3a1c2',
  'sam-att-exe-ingest-token-v2',
]);

function isValidConfiguredSecret(val: string | undefined, minLength: number): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (INVALID_SECRET_PLACEHOLDERS.has(trimmed)) return false;
  return trimmed.length >= minLength;
}

export function maskTokenHint(rawToken: string | undefined | null): string | null {
  const token = (rawToken || '').trim();
  if (!token || INVALID_SECRET_PLACEHOLDERS.has(token)) {
    return null;
  }
  if (token.length <= 8) {
    return `${'*'.repeat(Math.max(4, token.length - 2))}${token.slice(-2)}`;
  }
  const prefixMatch = token.match(/^(github_pat_|gh[pous]_|pat_)/);
  const prefix = prefixMatch ? prefixMatch[1] : '';
  const tail = token.slice(-4);
  return `${prefix}••••••••${tail}`;
}

export function validateGitHubTokenFormat(rawToken: string): { valid: boolean; token: string; reason?: string } {
  if (typeof rawToken !== 'string') {
    return { valid: false, token: '', reason: 'กรุณาระบุค่า GITHUB_TOKEN ที่เป็นข้อความ' };
  }
  if (/[\r\n\0]/.test(rawToken)) {
    return { valid: false, token: '', reason: 'GITHUB_TOKEN ต้องไม่มีอักขระขึ้นบรรทัดใหม่หรือ Null Byte' };
  }
  const trimmed = rawToken.trim();
  if (!trimmed) {
    return { valid: false, token: '', reason: 'GITHUB_TOKEN ต้องไม่เป็นค่าว่าง' };
  }
  if (/\s/.test(trimmed) || /["'`=$\\]/.test(trimmed)) {
    return { valid: false, token: '', reason: 'GITHUB_TOKEN ต้องไม่มีช่องว่างหรืออักขระต้องห้าม' };
  }
  if (INVALID_SECRET_PLACEHOLDERS.has(trimmed)) {
    return { valid: false, token: '', reason: 'GITHUB_TOKEN ต้องไม่ใช่ค่า Placeholder' };
  }
  if (trimmed.length < 8 || trimmed.length > 300) {
    return { valid: false, token: '', reason: 'ความยาวของ GITHUB_TOKEN ไม่ถูกต้อง (ต้องอยู่ระหว่าง 8 ถึง 300 ตัวอักษร)' };
  }
  return { valid: true, token: trimmed };
}

/**
 * บันทึกหรืออัปเดต GITHUB_TOKEN ลงในไฟล์ .env ของฝั่ง Server และโหลดค่าใหม่เข้า process.env ทันที
 */
export function persistGitHubTokenToEnvFile(rawToken: string | null): {
  envFilePath: string;
  tokenConfigured: boolean;
  tokenMaskedHint: string | null;
} {
  if (isAutomatedTestRuntime() && !process.env.SAM_ATT_ENV_PATH?.trim()) {
    throw new Error('UNSAFE_TEST_ENV_PATH: SAM_ATT_ENV_PATH must be set inside os.tmpdir() before persisting .env during tests');
  }

  let cleanToken = '';
  if (rawToken !== null) {
    const check = validateGitHubTokenFormat(rawToken);
    if (!check.valid) {
      throw new Error(`INVALID_GITHUB_TOKEN_FORMAT: ${check.reason || 'รูปแบบ GITHUB_TOKEN ไม่ถูกต้อง'}`);
    }
    cleanToken = check.token;
  }

  const envFilePath = resolveDotEnvFilePath();
  const envDir = path.dirname(envFilePath);
  if (!fs.existsSync(envDir)) {
    fs.mkdirSync(envDir, { recursive: true });
  }

  const existingContent = fs.existsSync(envFilePath) ? fs.readFileSync(envFilePath, 'utf8') : '';
  const eol = existingContent.includes('\r\n') ? '\r\n' : process.platform === 'win32' ? '\r\n' : '\n';
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];

  let updated = false;
  const nextLines = lines.map((line) => {
    if (/^\s*(?:export\s+)?GITHUB_TOKEN\s*=/.test(line)) {
      updated = true;
      return `GITHUB_TOKEN=${cleanToken}`;
    }
    return line;
  });

  if (!updated) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      // keep clean separation before appending
    } else if (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines.pop();
    }
    nextLines.push(`GITHUB_TOKEN=${cleanToken}`);
  }

  const finalText = nextLines.join(eol).replace(/(?:\r?\n)*$/, '') + eol;
  fs.writeFileSync(envFilePath, finalText, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(envFilePath, 0o600);
  } catch {
    // ignore on Windows / platforms without POSIX chmod
  }

  // Reload .env เข้า process.env ด้วย override: true (หากอยู่ใน test จะ reload เมื่อตั้ง SAM_ATT_ENV_PATH เท่านั้น)
  if (!isAutomatedTestRuntime() || process.env.SAM_ATT_ENV_PATH?.trim()) {
    reloadEnvConfig({ override: true });
  }

  if (cleanToken) {
    process.env.GITHUB_TOKEN = cleanToken;
  } else {
    delete process.env.GITHUB_TOKEN;
  }

  return {
    envFilePath,
    tokenConfigured: Boolean(cleanToken),
    tokenMaskedHint: maskTokenHint(cleanToken),
  };
}

// ขีดจำกัดที่ปลอดภัยสำหรับ Buffer และ Timeout ของ ScannerSyncCli.exe / ScannerReader.exe
export const SCANNER_MAX_BUFFER_MIN_BYTES = 1 * 1024 * 1024; // 1 MB
export const SCANNER_MAX_BUFFER_DEFAULT_BYTES = 32 * 1024 * 1024; // 32 MB (รองรับ JSON หลายวัน/สูงสุด 90 วันแบบมีขอบเขต)
export const SCANNER_MAX_BUFFER_HARD_CAP_BYTES = 64 * 1024 * 1024; // 64 MB เพดานสูงสุดที่ปลอดภัยต่อหน่วยความจำ

export const SCANNER_TIMEOUT_MIN_MS = 5_000; // 5 วินาที
export const SCANNER_TIMEOUT_DEFAULT_MS = 120_000; // 120 วินาที (รองรับการอ่านหลายเครื่อง/หลายวัน)
export const SCANNER_TIMEOUT_HARD_CAP_MS = 300_000; // 300 วินาที (5 นาที) เพดานสูงสุด

export function parseBoundedPositiveInteger(
  rawValue: string | undefined,
  defaultValue: number,
  minValue: number,
  maxValue: number
): number {
  if (rawValue === undefined || rawValue === null || rawValue.trim() === '') {
    return defaultValue;
  }
  const parsed = Number(rawValue.trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return defaultValue;
  }
  return Math.max(minValue, Math.min(maxValue, Math.floor(parsed)));
}

/**
 * ควบคุมการเปิดใช้งาน Web-Triggered Update & Rollback (SAM-DEV V1.2 P0 Security Gate)
 * - ค่าเริ่มต้นเป็น false (Fail-Closed) จนกว่าจะผ่านการตรวจรับ Security & Recovery Acceptance
 * - เปิดใช้งานได้เฉพาะเมื่อตั้งค่า SAM_ATT_WEB_UPDATE_ENABLED=true อย่างชัดเจน
 */
export function isWebUpdateEnabled(): boolean {
  const raw = (process.env.SAM_ATT_WEB_UPDATE_ENABLED || '').trim().toLowerCase();
  return raw === 'true';
}

/**
 * โหลดค่าตั้งค่าระบบทั้งหมด
 */
export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV || 'development';

  // ในโหมด Production บังคับใช้ MySQL จริงเท่านั้น
  const explicitEngine = process.env.SAM_ATT_DB_ENGINE as DbEngineMode | undefined;
  const dbEngine: DbEngineMode = explicitEngine
    ? explicitEngine
    : nodeEnv === 'production'
      ? 'mysql'
      : 'sqlite_sandbox';

  // กำหนดโหมดข้อมูล (SAM_ATT_DATA_MODE):
  // - หากระบุ SAM_ATT_DATA_MODE=REAL หรือ DEMO จะใช้ค่านั้น (แต่ถ้า NODE_ENV=production แล้วตั้ง DEMO จะถูกบล็อกแบบ Fail-Closed ใน validateProductionConfig)
  // - หากไม่ได้ระบุ: ถ้าใช้ MySQL หรืออยู่ในโหมด Production จะเป็น REAL เสมอ; ถ้าเป็น sqlite_sandbox ในโหมดพัฒนาจะเป็น DEMO
  const rawDataMode = process.env.SAM_ATT_DATA_MODE?.trim().toUpperCase();
  const dataMode: DataMode =
    rawDataMode === 'REAL' || rawDataMode === 'DEMO'
      ? (rawDataMode as DataMode)
      : nodeEnv === 'production' || dbEngine === 'mysql'
        ? 'REAL'
        : 'DEMO';

  const rawPort = process.env.SAM_ATT_HTTPS_PORT;
  const httpsPort = rawPort ? Number(rawPort) : 4101;

  const rawJwtSecret = process.env.JWT_SECRET?.trim();
  const jwtExplicit = isValidConfiguredSecret(rawJwtSecret, 32);

  const rawScannerToken = process.env.SCANNER_INGEST_SHARED_TOKEN?.trim();
  const scannerTokenExplicit = isValidConfiguredSecret(rawScannerToken, 24);

  // ในโหมด development/test ใช้ไฟล์แยกตามโหมดใน os.tmpdir() เพื่อไม่ให้ข้อมูล DEMO ปะปนกับฐานข้อมูลจริง
  const defaultSqlitePath = path.join(
    os.tmpdir(),
    dataMode === 'DEMO' ? 'sam_att_v2_demo_sandbox.sqlite' : 'sam_att_v2_real_runtime.sqlite'
  );

  // Dynamic SAM-DEV V1.4 Unified Application Root (compatible with Legacy Multi-Root overrides)
  const samAttRoot = resolveApplicationRoot({ fallbackRoot: DEFAULT_PRODUCTION_ROOT });
  const unifiedPaths = resolveUnifiedRootPaths({
    applicationRoot: samAttRoot,
    fallbackRoot: DEFAULT_PRODUCTION_ROOT,
    envOverrides: {
      appDir: process.env.SAM_ATT_APP_DIR,
      configDir: process.env.SAM_ATT_CONFIG_DIR,
      logsDir: process.env.SAM_ATT_LOGS_DIR,
      serviceDir: process.env.SAM_ATT_SERVICE_DIR,
      certsDir: process.env.SAM_ATT_CERTS_DIR,
      backupDir: process.env.SAM_ATT_BACKUP_DIR,
      deploymentsDir: process.env.SAM_ATT_DEPLOYMENTS_DIR,
      automationStateDir: process.env.SAM_ATT_AUTOMATION_STATE_DIR,
      runtimeDir: process.env.SAM_ATT_RUNTIME_DIR,
      dataDir: process.env.SAM_ATT_DATA_DIR,
      stateDir: process.env.SAM_ATT_STATE_DIR,
      toolsDir: process.env.SAM_ATT_TOOLS_DIR,
      docsDir: process.env.SAM_ATT_DOCS_DIR,
    },
  });
  const appDir = unifiedPaths.appDir;
  const configDir = unifiedPaths.configDir;
  const logsDir = unifiedPaths.logsDir;
  const serviceDir = unifiedPaths.serviceDir;
  const certsDir = unifiedPaths.certsDir;
  const useUnifiedDirectories = unifiedPaths.layoutMode === 'SAM_DEV_V1_4_UNIFIED';
  const backupDir =
    process.env.SAM_ATT_BACKUP_DIR?.trim() ||
    (useUnifiedDirectories ? unifiedPaths.backupsDir : DEFAULT_PRODUCTION_BACKUP_DIR);
  const deploymentsDir =
    process.env.SAM_ATT_DEPLOYMENTS_DIR?.trim() ||
    (useUnifiedDirectories ? unifiedPaths.updateDir : DEFAULT_PRODUCTION_DEPLOYMENTS_DIR);

  // TLS Certificate directory inside <ApplicationRoot>/Certs (with optional legacy probe)
  const defaultCertDir =
    nodeEnv === 'production'
      ? fs.existsSync(certsDir)
        ? certsDir
        : certsDir
      : path.join(os.tmpdir(), 'sam_att_v2_dev_certs');

  const samAttHost = process.env.SAM_ATT_DB_HOST || '127.0.0.1';
  const samAttPort = Number(process.env.SAM_ATT_DB_PORT || 3306);
  const samAttDatabase = process.env.SAM_ATT_DB_NAME || 'samchuk_attendance_v2';
  const samAttUser = process.env.SAM_ATT_DB_USER || 'sam_att_app';
  const samAttPassword = process.env.SAM_ATT_DB_PASSWORD || 'CHANGE_ME';

  const hosHost = process.env.HOSOFFICE_DB_HOST || 'CHANGE_ME';
  const hosPort = Number(process.env.HOSOFFICE_DB_PORT || 3306);
  const hosDatabase = process.env.HOSOFFICE_DB_NAME || 'hosoffice';
  const hosUser = process.env.HOSOFFICE_DB_USER || 'hosoffice_readonly';
  const hosPassword = process.env.HOSOFFICE_DB_PASSWORD || 'CHANGE_ME';

  // ให้ ScannerSyncCli.exe เชื่อมต่อกับฐานข้อมูลหลักของ Sam_Att (samchuk_attendance_v2) เป็นค่าเริ่มต้น
  // เพื่อไม่ให้ไปเขียนทับฐานข้อมูล HOSOffice โดยตรง (เว้นแต่ตั้งค่า SCANNER_MYSQL_CONNECTION_STRING เอง)
  const fallbackScannerMysqlConn = `Server=${samAttHost};Port=${samAttPort};Database=${samAttDatabase};User ID=${samAttUser};Password=${samAttPassword};CharSet=utf8mb4;`;

  const manifestMeta = (() => {
    try {
      const manifestPath = path.join(PROJECT_ROOT_DIR, 'application-manifest.json');
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
          hospitalDisplayName?: string;
          hospitalProvince?: string;
        };
        return {
          hospitalDisplayName: String(parsed.hospitalDisplayName || '').trim(),
          hospitalProvince: String(parsed.hospitalProvince || '').trim(),
        };
      }
    } catch {
      // ignore invalid manifest and fall back cleanly
    }
    return { hospitalDisplayName: '', hospitalProvince: '' };
  })();

  const hospitalName =
    process.env.SAM_ATT_HOSPITAL_NAME?.trim() ||
    manifestMeta.hospitalDisplayName ||
    'โรงพยาบาลสามชุก';
  const hospitalProvince =
    process.env.SAM_ATT_HOSPITAL_PROVINCE?.trim() ||
    manifestMeta.hospitalProvince ||
    'จังหวัดสุพรรณบุรี';

  return {
    nodeEnv,
    dataMode,
    hospitalName,
    hospitalProvince,
    host: process.env.HOST || '0.0.0.0',
    port: httpsPort,
    previewHttpPort: Number(process.env.PREVIEW_HTTP_PORT || 3000),
    publicBasePath: process.env.PUBLIC_BASE_PATH || '/Sam_Att/',
    apiBasePath: process.env.API_BASE_PATH || '/api/Sam_Att',
    tlsCertPath: process.env.TLS_CERT_PATH
      ? path.resolve(process.cwd(), process.env.TLS_CERT_PATH)
      : path.join(defaultCertDir, 'server.crt'),
    tlsKeyPath: process.env.TLS_KEY_PATH
      ? path.resolve(process.cwd(), process.env.TLS_KEY_PATH)
      : path.join(defaultCertDir, 'server.key'),
    paths: {
      samAttRoot,
      appDir,
      configDir,
      logsDir,
      serviceDir,
      certsDir,
      backupDir,
      deploymentsDir,
      runtimeDir: unifiedPaths.runtimeDir,
      runtimeNodeDir: unifiedPaths.runtimeNodeDir,
      dataDir: unifiedPaths.dataDir,
      stateDir: unifiedPaths.stateDir,
      updateDir: unifiedPaths.updateDir,
      updateDownloadsDir: unifiedPaths.updateDownloadsDir,
      updatePolicyDir: unifiedPaths.updatePolicyDir,
      toolsDir: unifiedPaths.toolsDir,
      docsDir: unifiedPaths.docsDir,
      layoutMode: unifiedPaths.layoutMode,
    },
    dbEngine,
    samAttDb: {
      host: samAttHost,
      port: samAttPort,
      database: samAttDatabase,
      user: samAttUser,
      password: samAttPassword,
      sqlitePath: process.env.SAM_ATT_SQLITE_PATH
        ? path.resolve(process.cwd(), process.env.SAM_ATT_SQLITE_PATH)
        : defaultSqlitePath,
    },
    hosofficeDb: {
      host: hosHost,
      port: hosPort,
      database: hosDatabase,
      user: hosUser,
      password: hosPassword,
      hrPersonTable: process.env.HOSOFFICE_HR_PERSON_TABLE || 'hr_person',
      pushWriteUser: process.env.HOSOFFICE_PUSH_WRITE_USER || process.env.HOSOFFICE_DB_USER || 'hosoffice_attendance_writer',
      pushWritePassword: process.env.HOSOFFICE_PUSH_WRITE_PASSWORD || process.env.HOSOFFICE_DB_PASSWORD || 'CHANGE_ME',
    },
    auth: {
      jwtSecret: jwtExplicit ? rawJwtSecret! : nodeEnv === 'production' ? '' : EPHEMERAL_DEV_JWT_SECRET,
      jwtSecretExplicitlyConfigured: jwtExplicit,
      sessionTtlMinutes: Number(process.env.SESSION_TTL_MINUTES || 480),
      rateLimitWindowMinutes: Number(process.env.AUTH_RATE_LIMIT_WINDOW_MINUTES || 15),
      rateLimitMaxAttempts: Number(process.env.AUTH_RATE_LIMIT_MAX_ATTEMPTS || 5),
    },
    scanner: (() => {
      const resolvedReaderExePath = (() => {
        const rawExePath = process.env.SCANNER_READER_EXE_PATH?.trim();
        const candidatePaths: string[] = [];
        if (rawExePath) {
          if (/^[a-zA-Z]:[\\/]/.test(rawExePath) || path.isAbsolute(rawExePath)) {
            candidatePaths.push(rawExePath);
          } else {
            candidatePaths.push(path.resolve(process.cwd(), rawExePath));
          }
        }
        candidatePaths.push(
          path.resolve(process.cwd(), 'ScannerReader', 'ScannerSyncCli.exe'),
          path.resolve(process.cwd(), 'ScannerReader', 'ScannerReader.exe'),
          path.join(appDir, 'ScannerReader', 'ScannerSyncCli.exe'),
          'D:\\WebApps\\Sam_Att\\App\\ScannerReader\\ScannerSyncCli.exe',
          'C:\\inetpub\\wwwroot\\Sam_Att\\ScannerReader\\ScannerSyncCli.exe',
          'C:\\Sam_Att\\ScannerReader\\ScannerSyncCli.exe',
          'C:\\Sam_Att\\bin\\ScannerReader.exe'
        );
        for (const candidate of candidatePaths) {
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
        return candidatePaths[0];
      })();

      const resolvedTimeCliExePath = (() => {
        const rawTimeExePath = process.env.SCANNER_TIME_CLI_EXE_PATH?.trim();
        const candidatePaths: string[] = [];
        if (rawTimeExePath) {
          if (/^[a-zA-Z]:[\\/]/.test(rawTimeExePath) || path.isAbsolute(rawTimeExePath)) {
            candidatePaths.push(rawTimeExePath);
          } else {
            candidatePaths.push(path.resolve(process.cwd(), rawTimeExePath));
          }
        }
        candidatePaths.push(
          path.resolve(process.cwd(), 'ScannerReader', 'ScannerTimeCli.exe'),
          path.join(appDir, 'ScannerReader', 'ScannerTimeCli.exe'),
          'D:\\WebApps\\Sam_Att\\App\\ScannerReader\\ScannerTimeCli.exe'
        );
        for (const candidate of candidatePaths) {
          if (fs.existsSync(candidate)) {
            return candidate;
          }
        }
        return candidatePaths[0];
      })();

      const exeExistsOnDisk = !isAutomatedTestRuntime() && fs.existsSync(resolvedReaderExePath);
      const syncEnabled = isAutomatedTestRuntime()
        ? process.env.SCANNER_SYNC_ENABLED === 'true'
        : process.env.SCANNER_SYNC_ENABLED === 'true' ||
          (dataMode === 'REAL' && exeExistsOnDisk && process.env.SCANNER_FORCE_DISABLE !== 'true');

      const isTestRuntime = isAutomatedTestRuntime();
      const timeoutMs = parseBoundedPositiveInteger(
        process.env.SCANNER_READER_TIMEOUT_MS,
        SCANNER_TIMEOUT_DEFAULT_MS,
        isTestRuntime ? 100 : SCANNER_TIMEOUT_MIN_MS,
        SCANNER_TIMEOUT_HARD_CAP_MS
      );
      const timeCliTimeoutMs = parseBoundedPositiveInteger(
        process.env.SCANNER_TIME_CLI_TIMEOUT_MS,
        15_000,
        isTestRuntime ? 100 : 2_000,
        60_000
      );
      const timeToleranceSeconds = parseBoundedPositiveInteger(
        process.env.SCANNER_TIME_TOLERANCE_SECONDS,
        5,
        1,
        60
      );
      const serverTimeMaxSyncAgeSeconds = parseBoundedPositiveInteger(
        process.env.SAM_ATT_SERVER_TIME_MAX_SYNC_AGE_SECONDS,
        86_400,
        60,
        604_800
      );
      const serverTimeTrustTtlMs = parseBoundedPositiveInteger(
        process.env.SAM_ATT_SERVER_TIME_TRUST_TTL_MS,
        30_000,
        1_000,
        300_000
      );
      const backwardDriftScopeMaxDeltaSeconds = parseBoundedPositiveInteger(
        process.env.SAM_ATT_BACKWARD_DRIFT_MAX_DELTA_SECONDS,
        30,
        1,
        300
      );
      const maxBufferBytes = parseBoundedPositiveInteger(
        process.env.SCANNER_READER_MAX_BUFFER_BYTES,
        SCANNER_MAX_BUFFER_DEFAULT_BYTES,
        isTestRuntime ? 1024 : SCANNER_MAX_BUFFER_MIN_BYTES,
        SCANNER_MAX_BUFFER_HARD_CAP_BYTES
      );

      // Phase 2.4 Safety Rule: ในโหมด Production ค่าเริ่มต้นของ SCANNER_AUTO_SCHEDULER_ENABLED คือ false (Standby Mode)
      // เพื่อป้องกันการซิงก์ซ้ำซ้อนกับเซิร์ฟเวอร์เดิม (10.2.0.13) จนกว่าจะได้รับอนุมัติ Cutover และเปิด SCANNER_AUTO_SCHEDULER_ENABLED=true
      const rawAutoScheduler = process.env.SCANNER_AUTO_SCHEDULER_ENABLED?.trim().toLowerCase();
      const autoSchedulerEnabled =
        rawAutoScheduler === 'true'
          ? true
          : rawAutoScheduler === 'false'
            ? false
            : nodeEnv !== 'production';

      return {
        syncEnabled,
        autoSchedulerEnabled,
        readerExePath: resolvedReaderExePath,
        timeCliExePath: resolvedTimeCliExePath,
        timeoutMs,
        timeCliTimeoutMs,
        timeToleranceSeconds,
        serverTimeMaxSyncAgeSeconds,
        serverTimeTrustTtlMs,
        backwardDriftScopeMaxDeltaSeconds,
        maxBufferBytes,
        syncDays: parseBoundedPositiveInteger(process.env.SCANNER_SYNC_DAYS, 3, 1, 365),
        maxRangeDays: parseBoundedPositiveInteger(process.env.SCANNER_SYNC_MAX_RANGE_DAYS, 3650, 1, 3650),
        previewMode: process.env.SCANNER_CLI_PREVIEW_MODE !== 'false',
        mysqlConnectionString:
          process.env.SCANNER_MYSQL_CONNECTION_STRING?.trim() || fallbackScannerMysqlConn,
        ingestSharedToken: scannerTokenExplicit
          ? rawScannerToken!
          : nodeEnv === 'production'
            ? ''
            : EPHEMERAL_DEV_SCANNER_TOKEN,
        ingestTokenExplicitlyConfigured: scannerTokenExplicit,
      };
    })(),
    hosofficePush: {
      livePushEnabled: process.env.HOSOFFICE_LIVE_PUSH_ENABLED === 'true',
      targetTable: (process.env.HOSOFFICE_PUSH_TARGET_TABLE || '').trim(),
    },
    github: (() => {
      const rawRepo = (process.env.GITHUB_REPO || 'jk9krnvb6g-ai/Sam_Att-V2-Standalone').trim();
      const safeRepo = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawRepo)
        ? rawRepo
        : 'jk9krnvb6g-ai/Sam_Att-V2-Standalone';
      const rawBranch = (process.env.GITHUB_BRANCH || 'main').trim();
      const safeBranch = /^[A-Za-z0-9_./-]+$/.test(rawBranch) && !rawBranch.includes('..')
        ? rawBranch
        : 'main';
      const rawToken = (process.env.GITHUB_TOKEN || '').trim();
      const tokenConfigured = Boolean(rawToken && !INVALID_SECRET_PLACEHOLDERS.has(rawToken));
      return {
        repo: safeRepo,
        branch: safeBranch,
        apiBaseUrl: 'https://api.github.com',
        token: tokenConfigured ? rawToken : '',
        tokenConfigured,
        tokenMaskedHint: tokenConfigured ? maskTokenHint(rawToken) : null,
        timeoutMs: parseBoundedPositiveInteger(process.env.GITHUB_API_TIMEOUT_MS, 10000, 2000, 30000),
        cacheTtlMs: parseBoundedPositiveInteger(
          process.env.GITHUB_CACHE_TTL_MS,
          30 * 60 * 1000,
          isAutomatedTestRuntime() ? 50 : 60 * 1000,
          24 * 60 * 60 * 1000
        ),
      };
    })(),
    deployment: {
      webUpdateEnabled: isWebUpdateEnabled(),
    },
  };
}

/**
 * ตรวจสอบความถูกต้องของคู่ไฟล์ใบรับรอง X.509 Certificate และ Private Key (PEM)
 * - ตรวจสอบว่าไฟล์มีอยู่จริง อ่านได้ ไม่ว่างเปล่า
 * - ตรวจสอบว่าใบรับรองยังไม่หมดอายุ (NotAfter > Now)
 * - ตรวจสอบว่า Private Key จับคู่ตรงกับ Public Key ของใบรับรอง (x509.checkPrivateKey)
 */
export function validateTlsCertificatePair(
  certPath: string,
  keyPath: string
): {
  valid: boolean;
  errors: string[];
  subject?: string;
  issuer?: string;
  validFrom?: string;
  validTo?: string;
  subjectAltName?: string;
} {
  const errors: string[] = [];
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) {
    errors.push(`MISSING_TLS_CERTIFICATE: ไม่พบไฟล์ใบรับรอง TLS ที่กำหนด (${certPath} หรือ ${keyPath})`);
    return { valid: false, errors };
  }

  let certPem = '';
  let keyPem = '';
  try {
    certPem = fs.readFileSync(certPath, 'utf8');
    keyPem = fs.readFileSync(keyPath, 'utf8');
  } catch (err: unknown) {
    errors.push(
      `TLS_FILE_UNREADABLE: ไม่สามารถอ่านไฟล์ใบรับรองหรือ Private Key ได้ (${err instanceof Error ? err.message : String(err)})`
    );
    return { valid: false, errors };
  }

  if (!certPem.includes('-----BEGIN CERTIFICATE-----')) {
    errors.push(`INVALID_TLS_CERT_FORMAT: ไฟล์ใบรับรอง (${certPath}) ไม่ใช่รูปแบบ PEM X.509 Certificate`);
  }
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(keyPem)) {
    errors.push(`INVALID_TLS_KEY_FORMAT: ไฟล์คีย์ส่วนตัว (${keyPath}) ไม่ใช่รูปแบบ PEM Private Key`);
  }
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  try {
    const x509 = new crypto.X509Certificate(certPem);
    const privKey = crypto.createPrivateKey(keyPem);
    if (!x509.checkPrivateKey(privKey)) {
      errors.push('TLS_KEY_MISMATCH: Private Key ไม่ตรงกับ Public Key ของใบรับรอง X.509 Certificate');
    }
    const validToMs = Date.parse(x509.validTo);
    if (Number.isFinite(validToMs) && validToMs <= Date.now()) {
      errors.push(`TLS_CERT_EXPIRED: ใบรับรอง TLS หมดอายุแล้วเมื่อ ${x509.validTo}`);
    }
    return {
      valid: errors.length === 0,
      errors,
      subject: x509.subject,
      issuer: x509.issuer,
      validFrom: x509.validFrom,
      validTo: x509.validTo,
      subjectAltName: x509.subjectAltName,
    };
  } catch (err: unknown) {
    errors.push(
      `INVALID_TLS_CRYPTO_PAIR: ใบรับรองหรือ Private Key เสียหาย (${err instanceof Error ? err.message : String(err)})`
    );
    return { valid: false, errors };
  }
}

/**
 * ตรวจสอบความถูกต้องของค่าตั้งค่าในโหมด Production ก่อนเปิด Listener (แก้ไข P0 ข้อ 03–04 และ P1 ข้อ 15)
 * หากไม่พร้อมจะโยน ProductionConfigError ทันที (Fail-Closed)
 */
export function validateProductionConfig(cfg: AppConfig = loadConfig()): {
  valid: boolean;
  violations: string[];
} {
  const violations: string[] = [];

  if (!Number.isInteger(cfg.port) || cfg.port < 1 || cfg.port > 65535) {
    violations.push(`INVALID_PORT: พอร์ต HTTPS (${cfg.port}) ต้องเป็นตัวเลขระหว่าง 1 ถึง 65535`);
  }

  if (cfg.dataMode === 'DEMO' && process.env.HOSOFFICE_LIVE_PUSH_ENABLED === 'true') {
    violations.push(
      'DEMO_MODE_LIVE_PUSH_FORBIDDEN: ห้ามเปิด HOSOFFICE_LIVE_PUSH_ENABLED=true ขณะทำงานในโหมดข้อมูลตัวอย่าง (DEMO)'
    );
  }

  if (cfg.dataMode === 'DEMO' && cfg.dbEngine === 'mysql') {
    violations.push(
      'DEMO_MODE_MYSQL_FORBIDDEN: ห้ามรันโหมดข้อมูลตัวอย่าง (DEMO) บนฐานข้อมูล MySQL จริง เพื่อป้องกันข้อมูลจำลองปะปนกับข้อมูลโรงพยาบาล'
    );
  }

  if (cfg.nodeEnv === 'production') {
    if (cfg.dataMode !== 'REAL') {
      violations.push(
        'INVALID_DATA_MODE: โหมด Production ต้องใช้ SAM_ATT_DATA_MODE=REAL เท่านั้น ห้ามใช้โหมด DEMO ในสภาพแวดล้อมใช้งานจริง'
      );
    }
    if (cfg.dbEngine !== 'mysql') {
      violations.push('INVALID_DB_ENGINE: โหมด Production ต้องใช้ SAM_ATT_DB_ENGINE=mysql เท่านั้น');
    }
    const rawAutoMigrate = (process.env.SAM_ATT_AUTO_MIGRATE || '').trim().toLowerCase();
    if (rawAutoMigrate === 'true' || rawAutoMigrate === '1' || rawAutoMigrate === 'yes') {
      violations.push(
        'PRODUCTION_AUTO_MIGRATE_FORBIDDEN: ห้ามตั้งค่า SAM_ATT_AUTO_MIGRATE=true ในโหมด Production เด็ดขาด การปรับโครงสร้างฐานข้อมูลต้องรันผ่าน Explicit Administrative CLI (npm run db:migrate) ที่ได้รับอนุมัติเท่านั้น'
      );
    }
    if (!cfg.samAttDb.host || cfg.samAttDb.host === 'CHANGE_ME') {
      violations.push('MISSING_DB_HOST: กรุณากำหนดค่า SAM_ATT_DB_HOST สำหรับฐานข้อมูล MySQL');
    }
    if (!cfg.samAttDb.user || cfg.samAttDb.user === 'CHANGE_ME') {
      violations.push('MISSING_DB_USER: กรุณากำหนดค่า SAM_ATT_DB_USER');
    }
    if (!cfg.samAttDb.password || cfg.samAttDb.password === 'CHANGE_ME') {
      violations.push('MISSING_DB_PASSWORD: ห้ามใช้รหัสผ่านฐานข้อมูลเป็นค่าว่างหรือ CHANGE_ME ในโหมด Production');
    }
    if (!cfg.auth.jwtSecretExplicitlyConfigured || cfg.auth.jwtSecret.length < 32) {
      violations.push(
        'MISSING_OR_WEAK_JWT_SECRET: โหมด Production ต้องกำหนด JWT_SECRET จาก Environment Variable ที่มีความยาวอย่างน้อย 32 ตัวอักษร และห้ามใช้ค่า Placeholder'
      );
    }
    if (!cfg.scanner.ingestTokenExplicitlyConfigured || cfg.scanner.ingestSharedToken.length < 24) {
      violations.push(
        'MISSING_OR_WEAK_SCANNER_TOKEN: โหมด Production ต้องกำหนด SCANNER_INGEST_SHARED_TOKEN ที่มีความยาวอย่างน้อย 24 ตัวอักษร'
      );
    }
    if (
      cfg.auth.jwtSecret &&
      cfg.scanner.ingestSharedToken &&
      cfg.auth.jwtSecret === cfg.scanner.ingestSharedToken
    ) {
      violations.push(
        'DUPLICATE_SECRETS: ค่า SCANNER_INGEST_SHARED_TOKEN ต้องแยกจาก JWT_SECRET ห้ามใช้ค่าเดียวกัน'
      );
    }
    const tlsCheck = validateTlsCertificatePair(cfg.tlsCertPath, cfg.tlsKeyPath);
    if (!tlsCheck.valid) {
      violations.push(...tlsCheck.errors);
    }
  }

  if (violations.length > 0 && cfg.nodeEnv === 'production') {
    throw new ProductionConfigError(violations);
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}
