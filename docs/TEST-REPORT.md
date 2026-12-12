# SAM-DEV V1.4 Verification & Test Report

**Standard:** SAM-DEV V1.4 — Unified Standalone Application Framework  
**Baseline Version:** `2.0.0` (HF24.4 + HF03 + SAM-DEV V1.4 Refactoring + Strict Source Tree Simplification)  
**Environment Notice:** Executed inside Linux verification container (`Node.js v22.x`). Live Windows Server, PowerShell 5.1 runtime, MariaDB server, GitHub Actions Windows Runner, ZKTeco scanner hardware, and Chromium browser rendering remain outside container scope and are explicitly marked `NOT_RUN` / `BLOCKED` below.

---

## 1. Automated Verification Matrix

| Verification Suite | Scope | Observed Result | Notes |
| --- | --- | --- | --- |
| TypeScript Check (`npm run typecheck`) | Backend & Frontend strict TS compilation | `PASS` | 0 compiler errors (`tsc --noEmit`) |
| Production Bundle (`npm run build`) | Frontend Vite production bundle | `PASS` | Built `dist/` cleanly without dead AI Studio assets |
| Backend & Architecture Suite (`npm test`) | All HF01/HF02/HF03/HF24/V1.2/V1.3/V1.4 regressions after Strict Source Tree Simplification | `PASS` (`346/346`) | `0` failed, `0` skipped across 80 top-level suites |
| CI Compliance Suite (`npm run test:ci`) | `repository-ci-compliance.test.ts` (25 subtests incl. Test #24) | `PASS` (`25/25`) | Verifies single lowercase `docs/` (13 UTF-8/LF files), removal of `Docs/`, `BAT/`, `PowerShell/`, `Service/`, zero case collisions, PS 5.1 7-bit ASCII, `ScannerSyncCli.exe` SHA-256 |
| Clean Extracted Release Parity | Simulated `<ApplicationRoot>/App` tree with spaces (`Hospital Apps/Sam Att V2`) in `/tmp` | `PASS` | Dynamic parent-walk resolved `<ApplicationRoot>` (`SAM_DEV_V1_4_UNIFIED`) without `SAM_ATT_ROOT` or hardcoded `D:\` paths |

---

## 2. Environment-Blocked Runtime Checks (Run on Target Windows Server / CI)

| Check | Status | Blocking Reason |
| --- | --- | --- |
| GitHub Actions Windows CI (`ci.yml` on `windows-latest`, PS 5.1 + Node 26.13.1 + `.NET 10`) | `NOT_RUN` | Linux container lacks `.git` metadata and Windows GitHub Actions runner |
| `scripts/Install.ps1` / `scripts/Configure.ps1` / `scripts/Manage.ps1` live service registration (`WinSW`) | `NOT_RUN` | Linux container lacks Windows Service Control Manager (`sc.exe`) and Windows PowerShell 5.1 runtime |
| `scripts/Backup.ps1` / `scripts/Restore.ps1` against live MariaDB (`mariadb-dump` / `mysql`) | `NOT_RUN` | No live MariaDB server instance in build container |
| `ScannerReader\ScannerSyncCli.exe` live ZKTeco TCP/IP pull | `NOT_RUN` | No physical ZKTeco scanner devices reachable from container |
| Interactive Desktop & Mobile Chromium Browser Verification | `NOT_RUN` | Headless browser runtime unavailable in build container |

---

## 3. Preserved Guardrails Verified

- `package.json` `"version": "2.0.0"` unchanged.
- `approved-releases.json` retains `"autoUpdate": false`.
- `ScannerReader/ScannerSyncCli.exe` SHA-256 (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) verified unchanged.
- Database migrations `001`–`007` remain unmodified.
- Root directory strictly minimized to 15 essential files; all 31 `.ps1` scripts verified 100% 7-bit ASCII without UTF-8 BOM.
- No automatic DB restore or automatic update behavior exists (`autoRestoreEnabled: false`, `autoUpdate: false`).
