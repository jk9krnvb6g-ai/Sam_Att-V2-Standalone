import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  parseStrictJsonOutput,
  sanitizeJsonDiagnosticText,
  StrictJsonContractError,
} from '../src/utils/strictJson.ts';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, '..', '..');
const TSX_LOADER_URL = pathToFileURL(path.resolve(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const CLI_MIGRATE_PATH = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-migrate.ts');
const CLI_PREFLIGHT_PATH = path.resolve(REPO_ROOT, 'backend', 'src', 'database', 'cli-preflight.ts');
const REPO_MIGRATIONS_DIR = path.resolve(REPO_ROOT, 'database', 'migrations');

function listFilesRecursive(dirPath: string, ext: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dirPath)) return out;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full, ext));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

function buildIsolatedEnv(envFilePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    const upper = k.toUpperCase();
    if (
      upper.startsWith('SAM_ATT_') ||
      upper.startsWith('HOSOFFICE_') ||
      upper.startsWith('SCANNER_') ||
      upper === 'NODE_ENV' ||
      upper === 'DB_ENGINE' ||
      upper === 'DATABASE_URL' ||
      upper === 'JWT_SECRET' ||
      upper === 'DEMO_MODE_ENABLED'
    ) {
      continue;
    }
    out[k] = v;
  }
  out.NODE_ENV = 'test';
  out.SAM_ATT_TEST_ISOLATION = 'true';
  out.SAM_ATT_ENV_PATH = envFilePath;
  return out;
}

test('Strict JSON Output Contract & Consolidated CI Regression Guard', async (t) => {
  await t.test('1. Valid positive --json CLIs emit strictly one JSON object on stdout with exit 0', () => {
    const tmpDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_json_pos_'));
    try {
      const sqlitePath = path.join(tmpDir, 'sandbox.sqlite');
      const envPath = path.join(tmpDir, '.env');
      fs.writeFileSync(
        envPath,
        [
          'NODE_ENV=test',
          'SAM_ATT_DATA_MODE=REAL',
          'SAM_ATT_DB_ENGINE=sqlite_sandbox',
          `SAM_ATT_SQLITE_PATH=${sqlitePath.replace(/\\/g, '/')}`,
          'JWT_SECRET=strict_json_test_jwt_secret_minimum_32_bytes_ok',
          'SCANNER_INGEST_SHARED_TOKEN=strict_json_scanner_token_ok',
        ].join('\n') + '\n',
        'utf8',
      );
      const childEnv = buildIsolatedEnv(envPath);

      const migRes = spawnSync(
        process.execPath,
        ['--import', TSX_LOADER_URL, CLI_MIGRATE_PATH, `--migrations-dir=${REPO_MIGRATIONS_DIR}`, '--no-seed', '--json'],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' },
      );
      assert.equal(migRes.status, 0, `cli-migrate failed: ${migRes.stderr}`);
      const migJson = parseStrictJsonOutput({
        rawStdout: migRes.stdout,
        exitCode: migRes.status,
        requiredFields: ['ok', 'migrationResult', 'effectiveDatabase'],
        throwOnNonZeroExit: true,
        context: 'cli-migrate-apply',
      });
      assert.equal(migJson.ok, true);

      const chkRes = spawnSync(
        process.execPath,
        ['--import', TSX_LOADER_URL, CLI_MIGRATE_PATH, '--check-only', '--json'],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' },
      );
      assert.equal(chkRes.status, 0, `cli-migrate --check-only failed: ${chkRes.stderr}`);
      const chkJson = parseStrictJsonOutput({
        rawStdout: chkRes.stdout,
        exitCode: chkRes.status,
        requiredFields: ['hasPendingMigrations', 'appliedVersions', 'pendingFiles'],
        throwOnNonZeroExit: true,
        context: 'cli-migrate-check-only',
      });
      assert.equal(chkJson.hasPendingMigrations, false);

      const recRes = spawnSync(
        process.execPath,
        ['--import', TSX_LOADER_URL, CLI_MIGRATE_PATH, '--reconcile', '--confirm', '--json'],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' },
      );
      assert.equal(recRes.status, 0, `cli-migrate --reconcile failed: ${recRes.stderr}`);
      const recJson = parseStrictJsonOutput({
        rawStdout: recRes.stdout,
        exitCode: recRes.status,
        requiredFields: ['ok', 'reconciled', 'skippedAlreadyRecorded'],
        throwOnNonZeroExit: true,
        context: 'cli-migrate-reconcile',
      });
      assert.equal(recJson.ok, true);
      assert.equal(Array.isArray(recJson.reconciled), true);

      const preRes = spawnSync(
        process.execPath,
        ['--import', TSX_LOADER_URL, CLI_PREFLIGHT_PATH, '--json'],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' },
      );
      assert.equal(preRes.status, 0, `cli-preflight --json failed: ${preRes.stderr}`);
      const preJson = parseStrictJsonOutput({
        rawStdout: preRes.stdout,
        exitCode: preRes.status,
        requiredFields: ['ok', 'pendingMigrations', 'existingTablesCount'],
        throwOnNonZeroExit: true,
        context: 'cli-preflight',
      });
      assert.equal(preJson.ok, true);

      // Verify all primary PowerShell -Json CLIs and helpers manage or honor SAM_ATT_JSON_STDOUT_SUPPRESS
      for (const relScript of [
        'scripts/Install.ps1',
        'scripts/Backup.ps1',
        'scripts/Restore.ps1',
        'scripts/Manage.ps1',
        'scripts/Migrate.ps1',
        'scripts/Master_Migrate_SamAtt.ps1',
        'scripts/migration/Backup_Sam_Att.ps1',
      ]) {
        const src = fs.readFileSync(path.join(REPO_ROOT, relScript), 'utf8');
        assert.ok(
          src.includes('Enter-SamAttJsonStdoutSuppression') && src.includes('Exit-SamAttJsonStdoutSuppression'),
          `${relScript} must manage SAM_ATT_JSON_STDOUT_SUPPRESS around -Json mode`,
        );
      }
      for (const relDirectScript of [
        'scripts/Stage_Build_Sam_Att.ps1',
        'scripts/Upgrade_Production_Safe.ps1',
      ]) {
        const src = fs.readFileSync(path.join(REPO_ROOT, relDirectScript), 'utf8');
        assert.ok(
          src.includes('SAM_ATT_JSON_STDOUT_SUPPRESS = "1"') && src.includes('Remove-Item Env:SAM_ATT_JSON_STDOUT_SUPPRESS'),
          `${relDirectScript} must manage and restore SAM_ATT_JSON_STDOUT_SUPPRESS around -Json mode`,
        );
      }
      for (const relHelper of [
        'scripts/migration/Install_Sam_Att.ps1',
        'scripts/migration/HealthCheck_Sam_Att.ps1',
        'scripts/migration/Deploy_Sam_Att.ps1',
        'scripts/migration/Rollback_Sam_Att.ps1',
      ]) {
        const src = fs.readFileSync(path.join(REPO_ROOT, relHelper), 'utf8');
        assert.ok(
          src.includes('Test-SamAttJsonStdoutSuppressed') || src.includes('SAM_ATT_JSON_STDOUT_SUPPRESS'),
          `${relHelper} must gate console output on SAM_ATT_JSON_STDOUT_SUPPRESS`,
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('2. Valid failure JSON payload preserves non-zero exit code & error schema', () => {
    const tmpDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sam_att_json_neg_'));
    try {
      const unreachableEnvPath = path.join(tmpDir, 'unreachable-mysql.env');
      fs.writeFileSync(
        unreachableEnvPath,
        [
          'NODE_ENV=development',
          'SAM_ATT_DATA_MODE=REAL',
          'SAM_ATT_DB_ENGINE=mysql',
          'SAM_ATT_DB_HOST=127.0.0.1',
          'SAM_ATT_DB_PORT=1',
          'SAM_ATT_DB_NAME=sam_att_unreachable',
          'SAM_ATT_DB_USER=tester',
          'SAM_ATT_DB_PASSWORD=TestDbSecretValue999',
          'JWT_SECRET=strict_json_test_jwt_secret_minimum_32_bytes_ok',
          'SCANNER_INGEST_SHARED_TOKEN=strict_json_scanner_token_ok',
        ].join('\n') + '\n',
        'utf8',
      );
      const childEnv = buildIsolatedEnv(unreachableEnvPath);
      childEnv.NODE_ENV = 'development';
      delete childEnv.SAM_ATT_TEST_ISOLATION;
      const failRes = spawnSync(
        process.execPath,
        ['--import', TSX_LOADER_URL, CLI_PREFLIGHT_PATH, '--json'],
        { cwd: REPO_ROOT, env: childEnv, encoding: 'utf8' },
      );
      assert.notEqual(failRes.status, 0, 'Unreachable MySQL preflight must exit non-zero');
      assert.equal(failRes.stdout.includes('TestDbSecretValue999'), false, 'DB secret must be redacted from stdout');
      const parsedCliFail = parseStrictJsonOutput({
        rawStdout: failRes.stdout,
        exitCode: failRes.status,
        requireObject: true,
        requiredFields: ['ok'],
        throwOnNonZeroExit: false,
        context: 'cli-preflight-unreachable-mysql',
      });
      assert.equal(parsedCliFail.ok, false);

      const failPayload = JSON.stringify({
        ok: false,
        errorCode: 'ARTIFACT_SHA256_MISMATCH',
        error: 'SHA-256 verification failed',
      });
      const parsedFail = parseStrictJsonOutput({
        rawStdout: failPayload,
        exitCode: 1,
        requiredFields: ['ok', 'errorCode', 'error'],
        throwOnNonZeroExit: false,
        context: 'neg-json-payload',
      });
      assert.equal(parsedFail.ok, false);
      assert.equal(parsedFail.errorCode, 'ARTIFACT_SHA256_MISMATCH');
      assert.throws(
        () =>
          parseStrictJsonOutput({
            rawStdout: failPayload,
            exitCode: 1,
            throwOnNonZeroExit: true,
            context: 'neg-json-throw',
          }),
        (err: unknown) => err instanceof StrictJsonContractError && err.code === 'NONZERO_EXIT_WITH_JSON',
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('3. Mixed console + JSON stdout fails closed (zero last-line fallback)', () => {
    const mixedSamples = [
      '[Stage_Build] Starting staging...\n{"ok":true}',
      'DEBUG: loaded module\r\n{"ok":true,"mode":"VERIFIED_SELF_CONTAINED"}',
      '{"ok":true}\n[Stage_Build] Complete',
    ];
    for (const sample of mixedSamples) {
      assert.throws(
        () => parseStrictJsonOutput({ rawStdout: sample, exitCode: 0, requireObject: true, context: 'mixed-test' }),
        (err: unknown) => err instanceof StrictJsonContractError && err.code === 'MIXED_STDOUT_WITH_JSON',
      );
    }
  });

  await t.test('4. Multiple JSON documents on stdout fail closed', () => {
    for (const multiDoc of ['{"ok":true}\n{"ok":true}', '{"ok":true}{"ok":false}', '[{"ok":true},{"ok":false}]']) {
      assert.throws(
        () => parseStrictJsonOutput({ rawStdout: multiDoc, exitCode: 0, requireObject: true, context: 'multi-doc' }),
        (err: unknown) => err instanceof StrictJsonContractError,
      );
    }
  });

  await t.test('5. Empty or malformed JSON stdout fails closed', () => {
    assert.throws(
      () => parseStrictJsonOutput({ rawStdout: '   \n\t  ', exitCode: 0, context: 'empty-out' }),
      (err: unknown) => err instanceof StrictJsonContractError && err.code === 'EMPTY_JSON_STDOUT',
    );
    assert.throws(
      () => parseStrictJsonOutput({ rawStdout: '{broken-json}', exitCode: 1, context: 'malformed-out' }),
      (err: unknown) => err instanceof StrictJsonContractError && err.code === 'MALFORMED_JSON_OUTPUT',
    );
    assert.throws(
      () => parseStrictJsonOutput({ rawStdout: 'truncated {broken', exitCode: 1, context: 'truncated-out' }),
      (err: unknown) => err instanceof StrictJsonContractError && err.code === 'MIXED_STDOUT_WITH_JSON',
    );
  });

  await t.test('6. Exit code 0 with { ok: false } fails closed', () => {
    assert.throws(
      () =>
        parseStrictJsonOutput({
          rawStdout: JSON.stringify({ ok: false, errorCode: 'FAKE_GREEN', error: 'precondition failed' }),
          exitCode: 0,
          requireObject: true,
          context: 'zero-exit-ok-false',
        }),
      (err: unknown) => err instanceof StrictJsonContractError && err.code === 'ZERO_EXIT_UNSUCCESSFUL_OPERATION',
    );
  });

  await t.test('7. Secret values are sanitized and never leak in strict JSON diagnostics', () => {
    const rawSecretText =
      '[Stage_Build] JWT_SECRET=SuperJwtSecret999888 SCANNER_INGEST_SHARED_TOKEN=ScanTok777 SAM_ATT_DB_PASSWORD="DbPass$999" Bearer abcdefgh12345678';
    const sanitized = sanitizeJsonDiagnosticText(rawSecretText);
    assert.equal(sanitized.includes('SuperJwtSecret999888'), false);
    assert.equal(sanitized.includes('ScanTok777'), false);
    assert.equal(sanitized.includes('DbPass$999'), false);
    assert.equal(sanitized.includes('abcdefgh12345678'), false);
    assert.throws(
      () => parseStrictJsonOutput({ rawStdout: rawSecretText, exitCode: 1, context: 'secret-leak-check' }),
      (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return (
          !msg.includes('SuperJwtSecret999888') &&
          !msg.includes('ScanTok777') &&
          !msg.includes('DbPass$999') &&
          !msg.includes('abcdefgh12345678')
        );
      },
    );
  });

  await t.test('8. Regression checks: ConvertFrom-SamAttLastJsonLine removed, SQL-01 strict JSON, PS 5.1 ASCII/no-BOM & SubsetScope', () => {
    // 8a. Zero ConvertFrom-SamAttLastJsonLine anywhere in scripts/ or deployment/
    const allPs1Files = [
      ...listFilesRecursive(path.join(REPO_ROOT, 'scripts'), '.ps1'),
      ...listFilesRecursive(path.join(REPO_ROOT, 'deployment'), '.ps1'),
    ];
    assert.ok(allPs1Files.length >= 30, 'Expected at least 30 PowerShell scripts');
    for (const ps1 of allPs1Files) {
      const buf = fs.readFileSync(ps1);
      const rel = path.relative(REPO_ROOT, ps1);
      assert.equal(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, false, `${rel} must not contain UTF-8 BOM`);
      const text = buf.toString('utf8');
      assert.equal(/[^\x00-\x7F]/.test(text), false, `${rel} must remain 7-bit ASCII`);
      assert.equal(
        text.includes('ConvertFrom-SamAttLastJsonLine'),
        false,
        `${rel} must NEVER contain blind ConvertFrom-SamAttLastJsonLine fallback`,
      );
    }

    // 8b. SQL-01 / Full CI #174 regression: Test_Live_Lifecycle_CI.ps1 uses ConvertFrom-SamAttStrictJsonOutput
    const liveCiSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Test_Live_Lifecycle_CI.ps1'), 'utf8');
    assert.ok(
      liveCiSrc.includes('ConvertFrom-SamAttStrictJsonOutput'),
      'Test_Live_Lifecycle_CI.ps1 must use ConvertFrom-SamAttStrictJsonOutput (SQL-01 / Full CI #174)',
    );
    assert.equal(
      liveCiSrc.includes('ConvertFrom-SamAttLastJsonLine'),
      false,
      'Test_Live_Lifecycle_CI.ps1 must not use ConvertFrom-SamAttLastJsonLine',
    );

    // 8c. -SubsetScope partitioning wired between Test_Staging_Contract_And_Live_CI.ps1 & Test_Parallel_CollectAll_CI.ps1
    const stagingLiveCiSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'Test_Staging_Contract_And_Live_CI.ps1'),
      'utf8',
    );
    const parallelCiSrc = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'Test_Parallel_CollectAll_CI.ps1'), 'utf8');
    assert.ok(stagingLiveCiSrc.includes('[string]$SubsetScope = "All"'));
    assert.ok(parallelCiSrc.includes('-SubsetScope $resolvedSubsetScope'));
  });
});
