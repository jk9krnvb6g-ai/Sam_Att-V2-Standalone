# Legacy Multi-Root to SAM-DEV V1.4 Migration Guide

**Standard:** SAM-DEV V1.4 (`ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD`)

---

## 1. Background

Prior standalone deployments separated files across multiple root directories and external folders (for example legacy application roots, `Deployments`, `Backups`, and `Installers` directories).  
`Migrate.ps1` and `migrationEngine.ts` consolidate those deployments into a single self-contained `<ApplicationRoot>` **non-destructively** (`COPY -> CONFIGURE -> REGISTER -> START`).

> **NON-DESTRUCTIVE GUARANTEE:** Migration NEVER deletes, truncates, or drops legacy folders or legacy databases. Legacy directories remain untouched as a cold rollback reference until the administrator decommissions them manually after verification.

---

## 2. Step 1 — Read-Only Legacy Discovery

Run discovery first to see detected legacy folders without making any system changes:

```powershell
.\Migrate.ps1 -DiscoverOnly
```

Or inspect live in the Web Console under **System Management Console -> Migration** (`GET /api/Sam_Att/management/migration/status` and `POST /api/Sam_Att/management/migration/plan`).

What discovery checks:
- Current active `<ApplicationRoot>` and 12-folder inventory
- Candidate legacy roots on local volumes (`DiscoverLegacy`)
- Existing Windows Service / Scheduled Task registrations
- Single-instance MariaDB safety warning when legacy and new services point to the same database instance

---

## 3. Step 2 — Non-Destructive Legacy Copy (`-Mode LegacyToUnified`)

To copy legacy configs, certificates, backups, uploads, and logs into the unified `<ApplicationRoot>`:

```powershell
# 1. Dry-run preview (no files copied)
.\Migrate.ps1 -Mode LegacyToUnified -LegacyRoot "D:\Legacy\Sam_Att" -TargetRoot "D:\Apps\Sam_Att"

# 2. Execute non-destructive copy
.\Migrate.ps1 -Mode LegacyToUnified -LegacyRoot "D:\Legacy\Sam_Att" -TargetRoot "D:\Apps\Sam_Att" -Execute
```

### Cutover Checklist Before Starting New Service
1. **Stop Legacy Service First** (`Stop-Service` on the legacy Windows Service / IIS site / PM2 task) so **only one backend + automation worker** writes to MariaDB or polls ZKTeco scanners.
2. Verify `<TargetRoot>\Config\.env.production` holds valid DB credentials (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`) and `JWT_SECRET`.
3. Register unified service and validate:
   ```powershell
   .\Configure.ps1 -RegisterService
   .\Manage.ps1 -Action Start
   .\HealthCheck.ps1 -Mode Full
   ```
4. Keep the legacy folder read-only during a 7–14 day burn-in window before manual archival.

---

## 4. Step 3 — Cross-Server Portability (`ServerExport` / `ServerImport`)

When moving `SAM_ATT V2 Standalone` to a new Windows Server:

1. **On Source Server:**
   ```powershell
   .\Migrate.ps1 -Mode ServerExport -ExportDir "E:\Transfer\SamAttBundle" -Execute
   ```
   Generates an encrypted Full Backup (`.zip.enc` + `.sha256`), exported non-secret `application.config.json`, and migration manifest.
2. **Transfer `Certs\backup-archive.key` and `.env.production` separately** using secure admin transport.
3. **On Target Server:**
   ```powershell
   .\Install.ps1 -TargetRoot "D:\Apps\Sam_Att"
   .\Migrate.ps1 -Mode ServerImport -ImportDir "E:\Transfer\SamAttBundle" -TargetRoot "D:\Apps\Sam_Att" -Execute
   .\Restore.ps1 -ArchivePath "D:\Apps\Sam_Att\Backup\Full\<exported>.zip.enc" -RestoreMode Full -ConfirmRestore
   .\HealthCheck.ps1 -Mode Full
   ```

---

## 5. Existing Windows Server Upgrade & Cutover Safety Rules

Consolidated from `MIGRATION_CUTOVER.md` and `UPGRADE_EXISTING_WINDOWS_SERVER.md`:

- **Pre-Upgrade Backup Mandatory:** Always capture a full Application + Database backup (`.\Backup.ps1 -BackupType Full` or `.\Backup_Sam_Att.ps1`) and verify its `.sha256` before starting any in-place upgrade or cutover.
- **Scanner Standby First (`SCANNER_AUTO_SCHEDULER_ENABLED=false`):** Keep the target server in Scanner Standby Mode while the previous server is still polling scanners. Enable `SCANNER_AUTO_SCHEDULER_ENABLED=true` only after stopping the old server's scanner service and verifying database connectivity (`npm run db:preflight`).
- **Database Schema & Immutability Guard:** Never run `DROP`, `TRUNCATE`, or destructive schema resets; preserve migrations `001`–`007`, `raw_scans` immutability, Period Lock, and historical attendance records.
- **Rollback Plan:** If health checks fail after cutover, stop `SamAttV2Standalone`, revert via `.\Rollback_Sam_Att.ps1` (or restore the pre-cutover snapshot), and verify `/api/Sam_Att/health/ready` before re-opening user traffic.

