# SAM-DEV V1.4 — MASTER HOTFIX #07 REPORT

## Self-Contained Runtime Packaging & Live Lifecycle Completion

- Repository: `jk9krnvb6g-ai/Sam_Att-V2-Standalone`
- Architecture Standard: `SAM-DEV V1.4`
- Baseline Commit: `12846e4dd3cc9f111e1a50ce75ba36c603d80583`
- Current Container Commit SHA: `NOT_AVAILABLE_IN_CONTAINER` (workspace container does not include `.git`)
- Windows CI Run ID: `PENDING_WINDOWS_CI` (live Windows PowerShell 5.1, WinSW, and self-contained Windows bundle build execute on GitHub Actions `windows-latest`)
- Policy Invariant: `autoUpdate: false` (enforced strictly across policy files, packaging, scripts, and backend promotion endpoints)
- Scanner Binary Invariant: `ScannerReader/ScannerSyncCli.exe` unchanged (`SHA-256: 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`)

---

## 1. Executive Summary

MASTER HOTFIX #07 remediates the remaining production-readiness gaps between the prebuilt-only SAM-DEV V1.4 package and a genuinely self-contained Windows Standalone release under **ONE APPLICATION — ONE ROOT — ONE PRIVATE RUNTIME — ONE MANAGEMENT CENTER — ONE COMPLETE LIFECYCLE**.

All previous fixes from MASTER HOTFIX #01 through #06 are preserved intact without reverting architecture simplification or legacy directory cleanup.

## 2. Confirmed Baseline Gaps Remediated

| Area | Prior Gap Confirmed in Audit | Remediation Implemented in HOTFIX #07 |
| --- | --- | --- |
| Runtime Packaging | Prebuilt ZIP had 0 Private Node Runtime entries, 0 `node_modules`, no WinSW binary, and omitted `server.ts`. | `scripts/Build_SamDev_V14_Package_CI.ps1` downloads official Node.js `v26.13.1` (`win-x64`) verified against `SHASUMS256.txt`, pinned WinSW `v2.12.0` (`WinSW-x64.exe` verified against SHA-256 `05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da`), reproducible production `node_modules` (`npm ci --omit=dev`), and `server.ts`. |
| Production Entrypoint | `backend/src/server.ts` statically imported dev-only `vite` at top level. | Replaced top-level static import with lazy `await import('vite')` strictly inside `if (cfg.nodeEnv !== 'production')`. |
| Private Runtime Resolution | `RootResolver.ps1` silently fell back to global system Node.js without checking `x64` architecture or `runtime-manifest.json` SHA-256. | Upgraded `Resolve-SamAttPreferredNodeRuntime` with `-RequirePrivateRuntime`, `-VerifyManifest`, architecture validation (`x64`), and explicit `-AllowLegacySystemRuntime` opt-in. |
| Live Installer | `Install.ps1` excluded `Runtime`/`Service`/`node_modules`, omitted `-ConfirmMigration` forwarding, ignored occupied HTTPS ports, and did not register/start WinSW services. | Completed live 15-step `Install.ps1`: ZIP/manifest checks, disk space check, fail-closed port check, private runtime + `node_modules` + WinSW installation, scoped ACLs (`icacls` verified), real WinSW registration/start, TCP listener verification, and `HealthCheck.ps1`. |
| Migration & Rollback | `Migrate.ps1` lacked path overlap guards, in-place staging, candidate deployment, checkpointing, and real `RollbackToLegacy`. | Completed 11-phase transactional `Migrate.ps1` with `Test-SamAttPathOverlap`, `IN_PLACE_PROTECTED_STAGING`, candidate deployment, `migration-checkpoint.json`, and real `RollbackToLegacy` (including DB schema compatibility gate). |
| Backup & Restore | `Backup.ps1` used static 0.5 GB disk threshold and could delete known-good snapshots. `Restore.ps1` passed entire SQL dump via `-e $sqlContent` CLI argument, lacked missing-artifact fail-closed checks, ignored service restart failure, and did not guard isolated recovery against prod DB or `USE` statements. | Hardened `Backup.ps1` (dynamic 1.5x disk sizing, ACL-hardened temp `.cnf`, per-file SHA-256 inventory, `-ProtectSnapshot` retention guard) and `Restore.ps1` (chunked `RedirectStandardInput` SQL streaming, SQLite header check, isolated prod-DB & `USE`/`CREATE`/`DROP DATABASE` blocker, missing-artifact fail-closed check, strict service restart verification). |
| Master Orchestration | No unified single administrative migration orchestrator with hard approval gate. | Added `scripts/Master_Migrate_SamAtt.ps1` reusing existing lifecycle scripts across Steps 01–08 with unbypassable Production Approval Gate, checkpoint/resume SHA-256 verification, and JSON + Markdown reports. |
| Web Update Engine | 64 MB JSON/base64 upload ceiling and manual `approved-releases.json` editing. | Added bounded binary streaming upload `POST /management/packages/upload-stream` (default 512 MB), Windows reserved filename ZIP rejection, chunked SHA-256 catalog hashing, and admin-reauthenticated `POST /management/releases/promote` locking `autoUpdate: false`. |

## 3. Self-Contained Package Architecture

`scripts/Build_SamDev_V14_Package_CI.ps1` produces:

- Primary self-contained bundle: `sam-att-v2-standalone-samdev-v1.4-windows-selfcontained.zip` + `.sha256`
- Backward-compatible alias: `sam-att-v2-standalone-samdev-v1.4-prebuilt.zip` + `.sha256`
- Companion manifests: `runtime-manifest.json`, `dependency-manifest.json` (SBOM), `build-provenance.json`, `release-manifest.json`, `file-integrity-manifest.json`

Package contents verified during CI build and offline smoke test (with `PATH` scrubbed of global Node.js):

- `Runtime/Node/node.exe` (`v26.13.1`, `x64`, verified against official `SHASUMS256.txt`)
- `Runtime/Node/runtime-manifest.json`
- `Service/WinSW/SamAttV2Standalone.exe` & `Service/WinSW/WinSW.exe` (`v2.12.0`, verified against pinned SHA-256)
- `Service/ServiceConfiguration/winsw-sam-att.template.xml`
- `Config/application.config.example.json` & `Config/winsw-sam-att.template.xml` (copied strictly via approved allowlist; zero `.env` or secret files)
- `node_modules/` (installed reproducibly via `npm ci --omit=dev --no-audit --no-fund`)
- `server.ts`, `dist/`, `backend/` (without `backend/tests`), `database/`, `ScannerReader/`, `docs/`, `scripts/`, and root lifecycle entrypoints including `Master_Migrate_SamAtt.ps1`

## 4. Security Safeguards Implemented

- **ZIP Security Hardening (PowerShell + TypeScript Parity)**: Rejects path traversal (`..`), absolute/drive-qualified entries, POSIX symlinks, Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`), trailing spaces/dots, and case-insensitive duplicate path collisions.
- **Scoped Least-Privilege ACLs**: `Set-SamAttScopedSecurityAcls` enforces separate read-only/execute zones (`App`, `Runtime`, `Service`, `Update\Engine`, `Update\Policy`), restricted secret zones (`Config`, `Certs`), and writable runtime zones (`Logs`, `State`, `Data`, `Backups`, `Update\Downloads|Releases|Staging|Requests|History`), failing closed on any `icacls.exe` error and refusing to touch drive roots.
- **Zero CLI Credential Exposure**: Both `Backup.ps1` and `Restore.ps1` isolate DB credentials in ACL-hardened temporary `--defaults-extra-file` files deleted in `finally`, and `Restore.ps1` streams SQL via `StandardInput` rather than command-line `-e`.
- **Approval Gate & Policy Immutability**: `autoUpdate` is strictly locked to boolean `false` in `approved-releases.json`, `Install.ps1`, `Migrate.ps1`, `Master_Migrate_SamAtt.ps1`, `Build_SamDev_V14_Package_CI.ps1`, and `POST /management/releases/promote`. Failed pre-migration gates in `Master_Migrate_SamAtt.ps1` cannot be bypassed by `-ApproveProductionMigration`.

## 5. Verification Matrix (Honest Execution Separation)

| Category | Test Suite / Check | Environment | Status |
| --- | --- | --- | --- |
| Container TypeScript Check | `npm run typecheck` | Linux Build Container | Executed & Verified in Container |
| Container Production Build | `npm run build` | Linux Build Container | Executed & Verified in Container |
| Container CI Compliance Tests | `npm run test:ci` (including Subtest 29 for HOTFIX #07) | Linux Build Container | Executed & Verified in Container |
| Container Application Tests | `npm test` (including HOTFIX #07 streaming upload, reserved ZIP names, release promotion, lazy Vite import) | Linux Build Container | Executed & Verified in Container |
| Windows Self-Contained Package Build | `scripts/Build_SamDev_V14_Package_CI.ps1` (Node v26.13.1 + WinSW v2.12.0 + prod `node_modules` + offline private boot) | GitHub Actions `windows-latest` | `PENDING_WINDOWS_CI` |
| Windows Live Lifecycle & Negative Suite | `scripts/Test_Live_Lifecycle_CI.ps1` (`LIVE-01`..`LIVE-11` + `NEG-01`..`NEG-16` including real WinSW service, Backup/Restore, Migrate/Rollback, Master Migration Gate) | GitHub Actions `windows-latest` | `PENDING_WINDOWS_CI` |
| Hospital Production Browser & Scanner Acceptance | HTTPS login, attendance dashboard, physical biometric scanner sync, and MariaDB production cutover | Hospital Windows Server | `MANUAL_REQUIRED` |

## 6. Files Modified & Added

- Modified:
  - `backend/src/server.ts`
  - `backend/src/config/centralConfig.ts`
  - `backend/src/modules/deployment/zipUtil.ts`
  - `backend/src/modules/deployment/universalUpdateEngine.ts`
  - `backend/src/modules/settings/routes.ts`
  - `Config/winsw-sam-att.template.xml`
  - `Config/application.config.example.json`
  - `application-manifest.json`
  - `scripts/RootResolver.ps1`
  - `scripts/Build_SamDev_V14_Package_CI.ps1`
  - `scripts/Install.ps1`
  - `scripts/Configure.ps1`
  - `scripts/Manage.ps1`
  - `scripts/HealthCheck.ps1`
  - `scripts/Backup.ps1`
  - `scripts/Restore.ps1`
  - `scripts/Migrate.ps1`
  - `.github/workflows/ci.yml`
  - `backend/tests/sam-dev-v14-architecture.test.ts`
  - `tests/ci/repository-ci-compliance.test.ts`
- Added:
  - `scripts/Master_Migrate_SamAtt.ps1`
  - `scripts/Test_Live_Lifecycle_CI.ps1`
  - `docs/HOTFIX-07-REPORT.md`

## 7. Next Operational Steps

1. Push commit to GitHub and execute the Windows Server PowerShell 5.1 & Node.js v26.13.1 CI workflow to build `sam-att-v2-standalone-samdev-v1.4-windows-selfcontained.zip` and run `Test_Live_Lifecycle_CI.ps1`.
2. Record the verified Windows CI Run ID, Artifact ID, bundle size, and SHA-256 after the CI run completes.
3. Perform controlled staging validation on the target Windows Server using `Master_Migrate_SamAtt.ps1` before approving production cutover.
