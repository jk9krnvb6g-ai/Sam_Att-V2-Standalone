import { loadConfig } from '../config/env.ts';
import {
  inspectMigrationsDetailedReadOnly,
  reconcileAppliedMigrationsReadOnlyAndRecord,
  runMigrations,
  ensureBaselineSystemCatalog,
  seedDemoSyntheticData,
  closeDatabaseConnections,
} from './adapter.ts';
import { reprocessAttendanceRange } from '../modules/attendance/processor.ts';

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

async function main() {
  const isCheckOnly = process.argv.includes('--check-only');
  const isVerifySchemaOnly = process.argv.includes('--verify-schema');
  const isReconcile = process.argv.includes('--reconcile');
  const isConfirm = process.argv.includes('--confirm');
  const approvedFiles = parseCsvArg(process.argv, '--approved-migrations=');
  const reconcileFiles = parseCsvArg(process.argv, '--files=');

  if (isCheckOnly) {
    const detailed = await inspectMigrationsDetailedReadOnly();
    console.log(JSON.stringify(detailed));
    await closeDatabaseConnections();
    if (detailed.checksumMismatches.length > 0) {
      process.exit(2);
    }
    process.exit(0);
  }

  if (isVerifySchemaOnly) {
    const detailed = await inspectMigrationsDetailedReadOnly();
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
    await closeDatabaseConnections();
    if (
      !detailed.schemaVerification.ok ||
      detailed.checksumMismatches.length > 0 ||
      detailed.pendingFiles.length > 0
    ) {
      process.exit(1);
    }
    process.exit(0);
  }

  if (isReconcile) {
    if (!isConfirm) {
      const preview = await inspectMigrationsDetailedReadOnly();
      console.log(
        JSON.stringify({
          mode: 'RECONCILE_DRY_RUN_PREVIEW',
          requiresConfirmFlag: true,
          commandHint: 'npm run db:reconcile -- --confirm',
          pendingFiles: preview.pendingFiles,
          schemaDrift: preview.schemaDrift,
        }, null, 2)
      );
      await closeDatabaseConnections();
      process.exit(preview.pendingFiles.length > 0 ? 1 : 0);
    }
    const reconciled = await reconcileAppliedMigrationsReadOnlyAndRecord({
      confirm: true,
      targetFiles: reconcileFiles,
    });
    console.log('[db:reconcile] Completed:', JSON.stringify(reconciled));
    await closeDatabaseConnections();
    process.exit(0);
  }

  const cfg = loadConfig();
  const result = await runMigrations({
    approvedFiles,
    verifyChecksumStrict: true,
    verifySchemaPostApply: true,
    forceRunInProductionCli: true,
  });
  console.log('[db:migrate] Migrations completed:', JSON.stringify(result));
  await ensureBaselineSystemCatalog({ forceRunInProductionCli: true });

  if (cfg.dataMode === 'DEMO') {
    await seedDemoSyntheticData();
    const calc = await reprocessAttendanceRange({
      dateFrom: '2026-11-12',
      dateTo: '2026-11-13',
      referenceNowBkk: '2026-11-13 18:00:00',
      actorUsername: 'system_migrate_demo',
    });
    console.log('[db:migrate] DEMO mode synthetic attendance calculation:', JSON.stringify(calc));
  } else {
    console.log('[db:migrate] REAL mode active — baseline system catalog ready without synthetic data.');
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('[db:migrate] Fatal error:', msg);
  process.exit(1);
});

