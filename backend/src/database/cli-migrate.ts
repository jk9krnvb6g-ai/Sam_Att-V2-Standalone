import path from 'path';
import { loadConfig, reloadEnvConfig } from '../config/env.ts';
import { redactSecretsFromText } from '../utils/logger.ts';
import {
  DatabaseUnavailableError,
  inspectMigrationsDetailedReadOnly,
  reconcileAppliedMigrationsReadOnlyAndRecord,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  closeDatabaseConnections,
} from './adapter.ts';

function parseCsvArg(argv: string[], prefix: string): string[] | undefined {
  const pref = argv.find((a) => a.startsWith(prefix));
  if (!pref) return undefined;
  const raw = pref.slice(prefix.length).trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseStringArg(argv: string[], prefix: string): string | undefined {
  const pref = argv.find((a) => a.startsWith(prefix));
  if (!pref) return undefined;
  const raw = pref.slice(prefix.length).trim();
  return raw ? raw : undefined;
}

function buildSanitizedEffectiveEnvDiagnostics(migrationsDir?: string) {
  const rawEnvPath = process.env.SAM_ATT_ENV_PATH?.trim() || '';
  const rawSqlitePath = process.env.SAM_ATT_SQLITE_PATH?.trim() || '';
  return {
    nodeEnv: process.env.NODE_ENV?.trim() || null,
    dbEngine: process.env.SAM_ATT_DB_ENGINE?.trim() || null,
    dataMode: process.env.SAM_ATT_DATA_MODE?.trim() || null,
    testIsolation: process.env.SAM_ATT_TEST_ISOLATION?.trim() || null,
    envPathPresent: Boolean(rawEnvPath),
    envFilePath: rawEnvPath ? redactSecretsFromText(rawEnvPath) : null,
    sqlitePathSet: Boolean(rawSqlitePath),
    sqlitePath: rawSqlitePath ? redactSecretsFromText(rawSqlitePath) : null,
    migrationsDir: migrationsDir
      ? path.resolve(migrationsDir)
      : path.resolve(process.cwd(), 'database/migrations'),
    secretPresence: {
      jwtSecretSet: Boolean(process.env.JWT_SECRET?.trim()),
      dbPasswordSet: Boolean(process.env.SAM_ATT_DB_PASSWORD?.trim()),
      hosofficePasswordSet: Boolean(process.env.HOSOFFICE_DB_PASSWORD?.trim()),
      githubTokenSet: Boolean(process.env.GITHUB_TOKEN?.trim()),
      ancestrySecretSet: Boolean(process.env.SAM_ATT_ANCESTRY_PROOF_SECRET?.trim()),
      scannerTokenSet: Boolean(process.env.SCANNER_INGEST_SHARED_TOKEN?.trim()),
    },
  };
}

function buildEffectiveDatabaseDiagnostics(migrationsDir?: string) {
  const cfg = loadConfig();
  return {
    engine: cfg.dbEngine,
    dataMode: cfg.dataMode,
    sqlitePath:
      cfg.dbEngine === 'sqlite_sandbox' ? redactSecretsFromText(cfg.samAttDb.sqlitePath) : null,
    envFilePath: process.env.SAM_ATT_ENV_PATH?.trim()
      ? redactSecretsFromText(process.env.SAM_ATT_ENV_PATH.trim())
      : null,
    migrationsDir: migrationsDir
      ? path.resolve(migrationsDir)
      : path.resolve(process.cwd(), 'database/migrations'),
  };
}

function buildEffectiveDatabaseDiagnosticsSafe(migrationsDir?: string) {
  try {
    return buildEffectiveDatabaseDiagnostics(migrationsDir);
  } catch {
    return null;
  }
}

async function runCli(): Promise<number> {
  // Align with backend/src/server.ts HOTFIX #07.6 startup boundary:
  // In automated test mode (NODE_ENV=test / SAM_ATT_TEST_ISOLATION=true), env.ts intentionally skips
  // import-time reload, so standalone CLI entrypoints explicitly load SAM_ATT_ENV_PATH when provided
  // (while preserving override: false so explicit process.env overrides win and UNSAFE_TEST_ENV_PATH stays enforced).
  if (process.env.SAM_ATT_ENV_PATH?.trim()) {
    reloadEnvConfig({ override: false });
  }

  const isCheckOnly = process.argv.includes('--check-only');
  const isVerifySchemaOnly = process.argv.includes('--verify-schema');
  const isReconcile = process.argv.includes('--reconcile');
  const isConfirm = process.argv.includes('--confirm');
  const isNoSeed = process.argv.includes('--no-seed');
  const isJson = process.argv.includes('--json');
  const approvedFiles = parseCsvArg(process.argv, '--approved-migrations=');
  const reconcileFiles = parseCsvArg(process.argv, '--files=');
  const migrationsDir = parseStringArg(process.argv, '--migrations-dir=');
  const effectiveEnvironment = buildSanitizedEffectiveEnvDiagnostics(migrationsDir);
  const effectiveDatabase = buildEffectiveDatabaseDiagnostics(migrationsDir);

  if (isCheckOnly) {
    const detailed = await inspectMigrationsDetailedReadOnly({ migrationsDir });
    console.log(JSON.stringify({ ...detailed, effectiveDatabase, effectiveEnvironment }));
    if (detailed.checksumMismatches.length > 0) {
      return 2;
    }
    return 0;
  }

  if (isVerifySchemaOnly) {
    const detailed = await inspectMigrationsDetailedReadOnly({ migrationsDir });
    console.log(
      JSON.stringify({
        ok:
          detailed.schemaVerification.ok &&
          detailed.checksumMismatches.length === 0 &&
          detailed.pendingFiles.length === 0,
        appliedVersions: detailed.appliedVersions,
        pendingFiles: detailed.pendingFiles,
        checksumMismatches: detailed.checksumMismatches,
        schemaVerification: detailed.schemaVerification,
        schemaDrift: detailed.schemaDrift,
        effectiveDatabase,
        effectiveEnvironment,
      })
    );
    if (
      !detailed.schemaVerification.ok ||
      detailed.checksumMismatches.length > 0 ||
      detailed.pendingFiles.length > 0
    ) {
      return 1;
    }
    return 0;
  }

  if (isReconcile) {
    if (!isConfirm) {
      const preview = await inspectMigrationsDetailedReadOnly({ migrationsDir });
      console.log(
        JSON.stringify({
          mode: 'RECONCILE_DRY_RUN_PREVIEW',
          requiresConfirmFlag: true,
          commandHint: 'npm run db:reconcile -- --confirm',
          pendingFiles: preview.pendingFiles,
          schemaDrift: preview.schemaDrift,
          effectiveDatabase,
          effectiveEnvironment,
        }, null, 2)
      );
      return preview.pendingFiles.length > 0 ? 1 : 0;
    }
    const reconciled = await reconcileAppliedMigrationsReadOnlyAndRecord({
      confirm: true,
      targetFiles: reconcileFiles,
      migrationsDir,
    });
    if (isJson) {
      console.log(JSON.stringify(reconciled));
    } else {
      console.log('[db:reconcile] Completed:', JSON.stringify(reconciled));
    }
    return 0;
  }

  const cfg = loadConfig();
  const result = await runMigrations({
    approvedFiles,
    migrationsDir,
    verifyChecksumStrict: true,
    verifySchemaPostApply: true,
    forceRunInProductionCli: true,
  });
  if (isJson) {
    console.log(JSON.stringify({ ok: true, migrationResult: result, seeded: !isNoSeed, effectiveDatabase, effectiveEnvironment }));
  } else {
    console.log('[db:migrate] Migrations completed:', JSON.stringify(result));
  }

  if (!isNoSeed) {
    await ensureBaselineSystemCatalog({ forceRunInProductionCli: true });

    if (cfg.dataMode === 'DEMO') {
      await seedDemoSyntheticData();
      const { reprocessAttendanceRange } = await import('../modules/attendance/processor.ts');
      const calc = await reprocessAttendanceRange({
        dateFrom: '2026-11-12',
        dateTo: '2026-11-13',
        referenceNowBkk: '2026-11-13 18:00:00',
        actorUsername: 'system_migrate_demo',
      });
      if (!isJson) {
        console.log('[db:migrate] DEMO mode synthetic attendance calculation:', JSON.stringify(calc));
      }
    } else if (!isJson) {
      console.log('[db:migrate] REAL mode active — baseline system catalog ready without synthetic data.');
    }
  }
  return 0;
}

async function main(): Promise<void> {
  let exitCode = 1;
  const migrationsDir = parseStringArg(process.argv, '--migrations-dir=');
  const isJson = process.argv.includes('--json') || process.argv.includes('--check-only') || process.argv.includes('--verify-schema');
  try {
    exitCode = await runCli();
  } catch (err: unknown) {
    const safeMsg = redactSecretsFromText(err instanceof Error ? err.message : String(err));
    const rawInternalDiag =
      err instanceof DatabaseUnavailableError
        ? err.internalDiagnosticMessage
        : err && typeof err === 'object' && 'internalDiagnosticMessage' in err && typeof (err as { internalDiagnosticMessage?: unknown }).internalDiagnosticMessage === 'string'
          ? (err as { internalDiagnosticMessage: string }).internalDiagnosticMessage
          : '';
    const safeInternalDiag = rawInternalDiag ? redactSecretsFromText(rawInternalDiag) : '';
    const errCode =
      err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
        ? (err as { code: string }).code
        : err instanceof Error
          ? err.name
          : 'CLI_MIGRATE_FATAL';
    const effectiveEnvironment = buildSanitizedEffectiveEnvDiagnostics(migrationsDir);
    const effectiveDatabase = buildEffectiveDatabaseDiagnosticsSafe(migrationsDir);

    console.error('[db:migrate] Fatal error:', safeMsg);
    if (safeInternalDiag) {
      console.error('[db:migrate] Diagnostic:', safeInternalDiag);
    }
    console.error('[db:migrate] EffectiveEnv:', redactSecretsFromText(JSON.stringify(effectiveEnvironment)));
    if (isJson) {
      console.log(
        redactSecretsFromText(
          JSON.stringify({
            ok: false,
            error: safeMsg,
            code: errCode,
            internalDiagnosticMessage: safeInternalDiag || null,
            effectiveDatabase,
            effectiveEnvironment,
          })
        )
      );
    }
    exitCode = 1;
  } finally {
    await closeDatabaseConnections();
  }
  process.exitCode = exitCode;
}

void main();

