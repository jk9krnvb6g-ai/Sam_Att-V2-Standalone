import { loadConfig } from '../config/env.ts';
import {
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

async function runCli(): Promise<number> {
  const isCheckOnly = process.argv.includes('--check-only');
  const isVerifySchemaOnly = process.argv.includes('--verify-schema');
  const isReconcile = process.argv.includes('--reconcile');
  const isConfirm = process.argv.includes('--confirm');
  const isNoSeed = process.argv.includes('--no-seed');
  const isJson = process.argv.includes('--json');
  const approvedFiles = parseCsvArg(process.argv, '--approved-migrations=');
  const reconcileFiles = parseCsvArg(process.argv, '--files=');
  const migrationsDir = parseStringArg(process.argv, '--migrations-dir=');

  if (isCheckOnly) {
    const detailed = await inspectMigrationsDetailedReadOnly({ migrationsDir });
    console.log(JSON.stringify(detailed));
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
        }, null, 2)
      );
      return preview.pendingFiles.length > 0 ? 1 : 0;
    }
    const reconciled = await reconcileAppliedMigrationsReadOnlyAndRecord({
      confirm: true,
      targetFiles: reconcileFiles,
      migrationsDir,
    });
    console.log('[db:reconcile] Completed:', JSON.stringify(reconciled));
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
    console.log(JSON.stringify({ ok: true, migrationResult: result, seeded: !isNoSeed }));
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
  try {
    exitCode = await runCli();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[db:migrate] Fatal error:', msg);
    exitCode = 1;
  } finally {
    await closeDatabaseConnections();
  }
  process.exitCode = exitCode;
}

void main();
