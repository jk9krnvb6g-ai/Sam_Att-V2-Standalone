# SAM-DEV V1.4 Verification & Test Report

**Standard:** SAM-DEV V1.4 — Unified Standalone Application Framework  
**Baseline Version:** `2.0.0` (HF24.4 + HF03 + SAM-DEV V1.4 Refactoring)  
**Environment Notice:** Executed inside Linux verification container (`Node.js v22.x`). Live Windows Server, PowerShell 5.1 runtime, MariaDB server, ZKTeco scanner hardware, and Chromium browser rendering remain outside container scope and are explicitly marked `BLOCKED` / `NOT TESTED` below.

---

## 1. Automated Verification Matrix

| Verification Suite | Scope | Observed Result | Notes |
| --- | --- | --- | --- |
| TypeScript Check (`npm run typecheck`) | Backend & Frontend strict TS compilation | `PASS` | 0 compiler errors (`tsc --noEmit`) |
| Production Bundle (`npm run build`) | Frontend Vite production bundle | `PASS` | Built `dist/` cleanly (`1706` modules) |
| Backend & Architecture Suite (`npm test`) | All HF01/HF02/HF03/HF24 regressions + `sam-dev-v14-architecture.test.ts` | `PASS` (`346/346`) | `0` failed, `0` skipped across 80 top-level suites (including 9 V1.4 architecture subtests) |
| CI Compliance Suite (`npm run test:ci`) | `repository-ci-compliance.test.ts` | `PASS` (`24/24`) | Verifies PS 5.1 7-bit ASCII, top-level `param(...)`, CI YAML bounds, `ScannerSyncCli.exe` SHA-256 |
| Clean Extracted Release Parity | Simulated `<ApplicationRoot>/App` tree with spaces (`Hospital Apps/Sam Att V2`) in `/tmp` | `PASS` | Dynamic parent-walk resolved `<ApplicationRoot>` (`SAM_DEV_V1_4_UNIFIED`) without `SAM_ATT_ROOT` or hardcoded `D:\` paths |

---

## 2. Environment-Blocked Runtime Checks (Run on Target Windows Server)

| Check | Status | Blocking Reason |
| --- | --- | --- |
| `Install.ps1` / `Configure.ps1` / `Manage.ps1` live service registration (`WinSW`) | `BLOCKED` | Linux container lacks Windows Service Control Manager (`sc.exe`) and Windows PowerShell 5.1 runtime |
| `Backup.ps1` / `Restore.ps1` against live MariaDB (`mariadb-dump` / `mysql`) | `BLOCKED` | No live MariaDB server instance in build container |
| `ScannerReader\ScannerSyncCli.exe` live ZKTeco TCP/IP pull | `NOT TESTED` | No physical ZKTeco scanner devices reachable from container |
| Interactive Desktop & Mobile Chromium Browser Verification | `NOT TESTED` | Headless browser runtime unavailable in build container |

---

## 3. Preserved Guardrails Verified

- `package.json` `"version": "2.0.0"` unchanged.
- `approved-releases.json` retains `"autoUpdate": false`.
- `ScannerReader/ScannerSyncCli.exe` SHA-256 (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) verified unchanged.
- Database migrations `001`–`007` remain unmodified.
- No automatic DB restore or automatic update behavior exists (`autoRestoreEnabled: false`, `autoUpdate: false`).
