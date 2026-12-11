# SAM_ATT V2 — INTELLIGENT WORKSPACE
## MASTER HOTFIX #01 FINAL — Production Readiness & Verification Report

- **Organization:** โรงพยาบาลสามชุก (Samchuk Hospital)
- **Standard:** SAM-DEV V1.3 FINAL EDITION
- **Production Baseline:** HF24.4 (`package.json` `"version": "2.0.0"`, `1d9e3e85abc04bb2fb769c947e98a7b1a1d8e351`)
- **Development Candidate Base:** `4f3f96bad6a9bd9ef755e85a086d296408ea1104`
- **Candidate Designation:** `2.0.0-iw-hf01` (`releaseChannel: "DEVELOPMENT_CANDIDATE"`, `package.json` `"version": "2.0.0"` unchanged)
- **Date:** 2026-12-10
- **Production Release Eligibility:** **`BLOCKED`** (Pending Windows CI execution on `windows-latest`, live MySQL/HOSOffice/FK623 verification, and owner visual/screenshot acceptance)

---

## 1. Executive Summary & Honest Verification Verdict

| Verification Area | Status | Evidence & Scope Notes |
| :--- | :---: | :--- |
| **IW-01 .. IW-13 Remediation (Linux Dev Container)** | **PASS** | All 13 defects remediated incrementally without breaking HF24.4 invariants |
| **TypeScript Typecheck & Lint (`npm run typecheck`, `npm run lint`)** | **PASS** | `tsc --noEmit` exited `0` with `0` errors across backend and frontend |
| **Full Automated Backend/Workspace Suite (`npm test`)** | **PASS** | **319/319 passed**, `0` failed, `0` skipped (`30` test files, including `intelligent-workspace-phases.test.ts` and `intelligent-workspace-hotfix01.test.ts`) |
| **Repository CI Compliance Suite (`npm run test:ci`)** | **PASS** | **24/24 passed**, `0` failed, `0` skipped (`tests/ci/repository-ci-compliance.test.ts`, Subtests `1..23`) |
| **Production Frontend Bundle (`npm run build`)** | **PASS** | `vite build` completed cleanly (`1700` modules, `AutomationCenterView`, `HrAttendanceView`, `SystemHealthView` lazy-split) |
| **Clean Extracted Release Parity (`/tmp` without `.git`/`.github`/`Tools`/`tests`/`State`)** | **PASS** | `typecheck` PASS, `31/31` targeted IW + HF24.4 tests PASS, `vite build` PASS |
| **Production Guardrails & Binary Invariants** | **PASS** | `package.json` `"version": "2.0.0"`, `approved-releases.json` (`autoUpdate: false`, `approvedReleases: []`), `database/migrations/001–007` untouched, `ScannerSyncCli.exe` SHA-256 unchanged, `SAM_DEV_V1_3_COMPLIANCE.md` byte-identical to `Docs/SAM_DEV_V1_3_COMPLIANCE.md`, zero `State/` folder in repo |
| **Windows Server 2025 / PowerShell 5.1 / Node.js `v26.13.1` / `.NET 10 win-x86` / `Test_Windows_Upgrade_CI.ps1` / Module 04 & 05** | **NOT RUN** | Linux dev container (`Node.js v22.23.5`) cannot execute Windows PowerShell 5.1, WinSW, or 32-bit `.NET 10 x86` native SDK |
| **Live Production MySQL 8+ / Live HOSOffice DB / Physical FK623 Scanners** | **NOT RUN** | No access to hospital production LAN or physical biometric devices from dev container |
| **Live Browser Visual Verification & Before/After Screenshots** | **NOT RUN** | No live headless browser screenshot capture pipeline executed in this container; no fabricated screenshots included |
| **Overall Production Release Eligibility** | **BLOCKED** | Must remain `BLOCKED` until Windows CI, live DB/hardware checks, and owner visual/UAT sign-off pass |

---

## 2. Defect Closure Matrix (`IW-01` .. `IW-13`)

| Defect ID | Severity | Root Cause Addressed | Key Modified / Created Files | Verification Status |
| :---: | :---: | :--- | :--- | :---: |
| **IW-01** | P0 | Unified `SCANNER_IO` concurrency lock across legacy manual/scheduled scanner sync and Automation Engine; added synchronous reentrancy guards (`tryBeginScannerSchedulerEvaluation` / `tryBeginAutomationEvaluation`) and dual-scheduler coordination | `backend/src/modules/automation/coordinator.ts`, `engine.ts`, `scanners/routes.ts`, `scanners/scheduler.ts` | **PASS** (Local) |
| **IW-02** | P0 | Removed `allowWhenDisabledInTest` completely; enforced strict request/payload key allowlists; enforced `allowedRolesToRun` inside engine; validated `machineNo` against `scanner_devices`; enforced `SCANNER_SYNC_ENABLED` server-side; guarded test hooks against production runtime | `backend/src/modules/automation/engine.ts`, `backend/src/modules/automation/routes.ts` | **PASS** (Local) |
| **IW-03** | P0 | Added honest termination states (`CANCELLATION_PENDING`, `TERMINATION_UNCONFIRMED`), cooperative `AbortSignal` propagation (`exeRunner.ts` `SIGTERM` -> `SIGKILL` + PID check), fail-closed lock retention without auto-retry on unconfirmed timeout/cancel, and `ADMIN`-only `POST /automation/jobs/:jobId/acknowledge-termination` gated on real underlying settlement | `backend/src/modules/automation/coordinator.ts`, `engine.ts`, `routes.ts`, `scanners/exeRunner.ts`, `scanners/routes.ts`, `frontend/src/pages/AutomationCenterView.tsx` | **PASS** (Local) |
| **IW-04** | P0 | Added `persistenceHealth` tracking, atomic write + `fsyncSync` + rename, `.corrupt.*` quarantine on malformed JSON, `503 AUTOMATION_STATE_UNAVAILABLE` fail-closed gate for controlled/scheduled tasks when storage is unhealthy, System Health `CRITICAL` escalation, and `INTERRUPTED_BY_RESTART` + `uncertainWrite: true` crash recovery with zero auto-replay | `backend/src/modules/automation/engine.ts`, `backend/src/modules/settings/routes.ts`, `frontend/src/pages/AutomationCenterView.tsx` | **PASS** (Local) |
| **IW-05** | P1 | Replaced payload-dropping retry with `retryAutomationJob()` preserving immutable `validatedPayload`, tracking `originalJobId` / `retriedFromJobId` / `retryChainDepth` (max `3`), revalidating RBAC and Period Lock, and blocking retry on active or `TERMINATION_UNCONFIRMED` jobs | `backend/src/modules/automation/engine.ts`, `backend/src/modules/automation/routes.ts`, `frontend/src/pages/AutomationCenterView.tsx` | **PASS** (Local) |
| **IW-06** | P1 | Upgraded `HOLIDAY_SOURCE_CHECK` to support safe official remote diff staging (`checkRemoteSource: true`, `PENDING_APPROVAL` batches deduplicated by `source_hash`), honest `HONEST_UPSTREAM_LIMITATION` reporting, SSRF protection, manual holiday overwrite protection (`409 MANUAL_HOLIDAY_PROTECTED`), and zero auto-apply/auto-recalculation | `backend/src/modules/automation/engine.ts` | **PASS** (Local) |
| **IW-07** | P1 | Built unified `inspectBackupAndRecoveryStatus()` resolving strictly from `loadConfig().paths.backupDir`, removing all hardcoded `C:\SamAttBackups` backend fallbacks, performing real `.sha256` verification (`VERIFIED_MATCH`, `CHECKSUM_MISMATCH`, `UNREADABLE_LEAST_PRIVILEGE`, `OUTDATED_UNVERIFIED` >48h, `INACCESSIBLE`, `NOT_CONFIGURED`), while keeping `autoRestoreEnabled: false` and `recoveryVerified: false` | `backend/src/modules/deployment/backupStatus.ts`, `backend/src/modules/settings/routes.ts`, `backend/src/modules/automation/engine.ts`, `frontend/src/pages/SystemHealthView.tsx` | **PASS** (Local) |
| **IW-08** | P1 | Preserved `<CenteredModal testId="hr-review-modal">` and `reviewSubmitLockRef`; added Work Schedule & Expected Hours context card, Exception Reason banner (`hr-review-exception-reason`), Previous HR Review History panel (`hr-review-history-panel`), separate single-record Reprocess button (`hr-review-reprocess-btn`), and Light/Dark contrast classes | `frontend/src/pages/HrAttendanceView.tsx` | **PASS** (Static/Build; Live Browser **NOT RUN**) |
| **IW-09** | P1 | Enforced `package.json` `"version": "2.0.0"` as single source of truth; added explicit `releaseChannel: "DEVELOPMENT_CANDIDATE"` and `candidateDesignation: "2.0.0-iw-hf01"` in `release.ts`, `/health/live`, `/health`, `/health/ready`, `CHANGELOG.md`, and compliance docs (removed misleading `v2.2.0` label) | `backend/src/config/release.ts`, `backend/src/app.ts`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/INTELLIGENT_WORKSPACE_DELIVERABLES.md` | **PASS** (Local) |
| **IW-10** | P1 | Replaced org-specific internal IP addresses in `.env.example` with safe placeholders, removed hardcoded LAN scanner IP default in `RawScansView.tsx`, and kept all new reports/changelogs free of secrets, tokens, and unnecessary internal host literals | `.env.example`, `frontend/src/pages/RawScansView.tsx`, `CHANGELOG.md`, `Docs/*` | **PASS** (Local) |
| **IW-11** | P1 | Moved production Automation state outside app directory (`<deploymentsDir>/state/automation/automation_engine_state.json` or `SAM_ATT_AUTOMATION_STATE_DIR`), enforced path-traversal & symlink/reparse-point rejection, added read-only compatibility check and `AUTOMATION_EXTERNAL_STATE` check in `POST /deployment/preflight` | `backend/src/modules/automation/engine.ts`, `backend/src/modules/settings/routes.ts`, `.env.example` | **PASS** (Local) |
| **IW-12** | P1 | Enforced strict atomic validation in `PUT /automation/rules/:ruleKey` (`updateAutomationRule()`): rejects unknown fields, non-boolean `enabled` (e.g. `"false"`), non-integer bounds, with zero partial mutation on validation failure | `backend/src/modules/automation/engine.ts`, `backend/src/modules/automation/routes.ts` | **PASS** (Local) |
| **IW-13** | P1 | Enforced real calendar date validation (`isValidCalendarYmd`), range ordering, role-bounded windows (`ADMIN <= 31d`, `RESPONSIBLE_STAFF <= 7d`, scheduled default `SAM_ATT_AUTOMATION_ATTENDANCE_WINDOW_DAYS` `1..7` default `2`), mandatory `confirmed: true` for custom manual ranges, and Period Lock protection (`409 PERIOD_CLOSED`) in `ATTENDANCE_PROCESS` | `backend/src/modules/automation/engine.ts`, `frontend/src/pages/AutomationCenterView.tsx`, `.env.example` | **PASS** (Local) |

---

## 3. All 16 Required Deliverables Coverage

1. **Codebase & Defect Audit (`IW-01`..`IW-13`):** Audited backend automation, scanner lock/scheduler/exeRunner, holiday sync, backup endpoints, release metadata, env templates, and frontend HR Review / Automation / Health / Raw Scans pages against HF24.4 guardrails.
2. **Unified Concurrency & Scheduler Safety Architecture:** Implemented `backend/src/modules/automation/coordinator.ts` as single lock authority for `SCANNER_IO`, `ATTENDANCE_CALC`, `HOLIDAY_SYNC`, and `DIAGNOSTICS` plus synchronous reentrancy guards.
3. **Automation Security & Strict Input/RBAC Hardening:** Removed test-bypass flags, enforced strict payload/body allowlists, engine-level RBAC, DB scanner validation, and production test-hook protection.
4. **Honest Execution Cancellation, Timeout & Lock Retention:** Implemented `CANCELLATION_PENDING` and `TERMINATION_UNCONFIRMED` lifecycle with `AbortSignal`, child PID escalation, fail-closed lock retention, and `ADMIN`-only settlement-gated acknowledgement.
5. **External Persistent Automation State & Crash Recovery:** Relocated state outside app root (`<deploymentsDir>/state/automation/automation_engine_state.json`), added `fsyncSync` atomic writes, `.corrupt.*` quarantine, traversal/symlink rejection, `503` fail-closed protection, and `AUTOMATION_EXTERNAL_STATE` preflight check.
6. **Payload-Preserving Retry & Lineage Governance:** Preserved immutable `validatedPayload`, tracked `originalJobId` / `retriedFromJobId` / `retryChainDepth` (max `3`), and enforced role + Period Lock revalidation.
7. **Safe Holiday Source Automation:** Enabled remote official source diff staging into `PENDING_APPROVAL` batches with `source_hash` deduplication, SSRF guards, manual-holiday protection, and zero auto-approval/recalculation.
8. **Unified Cryptographic Backup & Recovery Inspector:** Created `backend/src/modules/deployment/backupStatus.ts` reading strictly from `loadConfig().paths.backupDir`, validating real `.sha256` companion digests while honestly reporting `autoRestoreEnabled: false` and `recoveryVerified: false`.
9. **HR Attendance Review Modal Completion (`UX-04` + `IW-08`):** Enhanced `HrAttendanceView.tsx` inside `<CenteredModal testId="hr-review-modal">` with schedule context, exception reason banner, previous review history, and separate single-record Reprocess action while preserving `reviewSubmitLockRef`.
10. **Automation Center & System Health UI Alignment:** Updated `AutomationCenterView.tsx` (unconfirmed termination alerts, persistence health banner, retry lineage viewer, ADMIN acknowledge button, explicit manual range confirmation) and `SystemHealthView.tsx` (cryptographic checksum badges & Light/Dark contrast).
11. **Version Single Source of Truth (`IW-09`):** Preserved `package.json` `"version": "2.0.0"`, added `releaseChannel: "DEVELOPMENT_CANDIDATE"` and `candidateDesignation: "2.0.0-iw-hf01"` across `/health/live`, `/health`, `/health/ready`, changelog, and compliance docs.
12. **Sensitive-Information & Secret Hygiene (`IW-10`):** Scrubbed unnecessary internal IP literals from `.env.example`, `RawScansView.tsx`, and new documentation; verified zero hardcoded secrets, tokens, or private keys in source.
13. **Strict Atomic Rule Configuration & Bounded Attendance Windows (`IW-12`, `IW-13`):** Enforced zero-partial-mutation strict typing in `PUT /automation/rules/:ruleKey` and calendar/range/Period Lock bounds in `ATTENDANCE_PROCESS`.
14. **Preservation of HF24.4 Production Invariants:**
    - `package.json` `"version"`: `"2.0.0"` (**PASS**)
    - `approved-releases.json`: `autoUpdate: false`, `approvedReleases: []` (**PASS**)
    - `database/migrations/001–007`: 7 files, all SHA-256 checksums unchanged (**PASS**)
    - `ScannerReader/ScannerSyncCli.exe` SHA-256: `40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2` (**PASS**)
    - `scripts/backup.ps1`: untouched (**PASS**)
    - `State/` directory in repository root: absent (`false`) (**PASS**)
    - `SAM_DEV_V1_3_COMPLIANCE.md` == `Docs/SAM_DEV_V1_3_COMPLIANCE.md`: byte-identical (**PASS**)
15. **Comprehensive Automated Test & Clean Parity Evidence:**
    - Environment: Linux Dev Container, Node.js `v22.23.5`
    - `npm run typecheck`: **PASS** (`0` errors)
    - `npm run lint`: **PASS** (`0` errors)
    - `npm test`: **PASS** (**`319/319`**, `0` failed, `0` skipped — includes `10` tests in `intelligent-workspace-phases.test.ts` and `10` comprehensive tests in `intelligent-workspace-hotfix01.test.ts`)
    - `npm run test:ci`: **PASS** (**`24/24`**, `0` failed, `0` skipped)
    - `npm run build`: **PASS** (`vite build` succeeded)
    - Clean Extracted Release Parity (`/tmp` without `.git`/`.github`/`Tools`/`tests`/`State`): **PASS** (`typecheck` PASS, `31/31` targeted IW + HF24.4 tests PASS, `vite build` PASS)
16. **Documentation Sync & Owner Acceptance Checklist:** Updated `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/INTELLIGENT_WORKSPACE_DELIVERABLES.md`, and produced this report (`Docs/INTELLIGENT_WORKSPACE_HOTFIX_01_REPORT.md`).

---

## 4. Exact Migration Checksums Verified Unchanged

| Migration File | SHA-256 |
| :--- | :--- |
| `001_initial_schema.sql` | `d112f820e93a431a1067cacb7b08719e82a97122f9fd952b27e5c86ed0b7dbd8` |
| `002_attendance_matching_engine.sql` | `e297b7fa9b37ae65b4fede8e068991a2eb4d27e04869936b287159d9b0b9c81d` |
| `003_historical_import_and_mapping.sql` | `58a59528f2468ec715ed7f378d129b1ce1b7d680ceeaae0ed21bae068515c531` |
| `004_default_shift_templates.sql` | `f178d75f0f11a2d0b58efd9b10b40359473c022233d95569975707201c6ad916` |
| `005_default_shift_by_personnel_type.sql` | `8ec5b812291d8528f6ee67c422d428f908dab1912fa8deca3cc5507b7cb06478` |
| `006_part_b_governance.sql` | `a38bc3680230e2bddc1286e5080a6b09dfb825edc528565b6018479e4b5b1465` |
| `007_smart_shift_and_holiday_management.sql` | `9fce37034f56e92ee739d8e71f06f230cf5f12366a6384cb936516f3d51652ac` |

---

## 5. Unresolved Blockers & Owner Acceptance Checklist (Before Production Promotion)

This development candidate (`2.0.0-iw-hf01`) is **`BLOCKED`** from production deployment until the owner completes and signs off all items below:

1. **Windows CI Gate (`NOT RUN` locally):** Push candidate branch and verify green GitHub Actions run on `windows-latest` (PowerShell 5.1, Node.js `v26.13.1`, `.NET 10 win-x86`), including `Test_Sandbox_Contract_Precheck_CI.ps1`, `Test_Windows_Upgrade_CI.ps1` (Test 9, Gate `7l`, Gate `7m`), Module 04/05, and Authoritative Release Bundle checksums.
2. **External Automation State Directory Verification (`NOT RUN` on Windows Server):** Confirm `<deploymentsDir>\state\automation\automation_engine_state.json` permissions under the WinSW service account (`NT AUTHORITY\NETWORK SERVICE` or dedicated service identity) and verify `POST /api/Sam_Att/deployment/preflight` returns `AUTOMATION_EXTERNAL_STATE: passed=true`.
3. **Live Database & HOSOffice Verification (`NOT RUN` locally):** Run `npm run db:preflight` against production MySQL 8+ and read-only HOSOffice database; verify zero schema drift and read-only startup behavior.
4. **Physical Biometric Scanner Hardware Check (`NOT RUN` locally):** Verify `ScannerSyncCli.exe` and `ScannerTimeCli.exe` against hospital FK623 devices in staging/maintenance window while verifying `SCANNER_IO` lock prevents concurrent Automation + legacy sync overlap.
5. **Backup & Restore Drill (`NOT RUN` locally):** Confirm `GET /api/Sam_Att/backup-recovery/status` displays `VERIFIED_MATCH` for actual `.sql` + `.sha256` backups on the Windows server, and execute an isolated database restore drill before marking recovery verified in operations runbooks.
6. **Visual / Browser UX Acceptance (`NOT RUN` locally):** Inspect Light Mode and Dark Mode screenshots in desktop/tablet viewports for `HrAttendanceView` (`hr-review-modal` schedule context, exception banner, history panel, single-record Reprocess), `AutomationCenterView`, `SystemHealthView`, and `RawScansView`.
