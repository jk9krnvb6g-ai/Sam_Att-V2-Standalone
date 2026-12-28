import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
const TSX_LOADER_URL = pathToFileURL(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const CLI_MIGRATE_PATH = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
const CLI_PREFLIGHT_PATH = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');
const REPO_MIGRATIONS_DIR = path.resolve(REPO_ROOT, 'database', 'migrations');

const CLEAR_PREFIXES = ['SAM_ATT_', 'HOSOFFICE_', 'SCANNER_'];
const CLEAR_EXACT_KEYS = new Set([
  'node_env',
  'db_engine',
  'database_url',
  'demo_mode_enabled',
  'jwt_secret',
  'github_token',
  'dotenv_config_path',
  'npm_config_omit',
]);

function buildIsolatedChildEnv(
  baseContaminatedEnv: Record<string, string | undefined>,
  overrides: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {};
  const overrideLower = new Set(Object.keys(overrides).map((k) => k.toLowerCase()));

  for (const [rawKey, rawVal] of Object.entries(baseContaminatedEnv)) {
    if (rawVal === undefined) continue;
    const lower = rawKey.toLowerCase();
    if (overrideLower.has(lower)) continue;
    if (CLEAR_EXACT_KEYS.has(lower)) continue;
    if (CLEAR_PREFIXES.some((pref) => rawKey.toUpperCase().startsWith(pref))) continue;
    result[rawKey] = rawVal;
  }

  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) {
      result[k] = v;
    }
  }
  return result;
}

function parseJsonLines(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
        try {
          return JSON.parse(lines[i]) as Record<string, unknown>;
        } catch {
          // continue scanning
        }
      }
    }
  }
  return null;
}

function runNodeCli(
  cliPath: string,
  args: string[],
  env: Record<string, string>,
  cwd = REPO_ROOT
) {
  const proc = spawnSync(process.execPath, ['--import', TSX_LOADER_URL, cliPath, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 30000,
  });
  const stdout = proc.stdout || '';
  const stderr = proc.stderr || '';
  return {
    status: proc.status,
    stdout,
    stderr,
    json: parseJsonLines(stdout) || parseJsonLines(stderr),
  };
}

function seedAndVerifySchema(
  fixtureDir: string,
  contaminatedEnv: Record<string, string | undefined>,
  schemaTarget: '007' | '008',
  secretTokensToRedact: string[] = []
) {
  const cfgDir = path.join(fixtureDir, 'Config');
  const dataDir = path.join(fixtureDir, 'Data');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const sqlitePath = path.join(dataDir, schemaTarget === '007' ? 'pending007.sqlite' : 'dry7n.sqlite');
  const sqlitePosix = sqlitePath.replace(/\\/g, '/');
  const envFilePath = path.join(cfgDir, '.env');
  const ephemeralJwt = `ephemeral_gate7n_test_jwt_${schemaTarget}_minimum_32_bytes_ok`;

  fs.writeFileSync(
    envFilePath,
    [
      'NODE_ENV=development',
      'SAM_ATT_DB_ENGINE=sqlite_sandbox',
      'SAM_ATT_DATA_MODE=REAL',
      `SAM_ATT_SQLITE_PATH=${sqlitePosix}`,
      `JWT_SECRET=${ephemeralJwt}`,
      '',
    ].join('\n'),
    'utf8'
  );

  const allMigFiles = fs
    .readdirSync(REPO_MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let applyMigDir = REPO_MIGRATIONS_DIR;
  let approvedFiles = allMigFiles;

  if (schemaTarget === '007') {
    applyMigDir = path.join(fixtureDir, 'mig_001_007');
    fs.mkdirSync(applyMigDir, { recursive: true });
    approvedFiles = allMigFiles.filter((f) => !f.startsWith('008_'));
    for (const mf of approvedFiles) {
      fs.copyFileSync(path.join(REPO_MIGRATIONS_DIR, mf), path.join(applyMigDir, mf));
    }
  }

  const childEnv = buildIsolatedChildEnv(contaminatedEnv, {
    NODE_ENV: 'test',
    SAM_ATT_DB_ENGINE: 'sqlite_sandbox',
    SAM_ATT_DATA_MODE: 'REAL',
    SAM_ATT_SQLITE_PATH: sqlitePosix,
    SAM_ATT_ENV_PATH: envFilePath,
    SAM_ATT_TEST_ISOLATION: 'true',
    JWT_SECRET: ephemeralJwt,
  });

  const seedRes = runNodeCli(
    CLI_MIGRATE_PATH,
    [
      `--migrations-dir=${applyMigDir}`,
      `--approved-migrations=${approvedFiles.join(',')}`,
      '--no-seed',
      '--json',
    ],
    childEnv
  );
  assert.equal(seedRes.status, 0, `Seed ${schemaTarget} failed: ${seedRes.stderr}\n${seedRes.stdout}`);
  assert.equal(seedRes.json?.ok, true);
  assert.equal(fs.existsSync(sqlitePath), true, `Expected SQLite file ${sqlitePath}`);

  const checkRes = runNodeCli(
    CLI_MIGRATE_PATH,
    ['--check-only', `--migrations-dir=${REPO_MIGRATIONS_DIR}`, '--json'],
    childEnv
  );
  assert.equal(checkRes.status, 0, `Post-seed --check-only failed: ${checkRes.stderr}`);
  const checkJson = checkRes.json as {
    appliedVersions: string[];
    pendingFiles: string[];
    checksumMismatches: unknown[];
    effectiveDatabase: { engine: string; dataMode: string; sqlitePath: string };
  };
  assert.equal(checkJson.effectiveDatabase.engine, 'sqlite_sandbox');
  assert.equal(checkJson.effectiveDatabase.dataMode, 'REAL');
  assert.equal(path.resolve(checkJson.effectiveDatabase.sqlitePath), path.resolve(sqlitePath));
  assert.deepEqual(checkJson.checksumMismatches, []);

  if (schemaTarget === '007') {
    assert.ok(checkJson.appliedVersions.includes('007'));
    assert.ok(!checkJson.appliedVersions.includes('008'));
    assert.deepEqual(checkJson.pendingFiles, ['008_department_shift_submissions.sql']);
  } else {
    assert.ok(checkJson.appliedVersions.includes('008'));
    assert.deepEqual(checkJson.pendingFiles, []);

    const preRes = runNodeCli(CLI_PREFLIGHT_PATH, ['--json'], childEnv);
    assert.equal(preRes.status, 0, `Post-seed cli-preflight failed: ${preRes.stderr}\n${preRes.stdout}`);
    assert.equal(preRes.json?.ok, true);
  }

  // Verify real SQLite schema tables & zero synthetic seed rows
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => String((r as { name: string }).name));
    assert.ok(tables.includes('schema_migrations'));
    assert.ok(tables.includes('users'));
    assert.ok(tables.includes('personnel'));
    assert.ok(tables.includes('shifts'));
    assert.ok(tables.includes('work_schedule_policies'));
    if (schemaTarget === '008') {
      assert.ok(tables.includes('departments'));
      assert.ok(tables.includes('shift_submission_batches'));
    } else {
      assert.ok(!tables.includes('departments'));
      assert.ok(!tables.includes('shift_submission_batches'));
    }
    const personnelCount = Number((db.prepare('SELECT COUNT(*) AS cnt FROM personnel').get() as { cnt: number }).cnt);
    assert.equal(personnelCount, 0, 'REAL + --no-seed must not populate synthetic personnel');
  } finally {
    db.close();
  }

  const combinedText = `${seedRes.stdout}\n${seedRes.stderr}\n${checkRes.stdout}\n${checkRes.stderr}`;
  for (const tok of [ephemeralJwt, ...secretTokensToRedact]) {
    assert.equal(combinedText.includes(tok), false, `Output must NEVER leak secret token '${tok}'`);
  }

  return { sqlitePath, envFilePath };
}

test('Gate 7n V1.0.10 Contaminated Environment Matrix (Cases A..L) & Diagnostic Secret Safety', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sam-att-v1010-matrix-'));
  const decoySqlite = path.join(tmpRoot, 'decoy_should_not_exist.sqlite');
  const superSecretJwt = 'super_secret_jwt_value_that_must_never_leak_012345';
  const superSecretDbPwd = 'Super#Prod$DbPassword_MustNotLeak99!';
  const superSecretHosPwd = 'HosOffice#SecretPassword_987!';

  try {
    // Case B pre-check: Confirm un-isolated NODE_ENV=production fails closed with sanitized internalDiagnosticMessage (and zero secret leakage)
    const unisolatedDir = path.join(tmpRoot, 'case_unisolated_prod');
    fs.mkdirSync(path.join(unisolatedDir, 'Config'), { recursive: true });
    fs.mkdirSync(path.join(unisolatedDir, 'Data'), { recursive: true });
    const unisoSqlite = path.join(unisolatedDir, 'Data', 'uniso.sqlite').replace(/\\/g, '/');
    const unisoEnvFile = path.join(unisolatedDir, 'Config', '.env');
    fs.writeFileSync(
      unisoEnvFile,
      [
        'NODE_ENV=development',
        'SAM_ATT_DB_ENGINE=sqlite_sandbox',
        'SAM_ATT_DATA_MODE=REAL',
        `SAM_ATT_SQLITE_PATH=${unisoSqlite}`,
        `JWT_SECRET=${superSecretJwt}`,
        '',
      ].join('\n'),
      'utf8'
    );
    const failProdRes = runNodeCli(
      CLI_MIGRATE_PATH,
      ['--no-seed', '--json'],
      {
        ...process.env,
        NODE_ENV: 'production',
        SAM_ATT_ENV_PATH: unisoEnvFile,
        SAM_ATT_TEST_ISOLATION: 'true',
        JWT_SECRET: superSecretJwt,
        SAM_ATT_DB_PASSWORD: superSecretDbPwd,
        HOSOFFICE_DB_PASSWORD: superSecretHosPwd,
      }
    );
    assert.equal(failProdRes.status, 1, 'Un-isolated NODE_ENV=production must fail closed');
    assert.equal(failProdRes.json?.ok, false);
    assert.equal(failProdRes.json?.code, 'DB_UNAVAILABLE');
    assert.match(String(failProdRes.json?.internalDiagnosticMessage || ''), /REAL_MODE_SQLITE_FALLBACK_FORBIDDEN/);
    assert.equal((failProdRes.json?.effectiveEnvironment as { nodeEnv?: string })?.nodeEnv, 'production');
    const unisoLogText = `${failProdRes.stdout}\n${failProdRes.stderr}`;
    assert.match(unisoLogText, /\[db:migrate\] Diagnostic: .*REAL_MODE_SQLITE_FALLBACK_FORBIDDEN/);
    assert.match(unisoLogText, /\[db:migrate\] EffectiveEnv:/);
    for (const leakedTok of [superSecretJwt, superSecretDbPwd, superSecretHosPwd]) {
      assert.equal(unisoLogText.includes(leakedTok), false, 'Fatal diagnostic logs must NEVER leak secrets');
    }

    // Matrix Cases A..G under contaminated parent env shapes
    const matrixCases: Array<{ name: string; env: Record<string, string | undefined>; target: '007' | '008' }> = [
      { name: 'CaseA_CleanEnv', env: { PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP }, target: '008' },
      { name: 'CaseB_NodeEnvProduction', env: { ...process.env, NODE_ENV: 'production', npm_config_omit: 'dev' }, target: '008' },
      { name: 'CaseC_DbEngineMysql', env: { ...process.env, SAM_ATT_DB_ENGINE: 'mysql', DB_ENGINE: 'mysql' }, target: '008' },
      { name: 'CaseD_DataModeDemo', env: { ...process.env, SAM_ATT_DATA_MODE: 'DEMO', DEMO_MODE_ENABLED: 'true' }, target: '008' },
      { name: 'CaseE_WrongSqlitePath', env: { ...process.env, SAM_ATT_SQLITE_PATH: decoySqlite }, target: '008' },
      {
        name: 'CaseF_MysqlHosofficeContamination',
        env: {
          ...process.env,
          SAM_ATT_DB_HOST: '10.99.99.99',
          SAM_ATT_DB_USER: 'prod_user',
          SAM_ATT_DB_PASSWORD: superSecretDbPwd,
          HOSOFFICE_DB_HOST: '10.88.88.88',
          HOSOFFICE_DB_PASSWORD: superSecretHosPwd,
          SCANNER_MYSQL_CONNECTION_STRING: `mysql://root:${superSecretDbPwd}@10.77.77.77/scan`,
          JWT_SECRET: superSecretJwt,
        },
        target: '008',
      },
      {
        name: 'CaseG_MixedCaseWindowsKeys',
        env: {
          ...process.env,
          node_env: 'production',
          Sam_Att_Db_Engine: 'mysql',
          Sam_Att_Data_Mode: 'DEMO',
          sam_att_sqlite_path: decoySqlite,
          Sam_Att_Test_Isolation: '0',
        },
        target: '008',
      },
      { name: 'CaseH_Schema007Pending', env: { ...process.env, NODE_ENV: 'production', SAM_ATT_DB_ENGINE: 'mysql' }, target: '007' },
      { name: 'CaseI_PostFailureEnv', env: { ...process.env, NODE_ENV: 'production', SAM_ATT_AUTO_MIGRATE: 'true', npm_config_omit: 'dev' }, target: '008' },
    ];

    for (const mc of matrixCases) {
      const caseDir = path.join(tmpRoot, mc.name);
      seedAndVerifySchema(caseDir, mc.env, mc.target, [superSecretJwt, superSecretDbPwd, superSecretHosPwd]);
    }
    assert.equal(fs.existsSync(decoySqlite), false, 'Case E/G wrong SAM_ATT_SQLITE_PATH must never be created or mutated');

    // Case J: Parent process environment integrity after exception simulation
    const parentSnapshotBefore = JSON.stringify(process.env);
    try {
      const isolatedCtxEnv = buildIsolatedChildEnv({ ...process.env, NODE_ENV: 'production' }, {
        NODE_ENV: 'development',
        SAM_ATT_DB_ENGINE: 'sqlite_sandbox',
      });
      assert.equal(isolatedCtxEnv.NODE_ENV, 'development');
      throw new Error('SIMULATED_CASE_J_FAILURE');
    } catch (e) {
      assert.match((e as Error).message, /SIMULATED_CASE_J_FAILURE/);
    }
    assert.equal(JSON.stringify(process.env), parentSnapshotBefore, 'Case J parent env must remain byte-for-byte intact');

    // Case K: Repeated Full-Harness stage transition simulation (3 consecutive iterations)
    for (let iter = 1; iter <= 3; iter++) {
      const simulatedOuterProdShell = {
        ...process.env,
        NODE_ENV: 'production',
        npm_config_omit: 'dev',
        NPM_CONFIG_OMIT: 'dev',
        SAM_ATT_DB_ENGINE: 'mysql',
        SAM_ATT_DATA_MODE: 'DEMO',
        SAM_ATT_SQLITE_PATH: decoySqlite,
        SAM_ATT_DB_PASSWORD: superSecretDbPwd,
      };
      const iterDir = path.join(tmpRoot, `CaseK_Iter${iter}`);
      const seeded008 = seedAndVerifySchema(path.join(iterDir, 's008'), simulatedOuterProdShell, '008', [superSecretJwt, superSecretDbPwd]);
      seedAndVerifySchema(path.join(iterDir, 's007'), simulatedOuterProdShell, '007', [superSecretJwt, superSecretDbPwd]);

      // Case L: Extracted package read-only verification under same contaminated outer shell (omitting explicit SAM_ATT_DB_ENGINE/SAM_ATT_SQLITE_PATH so Config\.env resolves them)
      // Mode L1: Test isolation active (NODE_ENV=test + SAM_ATT_TEST_ISOLATION=true)
      const pkgEnv = buildIsolatedChildEnv(simulatedOuterProdShell, {
        NODE_ENV: 'test',
        SAM_ATT_ENV_PATH: seeded008.envFilePath,
        SAM_ATT_TEST_ISOLATION: 'true',
      });
      const extMigCheck = runNodeCli(CLI_MIGRATE_PATH, ['--check-only', '--json'], pkgEnv);
      assert.equal(extMigCheck.status, 0, `Case L1 iter ${iter} extracted check failed: ${extMigCheck.stderr}`);
      assert.equal((extMigCheck.json?.effectiveDatabase as { engine: string })?.engine, 'sqlite_sandbox');
      assert.equal(
        path.resolve((extMigCheck.json?.effectiveDatabase as { sqlitePath: string })?.sqlitePath),
        path.resolve(seeded008.sqlitePath)
      );
      const extPreCheck = runNodeCli(CLI_PREFLIGHT_PATH, ['--json'], pkgEnv);
      assert.equal(extPreCheck.status, 0, `Case L1 iter ${iter} preflight failed: ${extPreCheck.stderr}`);
      assert.equal(extPreCheck.json?.ok, true);

      // Mode L2: Upgrade_Production_Safe Invoke-SamAttNodeCliWithEnv parity (scrubs NODE_ENV & SAM_ATT_* so Config\.env sets NODE_ENV=development + sqlite_sandbox)
      const prodCliSimEnv = buildIsolatedChildEnv(simulatedOuterProdShell, {
        SAM_ATT_ENV_PATH: seeded008.envFilePath,
      });
      const prodSimMigCheck = runNodeCli(CLI_MIGRATE_PATH, ['--check-only', '--json'], prodCliSimEnv);
      assert.equal(prodSimMigCheck.status, 0, `Case L2 iter ${iter} Upgrade_Production_Safe parity check failed: ${prodSimMigCheck.stderr}`);
      assert.equal((prodSimMigCheck.json?.effectiveDatabase as { engine: string })?.engine, 'sqlite_sandbox');
      const prodSimPreCheck = runNodeCli(CLI_PREFLIGHT_PATH, ['--json'], prodCliSimEnv);
      assert.equal(prodSimPreCheck.status, 0, `Case L2 iter ${iter} preflight failed: ${prodSimPreCheck.stderr}`);
      assert.equal(prodSimPreCheck.json?.ok, true);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
