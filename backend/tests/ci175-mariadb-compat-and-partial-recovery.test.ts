/**
 * ============================================================================
 * SAM_ATT V2 STANDALONE — CI175 MariaDB 10.11.10 Compatibility,
 * Partial Migration 008 Recovery & Legacy Checksum Compatibility Tests
 * File: backend/tests/ci175-mariadb-compat-and-partial-recovery.test.ts
 * ============================================================================
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { formatEnvFileValue } from '../src/config/env.ts';
import { parseMigrationSqlFile, REQUIRED_PRODUCTION_COLUMNS } from '../src/database/adapter.ts';
import { analyzeMigration008BackwardCompatibility } from '../src/modules/deployment/isolatedStaging.ts';

const REPO_ROOT = process.cwd();
const LEGACY_008_LF_SHA = 'b66ac74ee11d46351cdcc4105092ca55554a25476c9a36cd3251cee6fabdfc5a';
const LEGACY_008_CRLF_SHA = '42672cfb5af1fc92899c0e49fba85a33ca228943cd439d8faef5c69b07050763';
const FIXED_008_LF_SHA = '28bb7660efd2513b3e06bcae3b53621c85818dd2deaf395a3ef33c68fc215eed';
const FIXED_008_CRLF_SHA = 'fd4208df1cc4d097cf34b550b3a812df77d90418d8355c617774bcadc4f1d4dd';

const STRIP_ENV_KEYS = new Set([
  'NODE_ENV',
  'DB_ENGINE',
  'DATABASE_URL',
  'DEMO_MODE_ENABLED',
  'SAM_ATT_ENV_PATH',
  'SAM_ATT_TEST_ISOLATION',
  'SAM_ATT_DB_ENGINE',
  'SAM_ATT_DB_HOST',
  'SAM_ATT_DB_PORT',
  'SAM_ATT_DB_NAME',
  'SAM_ATT_DB_USER',
  'SAM_ATT_DB_PASSWORD',
  'SAM_ATT_SQLITE_PATH',
  'SAM_ATT_DATA_MODE',
  'SAM_ATT_AUTO_MIGRATE',
  'JWT_SECRET',
  'SCANNER_INGEST_SHARED_TOKEN',
]);

function toEsmImportUrl(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href;
}

function buildIsolatedCliEnv(envPath: string, dbPath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!STRIP_ENV_KEYS.has(k.toUpperCase())) env[k] = v;
  }
  env.NODE_ENV = 'test';
  env.SAM_ATT_TEST_ISOLATION = 'true';
  env.SAM_ATT_ENV_PATH = path.resolve(envPath);
  env.SAM_ATT_DB_ENGINE = 'sqlite_sandbox';
  env.SAM_ATT_DATA_MODE = 'REAL';
  env.SAM_ATT_SQLITE_PATH = path.resolve(dbPath);
  env.JWT_SECRET = 'ci175_isolated_test_jwt_secret_minimum_32_bytes_ok';
  env.SCANNER_INGEST_SHARED_TOKEN = 'ci175_isolated_scanner_token_24_chars_ok';
  return env;
}

function runIsolatedCli(
  label: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  expectedStatus: number | null
) {
  const res = spawnSync(process.execPath, args, {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 45_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(res.error, undefined, `${label}: child error ${res.error?.message || ''}`);
  assert.equal(res.signal, null, `${label}: unexpected signal ${res.signal}`);
  if (expectedStatus !== null) {
    assert.equal(
      res.status,
      expectedStatus,
      `${label}: expected exit ${expectedStatus}, got ${res.status} (stderr=${res.stderr}, stdout=${res.stdout})`
    );
  }
  return res;
}

function setupIsolatedSandbox(tmpDir: string, name: string) {
  const dir = path.join(tmpDir, name);
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.resolve(path.join(dir, `${name}.sqlite`));
  const envPath = path.resolve(path.join(dir, '.env'));
  fs.writeFileSync(
    envPath,
    [
      'NODE_ENV=test',
      'SAM_ATT_TEST_ISOLATION=true',
      'SAM_ATT_DB_ENGINE=sqlite_sandbox',
      'SAM_ATT_DATA_MODE=REAL',
      `SAM_ATT_SQLITE_PATH=${formatEnvFileValue(dbPath)}`,
      'JWT_SECRET=ci175_isolated_test_jwt_secret_minimum_32_bytes_ok',
    ].join('\n') + '\n',
    'utf8'
  );
  return { dir, dbPath, envPath, cliEnv: buildIsolatedCliEnv(envPath, dbPath) };
}

test('CI175 MariaDB 10.11.10 compatibility, partial Migration 008 recovery & checksum bridge', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-ci175-'));
  const tsxLoaderUrl = toEsmImportUrl(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'));
  const migrateCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
  const preflightCli = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');
  const repoMigDir = path.resolve(REPO_ROOT, 'database', 'migrations');
  const mig008Path = path.join(repoMigDir, '008_department_shift_submissions.sql');

  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  await t.test('1. MariaDB 10.11.10 reserved keyword audit: row_number backtick-escaped in 008 SQL, adapter fallback DDL, REQUIRED_PRODUCTION_COLUMNS & submissions.ts', () => {
    const mig008Sql = fs.readFileSync(mig008Path, 'utf8');
    assert.ok(mig008Sql.includes('`row_number` INT NOT NULL,'), '008 DDL column must quote `row_number`');
    assert.ok(
      mig008Sql.includes('INDEX idx_ssi_batch_valid (batch_id, valid, `row_number`),'),
      '008 index idx_ssi_batch_valid must quote `row_number`'
    );
    const mig008WithoutBackticked = mig008Sql.replace(/`row_number`/g, '');
    assert.equal(
      /\brow_number\b/.test(mig008WithoutBackticked),
      false,
      '008_department_shift_submissions.sql must have ZERO unquoted row_number identifiers'
    );

    const parsed008 = parseMigrationSqlFile(mig008Path, '008_department_shift_submissions.sql');
    const idxBatchValid = parsed008.indexesExpected.find((i) => i.indexName === 'idx_ssi_batch_valid');
    assert.ok(idxBatchValid, 'parseMigrationSqlFile must extract idx_ssi_batch_valid');
    assert.deepEqual(idxBatchValid.columns, ['batch_id', 'valid', 'row_number']);

    const compatCheck = analyzeMigration008BackwardCompatibility(mig008Path);
    assert.equal(compatCheck.ok, true);
    assert.equal(compatCheck.normalizedSha256, FIXED_008_LF_SHA);

    assert.equal(
      REQUIRED_PRODUCTION_COLUMNS.some(
        (c) => c.table === 'shift_submission_items' && c.column === 'row_number'
      ),
      true,
      'REQUIRED_PRODUCTION_COLUMNS must require shift_submission_items.row_number'
    );

    const adapterSrc = fs.readFileSync(path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'adapter.ts'), 'utf8');
    assert.ok(adapterSrc.includes('\\`row_number\\` INT NOT NULL,'));
    assert.ok(adapterSrc.includes('INDEX idx_ssi_batch_valid (batch_id, valid, \\`row_number\\`),'));

    const submissionsSrc = fs.readFileSync(
      path.resolve(REPO_ROOT, 'backend', 'src', 'modules', 'shifts', 'submissions.ts'),
      'utf8'
    );
    const sqlWithUnquotedRowNumber = [
      /INSERT INTO shift_submission_items\s*\([^)]*[^`]\brow_number\b/i,
      /ORDER BY\s+[^`]\brow_number\b/i,
    ];
    for (const re of sqlWithUnquotedRowNumber) {
      assert.equal(re.test(submissionsSrc), false, `submissions.ts contains unquoted row_number SQL matching ${re}`);
    }
    const quotedOrderByMatches = submissionsSrc.match(/ORDER BY `row_number` ASC, id ASC/g) || [];
    assert.equal(quotedOrderByMatches.length, 6, 'All 6 shift_submission_items ORDER BY queries must quote `row_number`');
    const quotedInsertMatches = submissionsSrc.match(/batch_id, \\`row_number\\`, person_id/g) || [];
    assert.equal(quotedInsertMatches.length, 2, 'Both shift_submission_items INSERT queries must quote `row_number`');
  });

  await t.test('2. Fresh migration 001..008 on clean isolated DB + Department Shift Submission CRUD ordered by `row_number`', () => {
    const sb = setupIsolatedSandbox(tmpDir, 'fresh-and-crud');
    const allMigs = fs.readdirSync(repoMigDir).filter((f) => f.endsWith('.sql')).sort();

    runIsolatedCli(
      'fresh-apply',
      ['--import', tsxLoaderUrl, migrateCli, `--approved-migrations=${allMigs.join(',')}`, '--no-seed', '--json'],
      sb.cliEnv,
      0
    );

    const ver = runIsolatedCli('fresh-verify', ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'], sb.cliEnv, 0);
    const verObj = JSON.parse(String(ver.stdout || '').trim());
    assert.equal(verObj.ok, true);
    assert.ok(verObj.appliedVersions.includes('008'));
    assert.deepEqual(verObj.pendingFiles, []);

    const crudProbe = runIsolatedCli(
      'crud-probe',
      [
        '--import',
        tsxLoaderUrl,
        '-e',
        `import assert from 'node:assert/strict';
         import { reloadEnvConfig } from './backend/src/config/env.ts';
         import { dbExecute, dbQuery, closeDatabaseConnections } from './backend/src/database/adapter.ts';
         reloadEnvConfig({ override: false });
         (async () => {
           try {
             await dbExecute("INSERT INTO departments (department_code, department_name) VALUES ('WARD1', 'Ward One')");
             const insBatch = await dbExecute("INSERT INTO shift_submission_batches (period_ym, department_code, department_name, revision_no, submitted_by_username, file_name, file_sha256, status, processing_status) VALUES ('2026-12', 'WARD1', 'Ward One', 1, 'op', 'w1.xlsx', 'sha1', 'DRAFT_PROCESSED', 'DRAFT_PROCESSED')");
             const batchId = Number(insBatch.insertId);
             await dbExecute("INSERT INTO shift_submission_items (batch_id, \`row_number\`, person_id, full_name, department_code, work_date, shift_code, valid, status) VALUES (?, 3, 'P03', 'Three', 'WARD1', '2026-12-01', 'M', 1, 'VALID'), (?, 1, 'P01', 'One', 'WARD1', '2026-12-01', 'M', 1, 'VALID'), (?, 2, 'P02', 'Two', 'WARD1', '2026-12-01', 'M', 1, 'VALID')", [batchId, batchId, batchId]);
             const rows = await dbQuery<{ row_number: number; person_id: string }>("SELECT * FROM shift_submission_items WHERE batch_id = ? ORDER BY \`row_number\` ASC, id ASC", [batchId]);
             assert.deepEqual(rows.map((r) => [Number(r.row_number), r.person_id]), [[1, 'P01'], [2, 'P02'], [3, 'P03']]);
             await dbExecute("INSERT INTO hr_shift_batch_runs (period_ym, action_type, status, triggered_by) VALUES ('2026-12', 'PROCESS_ALL', 'PROCESSED', 'hr1')");
             await dbExecute("UPDATE hr_shift_batch_runs SET status = 'CONFIRMED' WHERE period_ym = '2026-12'");
             console.log(JSON.stringify({ ok: true, rows: rows.length }));
           } finally { await closeDatabaseConnections(); }
         })();`,
      ],
      sb.cliEnv,
      0
    );
    assert.equal(JSON.parse(String(crudProbe.stdout || '').trim()).rows, 3);
  });

  await t.test('3. Exact Partial Migration 008 Recovery: preserves users/departments/shift_submission_batches, blocks reconcile, completes missing tables & records 008', () => {
    const sb = setupIsolatedSandbox(tmpDir, 'partial-008-recovery');
    const mig007Dir = path.join(sb.dir, 'migs_007');
    fs.mkdirSync(mig007Dir, { recursive: true });
    const mig001To007 = fs
      .readdirSync(repoMigDir)
      .filter((f) => f.endsWith('.sql') && !f.startsWith('008_'))
      .sort();
    for (const mf of mig001To007) {
      fs.copyFileSync(path.join(repoMigDir, mf), path.join(mig007Dir, mf));
    }

    runIsolatedCli(
      'partial-init007',
      ['--import', tsxLoaderUrl, migrateCli, `--migrations-dir=${mig007Dir}`, `--approved-migrations=${mig001To007.join(',')}`, '--no-seed', '--json'],
      sb.cliEnv,
      0
    );

    // Simulate exact production partial Migration 008 state:
    // Statements 1..3 succeeded (users.can_submit_department_shift, departments, shift_submission_batches with existing data)
    // Statements 4..5 failed (shift_submission_items & hr_shift_batch_runs do not exist; 008 not recorded in schema_migrations)
    runIsolatedCli(
      'partial-seed-state',
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const db = new DatabaseSync(${JSON.stringify(sb.dbPath)});
         db.exec(\`
           INSERT INTO users (username, password_hash, display_name, role, is_active) VALUES ('keep_user', 'h1', 'Keep User', 'RESPONSIBLE_STAFF', 1);
           ALTER TABLE users ADD COLUMN can_submit_department_shift INTEGER NOT NULL DEFAULT 0;
           CREATE TABLE IF NOT EXISTS departments (
             department_code TEXT NOT NULL PRIMARY KEY,
             department_name TEXT NOT NULL,
             source TEXT NOT NULL DEFAULT 'HOSOFFICE_SYNC',
             is_active INTEGER NOT NULL DEFAULT 1,
             created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
           );
           CREATE INDEX IF NOT EXISTS idx_departments_active_name ON departments (is_active, department_name);
           CREATE TABLE IF NOT EXISTS shift_submission_batches (
             id INTEGER PRIMARY KEY AUTOINCREMENT,
             period_ym TEXT NOT NULL,
             department_code TEXT NOT NULL,
             department_name TEXT NOT NULL,
             revision_no INTEGER NOT NULL DEFAULT 1,
             active_submission_slot TEXT NULL,
             idempotency_key TEXT NULL,
             submitted_by_user_id INTEGER NULL,
             submitted_by_person_id TEXT NULL,
             submitted_by_username TEXT NOT NULL,
             file_name TEXT NOT NULL,
             file_sha256 TEXT NOT NULL,
             file_size_bytes INTEGER NOT NULL DEFAULT 0,
             status TEXT NOT NULL,
             processing_status TEXT NOT NULL,
             conflict_policy TEXT NOT NULL DEFAULT 'REPLACE_DATE',
             total_rows INTEGER NOT NULL DEFAULT 0,
             valid_rows INTEGER NOT NULL DEFAULT 0,
             invalid_rows INTEGER NOT NULL DEFAULT 0,
             new_shifts_count INTEGER NOT NULL DEFAULT 0,
             replaced_shifts_count INTEGER NOT NULL DEFAULT 0,
             unchanged_count INTEGER NOT NULL DEFAULT 0,
             protected_count INTEGER NOT NULL DEFAULT 0,
             issue_summary_json TEXT NULL,
             processed_at TEXT NULL,
             submitted_at TEXT NULL,
             confirmed_at TEXT NULL,
             confirmed_by TEXT NULL,
             hr_batch_run_id INTEGER NULL,
             superseded_by_id INTEGER NULL,
             created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
             updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
           );
           CREATE UNIQUE INDEX IF NOT EXISTS uq_ssb_dept_rev ON shift_submission_batches (period_ym, department_code, revision_no);
           CREATE UNIQUE INDEX IF NOT EXISTS uq_ssb_active_slot ON shift_submission_batches (period_ym, department_code, active_submission_slot);
           CREATE UNIQUE INDEX IF NOT EXISTS uq_ssb_idempotency ON shift_submission_batches (idempotency_key);
           CREATE INDEX IF NOT EXISTS idx_ssb_period_status ON shift_submission_batches (period_ym, status, processing_status);
           CREATE INDEX IF NOT EXISTS idx_ssb_dept_period ON shift_submission_batches (department_code, period_ym, created_at);
           INSERT INTO departments (department_code, department_name) VALUES ('IPD1', 'Inpatient Ward 1');
           INSERT INTO shift_submission_batches (period_ym, department_code, department_name, revision_no, submitted_by_username, file_name, file_sha256, status, processing_status)
             VALUES ('2026-12', 'IPD1', 'Inpatient Ward 1', 1, 'keep_user', 'existing_batch.xlsx', 'sha_existing', 'DRAFT_PROCESSED', 'DRAFT_PROCESSED');
         \`);
         db.close();`,
      ],
      sb.cliEnv,
      0
    );

    // 3a. Read-only check detects 008 pending & partiallyApplied, with exactSchemaMatch === false
    const checkPartial = runIsolatedCli('partial-check-only', ['--import', tsxLoaderUrl, migrateCli, '--check-only'], sb.cliEnv, 0);
    const checkPartialObj = JSON.parse(String(checkPartial.stdout || '').trim());
    assert.deepEqual(checkPartialObj.pendingFiles, ['008_department_shift_submissions.sql']);
    assert.equal(checkPartialObj.pendingDetails[0].partiallyApplied, true);
    assert.equal(checkPartialObj.schemaDrift.detected, true);
    assert.deepEqual(checkPartialObj.schemaDrift.exactMatchFiles, []);

    // 3b. Read-only preflight fails with missingTables = shift_submission_items, hr_shift_batch_runs
    const pfPartial = runIsolatedCli('partial-preflight', ['--import', tsxLoaderUrl, preflightCli, '--json'], sb.cliEnv, 1);
    const pfPartialObj = JSON.parse(String(pfPartial.stdout || '').trim());
    assert.equal(pfPartialObj.ok, false);
    assert.deepEqual(pfPartialObj.missingTables.sort(), ['hr_shift_batch_runs', 'shift_submission_items']);

    // 3c. Reconcile MUST refuse fail-closed on partial schema (no blind recording in schema_migrations)
    const recFail = runIsolatedCli('partial-reconcile-blocked', ['--import', tsxLoaderUrl, migrateCli, '--reconcile', '--confirm', '--json'], sb.cliEnv, 1);
    const recFailObj = JSON.parse(String(recFail.stdout || '').trim());
    assert.equal(recFailObj.code, 'RECONCILE_DRIFT_MISMATCH');

    // 3d. Approved recovery completes Migration 008 safely without touching existing data
    const recoverRes = runIsolatedCli(
      'partial-recover',
      ['--import', tsxLoaderUrl, migrateCli, '--approved-migrations=008_department_shift_submissions.sql', '--no-seed', '--json'],
      sb.cliEnv,
      0
    );
    const recoverObj = JSON.parse(String(recoverRes.stdout || '').trim());
    assert.equal(recoverObj.ok, true);
    assert.deepEqual(recoverObj.migrationResult.applied, ['008_department_shift_submissions.sql']);

    // 3e. Post-recovery verification & preflight PASS, and existing rows preserved 100%
    const postVerify = runIsolatedCli('partial-post-verify', ['--import', tsxLoaderUrl, migrateCli, '--verify-schema'], sb.cliEnv, 0);
    const postVerifyObj = JSON.parse(String(postVerify.stdout || '').trim());
    assert.equal(postVerifyObj.ok, true);
    assert.ok(postVerifyObj.appliedVersions.includes('008'));
    assert.deepEqual(postVerifyObj.schemaVerification.missingTables, []);
    assert.deepEqual(postVerifyObj.schemaVerification.missingIndexes, []);

    const postPf = runIsolatedCli('partial-post-preflight', ['--import', tsxLoaderUrl, preflightCli, '--json'], sb.cliEnv, 0);
    assert.equal(JSON.parse(String(postPf.stdout || '').trim()).ok, true);

    const dataCheck = runIsolatedCli(
      'partial-data-preserved',
      [
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const db = new DatabaseSync(${JSON.stringify(sb.dbPath)}, { readOnly: true });
         const u = db.prepare("SELECT username, can_submit_department_shift FROM users WHERE username = 'keep_user'").get();
         const d = db.prepare("SELECT department_code, department_name FROM departments WHERE department_code = 'IPD1'").get();
         const b = db.prepare("SELECT file_name, file_sha256 FROM shift_submission_batches WHERE file_name = 'existing_batch.xlsx'").get();
         console.log(JSON.stringify({ u, d, b }));
         db.close();`,
      ],
      sb.cliEnv,
      0
    );
    const preserved = JSON.parse(String(dataCheck.stdout || '').trim());
    assert.equal(preserved.u.username, 'keep_user');
    assert.equal(preserved.d.department_name, 'Inpatient Ward 1');
    assert.equal(preserved.b.file_sha256, 'sha_existing');
  });

  await t.test('4. Migration 008 Checksum Compatibility: accepts legacy LF/CRLF & new CRLF hashes when disk 008 is authentic, rejects tamper or bogus hash fail-closed', () => {
    const sb = setupIsolatedSandbox(tmpDir, 'checksum-compat');
    const allMigs = fs.readdirSync(repoMigDir).filter((f) => f.endsWith('.sql')).sort();

    runIsolatedCli(
      'checksum-init',
      ['--import', tsxLoaderUrl, migrateCli, `--approved-migrations=${allMigs.join(',')}`, '--no-seed', '--json'],
      sb.cliEnv,
      0
    );

    const setChecksum008 = (hash: string) => {
      runIsolatedCli(
        `set-hash-${hash.slice(0, 8)}`,
        [
          '-e',
          `const { DatabaseSync } = require('node:sqlite');
           const db = new DatabaseSync(${JSON.stringify(sb.dbPath)});
           db.prepare("UPDATE schema_migrations SET checksum = ? WHERE version = '008'").run(${JSON.stringify(hash)});
           db.close();`,
        ],
        sb.cliEnv,
        0
      );
    };

    for (const allowedHash of [LEGACY_008_LF_SHA, LEGACY_008_CRLF_SHA, FIXED_008_CRLF_SHA, FIXED_008_LF_SHA]) {
      setChecksum008(allowedHash);
      const chk = runIsolatedCli(`chk-allowed-${allowedHash.slice(0, 8)}`, ['--import', tsxLoaderUrl, migrateCli, '--check-only'], sb.cliEnv, 0);
      const chkObj = JSON.parse(String(chk.stdout || '').trim());
      assert.deepEqual(chkObj.checksumMismatches, []);
      assert.deepEqual(chkObj.pendingFiles, []);

      const pf = runIsolatedCli(`pf-allowed-${allowedHash.slice(0, 8)}`, ['--import', tsxLoaderUrl, preflightCli, '--json'], sb.cliEnv, 0);
      const pfObj = JSON.parse(String(pf.stdout || '').trim());
      assert.equal(pfObj.ok, true);
      assert.deepEqual(pfObj.pendingMigrations, []);
    }

    // Tampered disk Migration 008 MUST disable legacy bridge and fail closed!
    setChecksum008(LEGACY_008_LF_SHA);
    const tamperedMigsDir = path.join(sb.dir, 'tampered_migs');
    fs.mkdirSync(tamperedMigsDir, { recursive: true });
    for (const mf of allMigs) {
      fs.copyFileSync(path.join(repoMigDir, mf), path.join(tamperedMigsDir, mf));
    }
    fs.appendFileSync(path.join(tamperedMigsDir, '008_department_shift_submissions.sql'), '\n-- tampered\n', 'utf8');
    const chkTamperedDisk = runIsolatedCli(
      'chk-tampered-disk',
      ['--import', tsxLoaderUrl, migrateCli, '--check-only', `--migrations-dir=${tamperedMigsDir}`],
      sb.cliEnv,
      2
    );
    const chkTamperedDiskObj = JSON.parse(String(chkTamperedDisk.stdout || '').trim());
    assert.equal(chkTamperedDiskObj.checksumMismatches.length, 1);

    // Arbitrary bogus DB checksum MUST fail closed even when disk file is authentic!
    setChecksum008('f'.repeat(64));
    const chkBogusDb = runIsolatedCli('chk-bogus-db', ['--import', tsxLoaderUrl, migrateCli, '--check-only'], sb.cliEnv, 2);
    assert.equal(JSON.parse(String(chkBogusDb.stdout || '').trim()).checksumMismatches.length, 1);
    runIsolatedCli('pf-bogus-db', ['--import', tsxLoaderUrl, preflightCli, '--json'], sb.cliEnv, 1);
  });
});
