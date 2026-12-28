/**
 * ============================================================================
 * CLI สำหรับตรวจสอบความพร้อมของฐานข้อมูลแบบ Read-Only 100% (Database Preflight CLI)
 * ไฟล์: backend/src/database/cli-preflight.ts
 * ============================================================================
 * การเรียกใช้:
 *   npm run db:preflight
 *   node --import tsx backend/src/database/cli-preflight.ts [--json]
 *
 * ความปลอดภัย (Phase 2.3):
 * - ทำงานแบบ Read-Only (SELECT เท่านั้น) ห้ามสร้าง แก้ไข หรือลบตาราง/ข้อมูลใดๆ เด็ดขาด
 * - ปกปิดข้อมูลความลับทุกชนิดในผลลัพธ์
 */
import { reloadEnvConfig } from '../config/env.ts';
import { DatabaseUnavailableError, runProductionDatabasePreflightReadOnly, closeDatabaseConnections } from './adapter.ts';
import { redactSecretsFromText } from '../utils/logger.ts';

function buildSanitizedPreflightEnvDiagnostics() {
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
    secretPresence: {
      jwtSecretSet: Boolean(process.env.JWT_SECRET?.trim()),
      dbPasswordSet: Boolean(process.env.SAM_ATT_DB_PASSWORD?.trim()),
      hosofficePasswordSet: Boolean(process.env.HOSOFFICE_DB_PASSWORD?.trim()),
      githubTokenSet: Boolean(process.env.GITHUB_TOKEN?.trim()),
    },
  };
}

async function main(): Promise<void> {
  const jsonOnly = process.argv.includes('--json');
  let exitCode = 1;
  try {
    if (process.env.SAM_ATT_ENV_PATH?.trim()) {
      reloadEnvConfig({ override: false });
    }
    const report = await runProductionDatabasePreflightReadOnly();
    const effectiveEnvironment = buildSanitizedPreflightEnvDiagnostics();
    const enrichedReport = { ...report, effectiveEnvironment };
    const safeReportJson = redactSecretsFromText(JSON.stringify(enrichedReport, null, 2));

    if (jsonOnly) {
      console.log(safeReportJson);
    } else {
      console.log('======================================================================');
      console.log(' Sam_Att V2 Standalone — Read-Only Database Preflight Report');
      console.log('======================================================================');
      console.log(`Status            : ${report.ok ? 'PASS (READ-ONLY VERIFIED)' : 'FAIL'}`);
      console.log(`Engine            : ${report.engine}`);
      console.log(`Target Host/Port  : ${report.host}:${report.port}`);
      console.log(`Expected Database : ${report.expectedDatabase}`);
      console.log(`Connected DB      : ${report.connectedDatabase || 'N/A'}`);
      console.log(`Server Version    : ${report.serverVersion || 'N/A'}`);
      console.log(`Charset/Collation : ${report.characterSet || 'N/A'} / ${report.collation || 'N/A'}`);
      console.log(`Timezone          : ${report.timezone || 'N/A'}`);
      console.log('--- Categorized Readiness ---');
      console.log(`1. DB Connection  : ${report.categories.databaseConnection.status} (${report.categories.databaseConnection.detail})`);
      console.log(`2. Schema State   : ${report.categories.schemaReadiness.status} (${report.categories.schemaReadiness.detail})`);
      console.log(`3. Core App Schema: ${report.categories.coreApplicationReadiness.status} (${report.categories.coreApplicationReadiness.existingCoreTablesCount}/${report.categories.coreApplicationReadiness.expectedTablesCount} tables)`);
      console.log(`4. Optional Integ : ${report.categories.optionalIntegrationReadiness.status} (fingle_scan=${report.categories.optionalIntegrationReadiness.fingleScanTablePresent}, HOSOffice=${report.categories.optionalIntegrationReadiness.hosofficeConfigured}, ScannerExe=${report.categories.optionalIntegrationReadiness.scannerExePresent})`);
      console.log('--- Details ---');
      console.log(`Existing Tables   : ${report.existingTablesCount} (Required Core: ${report.requiredTablesExpected.length})`);
      console.log(`Missing Tables    : ${report.missingTables.length === 0 ? 'NONE' : report.missingTables.join(', ')}`);
      console.log(`Missing Columns   : ${report.missingColumns.length === 0 ? 'NONE' : report.missingColumns.join(', ')}`);
      console.log(`Pending Migrations: ${report.pendingMigrations.length === 0 ? 'NONE' : report.pendingMigrations.join(', ')}`);
      console.log(`Schema Drift      : ${report.schemaDriftDetected ? `DETECTED (${report.driftFiles.join(', ')})` : 'NONE'}`);
      if (report.errors.length > 0) {
        console.error('Errors:');
        for (const err of report.errors) {
          console.error(`  - ${redactSecretsFromText(err)}`);
        }
      }
      console.log('======================================================================');
      console.log(`PREFLIGHT_JSON_RESULT:${ redactSecretsFromText(JSON.stringify(enrichedReport)) }`);
    }

    exitCode = report.ok ? 0 : 1;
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
          : 'CLI_PREFLIGHT_FATAL';
    const effectiveEnvironment = buildSanitizedPreflightEnvDiagnostics();

    console.error(`[Sam_Att DB Preflight Fatal] ${safeMsg}`);
    if (safeInternalDiag) {
      console.error(`[Sam_Att DB Preflight Diagnostic] ${safeInternalDiag}`);
    }
    console.error(`[Sam_Att DB Preflight EffectiveEnv] ${redactSecretsFromText(JSON.stringify(effectiveEnvironment))}`);
    if (jsonOnly) {
      console.log(
        redactSecretsFromText(
          JSON.stringify({
            ok: false,
            error: safeMsg,
            code: errCode,
            internalDiagnosticMessage: safeInternalDiag || null,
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

