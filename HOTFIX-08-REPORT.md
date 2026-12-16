# MASTER HOTFIX #08 — WEB UPDATE CENTER PRODUCTION ENABLEMENT REPORT

- **Project**: Sam_Att V2 Standalone
- **Architecture Standard**: SAM-DEV V1.4
- **Application Version**: 2.0.0
- **Production Baseline**: CI #131 (`3eccaabda31de32068ec5523e5a9865b6737f9ad`)
- **Hotfix Scope**: WEB UPDATE CENTER ONLY (Feature Freeze Preserved)
- **Verification Gate Status**: **`PENDING_WINDOWS_CI`** (Do NOT declare Production Ready / Web Update Ready until Windows Server CI passes on target Windows PowerShell 5.1 runner)

---

## 1. Executive Summary

Master Hotfix #08 resolves the seven verified production readiness gaps in the **Sam_Att V2 Standalone Web Update Center** under **SAM-DEV V1.4** without introducing any duplicate update engine, without modifying core hospital runtime modules, and while preserving **strict fail-closed defaults**:

- `autoUpdate = false` remains unconditionally locked across backend policy validation, ZIP package inspection, `Register_UpdateWorker.ps1`, and `UpdateWorker.ps1`.
- `SAM_ATT_WEB_UPDATE_ENABLED = false` remains the default after Fresh Install, Repair Install, Migration, and Update; explicit Administrator enablement is required on the Windows Server host.
- `Update\Engine` is now automatically populated during Install, Repair, Migration, and Self-Contained Packaging (`UpdateWorker.ps1`, `Register_UpdateWorker.ps1`, lifecycle helper scripts, and isolated `verifier\cli-stage.ts` + `tsx`).
- `Update\Policy\approved-releases.json` is resolved consistently by both PowerShell scripts and the Node.js backend, with least-privilege read-only ACLs for `NT AUTHORITY\NETWORK SERVICE`.
- `Register_UpdateWorker.ps1` has been modernized to SAM-DEV V1.4 with `-Action Register | Repair | Verify | Unregister`, dynamic `-ApplicationRoot`, SID-based least-privilege ACLs, absolute Windows PowerShell 5.1 host path, Private Node.js Runtime binding, and fail-closed Security Boundary Audit.
- Worker status reporting (`getUpdateWorkerHeartbeatStatus` and `evaluateDeploymentReadiness`) is now strictly truthful: it never reports `workerOnline: true` or `STANDBY_ON_DEMAND` as ready when worker files are missing, the Scheduled Task is unregistered, or the heartbeat is missing/stale.
- MariaDB/MySQL dump tool resolution supports explicit executable paths (`SAM_ATT_DB_DUMP_PATH` / `database.dumpExecutablePath` / `-DumpExecutablePath`), never downloads binaries automatically, and fails closed with actionable remediation when absent from `PATH`.

> **Honest Gate Notice**: Code changes and Linux Node.js automated tests are verified locally in this container, while live Windows Server 2025 / PowerShell 5.1 / Task Scheduler / SID NTFS ACL execution (`HF08-01` through `HF08-07` in `scripts/Test_Live_Lifecycle_CI.ps1`) remains **`PENDING_WINDOWS_CI`**.

---

## 2. Scope Freeze Confirmation

The following core production boundaries were **strictly preserved without modification**:

- Login & Authentication Engine: UNCHANGED
- Attendance Processing Engine: UNCHANGED
- Scanner Engine (`x86` ScannerSyncCli & Scheduler): UNCHANGED
- Automation Engine: UNCHANGED
- MariaDB Database Schema & Migrations: UNCHANGED
- Application Identity (`sam-att-v2-standalone`), Windows Service Name (`SamAttV2Standalone`), Default HTTPS Port (`4101`), Private Node.js Runtime (`v26.13.1 x64`), WinSW (`v2.12.0`): UNCHANGED
- Frontend Page Architecture / Layout / Design System: UNCHANGED
- Automated-test env loading guard in `backend/src/config/env.ts` (HOTFIX #07.6): UNCHANGED

---

## 3. Root Causes Confirmed

| # | Production Finding | Root Cause Location | Resolution in HOTFIX #08 |
|---|---|---|---|
| 1 | `Update\Engine` empty after Install/Migrate | `scripts/Install.ps1`, `scripts/Migrate.ps1`, `scripts/RootResolver.ps1`, `scripts/Build_SamDev_V14_Package_CI.ps1` did not deploy worker/verifier files into `<ApplicationRoot>\Update\Engine` | Added `Sync-SamAttUpdateEngineFiles` in `RootResolver.ps1`, called by `Install.ps1` (Fresh/Repair) and `Migrate.ps1`, and verified required worker/verifier files in `Build_SamDev_V14_Package_CI.ps1`. |
| 2 | Backend resolved policy path incorrectly (`DeploymentsDir\approved-releases.json` instead of `Update\Policy\approved-releases.json`) | `backend/src/modules/deployment/releasePolicy.ts` (`resolveApprovedReleasesPolicyPath`) | Updated `resolveApprovedReleasesPolicyPath` to check `SAM_ATT_APPROVED_RELEASES_FILE` -> `SAM_ATT_UPDATE_POLICY_DIR` -> `<UpdateDir>\Policy\approved-releases.json` -> legacy fallback while preserving backward compatibility. |
| 3 | `Register_UpdateWorker.ps1` stuck on SAM-DEV V1.2 multi-root (`D:\Deployments\Sam_Att\worker`), name-based ACLs, unqualified `powershell.exe`, no `Register/Repair/Verify/Unregister` | `scripts/Register_UpdateWorker.ps1` | Rewrote to SAM-DEV V1.4 unified `<ApplicationRoot>`, SID-based ACLs (`Resolve-SamAttAclPrincipalSid`, `(OI)(CI)(RX,W)`), `Test-SamAttWorkerSecurityBoundary`, absolute `$PSHOME\powershell.exe`, Private `Runtime\Node\node.exe`, and `State\worker-registration.json`. |
| 4 | Worker status falsely reported `workerOnline: true` (`STANDBY_ON_DEMAND`) even with empty `Update\Engine`, no Scheduled Task, and no heartbeat | `backend/src/modules/deployment/releasePolicy.ts` (`getUpdateWorkerHeartbeatStatus`) & `backend/src/modules/deployment/githubUpdateCenter.ts` (`evaluateDeploymentReadiness`) | Replaced fake `STANDBY_ON_DEMAND` online fallback with real filesystem & registration evidence (`WORKER_FILES_MISSING`, `WORKER_TASK_NOT_REGISTERED`, `WORKER_HEARTBEAT_MISSING`, `WORKER_HEARTBEAT_STALE`, `WORKER_SECURITY_BOUNDARY_FAILED`). |
| 5 | MariaDB/MySQL dump executables not in Production `PATH` caused opaque backup failure | `scripts/Backup.ps1`, `scripts/RootResolver.ps1`, `backend/src/config/centralConfig.ts`, `backend/src/modules/deployment/backupStatus.ts` | Added `Resolve-SamAttDatabaseToolPath` (PS) and `inspectDatabaseDumpToolAvailability` (Node) supporting `-DumpExecutablePath` / `SAM_ATT_DB_DUMP_PATH` / `database.dumpExecutablePath` / `PATH`, failing closed without auto-download. |
| 6 | Manual ZIP Upload / Local Package needed unified controlled worker execution path | `scripts/UpdateWorker.ps1`, `backend/src/modules/deployment/universalUpdateEngine.ts`, `backend/src/modules/settings/routes.ts` | Added verified approved ZIP staging + mandatory pre-update backup in `UpdateWorker.ps1`, embedded `autoUpdate=true` rejection in `universalUpdateEngine.ts`, and worker online guard on `/management/packages/request-install`. |
| 7 | `resolveSnapshotRootDir` and readiness `BACKUP_AND_ISOLATION` defaulted to `C:\SamAttDeploySnapshots` instead of unified `<ApplicationRoot>\Backups` | `backend/src/modules/deployment/jobStore.ts`, `backend/src/modules/deployment/githubUpdateCenter.ts` | Updated both to resolve unified `<ApplicationRoot>\Backups` first when `SAM_ATT_ROOT` / unified layout is active. |

---

## 4. Files Changed

### PowerShell & Configuration
- `scripts/RootResolver.ps1`: Unified `Update\Engine`, `Update\state`, `State\worker-registration.json`, `State\worker_heartbeat.json` path helpers; SID-based `(OI)(CI)(RX,W)` least-privilege ACLs; `Resolve-SamAttDatabaseToolPath`; `Sync-SamAttUpdateEngineFiles`; `Test-SamAttWorkerSecurityBoundary`.
- `scripts/Install.ps1`: Invokes `Sync-SamAttUpdateEngineFiles` during Fresh/Repair install while keeping Scheduled Task unregistered and `SAM_ATT_WEB_UPDATE_ENABLED=false`.
- `scripts/Migrate.ps1`: Invokes `Sync-SamAttUpdateEngineFiles` during `LegacyToUnified` cutover.
- `scripts/Backup.ps1`: Resolves MariaDB/MySQL dump tool via `Resolve-SamAttDatabaseToolPath` with `-DumpExecutablePath`, `SAM_ATT_DB_DUMP_PATH`, and `Config\application.config.json`; fails closed with actionable guidance if absent.
- `scripts/Register_UpdateWorker.ps1`: Full SAM-DEV V1.4 lifecycle (`Register`, `Repair`, `Verify`, `Unregister`), SID ACLs, Security Boundary Audit, absolute PS 5.1 host, Private Node Runtime binding, `State\worker-registration.json`.
- `scripts/UpdateWorker.ps1`: Added `-SingleRun`, unified SAM-DEV V1.4 paths, PS 5.1 strict syntax (`New-Object System.Text.UTF8Encoding($false)`), Private Node Runtime preference, unified verified ZIP package staging + mandatory pre-update backup, `Update\History` recording, and dual heartbeat mirroring (`State\worker_heartbeat.json` + `Update\state\worker_heartbeat.json`).
- `scripts/Build_SamDev_V14_Package_CI.ps1`: Added `scripts\Register_UpdateWorker.ps1` to AST/ASCII gate and required worker/verifier artifacts in self-contained package verification.
- `scripts/Test_Live_Lifecycle_CI.ps1`: Added `HF08-01` through `HF08-07` live Windows lifecycle & negative security tests with Scheduled Task cleanup in `finally`.
- `.env.example` & `Config/application.config.example.json`: Documented `SAM_ATT_DB_DUMP_PATH`, `SAM_ATT_DB_CLIENT_PATH`, `SAM_ATT_WEB_UPDATE_ENABLED=false`, and `database.dumpExecutablePath` / `clientExecutablePath`.

### Backend (Node.js / TypeScript)
- `backend/src/config/centralConfig.ts`: Added `database.dumpExecutablePath` and `database.clientExecutablePath`.
- `backend/src/modules/deployment/releasePolicy.ts`: Fixed `resolveApprovedReleasesPolicyPath` for unified `Update\Policy\approved-releases.json`; upgraded `resolveWorkerHeartbeatPath` and `getUpdateWorkerHeartbeatStatus` to report truthful worker evidence (`OFFLINE` when files/task/heartbeat missing or security boundary failed).
- `backend/src/modules/deployment/jobStore.ts`: Updated `resolveSnapshotRootDir` to prefer unified `<ApplicationRoot>\Backups`.
- `backend/src/modules/deployment/backupStatus.ts`: Added `dumpToolConfigured`, `dumpToolAvailable`, `dumpToolPath`, `dumpToolSource`, and Thai fail-closed remediation guidance.
- `backend/src/modules/deployment/universalUpdateEngine.ts`: Rejected any embedded `approved-releases.json` setting `autoUpdate=true`; added SAM-DEV V1.4 package completeness advisories.
- `backend/src/modules/deployment/githubUpdateCenter.ts`: Aligned `DEPLOY_ENVIRONMENT` and `BACKUP_AND_ISOLATION` with unified root; added explicit `APPROVED_RELEASE_POLICY` readiness check; enforced truthful `UPDATE_WORKER_STATUS` gating in Windows/Production.
- `backend/src/modules/settings/routes.ts`: Hardened `POST /management/releases/promote` to return HTTP 403 `POLICY_READ_ONLY_FOR_WEB_SERVICE` when least-privilege ACLs block writes; added truthful worker online guard on `POST /management/packages/request-install`.
- `backend/tests/hotfix-08-web-update-enablement.test.ts`: Added isolated unit & static contract test suite covering all HOTFIX #08 requirements.

---

## 5. Unified Path Contract (`<ApplicationRoot>`, e.g. `D:\WebApps\Sam_Att`)

| Zone | Relative Path | Purpose | Service Account (`NETWORK SERVICE`) NTFS Right (SID-Based) |
|---|---|---|---|
| Application Code | `App\` | Active compiled application + `release-manifest.json` | Read & Execute (`RX`) |
| Private Runtime | `Runtime\Node\` | Bundled Node.js `v26.13.1 x64` | Read & Execute (`RX`) |
| Service Wrapper | `Service\` | WinSW `v2.12.0` executable & XML | Read & Execute (`RX`) |
| Configuration | `Config\` | `.env` & `application.config.json` | Read (`R`) |
| TLS & Backup Keys | `Certs\` | TLS cert/key & backup archive key | Read (`R`) |
| Update Engine | `Update\Engine\` | `UpdateWorker.ps1`, `Register_UpdateWorker.ps1`, helper scripts, `verifier\` | **NO ACCESS** (SYSTEM + Administrators Full Control ONLY) |
| Update Policy | `Update\Policy\` | `approved-releases.json`, `release-trust.key`, detached `.trust.json` | Read (`R`) — **Read-Only for Web Service** |
| Update Staging | `Update\Staging\` | Isolated verified release extraction/build | **NO ACCESS** (SYSTEM + Administrators Full Control ONLY) |
| Update Downloads | `Update\Downloads\` | Manual ZIP uploads & local packages | Modify (`M`) |
| Queue Pending | `Update\Requests\pending\` | Web-submitted signed requests | **Create-Only `(OI)(CI)(RX,W)`** (no Delete / no ChangePermissions) |
| Queue Processing | `Update\Requests\processing\` | Worker-claimed active requests | **NO ACCESS** (SYSTEM + Administrators Full Control ONLY) |
| Queue Processed/Rejected/Ledger | `Update\Requests\{processed,rejected,ledger}\` | Worker audit trail & replay ledger | Read (`R`) |
| Update State & History | `Update\state\`, `Update\History\` | Heartbeat mirror, deploy jobs, history logs | `state` / `deploy_jobs` Read (`R`); `web_submissions` Modify (`M`); `History` Read (`RX`) |
| Runtime State & Heartbeat | `State\` | `worker_heartbeat.json`, `worker-registration.json`, `lifecycle.lock` | Modify (`M`) |
| Backups | `Backups\` | Pre-update snapshots, `Full\`, `Application\`, `Database\` | Modify (`M`) |

---

## 6. Update Worker Registration & Security Design

`scripts\Register_UpdateWorker.ps1` enforces the following fail-closed controls:

1. **Modes**: `-Action Register | Repair | Verify | Unregister`, plus `-DryRun` and `-Json`.
2. **Dynamic Root & Spaces**: Resolves `-ApplicationRoot` dynamically (no hardcoded `D:\Deployments\Sam_Att\worker`), safely quoting all arguments for paths containing spaces.
3. **Absolute Host & Private Runtime**: Task action binds explicitly to `Join-Path $PSHOME "powershell.exe"` (`-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "<ApplicationRoot>\Update\Engine\UpdateWorker.ps1" -ApplicationRoot "<ApplicationRoot>" -ServiceName "<ServiceName>" -SingleRun`) and validates `<ApplicationRoot>\Runtime\Node\node.exe`.
4. **SID-Based Least-Privilege ACLs**: Uses `Resolve-SamAttAclPrincipalSid` (`*S-1-5-18`, `*S-1-5-32-544`, `*S-1-5-20`) with `icacls.exe` and strict `$LASTEXITCODE` verification (compatible with localized Windows Server 2025).
5. **Security Boundary Audit (`Test-SamAttWorkerSecurityBoundary`)**: Executed before task registration and during `-Action Verify`. Fails closed on any reparse point/symlink, missing worker/verifier files, invalid `approved-releases.json`, `autoUpdate=true`, or non-admin write access on `Update\Engine`, `Update\Policy`, or `Runtime\Node`.
6. **Registration Evidence**: Writes `<ApplicationRoot>\State\worker-registration.json` (`registered: true/false`, `taskName`, `applicationRoot`, `workerScriptPath`, `nodeExecutablePath`, `autoUpdate: false`).

---

## 7. Release Policy Initialization & Trust Model

- Authoritative file: `<ApplicationRoot>\Update\Policy\approved-releases.json`.
- Always initialized with `autoUpdate: false` and `approvedReleases: []` — never fabricates or pre-approves arbitrary releases.
- `NT AUTHORITY\NETWORK SERVICE` has Read-Only (`R`) NTFS permissions on `Update\Policy`. If the Web Service attempts to mutate `approved-releases.json` via `POST /management/releases/promote` under hardened ACLs (or `SAM_ATT_ENFORCE_POLICY_READONLY=true`), the API fails closed with HTTP `403 POLICY_READ_ONLY_FOR_WEB_SERVICE`.
- Administrators add verified releases (40-hex `commitSha`, 64-hex `artifactSha256`, `version`, `minSchemaVersion`, `provenance`) directly on the server with elevated Administrator privileges.

---

## 8. Manual GitHub Update Workflow

- Read-only version inspection via GitHub REST API (`https://api.github.com/repos/<owner>/<repo>`) without requiring `gh` CLI.
- `GITHUB_TOKEN` (if configured in `Config\.env`) is strictly server-side, never returned to the frontend or logged in plaintext.
- Manual approval flow: Admin views available release -> verifies release exists in `Update\Policy\approved-releases.json` -> completes password re-authentication & impact acknowledgment -> backend verifies `SAM_ATT_WEB_UPDATE_ENABLED=true`, truthful Worker online status, DB schema gate (app-only), and installation identity -> writes bounded signed request to `Update\Requests\pending` -> `SamAttUpdateWorker` executes isolated staging, mandatory backup, service stop/swap/start, HTTPS health check, and release identity verification.

---

## 9. Manual ZIP Upload & Local Package Workflow

- Mode B (`ZIP_UPLOAD`) and Mode C (`LOCAL_PACKAGE`) share the exact same verification and worker activation pipeline as Mode A (`GITHUB_RELEASE`):
  1. Strict filename validation, size limits, ZIP-Slip / path traversal rejection, Windows reserved name rejection, and POSIX symlink rejection (`zipUtil.ts`).
  2. Application identity verification (`sam-att-v2-standalone` / `SamAttV2Standalone`), `file-integrity-manifest.json` SHA-256 verification, and rejection of any embedded `approved-releases.json` with `autoUpdate=true`.
  3. **Detached Trust Anchor Required**: Never trusts checksums inside the ZIP alone; requires an exact archive SHA-256 match in `Update\Policy\approved-releases.json` or a valid HMAC-SHA256 `.trust.json` signed with `Update\Policy\release-trust.key`.
  4. When queued into `Update\Requests\pending`, `UpdateWorker.ps1` verifies the archive SHA-256 from `Update\Downloads` against `approved-releases.json`, validates ZIP entries again, extracts to protected `Update\Staging`, runs mandatory pre-update Application Backup (`Backup.ps1 -BackupType Application`), and activates via `Deploy_Sam_Att.ps1 -ActivateOnly`.

---

## 10. Mandatory Backup & Explicit MariaDB Tool Path Design

- Resolution precedence in `Resolve-SamAttDatabaseToolPath` (PowerShell) and `inspectDatabaseDumpToolAvailability` (Node.js):
  1. Explicit CLI parameter (`-DumpExecutablePath`)
  2. Environment variable / `Config\.env` (`SAM_ATT_DB_DUMP_PATH` / `SAM_ATT_DB_CLIENT_PATH`)
  3. Central config (`Config\application.config.json` -> `database.dumpExecutablePath` / `database.clientExecutablePath`)
  4. System `PATH` lookup (`mariadb-dump.exe` / `mysqldump.exe`)
- **Fail-Closed & No Auto-Download**: If the configured path does not exist, is a symlink/reparse point, or no binary is found in `PATH`, `Backup.ps1` throws `DB_TOOL_EXPLICIT_PATH_NOT_FOUND` / `DB_DUMP_TOOL_MISSING` and `backupStatus.ts` reports `dumpToolAvailable: false` with actionable Thai remediation. It never downloads external executables and never fakes a Database Backup PASS.

---

## 11. Rollback Safety Design

- Application-only rollback (`ROLLBACK` operation) targets only verified snapshots inside `<ApplicationRoot>\Backups` that are approved in `approved-releases.json` (`rollbackAllowed: true`).
- Rejects snapshot path traversal, symlinks, and unapproved snapshots.
- Enforces database schema compatibility gate before rollback and verifies service restart, HTTPS `/api/Sam_Att/health`, and `release-manifest.json` identity after restore.
- Never performs automatic database restores (`autoRestoreEnabled: false`).

---

## 12. Truthful Worker Status & Readiness Semantics

| Condition on Disk | `workerOnline` | `workerStatus` | `reasonCode` | Readiness Gate (Windows/Prod + Web Enabled) |
|---|---|---|---|---|
| `Update\Engine\UpdateWorker.ps1` missing | `false` | `OFFLINE` | `WORKER_FILES_MISSING` | `FAIL` (Blocking) |
| Worker files present, `worker-registration.json` missing or `registered=false` | `false` | `OFFLINE` | `WORKER_TASK_NOT_REGISTERED` | `FAIL` (Blocking) |
| Task registered, `worker_heartbeat.json` never written | `false` | `OFFLINE` | `WORKER_HEARTBEAT_MISSING` | `FAIL` (Blocking) |
| Heartbeat older than TTL (default 10 min) | `false` | `STALE` | `WORKER_HEARTBEAT_STALE` | `FAIL` (Blocking) |
| Heartbeat reports `securityBoundaryOk=false` | `false` | `OFFLINE` | `WORKER_SECURITY_BOUNDARY_FAILED` | `FAIL` (Blocking) |
| Interrupted request in `Update\Requests\processing\` | `false` (blocked) | Any | `WORKER_INTERRUPTED_RECOVERY_REQUIRED` | `FAIL` (Blocking) |
| Fresh heartbeat with `ONLINE`/`BUSY` and valid boundary | `true` | `ONLINE` / `BUSY` | `WORKER_ONLINE` / `WORKER_BUSY` | `PASS` |

---

## 13. Automated & CI Verification Summary

| Verification Item | Status | Evidence / Notes |
|---|---|---|
| Unified policy resolution & `autoUpdate=false` rejection | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T01`) |
| Truthful Worker status (`OFFLINE`/`STALE`/`ONLINE`) | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T02`) |
| Deployment readiness defaults & offline blocking | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T03`) |
| Explicit MariaDB dump tool path fail-closed inspection | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T04`) |
| ZIP embedded `autoUpdate=true` & detached trust enforcement | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T05`) |
| Static PS 5.1 compliance (7-bit ASCII, zero BOM, zero `::new(`) | **`VERIFIED`** | `backend/tests/hotfix-08-web-update-enablement.test.ts` (`HF08-T06`) & CI compliance suite |
| Existing full application & repository CI test suite (`npm run test:ci`) | **`VERIFIED`** | Executed locally with zero regressions (see build/test run) |
| TypeScript compile + Vite build + ESLint (`compile_applet` + `lint_applet`) | **`VERIFIED`** | Executed locally with zero errors |
| Live Windows `Install.ps1` / `Migrate.ps1` populating `Update\Engine` (`HF08-01`) | **`NOT TESTED`** (`PENDING_WINDOWS_CI`) | Implemented in `scripts/Test_Live_Lifecycle_CI.ps1`; requires Windows Server CI runner |
| Live Windows `Register_UpdateWorker.ps1` Register / Verify / Repair / Unregister (`HF08-02`..`HF08-06`) | **`NOT TESTED`** (`PENDING_WINDOWS_CI`) | Implemented in `scripts/Test_Live_Lifecycle_CI.ps1`; requires Windows Task Scheduler & NTFS SID ACLs |
| Live Windows `UpdateWorker.ps1 -SingleRun` heartbeat & tampered request rejection (`HF08-05`, `HF08-07`) | **`NOT TESTED`** (`PENDING_WINDOWS_CI`) | Implemented in `scripts/Test_Live_Lifecycle_CI.ps1`; requires Windows PowerShell 5.1 runner |
| Production MariaDB `mariadb-dump.exe` backup drill on Hospital Server | **`MANUAL VERIFICATION REQUIRED`** | Requires Administrator setting `SAM_ATT_DB_DUMP_PATH` on `D:\WebApps\Sam_Att` |
| End-to-end Production Web Update UI dry-run after explicit enablement | **`MANUAL VERIFICATION REQUIRED`** | Requires Administrator completing Section 14 after Windows CI passes |

---

## 14. Production Enablement Procedure (Administrator Manual Steps on `D:\WebApps\Sam_Att`)

Execute ONLY **after** Windows CI passes for HOTFIX #08 and a verified backup has been taken:

1. **Repair / Refresh `Update\Engine` (Keeps Web Update OFF)**:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Install.ps1" -InstallMode Repair -ApplicationRoot "D:\WebApps\Sam_Att" -SourcePackageDir "<PathToVerifiedHotfix08Package>" -ConfirmDatabaseTarget -NonInteractive
   ```
   Confirm `D:\WebApps\Sam_Att\Update\Engine\UpdateWorker.ps1` and `Register_UpdateWorker.ps1` exist, and `SAM_ATT_WEB_UPDATE_ENABLED=false`.

2. **Configure Explicit MariaDB Dump Tool Path (If Not in `PATH`)**:
   Locate `mariadb-dump.exe` (or `mysqldump.exe`) on the server (for example `C:\Program Files\MariaDB 11.4\bin\mariadb-dump.exe`), then add to `D:\WebApps\Sam_Att\Config\.env`:
   ```ini
   SAM_ATT_DB_DUMP_PATH=C:\Program Files\MariaDB 11.4\bin\mariadb-dump.exe
   ```
   Verify database backup manually:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Backup.ps1" -ApplicationRoot "D:\WebApps\Sam_Att" -BackupType Database
   ```

3. **Dry-Run & Register Update Worker Scheduled Task (As Administrator)**:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Update\Engine\Register_UpdateWorker.ps1" -Action Register -ApplicationRoot "D:\WebApps\Sam_Att" -DryRun -Json
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Update\Engine\Register_UpdateWorker.ps1" -Action Register -ApplicationRoot "D:\WebApps\Sam_Att" -Json
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Update\Engine\Register_UpdateWorker.ps1" -Action Verify -ApplicationRoot "D:\WebApps\Sam_Att" -Json
   ```

4. **Trigger Initial Single-Run Heartbeat & Verify Truthful Status**:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Update\Engine\UpdateWorker.ps1" -ApplicationRoot "D:\WebApps\Sam_Att" -SingleRun
   ```
   Confirm `D:\WebApps\Sam_Att\State\worker_heartbeat.json` shows `"workerStatus": "ONLINE"`, `"autoUpdate": false`, `"policyValid": true`.

5. **Verify Release Policy (`autoUpdate=false`)**:
   Confirm `D:\WebApps\Sam_Att\Update\Policy\approved-releases.json` has `"autoUpdate": false` and is Read-Only for `NT AUTHORITY\NETWORK SERVICE`. Only add verified release entries (40-hex `commitSha`, 64-hex `artifactSha256`) when approving a specific release.

6. **Explicitly Enable Web Update Center**:
   Edit `D:\WebApps\Sam_Att\Config\.env` as Administrator:
   ```ini
   SAM_ATT_WEB_UPDATE_ENABLED=true
   ```
   Restart ONLY `SamAttV2Standalone` and verify HTTPS health:
   ```powershell
   Restart-Service -Name "SamAttV2Standalone"
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\HealthCheck.ps1" -ApplicationRoot "D:\WebApps\Sam_Att"
   ```

---

## 15. Rollback & Recovery Procedure

- **Disable Web Update Immediately (Zero Downtime to Core App)**:
  Set `SAM_ATT_WEB_UPDATE_ENABLED=false` in `D:\WebApps\Sam_Att\Config\.env` and restart `SamAttV2Standalone`.
- **Unregister Update Worker Task**:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Update\Engine\Register_UpdateWorker.ps1" -Action Unregister -ApplicationRoot "D:\WebApps\Sam_Att"
  ```
- **Restore Application Snapshot**:
  ```powershell
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "D:\WebApps\Sam_Att\Restore.ps1" -Mode RestoreApplication -BackupPath "<VerifiedBackupArchive>" -ApplicationRoot "D:\WebApps\Sam_Att" -ConfirmRestore
  ```

---

## 16. Known Limitations & Remaining Manual Checks

1. Live Windows Server 2025 / PowerShell 5.1 execution cannot be run inside this Linux build container; `HF08-01`..`HF08-07` must be validated on the GitHub Windows CI runner.
2. Live GitHub Release download / private repository token testing depends on hospital firewall rules and server-side `GITHUB_TOKEN` configuration.
3. Database recovery readiness (`recoveryVerified`) remains `false` until an Administrator executes an isolated restore drill (`Restore.ps1 -Mode IsolatedRecoveryTest`) against a non-production database.

---

## 17. Sign-Off Gate

- **Current State**: **`PENDING_WINDOWS_CI`**
- **Promotion Condition**: Merge & run Windows CI workflow including `scripts/Test_Live_Lifecycle_CI.ps1` (`HF08-01`..`HF08-07`) and confirm 100% PASS with zero regressions to CI #131 baseline before scheduling Hospital Production Enablement.
