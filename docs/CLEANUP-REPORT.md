# SAM-DEV V1.4 — Strict Source Tree Simplification & Cleanup Report (`docs/CLEANUP-REPORT.md`)

**Standard:** SAM-DEV V1.4 — Unified Standalone Application Framework  
**Date:** 2026-12-12  
**Suggested Branch:** `refactor/sam-dev-v1.4-cleanup`  
**Base Commit / Final Commit:** `NOT_AVAILABLE_IN_CONTAINER` (AI Studio Linux container workspace contains no `.git` metadata; commit & push must be executed from the GitHub repository clone)  
**Production Deployment:** `NOT_DEPLOYED` (strictly prohibited)

---

## 1. Quantitative Summary (Before vs. After)

| Metric | Pre-Cleanup Baseline | After Cleanup #01 | After Strict Simplification (Final) | Total Delta vs. Baseline |
| :--- | :---: | :---: | :---: | :---: |
| **Root Directory Files** | `68` | `44` | **`15`** | `-53` files (`-77.9%`) |
| **Total Repository Files** *(excl. `node_modules/`, `dist/`, `.git/`, `.aistudio/`)* | `363` | `318` | **`253`** | `-110` files (`-30.3%`) |
| **Documentation Files (`Docs/` + `docs/` + root `.md`)** | `38` | `38` | **`13`** *(single lowercase `docs/`)* | `-25` files (`-65.8%`) |
| **Duplicate Script Directories (`BAT/`, `PowerShell/`, `Service/`)** | `3` directories | `3` directories | **`0`** *(removed / consolidated)* | `-3` duplicate trees |
| **`public/` Assets** | `18` (`1,609,736` B) | `1` (`5,430` B) | **`1`** (`5,430` B) | `-17` dead files (`-1.60 MB`) |
| **Total Source/Asset Size** *(excl. `node_modules/`, `dist/`, `.git/`)* | `20,068,961` B | `~18,165,000` B | **`17,631,968` B** | `-2.44 MB` (`-12.1%`) |
| **Direct npm Packages (`package.json`)** | `20` | `17` | **`17`** | `-3` unused packages |
| **Installed npm Tree (`package-lock.json`)** | `199` packages | `146` packages | **`146`** packages | `-53` packages (`0` vulnerabilities) |
| **Windows NTFS Case-Insensitive Collisions** | `0` | `0` | **`0`** | Verified clean |
| **Automated Tests Passing** | `346` app + `25` CI (`371`) | `346` app + `25` CI (`371`) | **`346` app + `25` CI (`371`)** | `0` tests removed, `0` failed |

---

## 2. Final Root Directory (15 Essential Files Only)

1. `.env.example` — Environment template (no secrets)
2. `.gitattributes` — Binary rules for `ScannerReader/` & `ScannerTimeCli/` + `/docs/** text eol=lf`
3. `.gitignore` — Hardened runtime, secret, backup, and build exclusions
4. `.nvmrc` — Target Node.js runtime version
5. `application-manifest.json` — SAM-DEV V1.4 application identity & lifecycle descriptor
6. `approved-releases.json` — Production release allowlist (`"autoUpdate": false`, untouched)
7. `CHANGELOG.md` — Authoritative release & hotfix history
8. `index.html` — Vite frontend entry HTML
9. `metadata.json` — AI Studio application metadata
10. `package.json` — Node/Vite/TypeScript manifest (`"version": "2.0.0"`, untouched)
11. `package-lock.json` — Synchronized npm lockfile (`0` vulnerabilities)
12. `README.md` — Project overview & canonical SAM-DEV V1.4 entry points
13. `server.ts` — Express + Vite unified application entry point
14. `tsconfig.json` — TypeScript strict compiler configuration
15. `vite.config.ts` — Vite & Tailwind CSS v4 build configuration

---

## 3. Deleted, Consolidated & Moved Files

### A. Deleted Duplicate Directories & Wrapper Scripts (Strict Simplification Pass)
- **`BAT/` (7 files) & 7 root `*_Sam_Att.bat` + `deployment/Deploy_Sam_Att.bat` (15 files):** Replaced by single PowerShell lifecycle interface under `scripts/`.
- **`PowerShell/` (12 files):** Duplicate wrapper layer removed; zero duplicated parameter wrappers remain.
- **`Service/` directory:** Moved `Service/ServiceConfiguration/winsw-sam-att.template.xml` -> `Config/winsw-sam-att.template.xml` and removed empty `Service/` tree.
- **Obsolete Phase-1 Stubs & Replaced Root Scripts (7 files):** Removed `scripts/backup.ps1`, `scripts/deploy-test.ps1`, `scripts/health-check.ps1`, `scripts/install-windows.ps1`, `scripts/restore-test.ps1`, `Restart_Sam_Att.ps1` (consolidated into `scripts/Manage.ps1`), and `Uninstall_Sam_Att.ps1` (consolidated into `scripts/Uninstall.ps1`).
- **Unused Lockfile (1 file):** Removed `bun.lock` (npm + `package-lock.json` is the single package manager source of truth).
- **Redundant Documentation (`Docs/` -> lowercase `docs/`, 25 files removed):** Replaced uppercase `Docs/` and root `HOTFIX_24_CONSOLIDATION_REPORT.md` / `SAM_DEV_V1_3_COMPLIANCE.md` with 13 canonical UTF-8 (no BOM) LF-only files in `docs/` (`ARCHITECTURE.md`, `BACKUP-RESTORE.md`, `CLEANUP-REPORT.md`, `CONFIGURATION.md`, `IMPLEMENTATION-STATUS.md`, `INSTALLATION.md`, `MIGRATION.md`, `SAM-DEV-V1.4.md`, `SCANNER_TIME_MANAGEMENT.md`, `SECURITY.md`, `TEST-REPORT.md`, `UPDATE.md`, `api.openapi.yaml`).

### B. Earlier Cleanup #01 Removals (Preserved)
- **Dead AI Studio Artifacts (`public/assets/aistudio/` — 17 files, `1.60 MB`):** Removed unreferenced screenshots and paste files (`public/favicon.ico` preserved).
- **Unused npm Packages (3 direct / 53 transitive):** Removed `@google/genai`, `motion`, and `autoprefixer`.
- **Dead Imports / Unused Variables (8 files):** Cleaned across `backend/src/` and `frontend/src/`.

### C. Moved Scripts (Single Source of Truth)
- **9 Canonical SAM-DEV V1.4 Lifecycle Scripts -> `scripts/`:** `Install.ps1`, `Configure.ps1`, `Manage.ps1`, `Update.ps1`, `Backup.ps1`, `Restore.ps1`, `Migrate.ps1`, `HealthCheck.ps1`, `Uninstall.ps1`.
- **9 Legacy CI & Historical Rollback Compatibility Scripts -> `scripts/migration/`:** `Install_Sam_Att.ps1`, `Update_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Reconcile_BackupMetadata_Sam_Att.ps1`, `Check_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`.

---

## 4. Remaining Legacy Compatibility Components & Justification

| Component | Location | Why Retained |
| :--- | :--- | :--- |
| Legacy V1.3 Lifecycle & Recovery Engines (9 scripts) | `scripts/migration/*_Sam_Att.ps1` | Required for backwards-compatible upgrade/rollback of existing HF24 production Windows servers, metadata reconciliation (`Reconcile_BackupMetadata_Sam_Att.ps1`), and active GitHub Windows CI upgrade/rollback harnesses (`Test_Windows_Upgrade_CI.ps1`, `Test_Reconcile_Recovery_CI.ps1`). Isolated out of root into `scripts/migration/`. |
| Application-Only Deployment Engine | `deployment/Deploy_Sam_Att.ps1` | Actively invoked by `backend/src/modules/deployment/githubUpdateCenter.ts` and audited by HF24/HF23/V1.2/V1.3 test suites as the bounded non-DB application deployment script. |
| Scanner Binaries & Manifest | `ScannerReader/`, `ScannerTimeCli/` | Protected native x86 `.NET 10` hardware integration (`ScannerSyncCli.exe` SHA-256 `40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2` unchanged). |
| Database Migrations `001`–`007` | `database/migrations/` | Protected schema baseline with verified checksums; zero schema modifications. |

---

## 5. Final Directory Structure

```text
Sam_Att-V2-Standalone/
|-- (15 essential root config & entry files)
|-- .github/workflows/ci.yml
|-- Config/
|   |-- application.config.example.json
|   `-- winsw-sam-att.template.xml
|-- ScannerReader/              (27 protected x86 hardware & SDK files)
|-- ScannerTimeCli/             (2 protected .NET 10 source files)
|-- backend/                    (96 source & test files)
|-- database/                   (10 schema & migration files 001-007)
|-- deployment/                 (Deploy_Sam_Att.ps1, README.md)
|-- docs/                       (13 canonical UTF-8 no-BOM LF-only files)
|-- frontend/                   (50 React/TypeScript UI files)
|-- public/                     (favicon.ico)
|-- scripts/
|   |-- Install.ps1, Configure.ps1, Manage.ps1, Update.ps1
|   |-- Backup.ps1, Restore.ps1, Migrate.ps1, HealthCheck.ps1, Uninstall.ps1
|   |-- BootstrapRuntime.ps1, RootResolver.ps1, LifecycleLock.ps1, ReleaseIdentity.ps1
|   |-- Stage_Build_Sam_Att.ps1, UpdateWorker.ps1, Register_UpdateWorker.ps1
|   |-- Generate_ScannerTimeCli_Manifest.ps1, Test_Workflow_PowerShell_Ast.ps1
|   |-- Test_Windows_Upgrade_CI.ps1, Build_Verify_Release_CI.ps1, Build_SamDev_V14_Package_CI.ps1
|   `-- migration/              (9 isolated legacy upgrade/rollback/reconciliation scripts)
`-- tests/ci/                   (repository-ci-compliance.test.ts, Test_Reconcile_Recovery_CI.ps1)
```

---

## 6. Verification Results & Environment Status

| Check | Status | Notes |
| :--- | :---: | :--- |
| TypeScript Typecheck (`npm run typecheck`) | `PASS` | `tsc --noEmit` — 0 errors |
| Production Build (`npm run build`) | `PASS` | Vite built `dist/` cleanly |
| CI Compliance & Case-Collision Suite (`npm run test:ci`) | `PASS` | `25/25` passed (`0` failed); enforces single lowercase `docs/`, zero `Docs/`/`BAT/`/`PowerShell/`/`Service/`, UTF-8/LF |
| Full Application Test Suite (`npm test`) | `PASS` | `346/346` passed (`0` failed, `0` skipped) across 80 suites |
| PowerShell 7-bit ASCII & No-BOM Check | `PASS` | All 31 `.ps1` files verified strictly 7-bit ASCII without UTF-8 BOM |
| `ScannerSyncCli.exe` SHA-256 Integrity | `PASS` | `40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2` unchanged |
| Git Branch Creation, Clean Checkout & Windows CI (`#115+`) | `NOT_RUN` | Linux container lacks `.git` metadata and GitHub Actions Windows runner |
| Live Windows PowerShell 5.1, WinSW Install, Live `ScannerTimeCli` x86 & Live MariaDB | `NOT_RUN` | Requires target Windows Server / Windows CI runner |
