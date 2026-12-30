/**
 * ============================================================================
 * ไฟล์: backend/src/database/adapter.ts
 * หน้าที่: ตัวจัดการการเชื่อมต่อฐานข้อมูลกลางของระบบ (Database Adapter Layer)
 * ============================================================================
 * อธิบายหลักการทำงาน:
 * 1. รองรับการเชื่อมต่อฐานข้อมูลหลัก MySQL (Production Database: samchuk_attendance_v2)
 *    ผ่าน Connection Pool (`mysql2/promise`) โดยตั้งค่า Timezone เป็น `+07:00` (Asia/Bangkok)
 * 2. มีฟังก์ชัน `dbQuery<T>(sql, params)` สำหรับคำสั่ง SELECT, `dbExecute(sql, params)`
 *    สำหรับคำสั่ง INSERT / UPDATE / DELETE และ `dbTransaction(fn)` สำหรับรัน Transaction (BEGIN/COMMIT/ROLLBACK)
 * 3. บังคับใช้กฎ Append-Only สำหรับตาราง `raw_scans`: ห้ามรันคำสั่ง UPDATE หรือ DELETE บน `raw_scans` เด็ดขาด (แก้ไข P1 ข้อ 08)
 * 4. ป้องกันการรั่วไหลของข้อมูลการเชื่อมต่อฐานข้อมูล (Error Leakage Prevention): ไม่ส่งชื่อ Host/Port/Schema หรือ Stack Trace
 *    กลับไปในข้อความ HTTP Error แก่ผู้ใช้ โดยบันทึกรายละเอียดจริงไว้ใน Server Log เท่านั้น (แก้ไข P1 ข้อ 13–14)
 * ============================================================================
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import { DatabaseSync } from 'node:sqlite';
import {
  loadConfig,
  isAutomatedTestRuntime,
  TestIsolationViolationError,
  assertTestEnvironmentIsolated,
} from '../config/env.ts';
import { readPackageJsonVersion } from '../config/release.ts';
import {
  hashPassword,
  computeRawScanDedupKey,
  hasThaiMojibake,
  repairThaiMojibakeIfCorrupted,
} from '../utils/crypto.ts';

export class DatabaseUnavailableError extends Error {
  public readonly code = 'DB_UNAVAILABLE';
  public readonly statusCode = 503;
  public readonly PublicSafeMessage =
    'ไม่สามารถเชื่อมต่อฐานข้อมูลหลัก Sam_Att ได้ในขณะนี้ (Fail-Closed Mode: ห้ามใช้ข้อมูลจำลอง กรุณาติดต่อผู้ดูแลระบบ)';
  public readonly internalDiagnosticMessage: string;

  constructor(internalDiagnosticMessage: string) {
    super('ไม่สามารถเชื่อมต่อฐานข้อมูลหลัก Sam_Att ได้ในขณะนี้ (Fail-Closed Mode: ห้ามใช้ข้อมูลจำลอง กรุณาติดต่อผู้ดูแลระบบ)');
    this.name = 'DatabaseUnavailableError';
    this.internalDiagnosticMessage = internalDiagnosticMessage;
  }
}

export class ImmutableTableViolationError extends Error {
  public readonly code = 'IMMUTABLE_TABLE_VIOLATION';
  public readonly statusCode = 409;
  constructor(sql: string) {
    super(
      'IMMUTABLE_TABLE_VIOLATION: ห้ามแก้ไข (UPDATE) หรือลบ (DELETE) ข้อมูลในตาราง raw_scans เด็ดขาด กรุณาบันทึกผลการจับคู่ลงตาราง raw_scan_mappings เท่านั้น'
    );
    this.name = 'ImmutableTableViolationError';
    console.error(`[Security Guard] Blocked mutation on immutable table raw_scans: ${sql.slice(0, 120)}`);
  }
}

export interface QueryResultMeta {
  insertId?: number;
  affectedRows?: number;
}

export interface DbTransactionContext {
  query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
  execute: (sql: string, params?: unknown[]) => Promise<QueryResultMeta>;
}

let mysqlPool: mysql.Pool | null = null;
let sqliteDb: DatabaseSync | null = null;
let sqliteDbValidatedPath: string | null = null;
let simulatedDown = false;

function resolveFastDbEngine(): 'mysql' | 'sqlite_sandbox' {
  const explicit = process.env.SAM_ATT_DB_ENGINE?.trim();
  if (explicit === 'mysql' || explicit === 'sqlite_sandbox') {
    return explicit;
  }
  return (process.env.NODE_ENV || 'development') === 'production' ? 'mysql' : 'sqlite_sandbox';
}

export function setSimulatedDatabaseDown(down: boolean): void {
  simulatedDown = down;
}

export function isSimulatedDatabaseDown(): boolean {
  return simulatedDown;
}

function assertRawScansImmutable(sql: string): void {
  if (/\b(?:UPDATE|DELETE\s+FROM|TRUNCATE\s+TABLE|DROP\s+TABLE)\s+`?raw_scans`?\b/i.test(sql)) {
    throw new ImmutableTableViolationError(sql);
  }
}

function isSqliteConnectionUnavailableError(message: string): boolean {
  return /SQLITE_CANTOPEN|SQLITE_CORRUPT|SQLITE_BUSY|SQLITE_IOERR|SQLITE_NOTADB|database connection is not open|database is not open|unable to open database/i.test(
    message
  );
}

function getSqliteInstance(): DatabaseSync {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const fastEngine = resolveFastDbEngine();
  if (nodeEnv === 'production' || fastEngine === 'mysql') {
    throw new DatabaseUnavailableError(
      'REAL_MODE_SQLITE_FALLBACK_FORBIDDEN: ห้ามใช้ SQLite เป็น Fallback ในโหมด Production หรือเมื่อตั้งค่า SAM_ATT_DB_ENGINE=mysql'
    );
  }
  const rawEnvSqlitePath = process.env.SAM_ATT_SQLITE_PATH?.trim() || '';
  if (
    sqliteDb &&
    sqliteDbValidatedPath !== null &&
    (!rawEnvSqlitePath || path.resolve(process.cwd(), rawEnvSqlitePath) === sqliteDbValidatedPath)
  ) {
    return sqliteDb;
  }

  const cfg = loadConfig();
  if (cfg.nodeEnv === 'production' || cfg.dbEngine === 'mysql') {
    throw new DatabaseUnavailableError(
      'REAL_MODE_SQLITE_FALLBACK_FORBIDDEN: ห้ามใช้ SQLite เป็น Fallback ในโหมด Production หรือเมื่อตั้งค่า SAM_ATT_DB_ENGINE=mysql'
    );
  }
  if (isAutomatedTestRuntime()) {
    assertTestEnvironmentIsolated(cfg);
  }
  if (!sqliteDb) {
    const dir = path.dirname(cfg.samAttDb.sqlitePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    sqliteDb = new DatabaseSync(cfg.samAttDb.sqlitePath);
    sqliteDb.exec('PRAGMA foreign_keys = ON;');
    sqliteDb.exec('PRAGMA journal_mode = WAL;');
    sqliteDb.exec('PRAGMA synchronous = NORMAL;');
    sqliteDb.exec('PRAGMA busy_timeout = 5000;');
    sqliteDbValidatedPath = cfg.samAttDb.sqlitePath;
  }
  return sqliteDb;
}

export function resetSqliteInstanceForTests(customSqlitePath?: string): void {
  if (sqliteDb) {
    try {
      sqliteDb.close();
    } catch {
      // ignore
    }
    sqliteDb = null;
  }
  sqliteDbValidatedPath = null;
  if (customSqlitePath) {
    process.env.SAM_ATT_SQLITE_PATH = customSqlitePath;
  }
}

export async function closeDatabaseConnections(): Promise<void> {
  if (mysqlPool) {
    const poolToClose = mysqlPool;
    mysqlPool = null;
    try {
      await poolToClose.end();
    } catch {
      // ignore close error on shutdown
    }
  }
  if (sqliteDb) {
    const dbToClose = sqliteDb;
    sqliteDb = null;
    sqliteDbValidatedPath = null;
    try {
      dbToClose.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore checkpoint error on read-only or closing handles
    }
    try {
      dbToClose.close();
    } catch {
      // ignore
    }
  }
}

async function getMysqlPool(): Promise<mysql.Pool> {
  const cfg = loadConfig();
  if (isAutomatedTestRuntime() || cfg.nodeEnv === 'test') {
    throw new TestIsolationViolationError([
      `FORBIDDEN_MYSQL_ACCESS_IN_TEST: Automated tests are strictly prohibited from connecting to MySQL (${cfg.samAttDb.host}:${cfg.samAttDb.port}/${cfg.samAttDb.database})`,
    ]);
  }
  if (!mysqlPool) {
    mysqlPool = mysql.createPool({
      host: cfg.samAttDb.host,
      port: cfg.samAttDb.port,
      user: cfg.samAttDb.user,
      password: cfg.samAttDb.password,
      database: cfg.samAttDb.database,
      charset: 'utf8mb4',
      dateStrings: true,
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 4000,
      timezone: '+07:00',
    });
    mysqlPool.on('connection', (conn) => {
      conn.query('SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci');
    });
  }
  return mysqlPool;
}

/**
 * Translates MySQL DDL into SQLite-compatible relational DDL when executing migrations
 * in the local SQLite relational engine (strictly preserving all tables, columns, FKs, and unique constraints).
 */
function convertMysqlDdlToSqliteStatements(sql: string): string[] {
  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const converted: string[] = [];
  const extraIndexes: string[] = [];

  for (let stmt of statements) {
    const lines = stmt
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'));
    stmt = lines.join('\n').trim();
    if (!stmt) continue;
    if (/^SET\s+(NAMES|CHARACTER\s+SET)\b/i.test(stmt)) {
      continue;
    }

    const tableMatch = /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+`?(\w+)`?\s*\(([\s\S]*)\)\s*ENGINE=/i.exec(stmt);
    if (tableMatch) {
      const tableName = tableMatch[1];
      const body = tableMatch[2];
      const bodyLines = body
        .split('\n')
        .map((l) => l.trim().replace(/,$/, ''))
        .filter((l) => l.length > 0);

      const keepLines: string[] = [];
      for (const line of bodyLines) {
        const idxMatch = /^(?:INDEX|KEY)\s+`?(\w+)`?\s*\(([^)]+)\)$/i.exec(line);
        if (idxMatch) {
          extraIndexes.push(`CREATE INDEX IF NOT EXISTS ${idxMatch[1]} ON ${tableName} (${idxMatch[2]});`);
          continue;
        }
        const uqMatch = /^UNIQUE\s+(?:KEY|INDEX)\s+`?(\w+)`?\s*\(([^)]+)\)$/i.exec(line);
        if (uqMatch) {
          extraIndexes.push(`CREATE UNIQUE INDEX IF NOT EXISTS ${uqMatch[1]} ON ${tableName} (${uqMatch[2]});`);
          continue;
        }
        const transformed = line
          .replace(/\bINT\s+AUTO_INCREMENT\s+PRIMARY\s+KEY\b/gi, 'INTEGER PRIMARY KEY AUTOINCREMENT')
          .replace(/\bTINYINT\(1\)/gi, 'INTEGER')
          .replace(/\bDATETIME\b/gi, 'TEXT')
          .replace(/\bDATE\b/gi, 'TEXT');
        keepLines.push(transformed);
      }

      converted.push(`CREATE TABLE IF NOT EXISTS ${tableName} (\n  ${keepLines.join(',\n  ')}\n);`);
    } else if (/^ALTER\s+TABLE\b/i.test(stmt)) {
      const cleanedAlter = stmt
        .replace(/\bADD\s+(?:COLUMN\s+)?IF\s+NOT\s+EXISTS\s+/gi, 'ADD COLUMN ')
        .replace(/\bTINYINT\(1\)/gi, 'INTEGER')
        .replace(/\bDATETIME\b/gi, 'TEXT')
        .replace(/\bDATE\b/gi, 'TEXT')
        .trim();
      converted.push(cleanedAlter + ';');
    } else {
      const cleanedStmt = stmt
        .replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE[\s\S]*$/i, '')
        .replace(/INSERT\s+IGNORE\s+INTO/gi, 'INSERT OR IGNORE INTO')
        .replace(/^INSERT\s+INTO/i, 'INSERT OR IGNORE INTO')
        .replace(/ENGINE=InnoDB[^;]*/gi, '')
        .trim();
      converted.push(cleanedStmt + ';');
    }
  }

  return [...converted, ...extraIndexes];
}

export async function dbQuery<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Simulated database outage');
  }

  const safeParams = params.map((p) => (p === undefined ? null : p));
  if (resolveFastDbEngine() === 'mysql') {
    try {
      const pool = await getMysqlPool();
      const [rows] = await pool.execute(sql, safeParams as any[]);
      return rows as T[];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Sam_Att DB Error] MySQL query failed: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
  }

  try {
    const db = getSqliteInstance();
    const normalizedSql = sql.replace(/INSERT\s+IGNORE\s+INTO/gi, 'INSERT OR IGNORE INTO');
    const stmt = db.prepare(normalizedSql);
    return stmt.all(...(safeParams as (string | number | null)[])) as T[];
  } catch (err: unknown) {
    if (err instanceof DatabaseUnavailableError || err instanceof TestIsolationViolationError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Sam_Att DB Error] SQL query execution failed: ${msg}`);
    if (isSqliteConnectionUnavailableError(msg)) {
      throw new DatabaseUnavailableError(msg);
    }
    throw new Error('เกิดข้อผิดพลาดในการประมวลผลคำสั่งฐานข้อมูล');
  }
}

export async function dbExecute(sql: string, params: unknown[] = []): Promise<QueryResultMeta> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Simulated database outage');
  }

  // บังคับใช้กฎ Append-Only สำหรับตาราง raw_scans (แก้ไข P1 ข้อ 08)
  assertRawScansImmutable(sql);

  const safeParams = params.map((p) => (p === undefined ? null : p));
  if (resolveFastDbEngine() === 'mysql') {
    try {
      const pool = await getMysqlPool();
      const [result] = await pool.execute(sql, safeParams as any[]);
      const header = result as mysql.ResultSetHeader;
      return {
        insertId: header.insertId,
        affectedRows: header.affectedRows,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Sam_Att DB Error] MySQL execute failed: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
  }

  try {
    const db = getSqliteInstance();
    const normalizedSql = sql.replace(/INSERT\s+IGNORE\s+INTO/gi, 'INSERT OR IGNORE INTO');
    const stmt = db.prepare(normalizedSql);
    const res = stmt.run(...(safeParams as (string | number | null)[]));
    return {
      insertId: Number(res.lastInsertRowid),
      affectedRows: Number(res.changes),
    };
  } catch (err: unknown) {
    if (
      err instanceof DatabaseUnavailableError ||
      err instanceof ImmutableTableViolationError ||
      err instanceof TestIsolationViolationError
    ) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    if (isSqliteConnectionUnavailableError(msg)) {
      console.error(`[Sam_Att DB Error] SQLite execute unavailable: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
    throw err;
  }
}

/**
 * รันชุดคำสั่งภายใต้ Database Transaction เดียวกัน (BEGIN -> COMMIT หรือ ROLLBACK เมื่อเกิดข้อผิดพลาด)
 * รองรับทั้ง MySQL Connection Transaction และ SQLite Transaction (แก้ไข P0 ข้อ 07 และ P1 ข้อ 16)
 */
export async function dbTransaction<T>(
  work: (tx: DbTransactionContext) => Promise<T>
): Promise<T> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Simulated database outage');
  }

  const cfg = loadConfig();
  if (cfg.dbEngine === 'mysql') {
    const pool = await getMysqlPool();
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const txContext: DbTransactionContext = {
        query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          const safeParams = params.map((p) => (p === undefined ? null : p));
          const [rows] = await conn.execute(sql, safeParams as any[]);
          return rows as R[];
        },
        execute: async (sql: string, params: unknown[] = []) => {
          assertRawScansImmutable(sql);
          const safeParams = params.map((p) => (p === undefined ? null : p));
          const [result] = await conn.execute(sql, safeParams as any[]);
          const header = result as mysql.ResultSetHeader;
          return {
            insertId: header.insertId,
            affectedRows: header.affectedRows,
          };
        },
      };
      const outcome = await work(txContext);
      await conn.commit();
      return outcome;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  return enqueueSqliteTransaction(async () => {
    const db = getSqliteInstance();
    db.exec('BEGIN IMMEDIATE TRANSACTION;');
    try {
      const txContext: DbTransactionContext = {
        query: async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
          return dbQuery<R>(sql, params);
        },
        execute: async (sql: string, params: unknown[] = []) => {
          return dbExecute(sql, params);
        },
      };
      const outcome = await work(txContext);
      db.exec('COMMIT;');
      return outcome;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback if already rolled back
      }
      throw err;
    }
  });
}

let sqliteTxTail: Promise<void> = Promise.resolve();

function enqueueSqliteTransaction<T>(task: () => Promise<T>): Promise<T> {
  const previous = sqliteTxTail;
  let release!: () => void;
  sqliteTxTail = new Promise<void>((resolve) => {
    release = resolve;
  });
  return previous.then(async () => {
    try {
      return await task();
    } finally {
      release();
    }
  });
}

export interface MigrationColumnSpec {
  table: string;
  column: string;
  expectedType: string;
  expectedNullable: boolean;
  expectedDefault: string | null;
  rawDefinition: string;
}

export interface MigrationIndexSpec {
  table: string;
  indexName: string;
  columns: string[];
  unique: boolean;
}

export interface LiveIndexMetadata {
  name: string;
  unique: boolean;
  columns: string[];
}

export interface ParsedMigrationImpact {
  version: string;
  filename: string;
  checksum: string;
  tablesCreated: string[];
  columnsAdded: MigrationColumnSpec[];
  indexesExpected: MigrationIndexSpec[];
  affectedTables: string[];
  statementCount: number;
  hasDestructiveStatements: boolean;
  destructiveWarnings: string[];
  summaryText: string;
}

export interface LiveColumnMetadata {
  name: string;
  dataType: string;
  columnType: string;
  isNullable: boolean;
  defaultValue: string | null;
}

export interface ColumnVerificationItem {
  table: string;
  column: string;
  expectedType: string;
  actualType: string | null;
  status: 'OK' | 'MISSING' | 'TYPE_MISMATCH';
  detail?: string;
}

export interface IndexVerificationItem {
  table: string;
  indexName: string;
  expectedColumns?: string[];
  actualColumns?: string[] | null;
  expectedUnique?: boolean;
  actualUnique?: boolean | null;
  status: 'OK' | 'MISSING' | 'MISMATCH';
  detail?: string;
}

export interface SchemaVerificationResult {
  ok: boolean;
  verifiedTables: string[];
  missingTables: string[];
  verifiedColumns: ColumnVerificationItem[];
  verifiedIndexes?: IndexVerificationItem[];
  missingIndexes?: string[];
  mismatchedIndexes?: string[];
  errors: string[];
}

export interface SchemaDriftCandidate {
  version: string;
  filename: string;
  checksum: string;
  tablesVerified: boolean;
  columnsVerified: boolean;
  indexesVerified: boolean;
  exactSchemaMatch: boolean;
  issues: string[];
}

export interface DetailedMigrationInspection {
  appliedVersions: string[];
  pendingFiles: string[];
  appliedMigrations: Array<{
    version: string;
    filename: string;
    checksum: string;
    fileChecksum: string | null;
    checksumMatch: boolean;
    legacyCompatibleChecksum?: boolean;
    appliedAt: string | null;
  }>;
  pendingDetails: Array<
    ParsedMigrationImpact & {
      partiallyApplied: boolean;
      existingColumnsCount: number;
      schemaConflicts: string[];
    }
  >;
  checksumMismatches: Array<{
    version: string;
    filename: string;
    recordedChecksum: string;
    currentFileChecksum: string;
  }>;
  schemaVerification: SchemaVerificationResult;
  schemaDrift: {
    detected: boolean;
    exactMatchFiles: string[];
    candidates: SchemaDriftCandidate[];
  };
  hasPendingMigrations: boolean;
  migrationApprovalRequired: boolean;
}

export interface RunMigrationsOptions {
  approvedFiles?: string[];
  migrationsDir?: string;
  verifyChecksumStrict?: boolean;
  verifySchemaPostApply?: boolean;
  forceRunInProductionCli?: boolean;
  simulateFailureAtStatement?: number;
  startupReadOnlyOnMysql?: boolean;
}

function splitSqlStatements(rawSql: string): string[] {
  return rawSql
    .split(';')
    .map((s) =>
      s
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .trim()
    )
    .filter((s) => s.length > 0);
}

function normalizeSqlTypeFamily(rawType: string): 'INT' | 'STRING' | 'DATE' | 'DATETIME' | 'TIME' | 'DECIMAL' | 'OTHER' {
  const t = String(rawType || '').trim().toUpperCase();
  if (/^(TINYINT|SMALLINT|MEDIUMINT|INT|INTEGER|BIGINT)\b/.test(t)) return 'INT';
  if (/^(VARCHAR|CHAR|TEXT|TINYTEXT|MEDIUMTEXT|LONGTEXT|NVARCHAR|CLOB)\b/.test(t)) return 'STRING';
  if (/^(DATETIME|TIMESTAMP)\b/.test(t)) return 'DATETIME';
  if (/^DATE\b/.test(t)) return 'DATE';
  if (/^TIME\b/.test(t)) return 'TIME';
  if (/^(DECIMAL|NUMERIC|FLOAT|DOUBLE|REAL)\b/.test(t)) return 'DECIMAL';
  return 'OTHER';
}

export function isColumnTypeCompatible(
  expectedType: string,
  expectedNullable: boolean,
  liveMeta: LiveColumnMetadata,
  engine: 'mysql' | 'sqlite'
): { compatible: boolean; reason?: string } {
  const expectedFamily = normalizeSqlTypeFamily(expectedType);
  const actualFamily = normalizeSqlTypeFamily(liveMeta.columnType || liveMeta.dataType);

  let typeMatches = expectedFamily === actualFamily;
  if (!typeMatches && engine === 'sqlite') {
    // SQLite converts DATE/DATETIME/TIME/VARCHAR to TEXT or keeps declared affinity
    if (
      (expectedFamily === 'DATE' || expectedFamily === 'DATETIME' || expectedFamily === 'TIME') &&
      actualFamily === 'STRING'
    ) {
      typeMatches = true;
    }
    if (expectedFamily === 'STRING' && actualFamily === 'STRING') {
      typeMatches = true;
    }
  }

  if (!typeMatches) {
    return {
      compatible: false,
      reason: `ชนิดข้อมูลไม่ตรงกัน (คาดหวัง ${expectedType} [${expectedFamily}] แต่พบ ${liveMeta.columnType || liveMeta.dataType} [${actualFamily}])`,
    };
  }

  // On MySQL, if VARCHAR(N) is expected, check capacity is not smaller than required
  if (engine === 'mysql' && expectedFamily === 'STRING') {
    const expLenMatch = expectedType.match(/VARCHAR\s*\(\s*(\d+)\s*\)/i);
    const actLenMatch = (liveMeta.columnType || '').match(/VARCHAR\s*\(\s*(\d+)\s*\)/i);
    if (expLenMatch && actLenMatch) {
      const expLen = Number(expLenMatch[1]);
      const actLen = Number(actLenMatch[1]);
      if (actLen < expLen) {
        return {
          compatible: false,
          reason: `ความยาวคอลัมน์สั้นกว่าที่กำหนด (คาดหวัง VARCHAR(${expLen}) แต่พบ VARCHAR(${actLen}))`,
        };
      }
    }
  }

  // If migration requires nullable column (NULL), existing column must allow NULL
  if (expectedNullable && !liveMeta.isNullable) {
    return {
      compatible: false,
      reason: `คุณสมบัติ Nullability ไม่ตรงกัน (คาดหวัง NULL แต่คอลัมน์เดิมเป็น NOT NULL)`,
    };
  }

  return { compatible: true };
}

export function parseMigrationSqlFile(filePath: string, filename: string): ParsedMigrationImpact {
  const rawSql = fs.readFileSync(filePath, 'utf8');
  const checksum = crypto.createHash('sha256').update(rawSql).digest('hex');
  const verMatch = filename.match(/^(\d+)_/);
  const version = verMatch ? verMatch[1] : filename;

  const statements = splitSqlStatements(rawSql);
  const tablesCreated: string[] = [];
  const columnsAdded: MigrationColumnSpec[] = [];
  const indexesExpected: MigrationIndexSpec[] = [];
  const affectedTableSet = new Set<string>();
  const destructiveWarnings: string[] = [];

  for (const stmt of statements) {
    if (/\bDROP\s+(TABLE|DATABASE|SCHEMA)\b/i.test(stmt)) {
      destructiveWarnings.push(`ตรวจพบคำสั่ง DROP ที่ต้องห้าม: ${stmt.slice(0, 120)}`);
    }
    if (/\bTRUNCATE\s+TABLE?\b/i.test(stmt)) {
      destructiveWarnings.push(`ตรวจพบคำสั่ง TRUNCATE ที่ต้องห้าม: ${stmt.slice(0, 120)}`);
    }
    if (/\bDELETE\s+FROM\s+`?raw_scans`?\b/i.test(stmt)) {
      destructiveWarnings.push(`ตรวจพบคำสั่งลบข้อมูล raw_scans ที่ต้องห้าม: ${stmt.slice(0, 120)}`);
    }

    const createMatch = stmt.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?\s*\(([\s\S]*)\)/i);
    if (createMatch) {
      const tbl = createMatch[1];
      if (!tablesCreated.includes(tbl)) tablesCreated.push(tbl);
      affectedTableSet.add(tbl);
      const bodyLines = createMatch[2].split('\n');
      for (const line of bodyLines) {
        const idxMatch = line
          .trim()
          .match(/^(UNIQUE\s+(?:KEY|INDEX)|INDEX|KEY)\s+`?([a-zA-Z0-9_]+)`?\s*\(([^)]+)\)/i);
        if (idxMatch) {
          indexesExpected.push({
            table: tbl,
            indexName: idxMatch[2],
            columns: parseIndexColumnList(idxMatch[3]),
            unique: /^UNIQUE\b/i.test(idxMatch[1]),
          });
        }
      }
      continue;
    }

    const createIndexMatch = stmt.match(
      /^CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?\s+ON\s+`?([a-zA-Z0-9_]+)`?\s*\(([^)]+)\)/i
    );
    if (createIndexMatch) {
      indexesExpected.push({
        table: createIndexMatch[3],
        indexName: createIndexMatch[2],
        columns: parseIndexColumnList(createIndexMatch[4]),
        unique: Boolean(createIndexMatch[1]),
      });
      affectedTableSet.add(createIndexMatch[3]);
      continue;
    }

    const alterAddMatch = stmt.match(
      /^ALTER\s+TABLE\s+`?([a-zA-Z0-9_]+)`?\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?\s+(.+)$/i
    );
    if (alterAddMatch) {
      const table = alterAddMatch[1];
      const column = alterAddMatch[2];
      const rawDefinition = alterAddMatch[3].trim();
      const typeMatch = rawDefinition.match(/^([a-zA-Z]+(?:\s*\([^)]+\))?)/);
      const expectedType = typeMatch ? typeMatch[1].toUpperCase().replace(/\s+/g, '') : 'UNKNOWN';
      const expectedNullable = !/\bNOT\s+NULL\b/i.test(rawDefinition);
      const defMatch = rawDefinition.match(/\bDEFAULT\s+('(?:[^'\\]|\\.)*'|NULL|CURRENT_TIMESTAMP|[+-]?\d+(?:\.\d+)?)/i);
      const expectedDefault = defMatch ? defMatch[1].replace(/^'|'$/g, '') : null;
      columnsAdded.push({
        table,
        column,
        expectedType,
        expectedNullable,
        expectedDefault,
        rawDefinition,
      });
      affectedTableSet.add(table);
    }
  }

  const affectedTables = Array.from(affectedTableSet);
  const parts: string[] = [];
  if (tablesCreated.length > 0) {
    parts.push(`สร้างตาราง ${tablesCreated.length} ตาราง (${tablesCreated.join(', ')})`);
  }
  if (columnsAdded.length > 0) {
    parts.push(`เพิ่มคอลัมน์ ${columnsAdded.length} คอลัมน์ในตาราง ${affectedTables.join(', ')}`);
  }
  const summaryText = parts.length > 0 ? parts.join(' และ ') : `รันคำสั่ง SQL ${statements.length} รายการ`;

  return {
    version,
    filename,
    checksum,
    tablesCreated,
    columnsAdded,
    indexesExpected,
    affectedTables,
    statementCount: statements.length,
    hasDestructiveStatements: destructiveWarnings.length > 0,
    destructiveWarnings,
    summaryText,
  };
}

export async function getTableColumnsMetadata(tableName: string): Promise<Map<string, LiveColumnMetadata>> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Simulated database outage');
  }
  const result = new Map<string, LiveColumnMetadata>();
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) {
    return result;
  }

  if (resolveFastDbEngine() === 'mysql') {
    const cfg = loadConfig();
    try {
      const pool = await getMysqlPool();
      const [rows] = await pool.execute(
        `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
        [cfg.samAttDb.database, tableName]
      );
      for (const r of rows as Array<{
        COLUMN_NAME: string;
        DATA_TYPE: string;
        COLUMN_TYPE: string;
        IS_NULLABLE: string;
        COLUMN_DEFAULT: string | null;
      }>) {
        result.set(String(r.COLUMN_NAME).toLowerCase(), {
          name: String(r.COLUMN_NAME),
          dataType: String(r.DATA_TYPE || ''),
          columnType: String(r.COLUMN_TYPE || r.DATA_TYPE || ''),
          isNullable: String(r.IS_NULLABLE || '').toUpperCase() === 'YES',
          defaultValue: r.COLUMN_DEFAULT !== undefined && r.COLUMN_DEFAULT !== null ? String(r.COLUMN_DEFAULT) : null,
        });
      }
      return result;
    } catch (err: unknown) {
      if (err instanceof DatabaseUnavailableError || err instanceof TestIsolationViolationError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Sam_Att DB Error] MySQL schema metadata query failed: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
  }

  try {
    const db = getSqliteInstance();
    const rows = db.prepare(`PRAGMA table_info("${tableName}")`).all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>;
    for (const r of rows) {
      result.set(String(r.name).toLowerCase(), {
        name: String(r.name),
        dataType: String(r.type || ''),
        columnType: String(r.type || ''),
        isNullable: Number(r.notnull) === 0,
        defaultValue: r.dflt_value !== undefined && r.dflt_value !== null ? String(r.dflt_value).replace(/^'|'$/g, '') : null,
      });
    }
    return result;
  } catch (err: unknown) {
    if (err instanceof DatabaseUnavailableError || err instanceof TestIsolationViolationError) {
      throw err;
    }
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[Sam_Att DB Error] SQLite schema metadata query failed: ${msg}`);
    if (isSqliteConnectionUnavailableError(msg)) {
      throw new DatabaseUnavailableError(msg);
    }
    throw new Error('เกิดข้อผิดพลาดในการตรวจสอบโครงสร้างตารางฐานข้อมูล');
  }
}

function parseIndexColumnList(rawCols: string): string[] {
  return String(rawCols || '')
    .split(',')
    .map((part) =>
      part
        .trim()
        .replace(/[`"']/g, '')
        .replace(/\(\s*\d+\s*\)$/, '')
        .replace(/\s+(?:ASC|DESC)$/i, '')
        .trim()
    )
    .filter((col) => col.length > 0);
}

export async function getTableIndexesMetadata(tableName: string): Promise<Map<string, LiveIndexMetadata>> {
  const indexes = new Map<string, LiveIndexMetadata>();
  if (!/^[a-zA-Z0-9_]+$/.test(tableName)) {
    return indexes;
  }
  if (resolveFastDbEngine() === 'mysql') {
    const cfg = loadConfig();
    try {
      const pool = await getMysqlPool();
      const [rows] = await pool.execute(
        `SELECT INDEX_NAME, NON_UNIQUE, SEQ_IN_INDEX, COLUMN_NAME
         FROM INFORMATION_SCHEMA.STATISTICS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY INDEX_NAME ASC, SEQ_IN_INDEX ASC`,
        [cfg.samAttDb.database, tableName]
      );
      for (const r of rows as Array<{
        INDEX_NAME: string;
        NON_UNIQUE: number;
        SEQ_IN_INDEX: number;
        COLUMN_NAME: string | null;
      }>) {
        const rawName = String(r.INDEX_NAME || '');
        if (!rawName) continue;
        const key = rawName.toLowerCase();
        let entry = indexes.get(key);
        if (!entry) {
          entry = {
            name: rawName,
            unique: Number(r.NON_UNIQUE) === 0,
            columns: [],
          };
          indexes.set(key, entry);
        }
        if (r.COLUMN_NAME) {
          entry.columns.push(String(r.COLUMN_NAME));
        }
      }
      return indexes;
    } catch (err: unknown) {
      if (err instanceof DatabaseUnavailableError || err instanceof TestIsolationViolationError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Sam_Att DB Error] MySQL index metadata query failed: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
  }

  const db = getSqliteInstance();
  const rows = db.prepare(`PRAGMA index_list("${tableName}")`).all() as Array<{
    name: string;
    unique: number;
    origin?: string;
  }>;
  for (const r of rows) {
    const rawName = String(r.name || '');
    if (!rawName) continue;
    const escapedIndexName = rawName.replace(/"/g, '""');
    const infoRows = db.prepare(`PRAGMA index_info("${escapedIndexName}")`).all() as Array<{
      seqno: number;
      name: string | null;
    }>;
    const orderedCols = infoRows
      .slice()
      .sort((a, b) => Number(a.seqno) - Number(b.seqno))
      .map((c) => (c.name !== null && c.name !== undefined ? String(c.name) : ''))
      .filter((c) => c.length > 0);
    indexes.set(rawName.toLowerCase(), {
      name: rawName,
      unique: Number(r.unique) === 1,
      columns: orderedCols,
    });
  }
  return indexes;
}

export async function listTableIndexNames(tableName: string): Promise<Set<string>> {
  const meta = await getTableIndexesMetadata(tableName);
  return new Set(meta.keys());
}

function evaluateIndexSpecMatch(
  idxSpec: MigrationIndexSpec,
  liveIndexMap: Map<string, LiveIndexMetadata>
): IndexVerificationItem {
  // Strict named lookup ONLY: NEVER treat sqlite_autoindex_* as an automatic substitute for an expected named index.
  const live = liveIndexMap.get(idxSpec.indexName.toLowerCase());
  if (!live) {
    return {
      table: idxSpec.table,
      indexName: idxSpec.indexName,
      expectedColumns: idxSpec.columns,
      actualColumns: null,
      expectedUnique: idxSpec.unique,
      actualUnique: null,
      status: 'MISSING',
      detail: `ไม่พบดัชนี ${idxSpec.table}.${idxSpec.indexName} (คาดหวัง ${idxSpec.unique ? 'UNIQUE ' : ''}INDEX (${idxSpec.columns.join(', ')}))`,
    };
  }

  const issues: string[] = [];
  if (live.unique !== idxSpec.unique) {
    issues.push(
      `คุณสมบัติ Unique ไม่ตรงกัน (คาดหวัง ${idxSpec.unique ? 'UNIQUE' : 'NON-UNIQUE'} แต่พบ ${live.unique ? 'UNIQUE' : 'NON-UNIQUE'})`
    );
  }
  const expectedColsNorm = idxSpec.columns.map((c) => c.toLowerCase());
  const actualColsNorm = live.columns.map((c) => c.toLowerCase());
  const columnsMatch =
    expectedColsNorm.length === actualColsNorm.length &&
    expectedColsNorm.every((col, idx) => col === actualColsNorm[idx]);
  if (!columnsMatch) {
    issues.push(
      `คอลัมน์หรือลำดับคอลัมน์ไม่ตรงกัน (คาดหวัง (${idxSpec.columns.join(', ')}) แต่พบ (${live.columns.join(', ')}))`
    );
  }

  if (issues.length > 0) {
    return {
      table: idxSpec.table,
      indexName: idxSpec.indexName,
      expectedColumns: idxSpec.columns,
      actualColumns: live.columns,
      expectedUnique: idxSpec.unique,
      actualUnique: live.unique,
      status: 'MISMATCH',
      detail: `ดัชนี ${idxSpec.table}.${idxSpec.indexName} ไม่ตรงตามข้อกำหนด: ${issues.join('; ')}`,
    };
  }

  return {
    table: idxSpec.table,
    indexName: idxSpec.indexName,
    expectedColumns: idxSpec.columns,
    actualColumns: live.columns,
    expectedUnique: idxSpec.unique,
    actualUnique: live.unique,
    status: 'OK',
  };
}

export async function listExistingTableNames(): Promise<Set<string>> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Simulated database outage');
  }
  const set = new Set<string>();
  if (resolveFastDbEngine() === 'mysql') {
    const cfg = loadConfig();
    try {
      const pool = await getMysqlPool();
      const [rows] = await pool.execute(
        `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?`,
        [cfg.samAttDb.database]
      );
      for (const r of rows as Array<{ TABLE_NAME: string }>) {
        set.add(String(r.TABLE_NAME).toLowerCase());
      }
      return set;
    } catch (err: unknown) {
      if (err instanceof DatabaseUnavailableError || err instanceof TestIsolationViolationError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Sam_Att DB Error] MySQL table listing failed: ${msg}`);
      throw new DatabaseUnavailableError(msg);
    }
  }

  const rows = await dbQuery<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  );
  for (const r of rows) {
    set.add(String(r.name).toLowerCase());
  }
  return set;
}

export async function verifyMigrationSchemaPostApply(
  impacts: ParsedMigrationImpact[]
): Promise<SchemaVerificationResult> {
  const engine: 'mysql' | 'sqlite' = resolveFastDbEngine() === 'mysql' ? 'mysql' : 'sqlite';
  const existingTables = await listExistingTableNames();
  const verifiedTables: string[] = [];
  const missingTables: string[] = [];
  const verifiedColumns: ColumnVerificationItem[] = [];
  const verifiedIndexes: IndexVerificationItem[] = [];
  const missingIndexes: string[] = [];
  const mismatchedIndexes: string[] = [];
  const errors: string[] = [];
  const colCache = new Map<string, Map<string, LiveColumnMetadata>>();
  const idxCache = new Map<string, Map<string, LiveIndexMetadata>>();

  for (const impact of impacts) {
    for (const tbl of impact.tablesCreated) {
      if (existingTables.has(tbl.toLowerCase())) {
        if (!verifiedTables.includes(tbl)) verifiedTables.push(tbl);
      } else {
        if (!missingTables.includes(tbl)) missingTables.push(tbl);
        errors.push(`ไม่พบตาราง '${tbl}' หลังรัน Migration ${impact.filename}`);
      }
    }

    for (const colSpec of impact.columnsAdded) {
      const tblLower = colSpec.table.toLowerCase();
      if (!colCache.has(tblLower)) {
        colCache.set(tblLower, await getTableColumnsMetadata(colSpec.table));
      }
      const cols = colCache.get(tblLower)!;
      const live = cols.get(colSpec.column.toLowerCase());
      if (!live) {
        verifiedColumns.push({
          table: colSpec.table,
          column: colSpec.column,
          expectedType: colSpec.expectedType,
          actualType: null,
          status: 'MISSING',
          detail: `ไม่พบคอลัมน์ ${colSpec.table}.${colSpec.column}`,
        });
        errors.push(`ไม่พบคอลัมน์ ${colSpec.table}.${colSpec.column} (คาดหวัง ${colSpec.expectedType})`);
        continue;
      }

      const compat = isColumnTypeCompatible(
        colSpec.expectedType,
        colSpec.expectedNullable,
        live,
        engine
      );
      if (!compat.compatible) {
        verifiedColumns.push({
          table: colSpec.table,
          column: colSpec.column,
          expectedType: colSpec.expectedType,
          actualType: live.columnType || live.dataType,
          status: 'TYPE_MISMATCH',
          detail: compat.reason,
        });
        errors.push(`คอลัมน์ ${colSpec.table}.${colSpec.column}: ${compat.reason}`);
      } else {
        verifiedColumns.push({
          table: colSpec.table,
          column: colSpec.column,
          expectedType: colSpec.expectedType,
          actualType: live.columnType || live.dataType,
          status: 'OK',
        });
      }
    }

    for (const idxSpec of impact.indexesExpected) {
      const tblLower = idxSpec.table.toLowerCase();
      const key = `${idxSpec.table}.${idxSpec.indexName}`;
      if (!existingTables.has(tblLower)) {
        if (!missingIndexes.includes(key)) missingIndexes.push(key);
        verifiedIndexes.push({
          table: idxSpec.table,
          indexName: idxSpec.indexName,
          expectedColumns: idxSpec.columns,
          actualColumns: null,
          expectedUnique: idxSpec.unique,
          actualUnique: null,
          status: 'MISSING',
          detail: `ไม่พบตาราง '${idxSpec.table}' สำหรับดัชนี '${idxSpec.indexName}'`,
        });
        errors.push(`ไม่พบดัชนี ${key} (ไม่พบตาราง '${idxSpec.table}')`);
        continue;
      }
      if (!idxCache.has(tblLower)) {
        idxCache.set(tblLower, await getTableIndexesMetadata(idxSpec.table));
      }
      const liveIndexMap = idxCache.get(tblLower)!;
      const evalResult = evaluateIndexSpecMatch(idxSpec, liveIndexMap);
      verifiedIndexes.push(evalResult);
      if (evalResult.status === 'MISSING') {
        if (!missingIndexes.includes(key)) missingIndexes.push(key);
        errors.push(`${evalResult.detail} หลังรัน Migration ${impact.filename}`);
      } else if (evalResult.status === 'MISMATCH') {
        if (!mismatchedIndexes.includes(key)) mismatchedIndexes.push(key);
        errors.push(`${evalResult.detail} หลังรัน Migration ${impact.filename}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    verifiedTables,
    missingTables,
    verifiedColumns,
    verifiedIndexes,
    missingIndexes,
    mismatchedIndexes,
    errors,
  };
}

const MIGRATION_008_COMPATIBLE_CHECKSUMS: Readonly<{
  filename: string;
  currentNormalizedSha256: string;
  currentValidChecksums: readonly string[];
  legacyCompatibleChecksums: readonly string[];
}> = {
  filename: '008_department_shift_submissions.sql',
  currentNormalizedSha256: '28bb7660efd2513b3e06bcae3b53621c85818dd2deaf395a3ef33c68fc215eed',
  currentValidChecksums: [
    '28bb7660efd2513b3e06bcae3b53621c85818dd2deaf395a3ef33c68fc215eed',
    'fd4208df1cc4d097cf34b550b3a812df77d90418d8355c617774bcadc4f1d4dd',
  ],
  legacyCompatibleChecksums: [
    'b66ac74ee11d46351cdcc4105092ca55554a25476c9a36cd3251cee6fabdfc5a',
    '42672cfb5af1fc92899c0e49fba85a33ca228943cd439d8faef5c69b07050763',
  ],
};

export async function inspectMigrationsDetailedReadOnly(options?: {
  migrationsDir?: string;
}): Promise<DetailedMigrationInspection> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Database unavailable during read-only migration check.');
  }

  const cfg = loadConfig();
  const engine: 'mysql' | 'sqlite' = cfg.dbEngine === 'mysql' ? 'mysql' : 'sqlite';
  const migrationsDir = options?.migrationsDir
    ? path.resolve(options.migrationsDir)
    : path.resolve(process.cwd(), 'database/migrations');

  const allFiles = fs.existsSync(migrationsDir)
    ? fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
    : [];

  let appliedRows: Array<{
    version: string;
    filename: string;
    checksum: string | null;
    applied_at?: string | null;
  }> = [];

  try {
    let hasMigrationsTable = false;
    if (engine === 'mysql') {
      const tbl = await dbQuery<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
        ['schema_migrations']
      );
      hasMigrationsTable = Number(tbl[0]?.cnt || 0) > 0;
    } else {
      const tbl = await dbQuery<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
      );
      hasMigrationsTable = tbl.length > 0;
    }

    if (hasMigrationsTable) {
      appliedRows = await dbQuery<{
        version: string;
        filename: string;
        checksum: string | null;
        applied_at?: string | null;
      }>('SELECT version, filename, checksum, applied_at FROM schema_migrations ORDER BY version ASC');
    }
  } catch {
    appliedRows = [];
  }

  const parsedByFile = new Map<string, ParsedMigrationImpact>();
  const parsedByVersion = new Map<string, ParsedMigrationImpact>();
  for (const file of allFiles) {
    const parsed = parseMigrationSqlFile(path.join(migrationsDir, file), file);
    parsedByFile.set(file, parsed);
    parsedByVersion.set(parsed.version, parsed);
  }

  const appliedVersions = appliedRows.map((r) => String(r.version));
  const appliedSet = new Set<string>();
  const appliedMigrations: DetailedMigrationInspection['appliedMigrations'] = [];
  const checksumMismatches: DetailedMigrationInspection['checksumMismatches'] = [];
  const appliedImpactsToVerify: ParsedMigrationImpact[] = [];

  for (const row of appliedRows) {
    const ver = String(row.version);
    const fname = String(row.filename || '');
    const recordedChecksum = String(row.checksum || '').trim();
    appliedSet.add(ver);
    if (fname) appliedSet.add(fname);

    const parsed = parsedByFile.get(fname) || parsedByVersion.get(ver) || null;
    const fileChecksum = parsed ? parsed.checksum : null;
    const isPlaceholderChecksum =
      !recordedChecksum ||
      recordedChecksum === 'initial' ||
      recordedChecksum === 'bootstrap' ||
      recordedChecksum === 'legacy';
    const recordedLower = recordedChecksum.toLowerCase();
    let checksumMatch =
      !fileChecksum || isPlaceholderChecksum || recordedLower === fileChecksum.toLowerCase();
    let legacyCompatibleChecksum = false;

    if (
      !checksumMatch &&
      fileChecksum &&
      parsed?.filename === MIGRATION_008_COMPATIBLE_CHECKSUMS.filename
    ) {
      const mig008DiskPath = path.join(migrationsDir, parsed.filename);
      if (fs.existsSync(mig008DiskPath)) {
        const diskNormSql = fs
          .readFileSync(mig008DiskPath, 'utf8')
          .replace(/^\uFEFF/, '')
          .replace(/\r\n/g, '\n')
          .replace(/\r/g, '\n');
        const diskNormSha = crypto.createHash('sha256').update(diskNormSql, 'utf8').digest('hex').toLowerCase();
        if (diskNormSha === MIGRATION_008_COMPATIBLE_CHECKSUMS.currentNormalizedSha256) {
          if (MIGRATION_008_COMPATIBLE_CHECKSUMS.currentValidChecksums.includes(recordedLower)) {
            checksumMatch = true;
          } else if (MIGRATION_008_COMPATIBLE_CHECKSUMS.legacyCompatibleChecksums.includes(recordedLower)) {
            checksumMatch = true;
            legacyCompatibleChecksum = true;
          }
        }
      }
    }

    if (!checksumMatch && fileChecksum) {
      checksumMismatches.push({
        version: ver,
        filename: fname || parsed?.filename || ver,
        recordedChecksum,
        currentFileChecksum: fileChecksum,
      });
    }

    appliedMigrations.push({
      version: ver,
      filename: fname || parsed?.filename || ver,
      checksum: recordedChecksum,
      fileChecksum,
      checksumMatch,
      ...(legacyCompatibleChecksum ? { legacyCompatibleChecksum: true } : {}),
      appliedAt: row.applied_at ? String(row.applied_at) : null,
    });

    if (parsed) {
      appliedImpactsToVerify.push(parsed);
    }
  }

  const pendingFiles = allFiles.filter((file) => {
    const match = file.match(/^(\d+)_/);
    const ver = match ? match[1] : file;
    return !appliedSet.has(ver) && !appliedSet.has(file);
  });

  const pendingDetails: DetailedMigrationInspection['pendingDetails'] = [];
  const driftCandidates: SchemaDriftCandidate[] = [];
  const exactMatchFiles: string[] = [];
  const colCache = new Map<string, Map<string, LiveColumnMetadata>>();
  const idxCache = new Map<string, Map<string, LiveIndexMetadata>>();
  const existingTablesLive = await listExistingTableNames();

  for (const file of pendingFiles) {
    const parsed = parsedByFile.get(file)!;
    let existingColumnsCount = 0;
    const schemaConflicts: string[] = [];
    const driftIssues: string[] = [];

    let tablesVerified = true;
    for (const tbl of parsed.tablesCreated) {
      if (!existingTablesLive.has(tbl.toLowerCase())) {
        tablesVerified = false;
        driftIssues.push(`ไม่พบตาราง ${tbl}`);
      }
    }

    let columnsVerified = true;
    for (const colSpec of parsed.columnsAdded) {
      const tblLower = colSpec.table.toLowerCase();
      if (!colCache.has(tblLower)) {
        try {
          colCache.set(tblLower, await getTableColumnsMetadata(colSpec.table));
        } catch {
          colCache.set(tblLower, new Map());
        }
      }
      const cols = colCache.get(tblLower)!;
      const live = cols.get(colSpec.column.toLowerCase());
      if (live) {
        existingColumnsCount++;
        const compat = isColumnTypeCompatible(
          colSpec.expectedType,
          colSpec.expectedNullable,
          live,
          engine
        );
        if (!compat.compatible) {
          columnsVerified = false;
          schemaConflicts.push(`${colSpec.table}.${colSpec.column}: ${compat.reason}`);
          driftIssues.push(`${colSpec.table}.${colSpec.column}: ${compat.reason}`);
        } else if (!colSpec.expectedNullable && live.isNullable) {
          columnsVerified = false;
          const nullIssue = `${colSpec.table}.${colSpec.column}: คาดหวัง NOT NULL แต่พบ NULL`;
          schemaConflicts.push(nullIssue);
          driftIssues.push(nullIssue);
        } else if (colSpec.expectedDefault !== null && colSpec.expectedDefault.toUpperCase() !== 'NULL') {
          const liveDef = live.defaultValue !== null ? live.defaultValue.toUpperCase() : null;
          if (liveDef === null) {
            columnsVerified = false;
            driftIssues.push(`${colSpec.table}.${colSpec.column}: ไม่พบค่า DEFAULT '${colSpec.expectedDefault}'`);
          }
        }
      } else {
        columnsVerified = false;
        driftIssues.push(`ไม่พบคอลัมน์ ${colSpec.table}.${colSpec.column}`);
      }
    }

    let indexesVerified = true;
    for (const idxSpec of parsed.indexesExpected) {
      const tblLower = idxSpec.table.toLowerCase();
      if (!existingTablesLive.has(tblLower)) {
        indexesVerified = false;
        continue;
      }
      if (!idxCache.has(tblLower)) {
        try {
          idxCache.set(tblLower, await getTableIndexesMetadata(idxSpec.table));
        } catch {
          idxCache.set(tblLower, new Map());
        }
      }
      const liveIndexMap = idxCache.get(tblLower)!;
      const evalIdx = evaluateIndexSpecMatch(idxSpec, liveIndexMap);
      if (evalIdx.status !== 'OK') {
        indexesVerified = false;
        driftIssues.push(evalIdx.detail || `ไม่พบ Index '${idxSpec.indexName}' บนตาราง ${idxSpec.table}`);
      }
    }

    const hasAnyAppliedEvidence =
      existingColumnsCount > 0 ||
      parsed.tablesCreated.some((tbl) => existingTablesLive.has(tbl.toLowerCase()));
    const exactSchemaMatch =
      (parsed.tablesCreated.length > 0 || parsed.columnsAdded.length > 0) &&
      tablesVerified &&
      columnsVerified &&
      indexesVerified &&
      driftIssues.length === 0;

    if (hasAnyAppliedEvidence) {
      driftCandidates.push({
        version: parsed.version,
        filename: parsed.filename,
        checksum: parsed.checksum,
        tablesVerified,
        columnsVerified,
        indexesVerified,
        exactSchemaMatch,
        issues: driftIssues,
      });
      if (exactSchemaMatch) {
        exactMatchFiles.push(parsed.filename);
      }
    }

    pendingDetails.push({
      ...parsed,
      partiallyApplied: hasAnyAppliedEvidence && !exactSchemaMatch,
      existingColumnsCount,
      schemaConflicts,
    });
  }

  const schemaVerification =
    appliedImpactsToVerify.length > 0
      ? await verifyMigrationSchemaPostApply(appliedImpactsToVerify)
      : { ok: true, verifiedTables: [], missingTables: [], verifiedColumns: [], verifiedIndexes: [], missingIndexes: [], mismatchedIndexes: [], errors: [] };

  return {
    appliedVersions,
    pendingFiles,
    appliedMigrations,
    pendingDetails,
    checksumMismatches,
    schemaVerification,
    schemaDrift: {
      detected: driftCandidates.length > 0,
      exactMatchFiles,
      candidates: driftCandidates,
    },
    hasPendingMigrations: pendingFiles.length > 0,
    migrationApprovalRequired: pendingFiles.length > 0,
  };
}

export async function checkPendingMigrationsReadOnly(): Promise<{
  appliedVersions: string[];
  pendingFiles: string[];
}> {
  const detailed = await inspectMigrationsDetailedReadOnly();
  return {
    appliedVersions: detailed.appliedVersions,
    pendingFiles: detailed.pendingFiles,
  };
}

export async function runMigrations(
  options: RunMigrationsOptions = {}
): Promise<{
  applied: string[];
  skipped: string[];
  totalTables: number;
  schemaVerification: SchemaVerificationResult;
}> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Database unavailable during migration check.');
  }

  const cfg = loadConfig();
  const rawAutoMigrateTop = (process.env.SAM_ATT_AUTO_MIGRATE || '').trim().toLowerCase();
  const isAutoMigrateEnabledTop =
    rawAutoMigrateTop === 'true' || rawAutoMigrateTop === '1' || rawAutoMigrateTop === 'yes';

  if (cfg.nodeEnv === 'production' && isAutoMigrateEnabledTop) {
    const err = new Error(
      'PRODUCTION_AUTO_MIGRATE_FORBIDDEN: ห้ามเปิดใช้ SAM_ATT_AUTO_MIGRATE=true ในโหมด Production เด็ดขาด การรัน Migration บน Production ต้องดำเนินการผ่าน Explicit Administrative CLI (npm run db:migrate) ที่ได้รับอนุมัติเท่านั้น'
    ) as Error & { code?: string };
    err.code = 'PRODUCTION_AUTO_MIGRATE_FORBIDDEN';
    throw err;
  }

  const migrationsDir = options.migrationsDir
    ? path.resolve(options.migrationsDir)
    : path.resolve(process.cwd(), 'database/migrations');
  const migrationFiles = fs.existsSync(migrationsDir)
    ? fs
        .readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
    : [];
  const applied: string[] = [];
  const skipped: string[] = [];
  const appliedImpacts: ParsedMigrationImpact[] = [];
  const verifyChecksumStrict = options.verifyChecksumStrict !== false;
  const verifySchemaPostApply = options.verifySchemaPostApply !== false;

  const inspectionBefore = await inspectMigrationsDetailedReadOnly({ migrationsDir });

  // 1. ตรวจสอบ Checksum ของ Migration ที่เคยรันไปแล้ว (ป้องกันการแก้ไฟล์ย้อนหลัง)
  if (verifyChecksumStrict && inspectionBefore.checksumMismatches.length > 0) {
    const first = inspectionBefore.checksumMismatches[0];
    const err = new Error(
      `MIGRATION_CHECKSUM_MISMATCH: ไฟล์ Migration '${first.filename}' ที่เคยบันทึกใน schema_migrations ถูกแก้ไข (recorded=${first.recordedChecksum.slice(0, 12)}, current=${first.currentFileChecksum.slice(0, 12)})`
    ) as Error & { code?: string };
    err.code = 'MIGRATION_CHECKSUM_MISMATCH';
    throw err;
  }

  // 2. ตรวจสอบ Approval Allowlist (ผูกกับรายการไฟล์ที่ ADMIN อนุมัติจริงเท่านั้น)
  const pendingFiles = inspectionBefore.pendingFiles;
  for (const file of migrationFiles) {
    if (!pendingFiles.includes(file)) {
      skipped.push(file);
    }
  }

  if (options.approvedFiles && pendingFiles.length > 0) {
    const normalizedApproved = new Set(
      options.approvedFiles.map((f) => path.basename(String(f || '').trim()))
    );
    const unapproved = pendingFiles.filter((f) => !normalizedApproved.has(path.basename(f)));
    if (unapproved.length > 0) {
      const err = new Error(
        `MIGRATION_APPROVAL_MISMATCH: พบไฟล์ Migration ที่ไม่ได้อยู่ในรายการอนุมัติ (${unapproved.join(', ')})`
      ) as Error & { code?: string };
      err.code = 'MIGRATION_APPROVAL_MISMATCH';
      throw err;
    }
  }

  // 3. ตรวจสอบคำสั่งอันตรายต้องห้าม (DROP / TRUNCATE / DELETE raw_scans) ก่อนเริ่มรัน
  for (const file of pendingFiles) {
    const impact = parseMigrationSqlFile(path.join(migrationsDir, file), file);
    if (impact.hasDestructiveStatements) {
      const err = new Error(
        `FORBIDDEN_DESTRUCTIVE_MIGRATION: ปฏิเสธการรันไฟล์ '${file}' เนื่องจากพบคำสั่งทำลายข้อมูล (${impact.destructiveWarnings.join('; ')})`
      ) as Error & { code?: string };
      err.code = 'FORBIDDEN_DESTRUCTIVE_MIGRATION';
      throw err;
    }
  }

  const verifyDuplicateColumnSafe = async (
    stmt: string,
    engine: 'mysql' | 'sqlite'
  ): Promise<boolean> => {
    const alterAddMatch = stmt.match(
      /^ALTER\s+TABLE\s+`?([a-zA-Z0-9_]+)`?\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?`?([a-zA-Z0-9_]+)`?\s+(.+)$/i
    );
    if (!alterAddMatch) return false;
    const table = alterAddMatch[1];
    const column = alterAddMatch[2];
    const rawDef = alterAddMatch[3].trim();
    const typeMatch = rawDef.match(/^([a-zA-Z]+(?:\s*\([^)]+\))?)/);
    const expectedType = typeMatch ? typeMatch[1].toUpperCase().replace(/\s+/g, '') : 'UNKNOWN';
    const expectedNullable = !/\bNOT\s+NULL\b/i.test(rawDef);

    const cols = await getTableColumnsMetadata(table);
    const live = cols.get(column.toLowerCase());
    if (!live) return false;

    const compat = isColumnTypeCompatible(expectedType, expectedNullable, live, engine);
    if (!compat.compatible) {
      const err = new Error(
        `MIGRATION_COLUMN_TYPE_MISMATCH: คอลัมน์ ${table}.${column} มีอยู่แล้วแต่โครงสร้างไม่ตรงตาม Migration (${compat.reason})`
      ) as Error & { code?: string };
      err.code = 'MIGRATION_COLUMN_TYPE_MISMATCH';
      throw err;
    }
    return true;
  };

  if (cfg.dbEngine === 'mysql') {
    const pool = await getMysqlPool();
    if (pendingFiles.length === 0) {
      const [tbls] = await pool.query('SHOW TABLES');
      return {
        applied: [],
        skipped,
        totalTables: (tbls as unknown[]).length,
        schemaVerification: inspectionBefore.schemaVerification,
      };
    }

    const isExplicitMigrateCli =
      options.forceRunInProductionCli === true ||
      process.argv.some((arg) => arg.includes('cli-migrate'));
    const rawAutoMigrate = (process.env.SAM_ATT_AUTO_MIGRATE || '').trim().toLowerCase();
    const isAutoMigrateEnabled = rawAutoMigrate === 'true' || rawAutoMigrate === '1' || rawAutoMigrate === 'yes';

    if (cfg.nodeEnv === 'production' && isAutoMigrateEnabled) {
      const err = new Error(
        'PRODUCTION_AUTO_MIGRATE_FORBIDDEN: ห้ามเปิดใช้ SAM_ATT_AUTO_MIGRATE=true ในโหมด Production เด็ดขาด การรัน Migration บน Production ต้องดำเนินการผ่าน Explicit Administrative CLI (npm run db:migrate) ที่ได้รับอนุมัติเท่านั้น'
      ) as Error & { code?: string };
      err.code = 'PRODUCTION_AUTO_MIGRATE_FORBIDDEN';
      throw err;
    }

    const skipAutoMigrateOnStartup =
      !isExplicitMigrateCli &&
      (cfg.nodeEnv === 'production' ||
        options.startupReadOnlyOnMysql === true ||
        (cfg.dbEngine === 'mysql' && !isAutoMigrateEnabled));
    if (skipAutoMigrateOnStartup) {
      console.log(
        '[Sam_Att DB] Read-only startup policy: Skipping automatic DDL migration during server startup. Run `npm run db:migrate` manually when schema changes are needed.'
      );
      const [tbls] = await pool.query('SHOW TABLES');
      return {
        applied: [],
        skipped,
        totalTables: (tbls as unknown[]).length,
        schemaVerification: inspectionBefore.schemaVerification,
      };
    }

    for (const file of pendingFiles) {
      const filePath = path.join(migrationsDir, file);
      const impact = parseMigrationSqlFile(filePath, file);
      const rawSql = fs.readFileSync(filePath, 'utf8');
      const statements = splitSqlStatements(rawSql);

      for (let idx = 0; idx < statements.length; idx++) {
        const stmt = statements[idx];
        if (options.simulateFailureAtStatement !== undefined && idx === options.simulateFailureAtStatement) {
          throw new Error(`SIMULATED_MIGRATION_STATEMENT_FAILURE: ล้มเหลวที่คำสั่งลำดับ ${idx + 1} ของ ${file}`);
        }
        try {
          await pool.query(stmt);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          const errno = (err as { errno?: number })?.errno;
          if (/^ALTER\s+TABLE\b/i.test(stmt) && (errno === 1060 || /Duplicate column name/i.test(msg))) {
            const safe = await verifyDuplicateColumnSafe(stmt, 'mysql');
            if (safe) continue;
          }
          throw err;
        }
      }

      if (verifySchemaPostApply) {
        const verification = await verifyMigrationSchemaPostApply([impact]);
        if (!verification.ok) {
          const err = new Error(
            `POST_MIGRATION_SCHEMA_VERIFICATION_FAILED: ตรวจสอบโครงสร้างหลังรัน ${file} ไม่ผ่าน (${verification.errors.join('; ')})`
          ) as Error & { code?: string };
          err.code = 'POST_MIGRATION_SCHEMA_VERIFICATION_FAILED';
          throw err;
        }
      }

      const [existingAfter] = await pool.execute(
        'SELECT version FROM schema_migrations WHERE version = ?',
        [impact.version]
      );
      if ((existingAfter as unknown[]).length === 0) {
        await pool.execute(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES (?, ?, ?)',
          [impact.version, file, impact.checksum]
        );
        applied.push(file);
        appliedImpacts.push(impact);
      }
    }

    const finalVerification =
      appliedImpacts.length > 0
        ? await verifyMigrationSchemaPostApply(appliedImpacts)
        : inspectionBefore.schemaVerification;
    const [tbls] = await pool.query('SHOW TABLES');
    return { applied, skipped, totalTables: (tbls as unknown[]).length, schemaVerification: finalVerification };
  }

  const db = getSqliteInstance();
  for (const file of pendingFiles) {
    const filePath = path.join(migrationsDir, file);
    const impact = parseMigrationSqlFile(filePath, file);
    const rawSql = fs.readFileSync(filePath, 'utf8');
    const sqliteStatements = convertMysqlDdlToSqliteStatements(rawSql);

    // Execute each SQLite migration file atomically inside a single transaction.
    // This guarantees transactional DDL rollback on SQLite AND eliminates hundreds of
    // per-statement NTFS WAL fsyncs on Windows CI (note: MariaDB DDL implicitly commits).
    let startedSqliteTx = false;
    try {
      db.exec('BEGIN IMMEDIATE;');
      startedSqliteTx = true;
    } catch {
      startedSqliteTx = false;
    }

    try {
      for (let idx = 0; idx < sqliteStatements.length; idx++) {
        const stmt = sqliteStatements[idx];
        if (options.simulateFailureAtStatement !== undefined && idx === options.simulateFailureAtStatement) {
          throw new Error(`SIMULATED_MIGRATION_STATEMENT_FAILURE: ล้มเหลวที่คำสั่งลำดับ ${idx + 1} ของ ${file}`);
        }
        try {
          db.exec(stmt);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (/^ALTER\s+TABLE\b/i.test(stmt) && /duplicate column name/i.test(msg)) {
            const safe = await verifyDuplicateColumnSafe(stmt, 'sqlite');
            if (safe) continue;
          }
          throw err;
        }
      }

      if (verifySchemaPostApply) {
        const verification = await verifyMigrationSchemaPostApply([impact]);
        if (!verification.ok) {
          const err = new Error(
            `POST_MIGRATION_SCHEMA_VERIFICATION_FAILED: ตรวจสอบโครงสร้างหลังรัน ${file} ไม่ผ่าน (${verification.errors.join('; ')})`
          ) as Error & { code?: string };
          err.code = 'POST_MIGRATION_SCHEMA_VERIFICATION_FAILED';
          throw err;
        }
      }

      const existing = await dbQuery<{ version: string }>(
        'SELECT version FROM schema_migrations WHERE version = ?',
        [impact.version]
      );
      if (existing.length === 0) {
        await dbExecute(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES (?, ?, ?)',
          [impact.version, file, impact.checksum]
        );
        applied.push(file);
        appliedImpacts.push(impact);
      }
      if (startedSqliteTx) {
        db.exec('COMMIT;');
        startedSqliteTx = false;
      }
    } catch (err: unknown) {
      if (startedSqliteTx) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore rollback error if transaction already aborted
        }
      }
      throw err;
    }
  }

  const finalVerification =
    appliedImpacts.length > 0
      ? await verifyMigrationSchemaPostApply(appliedImpacts)
      : inspectionBefore.schemaVerification;
  const tables = await dbQuery<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
  );
  return { applied, skipped, totalTables: tables.length, schemaVerification: finalVerification };
}

export interface ReconcileMigrationsResult {
  ok: boolean;
  reconciled: Array<{ version: string; filename: string; checksum: string }>;
  skippedAlreadyRecorded: string[];
  failed: Array<{ filename: string; issues: string[] }>;
}

/**
 * ปรับสมดุลประวัติ schema_migrations เมื่อ Admin รัน SQL Migration บนฐานข้อมูลแล้ว (เช่น ผ่าน Navicat)
 * ความปลอดภัย:
 * - ต้องยืนยัน confirm: true เท่านั้น (Fail-Closed)
 * - ห้ามรัน DDL หรือแก้ไขข้อมูลผู้ใช้เด็ดขาด (ตรวจสอบ Schema จริงแบบ Read-Only แล้ว INSERT ลง schema_migrations เท่านั้น)
 * - ตรวจครบทั้ง Table, Column, Type, Nullability, Default, Index และ SHA-256 Checksum ก่อนบันทึก
 */
export async function reconcileAppliedMigrationsReadOnlyAndRecord(options: {
  targetFiles?: string[];
  migrationsDir?: string;
  confirm?: boolean;
} = {}): Promise<ReconcileMigrationsResult> {
  if (simulatedDown) {
    throw new DatabaseUnavailableError('Database unavailable during migration reconcile.');
  }
  if (options.confirm !== true) {
    const err = new Error(
      'RECONCILE_CONFIRMATION_REQUIRED: การ Reconcile schema_migrations ต้องระบุ --confirm เพื่อยืนยันการอนุมัติจากผู้ดูแลระบบ'
    ) as Error & { code?: string };
    err.code = 'RECONCILE_CONFIRMATION_REQUIRED';
    throw err;
  }

  const migrationsDir = options.migrationsDir
    ? path.resolve(options.migrationsDir)
    : path.resolve(process.cwd(), 'database/migrations');

  const inspection = await inspectMigrationsDetailedReadOnly({ migrationsDir });
  if (inspection.checksumMismatches.length > 0) {
    const first = inspection.checksumMismatches[0];
    const err = new Error(
      `MIGRATION_CHECKSUM_MISMATCH: ไฟล์ '${first.filename}' มีค่า Checksum ไม่ตรงกับ schema_migrations`
    ) as Error & { code?: string };
    err.code = 'MIGRATION_CHECKSUM_MISMATCH';
    throw err;
  }

  const targetFilter =
    options.targetFiles && options.targetFiles.length > 0
      ? new Set(options.targetFiles.map((f) => path.basename(f.trim())))
      : null;

  const skippedAlreadyRecorded: string[] = [];
  for (const app of inspection.appliedMigrations) {
    if (!targetFilter || targetFilter.has(app.filename)) {
      skippedAlreadyRecorded.push(app.filename);
    }
  }

  const candidateFiles = inspection.pendingFiles.filter(
    (file) => !targetFilter || targetFilter.has(path.basename(file))
  );

  if (targetFilter) {
    for (const reqFile of targetFilter) {
      if (!fs.existsSync(path.join(migrationsDir, reqFile))) {
        const err = new Error(`RECONCILE_FILE_NOT_FOUND: ไม่พบไฟล์ Migration '${reqFile}'`) as Error & {
          code?: string;
        };
        err.code = 'RECONCILE_FILE_NOT_FOUND';
        throw err;
      }
    }
  }

  const reconciled: Array<{ version: string; filename: string; checksum: string }> = [];
  const failed: Array<{ filename: string; issues: string[] }> = [];

  for (const file of candidateFiles) {
    const candidate = inspection.schemaDrift.candidates.find((c) => c.filename === file);
    if (!candidate || !candidate.exactSchemaMatch) {
      const issues =
        candidate?.issues && candidate.issues.length > 0
          ? candidate.issues
          : [`ไม่พบโครงสร้างตาราง/คอลัมน์ของ ${file} ในฐานข้อมูลจริง (ยังไม่ได้รัน Migration นี้)`];
      failed.push({ filename: file, issues });
    }
  }

  if (failed.length > 0) {
    const detail = failed.map((f) => `${f.filename}: ${f.issues.join('; ')}`).join(' | ');
    const err = new Error(
      `RECONCILE_DRIFT_MISMATCH: ปฏิเสธการ Reconcile เนื่องจากโครงสร้างจริงในฐานข้อมูลไม่ตรงกับไฟล์ Migration (${detail})`
    ) as Error & { code?: string };
    err.code = 'RECONCILE_DRIFT_MISMATCH';
    throw err;
  }

  const cfg = loadConfig();
  for (const file of candidateFiles) {
    const candidate = inspection.schemaDrift.candidates.find((c) => c.filename === file)!;
    if (cfg.dbEngine === 'mysql') {
      const pool = await getMysqlPool();
      const [existing] = await pool.execute(
        'SELECT version FROM schema_migrations WHERE version = ?',
        [candidate.version]
      );
      if ((existing as unknown[]).length === 0) {
        await pool.execute(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES (?, ?, ?)',
          [candidate.version, candidate.filename, candidate.checksum]
        );
      }
    } else {
      const existing = await dbQuery<{ version: string }>(
        'SELECT version FROM schema_migrations WHERE version = ?',
        [candidate.version]
      );
      if (existing.length === 0) {
        await dbExecute(
          'INSERT INTO schema_migrations (version, filename, checksum) VALUES (?, ?, ?)',
          [candidate.version, candidate.filename, candidate.checksum]
        );
      }
    }
    reconciled.push({
      version: candidate.version,
      filename: candidate.filename,
      checksum: candidate.checksum,
    });
  }

  return {
    ok: true,
    reconciled,
    skippedAlreadyRecorded,
    failed: [],
  };
}

/**
 * ฟังก์ชันเตรียมข้อมูลตั้งต้นที่จำเป็นของระบบ (System Baseline Catalog):
 * - ปลอดภัยสำหรับทั้งโหมด REAL และโหมด DEMO (Idempotent 100%)
 * - บันทึกเฉพาะกฎประเภทบุคลากร 3 ประเภท, แม่แบบกะทำงานมาตรฐาน 5 กะ,
 *   เครื่องสแกนนิ้วจริงของ รพ.สามชุก (หมายเลข 1, 2, 3) และตารางเวลาซิงก์อัตโนมัติ (00:00, 08:00)
 * - หากตาราง users ยังว่างเปล่า จะสร้างบัญชีผู้ดูแลระบบเริ่มต้น 'admin' (โดยไม่ผูกกับบุคลากรจำลอง SAM-P001 ในโหมด REAL)
 * - ตรวจสอบและซ่อมแซมข้อความภาษาไทยของข้อมูลตั้งต้นที่อาจเพี้ยน (Mojibake เช่น "เธเธนเน...") จากการรัน SQL บน Windows ที่ไม่ได้ระบุ UTF-8
 * - หมายเหตุ Production Safety: ห้ามรัน DDL ALTER TABLE อัตโนมัติในโหมด production ระหว่าง Server Startup
 */
export async function ensureBaselineSystemCatalog(
  options: { startupReadOnlyOnMysql?: boolean; forceRunInProductionCli?: boolean } = {}
): Promise<void> {
  const cfg = loadConfig();
  const isExplicitMigrateCli =
    options.forceRunInProductionCli === true ||
    process.argv.some((arg) => arg.includes('cli-migrate'));
  const rawAutoMigrate = (process.env.SAM_ATT_AUTO_MIGRATE || '').trim().toLowerCase();
  const isAutoMigrateEnabled = rawAutoMigrate === 'true' || rawAutoMigrate === '1' || rawAutoMigrate === 'yes';

  if (cfg.nodeEnv === 'production' && isAutoMigrateEnabled) {
    const err = new Error(
      'PRODUCTION_AUTO_MIGRATE_FORBIDDEN: ห้ามเปิดใช้ SAM_ATT_AUTO_MIGRATE=true ในโหมด Production เด็ดขาด การเตรียมข้อมูลตั้งต้นหรือปรับโครงสร้างฐานข้อมูลต้องรันผ่าน Explicit Administrative CLI เท่านั้น'
    ) as Error & { code?: string };
    err.code = 'PRODUCTION_AUTO_MIGRATE_FORBIDDEN';
    throw err;
  }

  const readOnlyMysqlOrProdStartup =
    !isExplicitMigrateCli &&
    (cfg.nodeEnv === 'production' ||
      (cfg.dbEngine === 'mysql' && (options.startupReadOnlyOnMysql === true || !isAutoMigrateEnabled)));

  if (readOnlyMysqlOrProdStartup) {
    console.log(
      '[Sam_Att DB] Read-only startup policy: Skipping baseline catalog DDL/DML mutations during MySQL/Production server startup.'
    );
    return;
  }

  const allowAdditiveStartupDdl =
    (cfg.nodeEnv !== 'production' && cfg.dbEngine === 'sqlite_sandbox') ||
    isExplicitMigrateCli;

  // Batch SQLite baseline catalog DDL/DML writes into a single transaction to eliminate
  // dozens of individual NTFS WAL fsyncs during CLI migration & test bootstrap on Windows.
  let baselineSqliteTxStarted = false;
  if (cfg.dbEngine === 'sqlite_sandbox') {
    try {
      getSqliteInstance().exec('BEGIN IMMEDIATE;');
      baselineSqliteTxStarted = true;
    } catch {
      baselineSqliteTxStarted = false;
    }
  }

  try {
  if (allowAdditiveStartupDdl) {
    // 0. Safe additive schema upgrades for dev/test or explicit CLI migrate (skip existing columns first to avoid Duplicate column logs)
    const additiveAlterStatements = [
      "ALTER TABLE personnel_type_rules ADD COLUMN default_start_time VARCHAR(5) NOT NULL DEFAULT '08:00'",
      "ALTER TABLE personnel_type_rules ADD COLUMN default_end_time VARCHAR(5) NOT NULL DEFAULT '16:00'",
      "ALTER TABLE personnel_type_rules ADD COLUMN default_cutoff_time VARCHAR(5) NOT NULL DEFAULT '11:00'",
      "ALTER TABLE personnel_type_rules ADD COLUMN effective_from DATE NOT NULL DEFAULT '2026-01-01'",
      'ALTER TABLE personnel_type_rules ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1',
      "ALTER TABLE sync_runs ADD COLUMN sync_scope_mode VARCHAR(32) NOT NULL DEFAULT 'ALL'",
      'ALTER TABLE sync_runs ADD COLUMN filter_from_bkk VARCHAR(32) NULL',
      'ALTER TABLE sync_runs ADD COLUMN filter_to_bkk VARCHAR(32) NULL',
      'ALTER TABLE sync_runs ADD COLUMN filter_strategy VARCHAR(48) NULL',
      'ALTER TABLE sync_runs ADD COLUMN matched_in_range_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN filtered_out_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN failed_events_count INT NOT NULL DEFAULT 0',
      // Migration 002 additive columns (Attendance Matching Engine ATT-01..ATT-16)
      'ALTER TABLE shifts ADD COLUMN checkin_window_after_min INT NOT NULL DEFAULT 240',
      'ALTER TABLE shifts ADD COLUMN checkout_window_before_min INT NOT NULL DEFAULT 180',
      "ALTER TABLE attendance ADD COLUMN attendance_status VARCHAR(32) NOT NULL DEFAULT 'COMPLETE'",
      'ALTER TABLE attendance ADD COLUMN evaluated_start_time VARCHAR(32) NULL',
      'ALTER TABLE attendance ADD COLUMN evaluated_end_time VARCHAR(32) NULL',
      'ALTER TABLE attendance ADD COLUMN early_checkout_indicator TINYINT(1) NOT NULL DEFAULT 0',
      'ALTER TABLE attendance ADD COLUMN early_checkout_minutes INT NOT NULL DEFAULT 0',
      'ALTER TABLE attendance ADD COLUMN review_reason VARCHAR(500) NULL',
      'ALTER TABLE attendance ADD COLUMN reviewed_by VARCHAR(64) NULL',
      'ALTER TABLE attendance ADD COLUMN reviewed_at DATETIME NULL',
      'ALTER TABLE attendance ADD COLUMN matching_rule VARCHAR(128) NULL',
      'ALTER TABLE attendance ADD COLUMN processed_at DATETIME NULL',
      'ALTER TABLE attendance ADD COLUMN leave_id INT NULL',
      'ALTER TABLE attendance ADD COLUMN leave_type VARCHAR(32) NULL',
      'ALTER TABLE attendance ADD COLUMN leave_start_time VARCHAR(5) NULL',
      'ALTER TABLE attendance ADD COLUMN leave_end_time VARCHAR(5) NULL',
      'ALTER TABLE attendance_notes ADD COLUMN needs_re_review TINYINT(1) NOT NULL DEFAULT 0',
      // Migration 003 additive columns (Historical Import, Mapping Audit & Sync Stats)
      'ALTER TABLE sync_runs ADD COLUMN matched_scans_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN conflict_scans_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN attendance_created_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN attendance_updated_count INT NOT NULL DEFAULT 0',
      'ALTER TABLE sync_runs ADD COLUMN machine_results_json TEXT NULL',
      'ALTER TABLE sync_runs ADD COLUMN import_year_month VARCHAR(7) NULL',
      'ALTER TABLE fingerprint_mappings ADD COLUMN original_effective_from DATE NULL',
      'ALTER TABLE fingerprint_mappings ADD COLUMN retroactive_adjusted_by VARCHAR(64) NULL',
      'ALTER TABLE fingerprint_mappings ADD COLUMN retroactive_adjusted_at DATETIME NULL',
      'ALTER TABLE fingerprint_mappings ADD COLUMN retroactive_reason VARCHAR(500) NULL',
      'ALTER TABLE fingerprint_mappings ADD COLUMN updated_at DATETIME NULL',
      // Migration 005 additive columns (Default Shift by Personnel Type: working days)
      "ALTER TABLE personnel_type_rules ADD COLUMN default_workdays VARCHAR(32) NOT NULL DEFAULT '1,2,3,4,5,6,0'",
      'ALTER TABLE personnel_type_rule_history ADD COLUMN default_workdays VARCHAR(32) NULL',
      // Migration 007 additive columns (Hospital Holiday provenance & approval metadata)
      'ALTER TABLE hospital_holidays ADD COLUMN source_name VARCHAR(200) NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN source_url VARCHAR(500) NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN announcement_ref VARCHAR(200) NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN published_date DATE NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN retrieved_date DATE NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN import_batch_id INT NULL',
      "ALTER TABLE hospital_holidays ADD COLUMN approval_status VARCHAR(32) NOT NULL DEFAULT 'APPROVED'",
      'ALTER TABLE hospital_holidays ADD COLUMN approved_by VARCHAR(64) NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN approved_at DATETIME NULL',
      'ALTER TABLE hospital_holidays ADD COLUMN source_hash VARCHAR(64) NULL',
      // Migration 008 additive column (Granular Department Shift Submission RBAC)
      'ALTER TABLE users ADD COLUMN can_submit_department_shift TINYINT(1) NOT NULL DEFAULT 0',
    ];
    const tableColumnsCache = new Map<string, Map<string, LiveColumnMetadata>>();
    for (const alterSql of additiveAlterStatements) {
      try {
        const alterMatch = alterSql.match(
          /^ALTER\s+TABLE\s+`?([a-zA-Z0-9_]+)`?\s+ADD\s+(?:COLUMN\s+)?`?([a-zA-Z0-9_]+)`?\s+/i
        );
        if (alterMatch) {
          const tblName = alterMatch[1];
          const colName = alterMatch[2].toLowerCase();
          const tblKey = tblName.toLowerCase();
          if (!tableColumnsCache.has(tblKey)) {
            tableColumnsCache.set(tblKey, await getTableColumnsMetadata(tblName));
          }
          const cols = tableColumnsCache.get(tblKey)!;
          if (cols.size === 0 || cols.has(colName)) {
            continue;
          }
          await dbExecute(alterSql);
          tableColumnsCache.set(tblKey, await getTableColumnsMetadata(tblName));
        } else {
          await dbExecute(alterSql);
        }
      } catch {
        // Column already exists or table pending migration
      }
    }
  }
  if (cfg.dbEngine === 'mysql' && allowAdditiveStartupDdl) {
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS personnel_type_rule_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        rule_id INT NOT NULL,
        personnel_type_code VARCHAR(64) NOT NULL,
        personnel_type_name VARCHAR(150) NOT NULL,
        default_start_time VARCHAR(5) NOT NULL,
        default_end_time VARCHAR(5) NOT NULL,
        default_grace_minutes INT NOT NULL,
        default_cutoff_time VARCHAR(5) NOT NULL,
        effective_from DATE NOT NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        action_type VARCHAR(32) NOT NULL,
        changed_by VARCHAR(64) NOT NULL,
        changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ptrh_code_eff (personnel_type_code, effective_from)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS shift_daily_overrides (
        id INT AUTO_INCREMENT PRIMARY KEY,
        person_id VARCHAR(64) NOT NULL,
        work_date DATE NOT NULL,
        override_state VARCHAR(32) NOT NULL,
        reason TEXT NULL,
        updated_by VARCHAR(64) NOT NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_sdo_person_date (person_id, work_date),
        INDEX idx_sdo_date (work_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS shift_import_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        filename VARCHAR(255) NOT NULL,
        total_rows INT NOT NULL DEFAULT 0,
        valid_rows INT NOT NULL DEFAULT 0,
        invalid_rows INT NOT NULL DEFAULT 0,
        imported_count INT NOT NULL DEFAULT 0,
        skipped_count INT NOT NULL DEFAULT 0,
        imported_by VARCHAR(64) NOT NULL,
        summary_json LONGTEXT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS attendance_raw_scan_usage (
        raw_scan_id INT NOT NULL PRIMARY KEY,
        attendance_id INT NOT NULL,
        person_id VARCHAR(64) NOT NULL,
        work_date DATE NOT NULL,
        shift_assignment_id INT NULL,
        shift_code VARCHAR(32) NULL,
        usage_role VARCHAR(16) NOT NULL,
        matched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_arsu_attendance (attendance_id),
        INDEX idx_arsu_person_date (person_id, work_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS attendance_leaves (
        id INT AUTO_INCREMENT PRIMARY KEY,
        person_id VARCHAR(64) NOT NULL,
        work_date DATE NOT NULL,
        shift_assignment_id INT NULL,
        leave_type VARCHAR(32) NOT NULL,
        leave_start_time VARCHAR(5) NOT NULL,
        leave_end_time VARCHAR(5) NOT NULL,
        reason VARCHAR(500) NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
        created_by VARCHAR(64) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_att_leaves_person_date (person_id, work_date, status)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS attendance_settings (
        setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
        setting_value VARCHAR(255) NOT NULL,
        description VARCHAR(500) NULL,
        updated_by VARCHAR(64) NOT NULL DEFAULT 'system',
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS attendance_matching_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        attendance_id INT NOT NULL,
        person_id VARCHAR(64) NOT NULL,
        work_date DATE NOT NULL,
        shift_assignment_id INT NULL,
        previous_check_in_raw_scan_id INT NULL,
        new_check_in_raw_scan_id INT NULL,
        previous_check_out_raw_scan_id INT NULL,
        new_check_out_raw_scan_id INT NULL,
        previous_status VARCHAR(32) NULL,
        new_status VARCHAR(32) NOT NULL,
        previous_attendance_status VARCHAR(32) NULL,
        new_attendance_status VARCHAR(32) NOT NULL,
        previous_late_minutes INT NOT NULL DEFAULT 0,
        new_late_minutes INT NOT NULL DEFAULT 0,
        previous_early_checkout_minutes INT NOT NULL DEFAULT 0,
        new_early_checkout_minutes INT NOT NULL DEFAULT 0,
        previous_review_status VARCHAR(32) NULL,
        new_review_status VARCHAR(32) NOT NULL,
        matching_rule VARCHAR(128) NULL,
        change_reason VARCHAR(500) NULL,
        rule_version VARCHAR(64) NOT NULL,
        triggered_by VARCHAR(64) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_amh_attendance (attendance_id),
        INDEX idx_amh_person_date (person_id, work_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS public_holidays (
        id INT AUTO_INCREMENT PRIMARY KEY,
        holiday_date DATE NOT NULL UNIQUE,
        holiday_name VARCHAR(255) NOT NULL,
        holiday_type VARCHAR(32) NOT NULL DEFAULT 'OFFICIAL',
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_by VARCHAR(64) NOT NULL DEFAULT 'system',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_public_holidays_active_date (is_active, holiday_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS work_schedule_policies (
        id INT AUTO_INCREMENT PRIMARY KEY,
        scope_level VARCHAR(24) NOT NULL,
        department_name VARCHAR(150) NULL,
        person_id VARCHAR(64) NULL,
        schedule_mode VARCHAR(32) NOT NULL,
        default_shift_id INT NULL,
        workdays VARCHAR(32) NULL,
        respect_hospital_holidays TINYINT(1) NOT NULL DEFAULT 1,
        effective_from DATE NOT NULL,
        effective_to DATE NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        is_confirmed TINYINT(1) NOT NULL DEFAULT 1,
        legacy_source_code VARCHAR(64) NULL,
        notes VARCHAR(500) NULL,
        created_by VARCHAR(64) NOT NULL DEFAULT 'system',
        updated_by VARCHAR(64) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_wsp_scope_active (scope_level, department_name, person_id, is_active),
        INDEX idx_wsp_effective (effective_from, effective_to)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS work_schedule_policy_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        policy_id INT NOT NULL,
        scope_level VARCHAR(24) NOT NULL,
        department_name VARCHAR(150) NULL,
        person_id VARCHAR(64) NULL,
        previous_schedule_mode VARCHAR(32) NULL,
        new_schedule_mode VARCHAR(32) NOT NULL,
        default_shift_id INT NULL,
        workdays VARCHAR(32) NULL,
        respect_hospital_holidays TINYINT(1) NOT NULL DEFAULT 1,
        effective_from DATE NOT NULL,
        effective_to DATE NULL,
        action_type VARCHAR(48) NOT NULL,
        reason VARCHAR(500) NULL,
        affected_personnel_count INT NOT NULL DEFAULT 0,
        changed_by VARCHAR(64) NOT NULL,
        changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_wsph_policy (policy_id, changed_at),
        INDEX idx_wsph_scope (scope_level, department_name, person_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS holiday_import_batches (
        id INT AUTO_INCREMENT PRIMARY KEY,
        source_type VARCHAR(32) NOT NULL,
        source_name VARCHAR(200) NOT NULL,
        source_url VARCHAR(500) NULL,
        announcement_ref VARCHAR(200) NULL,
        published_date DATE NULL,
        retrieved_date DATE NOT NULL,
        target_year_ce INT NULL,
        source_hash VARCHAR(64) NULL,
        status VARCHAR(32) NOT NULL DEFAULT 'PREVIEW',
        total_items INT NOT NULL DEFAULT 0,
        new_count INT NOT NULL DEFAULT 0,
        changed_count INT NOT NULL DEFAULT 0,
        cancelled_count INT NOT NULL DEFAULT 0,
        duplicate_count INT NOT NULL DEFAULT 0,
        conflict_count INT NOT NULL DEFAULT 0,
        invalid_count INT NOT NULL DEFAULT 0,
        pending_count INT NOT NULL DEFAULT 0,
        error_message VARCHAR(500) NULL,
        created_by VARCHAR(64) NOT NULL,
        approved_by VARCHAR(64) NULL,
        approved_at DATETIME NULL,
        rejection_reason VARCHAR(500) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_hib_status_created (status, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS holiday_import_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        batch_id INT NOT NULL,
        holiday_date DATE NOT NULL,
        holiday_name VARCHAR(255) NOT NULL,
        category VARCHAR(32) NOT NULL DEFAULT 'NATIONAL',
        scope_type VARCHAR(32) NOT NULL DEFAULT 'ALL',
        department_name VARCHAR(150) NULL,
        person_id VARCHAR(64) NULL,
        override_policy VARCHAR(32) NOT NULL DEFAULT 'EXEMPT',
        announcement_ref VARCHAR(200) NULL,
        notes VARCHAR(500) NULL,
        diff_status VARCHAR(32) NOT NULL,
        existing_holiday_id INT NULL,
        has_shift_conflict TINYINT(1) NOT NULL DEFAULT 0,
        conflict_detail VARCHAR(500) NULL,
        approval_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
        INDEX idx_hii_batch_diff (batch_id, diff_status, approval_status),
        INDEX idx_hii_date (holiday_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS holiday_sync_settings (
        id INT PRIMARY KEY,
        is_enabled TINYINT(1) NOT NULL DEFAULT 0,
        frequency VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
        official_source_url VARCHAR(500) NULL DEFAULT NULL,
        source_name VARCHAR(200) NOT NULL DEFAULT 'แหล่งข้อมูลวันหยุดราชการ (ยังไม่ได้ตั้งค่า Endpoint)',
        is_running TINYINT(1) NOT NULL DEFAULT 0,
        last_run_at DATETIME NULL,
        last_status VARCHAR(64) NULL,
        last_message VARCHAR(500) NULL,
        updated_by VARCHAR(64) NOT NULL DEFAULT 'system',
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS holiday_sync_runs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        trigger_mode VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
        source_url VARCHAR(500) NOT NULL,
        status VARCHAR(32) NOT NULL,
        reason_code VARCHAR(64) NULL,
        http_status INT NULL,
        message VARCHAR(500) NULL,
        items_found INT NOT NULL DEFAULT 0,
        batch_id INT NULL,
        triggered_by VARCHAR(64) NOT NULL DEFAULT 'system',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_hsr_created (created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS departments (
        department_code VARCHAR(64) NOT NULL PRIMARY KEY,
        department_name VARCHAR(150) NOT NULL,
        source VARCHAR(32) NOT NULL DEFAULT 'HOSOFFICE_SYNC',
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_departments_active_name (is_active, department_name)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS shift_submission_batches (
        id INT AUTO_INCREMENT PRIMARY KEY,
        period_ym VARCHAR(7) NOT NULL,
        department_code VARCHAR(64) NOT NULL,
        department_name VARCHAR(150) NOT NULL,
        revision_no INT NOT NULL DEFAULT 1,
        active_submission_slot VARCHAR(32) NULL,
        idempotency_key VARCHAR(128) NULL,
        submitted_by_user_id INT NULL,
        submitted_by_person_id VARCHAR(64) NULL,
        submitted_by_username VARCHAR(64) NOT NULL,
        file_name VARCHAR(255) NOT NULL,
        file_sha256 VARCHAR(64) NOT NULL,
        file_size_bytes INT NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL,
        processing_status VARCHAR(32) NOT NULL,
        conflict_policy VARCHAR(32) NOT NULL DEFAULT 'REPLACE_DATE',
        total_rows INT NOT NULL DEFAULT 0,
        valid_rows INT NOT NULL DEFAULT 0,
        invalid_rows INT NOT NULL DEFAULT 0,
        new_shifts_count INT NOT NULL DEFAULT 0,
        replaced_shifts_count INT NOT NULL DEFAULT 0,
        unchanged_count INT NOT NULL DEFAULT 0,
        protected_count INT NOT NULL DEFAULT 0,
        issue_summary_json TEXT NULL,
        processed_at DATETIME NULL,
        submitted_at DATETIME NULL,
        confirmed_at DATETIME NULL,
        confirmed_by VARCHAR(64) NULL,
        hr_batch_run_id INT NULL,
        superseded_by_id INT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_ssb_dept_rev (period_ym, department_code, revision_no),
        UNIQUE KEY uq_ssb_active_slot (period_ym, department_code, active_submission_slot),
        UNIQUE KEY uq_ssb_idempotency (idempotency_key),
        INDEX idx_ssb_period_status (period_ym, status, processing_status),
        INDEX idx_ssb_dept_period (department_code, period_ym, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS shift_submission_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        batch_id INT NOT NULL,
        \`row_number\` INT NOT NULL,
        person_id VARCHAR(64) NOT NULL,
        full_name VARCHAR(200) NULL,
        department_code VARCHAR(64) NULL,
        work_date VARCHAR(64) NOT NULL,
        shift_code VARCHAR(32) NOT NULL,
        shift_id INT NULL,
        shift_name VARCHAR(120) NULL,
        start_time VARCHAR(5) NULL,
        end_time VARCHAR(5) NULL,
        note VARCHAR(255) NULL,
        is_clear_day_off TINYINT(1) NOT NULL DEFAULT 0,
        valid TINYINT(1) NOT NULL DEFAULT 0,
        status VARCHAR(32) NOT NULL,
        error_code VARCHAR(64) NULL,
        error_message VARCHAR(500) NULL,
        conflict_action VARCHAR(32) NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ssi_batch_valid (batch_id, valid, \`row_number\`),
        INDEX idx_ssi_person_date (person_id, work_date),
        CONSTRAINT fk_ssi_batch FOREIGN KEY (batch_id) REFERENCES shift_submission_batches(id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await dbExecute(`
      CREATE TABLE IF NOT EXISTS hr_shift_batch_runs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        period_ym VARCHAR(7) NOT NULL,
        action_type VARCHAR(32) NOT NULL,
        idempotency_key VARCHAR(128) NULL,
        conflict_policy VARCHAR(32) NOT NULL DEFAULT 'REPLACE_DATE',
        status VARCHAR(32) NOT NULL,
        manifest_json TEXT NULL,
        summary_json TEXT NULL,
        departments_total INT NOT NULL DEFAULT 0,
        departments_ready INT NOT NULL DEFAULT 0,
        departments_not_submitted INT NOT NULL DEFAULT 0,
        departments_issue INT NOT NULL DEFAULT 0,
        departments_confirmed INT NOT NULL DEFAULT 0,
        new_shifts_count INT NOT NULL DEFAULT 0,
        replaced_shifts_count INT NOT NULL DEFAULT 0,
        unchanged_count INT NOT NULL DEFAULT 0,
        protected_count INT NOT NULL DEFAULT 0,
        issue_count INT NOT NULL DEFAULT 0,
        triggered_by VARCHAR(64) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        confirmed_at DATETIME NULL,
        UNIQUE KEY uq_hsbr_idempotency (idempotency_key),
        INDEX idx_hsbr_period_created (period_ym, created_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }

  await dbExecute(
    `INSERT IGNORE INTO attendance_settings (setting_key, setting_value, description, updated_by)
     VALUES ('half_day_pre_checkin_window_minutes', '60', 'ช่วงเวลารับสแกนเข้าก่อนเวลาเริ่มปฏิบัติงานหลังลาครึ่งวันเช้า (นาที เช่น 30, 60, 120)', 'system_baseline')`
  );
  try {
    await dbExecute(
      `INSERT IGNORE INTO holiday_sync_settings (
         id, is_enabled, frequency, official_source_url, source_name, is_running, last_message, updated_by
       ) VALUES (
         1, 0, 'MANUAL', NULL, 'แหล่งข้อมูลวันหยุดราชการ (ยังไม่ได้ตั้งค่า Endpoint)', 0,
         'ยังไม่ได้ตั้งค่า Endpoint ข้อมูลวันหยุดราชการ (ซิงค์อัตโนมัติปิดอยู่เป็นค่าเริ่มต้น — นำเข้าผ่าน CSV/XLSX เพื่อตรวจสอบก่อนอนุมัติ)', 'system'
       )`
    );
  } catch {
    // ปลอดภัยกรณีฐานข้อมูลยังไม่ได้รัน Migration 007
  }

  const baselineRules = [
    {
      code: 'CIVIL_SERVANT',
      name: 'ข้าราชการ',
      startTime: '08:00',
      endTime: '16:00',
      grace: 15,
      cutoffTime: '11:00',
      effectiveFrom: '2026-01-01',
      before: 120,
      after: 240,
      reqOut: 1,
      overlap: 0,
      version: 'v2.2.0-bkk',
    },
    {
      code: 'PUBLIC_HEALTH_EMP',
      name: 'พนักงานกระทรวงสาธารณสุข (พกส.)',
      startTime: '08:00',
      endTime: '16:00',
      grace: 15,
      cutoffTime: '11:00',
      effectiveFrom: '2026-01-01',
      before: 120,
      after: 240,
      reqOut: 1,
      overlap: 1,
      version: 'v2.2.0-bkk',
    },
    {
      code: 'TEMP_EMPLOYEE',
      name: 'ลูกจ้างชั่วคราว (รายเดือน/รายวัน)',
      startTime: '08:00',
      endTime: '16:00',
      grace: 10,
      cutoffTime: '11:00',
      effectiveFrom: '2026-01-01',
      before: 120,
      after: 240,
      reqOut: 1,
      overlap: 1,
      version: 'v2.2.0-bkk',
    },
    {
      code: 'GOV_EMPLOYEE',
      name: 'พนักงานราชการ',
      startTime: '08:00',
      endTime: '16:00',
      grace: 15,
      cutoffTime: '11:00',
      effectiveFrom: '2026-01-01',
      before: 120,
      after: 240,
      reqOut: 1,
      overlap: 0,
      version: 'v2.2.0-bkk',
    },
    {
      code: 'PERMANENT_EMP',
      name: 'ลูกจ้างประจำ',
      startTime: '07:30',
      endTime: '16:00',
      grace: 0,
      cutoffTime: '11:00',
      effectiveFrom: '2026-01-01',
      before: 120,
      after: 240,
      reqOut: 1,
      overlap: 0,
      version: 'v2.2.0-bkk',
    },
  ];

  for (const r of baselineRules) {
    await dbExecute(
      `INSERT IGNORE INTO personnel_type_rules (
        personnel_type_code, personnel_type_name, default_start_time, default_end_time,
        default_grace_minutes, default_cutoff_time, effective_from, is_active,
        CheckinWindowBeforeMinutes, CheckoutWindowAfterMinutes, require_checkout,
        allow_overlapping_shifts, rule_version, default_workdays
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, '1,2,3,4,5')`,
      [
        r.code,
        r.name,
        r.startTime,
        r.endTime,
        r.grace,
        r.cutoffTime,
        r.effectiveFrom,
        r.before,
        r.after,
        r.reqOut,
        r.overlap,
        r.version,
      ]
    );
    const existingRule = await dbQuery<{
      personnel_type_name: string;
      default_start_time: string | null;
      default_cutoff_time: string | null;
    }>(
      'SELECT personnel_type_name, default_start_time, default_cutoff_time FROM personnel_type_rules WHERE personnel_type_code = ? LIMIT 1',
      [r.code]
    );
    if (existingRule.length > 0) {
      if (hasThaiMojibake(existingRule[0].personnel_type_name)) {
        await dbExecute(
          'UPDATE personnel_type_rules SET personnel_type_name = ? WHERE personnel_type_code = ?',
          [r.name, r.code]
        );
      }
      if (!existingRule[0].default_start_time || !existingRule[0].default_cutoff_time) {
        await dbExecute(
          `UPDATE personnel_type_rules
           SET default_start_time = ?, default_end_time = ?, default_grace_minutes = ?, default_cutoff_time = ?
           WHERE personnel_type_code = ?`,
          [r.startTime, r.endTime, r.grace, r.cutoffTime, r.code]
        );
      }
    }
  }

  const baselineShifts = [
    { id: 1, code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', cat: 'OFFICIAL', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { id: 2, code: 'MOR-0816', name: 'กะเช้า (08:00–16:00)', cat: 'MORNING', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { id: 3, code: 'AFT-1600', name: 'กะบ่าย (16:00–00:00)', cat: 'AFTERNOON', start: '16:00', end: '00:00', grace: 15, cutoff: '18:30', cross: 1 },
    { id: 4, code: 'NIG-0008', name: 'กะดึก (00:00–08:00)', cat: 'NIGHT', start: '00:00', end: '08:00', grace: 15, cutoff: '02:30', cross: 0 },
    { id: 5, code: 'EXT-2008', name: 'กะพิเศษข้ามวัน 12 ชม. (20:00–08:00)', cat: 'SPECIAL', start: '20:00', end: '08:00', grace: 15, cutoff: '22:00', cross: 1 },
    { id: 6, code: 'MORAFT-0800', name: 'กะเช้า–บ่าย (08:00–00:00)', cat: 'SPECIAL', start: '08:00', end: '00:00', grace: 15, cutoff: '11:00', cross: 1 },
    { id: 7, code: 'AFTNIG-1608', name: 'กะบ่าย–ดึก (16:00–08:00)', cat: 'CROSS_MIDNIGHT', start: '16:00', end: '08:00', grace: 15, cutoff: '18:00', cross: 1 },
    { id: 8, code: 'FULL-0808', name: 'กะทั้งวัน (08:00–08:00)', cat: 'CROSS_MIDNIGHT', start: '08:00', end: '08:00', grace: 15, cutoff: '11:00', cross: 1 },
    { id: 9, code: 'MOR-0730', name: 'กะเช้าลูกจ้างประจำ (07:30–16:00)', cat: 'MORNING', start: '07:30', end: '16:00', grace: 0, cutoff: '11:00', cross: 0 },
  ];

  for (const s of baselineShifts) {
    await dbExecute(
      `INSERT IGNORE INTO shifts (
        id, shift_code, shift_name, shift_category, start_time, end_time,
        grace_minutes, cutoff_time, is_cross_midnight, checkin_window_before_min, checkout_window_after_min, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 120, 240, 1)`,
      [s.id, s.code, s.name, s.cat, s.start, s.end, s.grace, s.cutoff, s.cross]
    );
    const existingShift = await dbQuery<{ shift_name: string }>(
      'SELECT shift_name FROM shifts WHERE shift_code = ? LIMIT 1',
      [s.code]
    );
    if (existingShift.length > 0 && hasThaiMojibake(existingShift[0].shift_name)) {
      await dbExecute('UPDATE shifts SET shift_name = ? WHERE shift_code = ?', [s.name, s.code]);
    }
  }

  // ผูกกะเริ่มต้น (Default Shift Template) ให้กับประเภทบุคลากรมาตรฐานเฉพาะกรณียังไม่เคยกำหนดไว้
  // เพื่อไม่ให้เขียนทับการตั้งค่าที่ผู้ดูแลระบบกำหนดเอง และไม่แตะต้องตารางเวรย้อนหลัง
  try {
    const baselineDefaultBindings = [
      { personnelTypeCode: 'CIVIL_SERVANT', shiftCode: 'MOR-0816' },
      { personnelTypeCode: 'GOV_EMPLOYEE', shiftCode: 'MOR-0816' },
      { personnelTypeCode: 'PUBLIC_HEALTH_EMP', shiftCode: 'MOR-0816' },
      { personnelTypeCode: 'TEMP_EMPLOYEE', shiftCode: 'MOR-0816' },
      { personnelTypeCode: 'PERMANENT_EMP', shiftCode: 'MOR-0730' },
    ];
    for (const bind of baselineDefaultBindings) {
      const ruleRows = await dbQuery<{ id: number; default_shift_id: number | null; is_active: number }>(
        'SELECT id, default_shift_id, is_active FROM personnel_type_rules WHERE personnel_type_code = ? LIMIT 1',
        [bind.personnelTypeCode]
      );
      if (ruleRows.length === 0 || ruleRows[0].default_shift_id !== null) {
        continue;
      }
      const existingBinding = await dbQuery<{ id: number }>(
        'SELECT id FROM personnel_type_default_shifts WHERE personnel_type_code = ? LIMIT 1',
        [bind.personnelTypeCode]
      );
      if (existingBinding.length > 0) {
        continue;
      }
      const shiftRows = await dbQuery<{ id: number }>(
        'SELECT id FROM shifts WHERE shift_code = ? AND is_active = 1 LIMIT 1',
        [bind.shiftCode]
      );
      if (shiftRows.length === 0) {
        continue;
      }
      await dbExecute(
        `INSERT IGNORE INTO personnel_type_default_shifts (
          personnel_type_code, shift_id, assigned_by, assigned_reason
        ) VALUES (?, ?, 'system', 'ค่าเริ่มต้นมาตรฐานตามประเภทบุคลากร รพ.สามชุก')`,
        [bind.personnelTypeCode, shiftRows[0].id]
      );
      await dbExecute(
        'UPDATE personnel_type_rules SET default_shift_id = ? WHERE personnel_type_code = ? AND default_shift_id IS NULL',
        [shiftRows[0].id, bind.personnelTypeCode]
      );
    }

    // REQ-01: ปรับ default_workdays ของกติกาพื้นฐานที่ยังไม่เคยถูกปรับแต่งเองจาก 7 วัน เป็น จันทร์-ศุกร์ (1,2,3,4,5) เพียงครั้งเดียว
    // ไม่แตะต้องตารางเวรที่บันทึกไว้ (shift_assignments) และไม่แก้ไขผลลงเวลาหรือสั่ง Reprocess อัตโนมัติ
    const req01Flag = await dbQuery<{ setting_value: string }>(
      "SELECT setting_value FROM attendance_settings WHERE setting_key = 'req01_weekday_default_v1' LIMIT 1"
    );
    if (req01Flag.length === 0) {
      await dbExecute(
        `UPDATE personnel_type_rules
         SET default_workdays = '1,2,3,4,5'
         WHERE default_workdays = '1,2,3,4,5,6,0'
           AND personnel_type_code NOT IN (
             SELECT DISTINCT personnel_type_code
             FROM personnel_type_rule_history
             WHERE default_workdays = '1,2,3,4,5,6,0'
               AND action_type IN ('DEFAULT_WORKDAYS_UPDATED', 'DEFAULT_SHIFT_ASSIGNED', 'DEFAULT_SHIFT_CHANGED', 'PERSONNEL_TYPE_RULE_UPDATED')
           )`
      );
      await dbExecute(
        `INSERT IGNORE INTO attendance_settings (setting_key, setting_value, description, updated_by)
         VALUES ('req01_weekday_default_v1', '1', 'REQ-01 Weekday Default Mon-Fri applied safely without mutating saved schedules/attendance', 'system')`
      );
    }
  } catch {
    // ปลอดภัยกรณีฐานข้อมูลยังไม่รัน Migration 004_default_shift_templates.sql ในโหมด Production
  }

  const realHospitalScanners = [
    { machineNo: 1, name: 'เครื่องสแกนนิ้ว รพ.สามชุก เครื่องที่ 1 (CMiF68S)', ip: '192.168.111.163', port: 5005, loc: 'จุดลงเวลาเครื่องที่ 1 (192.168.111.163)', status: 'READY' },
    { machineNo: 2, name: 'เครื่องสแกนนิ้ว รพ.สามชุก เครื่องที่ 2 (CMiF68S)', ip: '192.168.111.164', port: 5005, loc: 'จุดลงเวลาเครื่องที่ 2 (192.168.111.164)', status: 'READY' },
    { machineNo: 3, name: 'เครื่องสแกนนิ้ว รพ.สามชุก เครื่องที่ 3 (CMiF68S)', ip: '192.168.111.165', port: 5005, loc: 'จุดลงเวลาเครื่องที่ 3 (192.168.111.165)', status: 'READY' },
  ];

  for (const dev of realHospitalScanners) {
    await dbExecute(
      `INSERT IGNORE INTO scanner_devices (
        machine_no, device_name, ip_address, device_port, location_name, is_enabled, last_sync_status
      ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [dev.machineNo, dev.name, dev.ip, dev.port, dev.loc, dev.status]
    );
    const existingDev = await dbQuery<{ device_name: string; location_name: string }>(
      'SELECT device_name, location_name FROM scanner_devices WHERE machine_no = ? LIMIT 1',
      [dev.machineNo]
    );
    if (
      existingDev.length > 0 &&
      (hasThaiMojibake(existingDev[0].device_name) || hasThaiMojibake(existingDev[0].location_name))
    ) {
      await dbExecute(
        'UPDATE scanner_devices SET device_name = ?, location_name = ? WHERE machine_no = ?',
        [dev.name, dev.loc, dev.machineNo]
      );
    }
  }

  const baselineSchedules = [
    { id: 1, label: 'ซิงก์รอบเที่ยงคืนหลังปิดผลัดบ่าย', cron: '00:00' },
    { id: 2, label: 'ซิงก์รอบเช้าหลังเข้าเวรราชการ/เวรเช้า', cron: '08:00' },
  ];

  for (const sch of baselineSchedules) {
    await dbExecute(
      `INSERT IGNORE INTO sync_schedules (
        id, schedule_label, cron_time, is_enabled, updated_by
      ) VALUES (?, ?, ?, 1, 'system_baseline')`,
      [sch.id, sch.label, sch.cron]
    );
    const existingSch = await dbQuery<{ schedule_label: string }>(
      'SELECT schedule_label FROM sync_schedules WHERE id = ? LIMIT 1',
      [sch.id]
    );
    if (existingSch.length > 0 && hasThaiMojibake(existingSch[0].schedule_label)) {
      await dbExecute('UPDATE sync_schedules SET schedule_label = ? WHERE id = ?', [
        sch.label,
        sch.id,
      ]);
    }
  }

  // ซ่อมแซมชื่อที่แสดง (display_name) ของบัญชีผู้ใช้หากเกิด Mojibake จากการ Import SQL บน Windows
  const allUsers = await dbQuery<{ id: number; username: string; display_name: string }>(
    'SELECT id, username, display_name FROM users'
  );
  const canonicalUserNames: Record<string, string> = {
    admin: 'ผู้ดูแลระบบหลัก (System Admin)',
    hrstaff: 'เจ้าหน้าที่ทรัพยากรบุคคล (HR Staff)',
    user1003: 'นายวีระชัย สายตรง (บุคลากรทั่วไป)',
    user1004: 'น.ส.ชุติมา ใจดี (บุคลากรทั่วไป)',
  };

  for (const u of allUsers) {
    if (hasThaiMojibake(u.display_name)) {
      const repaired = repairThaiMojibakeIfCorrupted(
        u.display_name,
        canonicalUserNames[u.username] || 'ผู้ใช้งานระบบ'
      );
      if (repaired.wasCorrupted && repaired.text !== u.display_name) {
        await dbExecute('UPDATE users SET display_name = ? WHERE id = ?', [repaired.text, u.id]);
      }
    }
  }

  // ในโหมด REAL หากยังไม่มีบัญชีผู้ใช้ใดๆ เลย ให้สร้างเฉพาะบัญชี admin เริ่มต้น (ไม่ผูกกับบุคลากรจำลอง SAM-P001)
  if (cfg.dataMode === 'REAL' && allUsers.length === 0) {
    const initialAdminPassword = process.env.INITIAL_ADMIN_PASSWORD || 'Admin@SamAtt2026';
    await dbExecute(
      `INSERT IGNORE INTO users (
        username, password_hash, display_name, role, approved_person_id, is_active
      ) VALUES ('admin', ?, 'ผู้ดูแลระบบหลัก (System Admin)', 'ADMIN', NULL, 1)`,
      [hashPassword(initialAdminPassword)]
    );
  }
  if (baselineSqliteTxStarted) {
    getSqliteInstance().exec('COMMIT;');
    baselineSqliteTxStarted = false;
  }
  } catch (err: unknown) {
    if (baselineSqliteTxStarted) {
      try {
        getSqliteInstance().exec('ROLLBACK;');
      } catch {
        // ignore rollback error if transaction already aborted
      }
    }
    throw err;
  }
}

/**
 * สร้างข้อมูลจำลอง (Synthetic Demo Data) สำหรับโหมด DEMO เท่านั้น:
 * - ห้ามทำงานเด็ดขาดหาก SAM_ATT_DATA_MODE !== 'DEMO' หรือ NODE_ENV === 'production' หรือใช้ฐานข้อมูล MySQL จริง
 */
export async function seedDemoSyntheticData(): Promise<{
  seeded: boolean;
  reason?: string;
}> {
  const cfg = loadConfig();
  if (cfg.nodeEnv === 'production' || cfg.dataMode !== 'DEMO' || cfg.dbEngine !== 'sqlite_sandbox') {
    return {
      seeded: false,
      reason: 'SKIPPED_REAL_MODE_OR_PRODUCTION',
    };
  }

  const demoScanners = [
    { id: 1, machineNo: 101, name: 'เครื่องสแกนอาคารผู้ป่วยนอก ชั้น 1 (Test)', ip: '192.168.10.101', port: 4370, loc: 'โถงเวชระเบียน OPD', status: 'READY_WAITING_EXE' },
    { id: 2, machineNo: 102, name: 'เครื่องสแกนอาคารอุบัติเหตุ-ฉุกเฉิน ER (Test)', ip: '192.168.10.102', port: 4370, loc: 'หน้าห้องฉุกเฉิน ER', status: 'READY_WAITING_EXE' },
    { id: 3, machineNo: 103, name: 'เครื่องสแกนอาคารผู้ป่วยในและบริหาร ชั้น 2 (Test)', ip: '192.168.10.103', port: 4370, loc: 'หน้ากลุ่มงานบริหารทั่วไป', status: 'READY_WAITING_EXE' },
  ];

  for (const dev of demoScanners) {
    await dbExecute(
      `INSERT IGNORE INTO scanner_devices (
        machine_no, device_name, ip_address, device_port, location_name, is_enabled, last_sync_status
      ) VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [dev.machineNo, dev.name, dev.ip, dev.port, dev.loc, dev.status]
    );
  }

  const existingDemoPersonnel = await dbQuery<{ person_id: string }>(
    "SELECT person_id FROM personnel WHERE person_id = 'SAM-P001' LIMIT 1"
  );
  if (existingDemoPersonnel.length > 0) {
    return { seeded: false, reason: 'ALREADY_SEEDED' };
  }

  const syntheticPersonnel = [
    {
      person_id: 'SAM-P001',
      fingle_id: '1001',
      title_name: 'นพ.',
      first_name: 'กิตติพงศ์',
      last_name: 'เวชกิจบริรักษ์ (ข้อมูลทดสอบ)',
      full_name: 'นพ.กิตติพงศ์ เวชกิจบริรักษ์ (ข้อมูลทดสอบ)',
      position_name: 'นายแพทย์ชำนาญการ',
      department_code: 'DEP-OPD',
      department_name: 'กลุ่มงานการแพทย์ / ผู้ป่วยนอก (OPD)',
      work_group_name: 'กลุ่มงานการแพทย์',
      personnel_type_code: 'CIVIL_SERVANT',
      personnel_type_name: 'ข้าราชการ',
      is_active: 1,
      mapping_status: 'VALID',
      mapping_issue_detail: null,
    },
    {
      person_id: 'SAM-P002',
      fingle_id: '1002',
      title_name: 'พว.',
      first_name: 'ศิริพร',
      last_name: 'รัตนากร (ข้อมูลทดสอบ)',
      full_name: 'พว.ศิริพร รัตนากร (ข้อมูลทดสอบ)',
      position_name: 'พยาบาลวิชาชีพชำนาญการ',
      department_code: 'DEP-ER',
      department_name: 'กลุ่มงานการพยาบาล / อุบัติเหตุ-ฉุกเฉิน (ER)',
      work_group_name: 'กลุ่มงานการพยาบาล',
      personnel_type_code: 'CIVIL_SERVANT',
      personnel_type_name: 'ข้าราชการ',
      is_active: 1,
      mapping_status: 'VALID',
      mapping_issue_detail: null,
    },
    {
      person_id: 'SAM-P003',
      fingle_id: '1003',
      title_name: 'นาย',
      first_name: 'วีระชัย',
      last_name: 'สายตรง (ข้อมูลทดสอบ)',
      full_name: 'นายวีระชัย สายตรง (ข้อมูลทดสอบ)',
      position_name: 'เจ้าพนักงานเวชสถิติ',
      department_code: 'DEP-ADM',
      department_name: 'กลุ่มงานบริหารทั่วไป',
      work_group_name: 'กลุ่มงานบริหารทั่วไป',
      personnel_type_code: 'PUBLIC_HEALTH_EMP',
      personnel_type_name: 'พนักงานกระทรวงสาธารณสุข (พกส.)',
      is_active: 1,
      mapping_status: 'VALID',
      mapping_issue_detail: null,
    },
    {
      person_id: 'SAM-P004',
      fingle_id: '1004',
      title_name: 'น.ส.',
      first_name: 'ชุติมา',
      last_name: 'ใจดี (ข้อมูลทดสอบ)',
      full_name: 'น.ส.ชุติมา ใจดี (ข้อมูลทดสอบ)',
      position_name: 'นักวิชาการสาธารณสุข',
      department_code: 'DEP-OPD',
      department_name: 'กลุ่มงานการแพทย์ / ผู้ป่วยนอก (OPD)',
      work_group_name: 'กลุ่มงานการแพทย์',
      personnel_type_code: 'TEMP_EMPLOYEE',
      personnel_type_name: 'ลูกจ้างชั่วคราว (รายเดือน/รายวัน)',
      is_active: 1,
      mapping_status: 'VALID',
      mapping_issue_detail: null,
    },
    {
      person_id: 'SAM-P005',
      fingle_id: null,
      title_name: 'นาย',
      first_name: 'สมหมาย',
      last_name: 'รอลงลายนิ้วมือ (ข้อมูลทดสอบ)',
      full_name: 'นายสมหมาย รอลงลายนิ้วมือ (ข้อมูลทดสอบ)',
      position_name: 'พนักงานช่วยเหลือคนไข้',
      department_code: 'DEP-ER',
      department_name: 'กลุ่มงานการพยาบาล / อุบัติเหตุ-ฉุกเฉิน (ER)',
      work_group_name: 'กลุ่มงานการพยาบาล',
      personnel_type_code: 'TEMP_EMPLOYEE',
      personnel_type_name: 'ลูกจ้างชั่วคราว (รายเดือน/รายวัน)',
      is_active: 1,
      mapping_status: 'EMPTY_FINGLE_ID',
      mapping_issue_detail: 'ไม่พบรหัส FINGLE_ID ในตาราง hr_person ของ HOSOffice',
    },
  ];

  for (const p of syntheticPersonnel) {
    await dbExecute(
      `INSERT IGNORE INTO personnel (
        person_id, fingle_id, title_name, first_name, last_name, full_name,
        position_name, department_code, department_name, work_group_name,
        personnel_type_code, personnel_type_name, is_active, mapping_status, mapping_issue_detail
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        p.person_id,
        p.fingle_id,
        p.title_name,
        p.first_name,
        p.last_name,
        p.full_name,
        p.position_name,
        p.department_code,
        p.department_name,
        p.work_group_name,
        p.personnel_type_code,
        p.personnel_type_name,
        p.is_active,
        p.mapping_status,
        p.mapping_issue_detail,
      ]
    );

    if (p.fingle_id) {
      await dbExecute(
        `INSERT INTO fingerprint_mappings (
          person_id, fingle_id, effective_from, effective_to, conflict_state, source, created_by
        ) VALUES (?, ?, '2026-01-01', NULL, 'NONE', 'INITIAL_SEED', 'system')`,
        [p.person_id, p.fingle_id]
      );
    }

    if (p.department_code) {
      try {
        await dbExecute(
          `INSERT IGNORE INTO departments (
            department_code, department_name, source, is_active
          ) VALUES (?, ?, 'DEMO_SEED', 1)`,
          [p.department_code, p.department_name]
        );
      } catch {
        // ปลอดภัยกรณีฐานข้อมูลทดสอบยังไม่ได้รัน Migration 008
      }
    }
  }

  const accounts = [
    {
      username: 'admin',
      password: 'Admin@SamAtt2026',
      display_name: 'ผู้ดูแลระบบหลัก (System Admin)',
      role: 'ADMIN',
      approved_person_id: 'SAM-P001',
    },
    {
      username: 'hrstaff',
      password: 'Staff@SamAtt2026',
      display_name: 'เจ้าหน้าที่ทรัพยากรบุคคล (HR Staff)',
      role: 'RESPONSIBLE_STAFF',
      approved_person_id: 'SAM-P002',
    },
    {
      username: 'user1003',
      password: 'User@SamAtt2026',
      display_name: 'นายวีระชัย สายตรง (บุคลากรทั่วไป)',
      role: 'GENERAL_USER',
      approved_person_id: 'SAM-P003',
    },
    {
      username: 'user1004',
      password: 'User@SamAtt2026',
      display_name: 'น.ส.ชุติมา ใจดี (บุคลากรทั่วไป)',
      role: 'GENERAL_USER',
      approved_person_id: 'SAM-P004',
    },
  ];

  for (const acc of accounts) {
    await dbExecute(
      `INSERT IGNORE INTO users (
        username, password_hash, display_name, role, approved_person_id, is_active
      ) VALUES (?, ?, ?, ?, ?, 1)`,
      [acc.username, hashPassword(acc.password), acc.display_name, acc.role, acc.approved_person_id]
    );
  }

  const assignments = [
    { person_id: 'SAM-P001', shift_id: 1, work_date: '2026-11-12', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P002', shift_id: 2, work_date: '2026-11-12', code: 'MOR-0816', name: 'เวรเช้า (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P003', shift_id: 1, work_date: '2026-11-12', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P004', shift_id: 1, work_date: '2026-11-12', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P001', shift_id: 1, work_date: '2026-11-13', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P002', shift_id: 5, work_date: '2026-11-12', code: 'EXT-2008', name: 'เวรข้ามวัน 12 ชม. (20:00–08:00)', start: '20:00', end: '08:00', grace: 15, cutoff: '22:00', cross: 1 },
    { person_id: 'SAM-P003', shift_id: 1, work_date: '2026-11-13', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
    { person_id: 'SAM-P004', shift_id: 1, work_date: '2026-11-13', code: 'OFF-0816', name: 'เวรราชการปกติ (08:00–16:00)', start: '08:00', end: '16:00', grace: 15, cutoff: '10:30', cross: 0 },
  ];

  for (const a of assignments) {
    await dbExecute(
      `INSERT INTO shift_assignments (
        person_id, shift_id, work_date, snapshot_shift_code, snapshot_shift_name,
        snapshot_start_time, snapshot_end_time, snapshot_grace_minutes, snapshot_cutoff_time,
        snapshot_is_cross_midnight, status, assigned_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 'hrstaff')`,
      [a.person_id, a.shift_id, a.work_date, a.code, a.name, a.start, a.end, a.grace, a.cutoff, a.cross]
    );
    await dbExecute(
      `INSERT IGNORE INTO shift_daily_overrides (person_id, work_date, override_state, reason, updated_by)
       VALUES (?, ?, 'CUSTOM_ASSIGNED', 'ข้อมูลตารางเวรตั้งต้น (Demo Seed)', 'hrstaff')`,
      [a.person_id, a.work_date]
    );
  }

  // SAM-P002 พักเวรในวันที่ 2026-11-13 หลังลงเวรดึกข้ามวัน และ SAM-P005 ยังไม่มีเวรในช่วงทดสอบ
  const demoClearedDays = [
    { person_id: 'SAM-P002', work_date: '2026-11-13', reason: 'วันหยุดพักเวรหลังลงกะข้ามเที่ยงคืน' },
    { person_id: 'SAM-P005', work_date: '2026-11-12', reason: 'รอผูก FINGLE_ID ก่อนจัดตารางเวร' },
    { person_id: 'SAM-P005', work_date: '2026-11-13', reason: 'รอผูก FINGLE_ID ก่อนจัดตารางเวร' },
  ];
  for (const cd of demoClearedDays) {
    await dbExecute(
      `INSERT IGNORE INTO shift_daily_overrides (person_id, work_date, override_state, reason, updated_by)
       VALUES (?, ?, 'CLEARED_ALL_SHIFTS', ?, 'hrstaff')`,
      [cd.person_id, cd.work_date, cd.reason]
    );
  }

  const syncRun = await dbExecute(
    `INSERT INTO sync_runs (
      trigger_mode, machine_no, started_at, finished_at, status,
      total_events_read, new_scans_inserted, duplicate_scans_skipped, unmatched_scans_count, triggered_by
    ) VALUES ('EXE_CONTRACT_HARNESS', 101, '2026-11-13 08:05:00', '2026-11-13 08:05:02', 'SUCCESS', 11, 11, 0, 1, 'hrstaff')`
  );

  const rawScanEvents = [
    { machineNo: 101, enrollNumber: '1001', scanDateTime: '2026-11-12 07:50:12', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P001', state: 'MATCHED' },
    { machineNo: 101, enrollNumber: '1001', scanDateTime: '2026-11-12 16:05:44', verifyMode: 1, inOutMode: 1, workCode: 0, personId: 'SAM-P001', state: 'MATCHED' },
    { machineNo: 102, enrollNumber: '1002', scanDateTime: '2026-11-12 07:52:00', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P002', state: 'MATCHED' },
    { machineNo: 102, enrollNumber: '1002', scanDateTime: '2026-11-12 16:02:10', verifyMode: 1, inOutMode: 1, workCode: 0, personId: 'SAM-P002', state: 'MATCHED' },
    { machineNo: 102, enrollNumber: '1002', scanDateTime: '2026-11-12 19:55:18', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P002', state: 'MATCHED' },
    { machineNo: 102, enrollNumber: '1002', scanDateTime: '2026-11-13 08:06:30', verifyMode: 1, inOutMode: 1, workCode: 0, personId: 'SAM-P002', state: 'MATCHED' },
    { machineNo: 103, enrollNumber: '1003', scanDateTime: '2026-11-12 08:28:00', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P003', state: 'MATCHED' },
    { machineNo: 103, enrollNumber: '1003', scanDateTime: '2026-11-12 16:10:00', verifyMode: 1, inOutMode: 1, workCode: 0, personId: 'SAM-P003', state: 'MATCHED' },
    { machineNo: 101, enrollNumber: '1004', scanDateTime: '2026-11-12 08:22:00', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P004', state: 'MATCHED' },
    { machineNo: 103, enrollNumber: '1003', scanDateTime: '2026-11-13 08:35:00', verifyMode: 1, inOutMode: 0, workCode: 0, personId: 'SAM-P003', state: 'MATCHED' },
    { machineNo: 103, enrollNumber: '1003', scanDateTime: '2026-11-13 16:05:00', verifyMode: 1, inOutMode: 1, workCode: 0, personId: 'SAM-P003', state: 'MATCHED' },
    { machineNo: 101, enrollNumber: '9999', scanDateTime: '2026-11-13 07:59:00', verifyMode: 1, inOutMode: 0, workCode: 0, personId: null, state: 'UNMATCHED' },
  ];

  for (const ev of rawScanEvents) {
    const { dedupKey, canonicalBkkTime } = computeRawScanDedupKey(ev);
    const payload = JSON.stringify({
      machineNo: ev.machineNo,
      enrollNumber: ev.enrollNumber,
      scanDateTime: ev.scanDateTime,
      verifyMode: ev.verifyMode,
      inOutMode: ev.inOutMode,
      workCode: ev.workCode,
    });
    const inserted = await dbExecute(
      `INSERT IGNORE INTO raw_scans (
        event_dedup_key, machine_no, enroll_number, scan_date_time, canonical_bkk_time,
        verify_mode, in_out_mode, work_code, raw_payload_json, matched_person_id, mapping_state, sync_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'IMMUTABLE_RAW', ?)`,
      [
        dedupKey,
        ev.machineNo,
        ev.enrollNumber,
        ev.scanDateTime,
        canonicalBkkTime,
        ev.verifyMode,
        ev.inOutMode,
        ev.workCode,
        payload,
        syncRun.insertId || 1,
      ]
    );
    if (inserted.insertId) {
      await dbExecute(
        `INSERT IGNORE INTO raw_scan_mappings (
          raw_scan_id, event_dedup_key, enroll_number, matched_person_id, mapping_state, mapping_rule_note
        ) VALUES (?, ?, ?, ?, ?, 'INITIAL_SEED_MAPPING')`,
        [inserted.insertId, dedupKey, ev.enrollNumber, ev.personId, ev.state]
      );
    }
  }

  await dbExecute(
    `INSERT INTO deployment_history (
      release_version, commit_sha, artifact_sha256, action_type, status,
      backup_archive_path, preflight_passed, notes, executed_by
    ) VALUES (
      ?, 'initial-standalone-build',
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'INITIAL_INSTALL', 'SUCCESS',
      'C:\\inetpub\\wwwroot\\Sam_Att\\backups\\sam_att_v2_initial_20261113.bak',
      1, 'ติดตั้งระบบ Sam_Att V2 Standalone เบื้องต้น (HTTPS Port 4101)', 'admin'
    )`,
    [readPackageJsonVersion()]
  );

  return { seeded: true };
}

/**
 * ฟังก์ชันเตรียมข้อมูลระบบ:
 * - ในโหมด REAL: เตรียมเฉพาะข้อมูลตั้งต้นที่จำเป็นของระบบ (ensureBaselineSystemCatalog) ห้ามสร้างข้อมูลจำลองเด็ดขาด
 * - ในโหมด DEMO (เฉพาะการพัฒนา/ทดสอบบน sqlite_sandbox): เตรียมข้อมูลตั้งต้นพร้อมข้อมูลจำลองสำหรับการสาธิต
 */
export async function seedBaselineAndSyntheticData(): Promise<void> {
  await ensureBaselineSystemCatalog();
  const cfg = loadConfig();
  if (cfg.dataMode === 'DEMO' && cfg.nodeEnv !== 'production' && cfg.dbEngine === 'sqlite_sandbox') {
    await seedDemoSyntheticData();
  }
}

/**
 * ฟังก์ชันตรวจสอบข้อมูลจำลองตกค้างและปัญหาภาษาไทยเพี้ยน (Read-Only Data Integrity & Synthetic Data Audit)
 * ทำงานแบบอ่านอย่างเดียว (SELECT เท่านั้น) ห้ามลบ แก้ไข หรือ TRUNCATE ข้อมูลใดๆ ในฐานข้อมูล
 */
export async function inspectDatabaseIntegrityReadOnly() {
  const cfg = loadConfig();

  const syntheticPersonnel = await dbQuery<{
    person_id: string;
    full_name: string;
    fingle_id: string | null;
    department_name: string;
  }>(
    `SELECT person_id, full_name, fingle_id, department_name
     FROM personnel
     WHERE person_id IN ('SAM-P001', 'SAM-P002', 'SAM-P003', 'SAM-P004', 'SAM-P005')
        OR full_name LIKE '%(ข้อมูลทดสอบ)%'
     ORDER BY person_id ASC`
  );

  const syntheticUsers = await dbQuery<{
    id: number;
    username: string;
    display_name: string;
    role: string;
    approved_person_id: string | null;
  }>(
    `SELECT id, username, display_name, role, approved_person_id
     FROM users
     WHERE username IN ('hrstaff', 'user1003', 'user1004')
        OR approved_person_id IN ('SAM-P001', 'SAM-P002', 'SAM-P003', 'SAM-P004', 'SAM-P005')
     ORDER BY id ASC`
  );

  const syntheticScanners = await dbQuery<{
    id: number;
    machine_no: number;
    device_name: string;
    ip_address: string;
  }>(
    `SELECT id, machine_no, device_name, ip_address
     FROM scanner_devices
     WHERE machine_no IN (101, 102, 103)
        OR device_name LIKE '%(Test)%'
     ORDER BY machine_no ASC`
  );

  const syntheticRawScanCountRows = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM raw_scans WHERE machine_no IN (101, 102, 103)`
  );
  const syntheticAssignmentCountRows = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM shift_assignments WHERE person_id IN ('SAM-P001', 'SAM-P002', 'SAM-P003', 'SAM-P004', 'SAM-P005')`
  );
  const syntheticAttendanceCountRows = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM attendance WHERE person_id IN ('SAM-P001', 'SAM-P002', 'SAM-P003', 'SAM-P004', 'SAM-P005')`
  );
  const syntheticFpMappingCountRows = await dbQuery<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt FROM fingerprint_mappings WHERE person_id IN ('SAM-P001', 'SAM-P002', 'SAM-P003', 'SAM-P004', 'SAM-P005')`
  );

  // ตรวจสอบ Mojibake ในตารางสำคัญแบบ Read-Only
  const allUsers = await dbQuery<{ id: number; username: string; display_name: string }>(
    'SELECT id, username, display_name FROM users'
  );
  const allPersonnel = await dbQuery<{ person_id: string; full_name: string; department_name: string }>(
    'SELECT person_id, full_name, department_name FROM personnel'
  );
  const allShifts = await dbQuery<{ id: number; shift_code: string; shift_name: string }>(
    'SELECT id, shift_code, shift_name FROM shifts'
  );

  const mojibakeFindings: Array<{
    table: string;
    recordKey: string;
    column: string;
    corruptedValue: string;
    suggestedCleanValue: string;
  }> = [];

  for (const u of allUsers) {
    if (hasThaiMojibake(u.display_name)) {
      const rep = repairThaiMojibakeIfCorrupted(u.display_name);
      mojibakeFindings.push({
        table: 'users',
        recordKey: u.username,
        column: 'display_name',
        corruptedValue: u.display_name,
        suggestedCleanValue: rep.text,
      });
    }
  }

  for (const p of allPersonnel) {
    if (hasThaiMojibake(p.full_name)) {
      const rep = repairThaiMojibakeIfCorrupted(p.full_name);
      mojibakeFindings.push({
        table: 'personnel',
        recordKey: p.person_id,
        column: 'full_name',
        corruptedValue: p.full_name,
        suggestedCleanValue: rep.text,
      });
    }
    if (hasThaiMojibake(p.department_name)) {
      const rep = repairThaiMojibakeIfCorrupted(p.department_name);
      mojibakeFindings.push({
        table: 'personnel',
        recordKey: p.person_id,
        column: 'department_name',
        corruptedValue: p.department_name,
        suggestedCleanValue: rep.text,
      });
    }
  }

  for (const s of allShifts) {
    if (hasThaiMojibake(s.shift_name)) {
      const rep = repairThaiMojibakeIfCorrupted(s.shift_name);
      mojibakeFindings.push({
        table: 'shifts',
        recordKey: s.shift_code,
        column: 'shift_name',
        corruptedValue: s.shift_name,
        suggestedCleanValue: rep.text,
      });
    }
  }

  const syntheticRawScanCount = Number(syntheticRawScanCountRows[0]?.cnt || 0);
  const syntheticAssignmentCount = Number(syntheticAssignmentCountRows[0]?.cnt || 0);
  const syntheticAttendanceCount = Number(syntheticAttendanceCountRows[0]?.cnt || 0);
  const syntheticFpMappingCount = Number(syntheticFpMappingCountRows[0]?.cnt || 0);

  const hasSyntheticRecords =
    syntheticPersonnel.length > 0 ||
    syntheticUsers.length > 0 ||
    syntheticScanners.length > 0 ||
    syntheticRawScanCount > 0 ||
    syntheticAssignmentCount > 0 ||
    syntheticAttendanceCount > 0;

  return {
    inspectedAt: new Date().toISOString(),
    readOnlyMode: true,
    readOnlyInspection: true,
    dataMode: cfg.dataMode,
    dbEngine: cfg.dbEngine,
    hasSyntheticRecords,
    warningInRealMode: cfg.dataMode === 'REAL' && hasSyntheticRecords,
    syntheticSummary: {
      personnelCount: syntheticPersonnel.length,
      usersCount: syntheticUsers.length,
      scannerDevicesCount: syntheticScanners.length,
      fingerprintMappingsCount: syntheticFpMappingCount,
      shiftAssignmentsCount: syntheticAssignmentCount,
      attendanceCount: syntheticAttendanceCount,
      rawScansCount: syntheticRawScanCount,
    },
    syntheticRecordsFound: {
      personnelCount: syntheticPersonnel.length,
      testUsersCount: syntheticUsers.length,
      demoScannersCount: syntheticScanners.length,
      syntheticRawScansCount: syntheticRawScanCount,
      syntheticShiftAssignmentsCount: syntheticAssignmentCount,
      syntheticAttendanceCount: syntheticAttendanceCount,
    },
    syntheticRecords: {
      personnel: syntheticPersonnel,
      users: syntheticUsers,
      scannerDevices: syntheticScanners,
    },
    foreignKeyDependencies: [
      'users.approved_person_id -> personnel.person_id',
      'fingerprint_mappings.person_id -> personnel.person_id',
      'shift_assignments.person_id -> personnel.person_id',
      'attendance.person_id -> personnel.person_id',
      'attendance_notes.attendance_id -> attendance.id',
      'hr_review_history.attendance_id -> attendance.id',
      'raw_scan_mappings.raw_scan_id -> raw_scans.id (ตาราง raw_scans เป็น Immutable ห้าม DELETE โดยอัตโนมัติ)',
    ],
    mojibakeDetected: mojibakeFindings,
    mojibakeAudit: {
      corruptedCount: mojibakeFindings.length,
      findings: mojibakeFindings,
    },
    recommendation: hasSyntheticRecords
      ? `ตรวจพบบุคลากรจำลอง ${syntheticPersonnel.length} รายการ และสแกนดิบจำลอง ${syntheticRawScanCount} แถว ระบบทำงานแบบ Read-Only (ไม่รัน DELETE/TRUNCATE อัตโนมัติ) ในโหมด REAL แนะนำให้ใช้ฐานข้อมูล MySQL จริง (samchuk_attendance_v2) ที่สร้างจาก 001_initial_schema.sql + 001_real_system_baseline.sql`
      : 'ไม่พบข้อมูลบุคลากรจำลองหรือข้อความภาษาไทยเพี้ยนในฐานข้อมูลปัจจุบัน',
  };
}

export interface ProductionDatabasePreflightReport {
  ok: boolean;
  checkedAt: string;
  readOnlyMode: true;
  engine: string;
  host: string;
  port: number;
  expectedDatabase: string;
  connectedDatabase: string | null;
  serverVersion: string | null;
  characterSet: string | null;
  collation: string | null;
  timezone: string | null;
  effectiveSqlitePath?: string | null;
  envFilePath?: string | null;
  requiredTablesExpected: string[];
  existingTablesCount: number;
  missingTables: string[];
  missingColumns: string[];
  tableRowCounts: Record<string, number>;
  appliedMigrations: string[];
  appliedSchemaVersions: string[];
  pendingMigrations: string[];
  schemaDriftDetected: boolean;
  driftFiles: string[];
  categories: {
    databaseConnection: {
      status: 'PASS' | 'FAIL';
      detail: string;
    };
    schemaReadiness: {
      status: 'PASS' | 'WARN' | 'FAIL';
      appliedMigrationsCount: number;
      appliedMigrations: string[];
      appliedSchemaVersions: string[];
      pendingMigrations: string[];
      checksumMismatchesCount: number;
      schemaDriftDetected: boolean;
      driftFiles: string[];
      detail: string;
    };
    coreApplicationReadiness: {
      status: 'PASS' | 'FAIL';
      expectedTablesCount: number;
      existingCoreTablesCount: number;
      missingTables: string[];
      missingColumns: string[];
    };
    optionalIntegrationReadiness: {
      status: 'READY' | 'STANDBY' | 'NOT_CONFIGURED';
      fingleScanTablePresent: boolean;
      hosofficeConfigured: boolean;
      scannerExePresent: boolean;
      scannerExePath: string;
      scannerSyncEnabled: boolean;
      scannerAutoSchedulerEnabled: boolean;
    };
  };
  errors: string[];
}

export const REQUIRED_PRODUCTION_TABLES = [
  'schema_migrations',
  'users',
  'auth_rate_limits',
  'revoked_sessions',
  'personnel',
  'personnel_type_rules',
  'personnel_type_rule_history',
  'personnel_type_default_shifts',
  'shifts',
  'shift_assignments',
  'shift_daily_overrides',
  'shift_import_logs',
  'shift_cancellation_logs',
  'scanner_devices',
  'sync_schedules',
  'sync_runs',
  'raw_scans',
  'raw_scan_mappings',
  'fingerprint_mappings',
  'attendance',
  'attendance_notes',
  'attendance_leaves',
  'attendance_raw_scan_usage',
  'attendance_matching_history',
  'hr_review_history',
  'hospital_holidays',
  'public_holidays',
  'attendance_periods',
  'attendance_period_history',
  'completeness_runs',
  'attendance_settings',
  'hosoffice_sync_logs',
  'push_history',
  'deployment_history',
  'audit_logs',
  'departments',
  'shift_submission_batches',
  'shift_submission_items',
  'hr_shift_batch_runs',
] as const;

export const OPTIONAL_INTEGRATION_TABLES = ['fingle_scan'] as const;

export const REQUIRED_PRODUCTION_COLUMNS: Array<{ table: string; column: string }> = [
  { table: 'schema_migrations', column: 'version' },
  { table: 'schema_migrations', column: 'filename' },
  { table: 'schema_migrations', column: 'checksum' },
  { table: 'users', column: 'username' },
  { table: 'users', column: 'password_hash' },
  { table: 'users', column: 'role' },
  { table: 'users', column: 'must_change_password' },
  { table: 'users', column: 'password_updated_at' },
  { table: 'users', column: 'can_submit_department_shift' },
  { table: 'users', column: 'is_active' },
  { table: 'departments', column: 'department_code' },
  { table: 'departments', column: 'department_name' },
  { table: 'shift_submission_batches', column: 'period_ym' },
  { table: 'shift_submission_batches', column: 'department_code' },
  { table: 'shift_submission_items', column: 'batch_id' },
  { table: 'shift_submission_items', column: 'row_number' },
  { table: 'hr_shift_batch_runs', column: 'period_ym' },
  { table: 'personnel', column: 'person_id' },
  { table: 'personnel', column: 'fingle_id' },
  { table: 'personnel', column: 'personnel_type_code' },
  { table: 'personnel_type_rules', column: 'personnel_type_code' },
  { table: 'personnel_type_rules', column: 'default_shift_id' },
  { table: 'personnel_type_rules', column: 'default_workdays' },
  { table: 'personnel_type_rule_history', column: 'default_shift_id' },
  { table: 'personnel_type_rule_history', column: 'default_workdays' },
  { table: 'shifts', column: 'shift_code' },
  { table: 'shifts', column: 'checkin_window_after_min' },
  { table: 'shifts', column: 'checkout_window_before_min' },
  { table: 'raw_scans', column: 'event_dedup_key' },
  { table: 'raw_scans', column: 'machine_no' },
  { table: 'raw_scans', column: 'enroll_number' },
  { table: 'raw_scans', column: 'scan_date_time' },
  { table: 'raw_scan_mappings', column: 'raw_scan_id' },
  { table: 'raw_scan_mappings', column: 'matched_person_id' },
  { table: 'fingerprint_mappings', column: 'person_id' },
  { table: 'fingerprint_mappings', column: 'fingle_id' },
  { table: 'fingerprint_mappings', column: 'original_effective_from' },
  { table: 'fingerprint_mappings', column: 'retroactive_adjusted_by' },
  { table: 'fingerprint_mappings', column: 'updated_at' },
  { table: 'sync_runs', column: 'sync_scope_mode' },
  { table: 'sync_runs', column: 'matched_scans_count' },
  { table: 'sync_runs', column: 'conflict_scans_count' },
  { table: 'sync_runs', column: 'attendance_created_count' },
  { table: 'sync_runs', column: 'attendance_updated_count' },
  { table: 'sync_runs', column: 'import_year_month' },
  { table: 'attendance', column: 'person_id' },
  { table: 'attendance', column: 'work_date' },
  { table: 'attendance', column: 'status' },
  { table: 'attendance', column: 'attendance_status' },
  { table: 'attendance', column: 'early_checkout_indicator' },
  { table: 'attendance', column: 'leave_id' },
  { table: 'attendance', column: 'record_version' },
  { table: 'attendance', column: 'is_locked_period' },
  { table: 'attendance', column: 'late_scan_review_required' },
  { table: 'attendance_notes', column: 'attendance_id' },
  { table: 'attendance_notes', column: 'needs_re_review' },
  { table: 'attendance_periods', column: 'period_ym' },
  { table: 'attendance_periods', column: 'status' },
  { table: 'hospital_holidays', column: 'holiday_date' },
  { table: 'hospital_holidays', column: 'holiday_name' },
];

/**
 * ตรวจสอบความพร้อมของฐานข้อมูล Production แบบ Read-Only 100% (Phase 2.3 & SAM-DEV V1.2)
 * - ใช้เฉพาะคำสั่ง SELECT เท่านั้น ห้ามรัน CREATE, ALTER, DROP, TRUNCATE, INSERT, UPDATE หรือ DELETE เด็ดขาด
 * - แบ่งหมวดการตรวจสอบชัดเจน: Database Connection, Schema Readiness, Core Application Readiness, Optional Integration Readiness
 */
export async function runProductionDatabasePreflightReadOnly(): Promise<ProductionDatabasePreflightReport> {
  const cfg = loadConfig();
  const errors: string[] = [];
  const missingTables: string[] = [];
  const missingColumns: string[] = [];
  const tableRowCounts: Record<string, number> = {};
  let connectedDatabase: string | null = null;
  let serverVersion: string | null = null;
  let characterSet: string | null = null;
  let collation: string | null = null;
  let timezone: string | null = null;
  let existingTablesCount = 0;
  let existingCoreTablesCount = 0;
  let appliedMigrations: string[] = [];
  let appliedSchemaVersions: string[] = [];
  let pendingMigrations: string[] = [];
  let appliedMigrationsCount = 0;
  let checksumMismatchesCount = 0;
  let schemaDriftDetected = false;
  let driftFiles: string[] = [];
  let connectionOk = false;
  let fingleScanTablePresent = false;

  try {
    // 1. Connectivity & Auth Check
    const pingRows = await dbQuery<{ ok: number }>('SELECT 1 AS ok');
    if (!pingRows || Number(pingRows[0]?.ok) !== 1) {
      errors.push('DB_PING_FAILED: คำสั่ง SELECT 1 ไม่ส่งค่ากลับตามปกติ');
    } else {
      connectionOk = true;
    }

    // 2. Engine Metadata Check
    if (cfg.dbEngine === 'mysql') {
      const metaRows = await dbQuery<{
        db_name: string | null;
        ver: string | null;
        charset: string | null;
        collation: string | null;
        tz: string | null;
      }>(
        'SELECT DATABASE() AS db_name, VERSION() AS ver, @@character_set_database AS charset, @@collation_database AS collation, @@time_zone AS tz'
      );
      if (metaRows.length > 0) {
        connectedDatabase = metaRows[0].db_name ? String(metaRows[0].db_name) : null;
        serverVersion = metaRows[0].ver ? String(metaRows[0].ver) : null;
        characterSet = metaRows[0].charset ? String(metaRows[0].charset) : null;
        collation = metaRows[0].collation ? String(metaRows[0].collation) : null;
        timezone = metaRows[0].tz ? String(metaRows[0].tz) : null;
      }
      if (connectedDatabase && connectedDatabase !== cfg.samAttDb.database) {
        connectionOk = false;
        errors.push(
          `DB_NAME_MISMATCH: เชื่อมต่อกับฐานข้อมูล '${connectedDatabase}' แต่คาดหวัง '${cfg.samAttDb.database}'`
        );
      }
    } else {
      connectedDatabase = cfg.samAttDb.database;
      const verRows = await dbQuery<{ ver: string }>('SELECT sqlite_version() AS ver');
      serverVersion = verRows[0]?.ver ? `SQLite ${verRows[0].ver}` : 'SQLite';
      characterSet = 'utf8';
      collation = 'BINARY';
      timezone = '+07:00';
    }

    // 3. Core Application Tables Check
    const existingTables = await listExistingTableNames();
    existingTablesCount = existingTables.size;
    fingleScanTablePresent = existingTables.has('fingle_scan');
    for (const reqTbl of REQUIRED_PRODUCTION_TABLES) {
      if (existingTables.has(reqTbl.toLowerCase())) {
        existingCoreTablesCount++;
      } else {
        missingTables.push(reqTbl);
      }
    }
    if (missingTables.length > 0) {
      errors.push(`MISSING_REQUIRED_TABLES: ไม่พบตารางหลักที่จำเป็น (${missingTables.join(', ')})`);
    }

    // 4. Core Application Columns Check
    const colMetaCache = new Map<string, Map<string, LiveColumnMetadata>>();
    for (const reqCol of REQUIRED_PRODUCTION_COLUMNS) {
      if (!existingTables.has(reqCol.table.toLowerCase())) {
        continue;
      }
      if (!colMetaCache.has(reqCol.table)) {
        colMetaCache.set(reqCol.table, await getTableColumnsMetadata(reqCol.table));
      }
      const cols = colMetaCache.get(reqCol.table)!;
      if (!cols.has(reqCol.column.toLowerCase())) {
        missingColumns.push(`${reqCol.table}.${reqCol.column}`);
      }
    }
    if (missingColumns.length > 0) {
      errors.push(`MISSING_REQUIRED_COLUMNS: ไม่พบคอลัมน์สำคัญ (${missingColumns.join(', ')})`);
    }

    // 5. Read-Only Query Test on Key Tables
    for (const probeTable of ['users', 'personnel', 'shifts', 'scanner_devices', 'raw_scans', 'attendance']) {
      if (existingTables.has(probeTable)) {
        const cntRows = await dbQuery<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM ${probeTable}`);
        tableRowCounts[probeTable] = Number(cntRows[0]?.cnt || 0);
      }
    }

    // 6. Pending Migrations & Schema Drift Inspection (Read-Only)
    const migInspection = await inspectMigrationsDetailedReadOnly();
    appliedMigrations = migInspection.appliedMigrations.map((m) => m.filename);
    appliedSchemaVersions = migInspection.appliedMigrations.map((m) => {
      const mPrefix = /^(\d+)_/.exec(m.filename);
      return mPrefix ? mPrefix[1].padStart(3, '0') : m.version || m.filename;
    });
    pendingMigrations = migInspection.pendingFiles;
    appliedMigrationsCount = migInspection.appliedMigrations.length;
    checksumMismatchesCount = migInspection.checksumMismatches.length;
    schemaDriftDetected = migInspection.schemaDrift.detected;
    driftFiles = migInspection.schemaDrift.exactMatchFiles;
    if (checksumMismatchesCount > 0) {
      errors.push(
        `MIGRATION_CHECKSUM_MISMATCH: พบไฟล์ Migration ที่แก้ไขหลังการบันทึก (${migInspection.checksumMismatches
          .map((m) => m.filename)
          .join(', ')})`
      );
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`DB_PREFLIGHT_CONNECTION_ERROR: ${msg}`);
  }

  const schemaStatus: 'PASS' | 'WARN' | 'FAIL' =
    checksumMismatchesCount > 0 || missingTables.length > 0 || missingColumns.length > 0
      ? 'FAIL'
      : pendingMigrations.length > 0
        ? 'WARN'
        : 'PASS';

  const hosHost = String(cfg.hosofficeDb.host || '').trim();
  const hosofficeConfigured =
    Boolean(hosHost) && hosHost !== 'CHANGE_ME' && hosHost.toLowerCase() !== 'disabled';
  const scannerExePresent = fs.existsSync(cfg.scanner.readerExePath);

  return {
    ok: errors.length === 0,
    checkedAt: new Date().toISOString(),
    readOnlyMode: true,
    engine: cfg.dbEngine,
    host: cfg.samAttDb.host,
    port: cfg.samAttDb.port,
    expectedDatabase: cfg.samAttDb.database,
    connectedDatabase,
    serverVersion,
    characterSet,
    collation,
    timezone,
    effectiveSqlitePath: cfg.dbEngine === 'sqlite_sandbox' ? cfg.samAttDb.sqlitePath : null,
    envFilePath: process.env.SAM_ATT_ENV_PATH?.trim() || null,
    requiredTablesExpected: [...REQUIRED_PRODUCTION_TABLES],
    existingTablesCount,
    missingTables,
    missingColumns,
    tableRowCounts,
    appliedMigrations,
    appliedSchemaVersions,
    pendingMigrations,
    schemaDriftDetected,
    driftFiles,
    categories: {
      databaseConnection: {
        status: connectionOk ? 'PASS' : 'FAIL',
        detail: connectionOk
          ? `เชื่อมต่อ ${connectedDatabase || cfg.samAttDb.database} สำเร็จ (${serverVersion || cfg.dbEngine})`
          : 'การเชื่อมต่อฐานข้อมูลไม่สำเร็จ',
      },
      schemaReadiness: {
        status: schemaStatus,
        appliedMigrationsCount,
        appliedMigrations,
        appliedSchemaVersions,
        pendingMigrations,
        checksumMismatchesCount,
        schemaDriftDetected,
        driftFiles,
        detail:
          schemaStatus === 'PASS'
            ? `บันทึก schema_migrations ครบ ${appliedMigrationsCount} ฉบับ`
            : schemaStatus === 'WARN' && driftFiles.length > 0
              ? `ตรวจพบ Schema Drift (${driftFiles.join(', ')}) — โครงสร้างตารางมีอยู่แล้วแต่ยังไม่มีแถวใน schema_migrations (แนะนำ npm run db:reconcile -- --confirm)`
              : schemaDriftDetected
                ? `ตรวจพบ Partial Migration (${pendingMigrations.join(', ')}) — โครงสร้างยังไม่ครบถ้วน ต้องรัน Approved Migration Recovery (npm run db:migrate)`
                : `สถานะ Schema ไม่สมบูรณ์ (${pendingMigrations.length} pending, ${checksumMismatchesCount} checksum mismatch)`,
      },
      coreApplicationReadiness: {
        status: missingTables.length === 0 && missingColumns.length === 0 ? 'PASS' : 'FAIL',
        expectedTablesCount: REQUIRED_PRODUCTION_TABLES.length,
        existingCoreTablesCount,
        missingTables,
        missingColumns,
      },
      optionalIntegrationReadiness: {
        status:
          cfg.scanner.syncEnabled || hosofficeConfigured
            ? cfg.scanner.autoSchedulerEnabled
              ? 'READY'
              : 'STANDBY'
            : 'NOT_CONFIGURED',
        fingleScanTablePresent,
        hosofficeConfigured,
        scannerExePresent,
        scannerExePath: cfg.scanner.readerExePath,
        scannerSyncEnabled: cfg.scanner.syncEnabled,
        scannerAutoSchedulerEnabled: cfg.scanner.autoSchedulerEnabled,
      },
    },
    errors,
  };
}

