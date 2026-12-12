# Security Architecture & Safeguards (SAM-DEV V1.4)

**Standard:** SAM-DEV V1.4

---

## 1. Secrets & Configuration Separation

- **`Config/application.config.json` contains ZERO secrets.** Database passwords, `JWT_SECRET`, GitHub PATs, and `SAM_MONITOR_SHARED_TOKEN` are strictly excluded from non-secret config schemas and rejected on `PATCH /api/Sam_Att/management/config`.
- **Runtime Secrets Location:** Stored exclusively in `<ApplicationRoot>\Config\.env.production` (and `<ApplicationRoot>\Certs\` keys) with Windows NTFS ACL protection (`SYSTEM` + `Administrators` only; `.AreAccessRulesProtected` verified by `HealthCheck.ps1`).
- **Repository Hygiene:** `.gitignore` blocks `.env*`, `Certs/*.key`, `*.enc`, `*.zip`, and `*.pfx`. Release zip assembly (`Build_SamDev_V14_Package_CI.ps1`) strips runtime secrets and excludes test/legacy build detritus.

---

## 2. Supply-Chain & Update Integrity (`autoUpdate: false`)

- **Mandatory Manual Approval:** `approved-releases.json` and `centralConfig.ts` lock `update.autoUpdate = false`. Neither background workers nor `/management/*` endpoints can auto-apply releases without explicit admin action (`enforceWebUpdateEnabledGate`, valid CSRF token, and re-authentication token).
- **Detached Trust Anchor for Local & Uploaded ZIPs (Mode B & Mode C):**
  - Inner manifests or checksums packaged *inside* an uploaded ZIP are **not** self-trusting.
  - Packages require a detached trust verification against:
    1. Signed/hashed entry in `Config\approved-releases.json` (`Mode A`), OR
    2. Detached HMAC-SHA256 trust sidecar (`Update\Policy\<package>.trust.json`) signed using local host key `<ApplicationRoot>\Certs\release-trust.key` (`Mode B` / `Mode C`).
  - Untrusted, wrong-application (`WRONG_APPLICATION_PACKAGE`), or modified (`TAMPERED_RELEASE_PACKAGE`) ZIPs are quarantined/rejected before extraction.
- **Hardened ZIP Parser (`backend/src/modules/deployment/zipUtil.ts`):**
  - Rejects ZIP-slip traversal (`..`, Windows drive letters, NUL bytes, leading `/`).
  - Rejects Unix/NTFS symlinks (`0o120000`) and duplicate entry paths.
  - Enforces strict CRC-32 validation, max entry count, and uncompressed size limits (anti-zip-bomb).

---

## 3. Filesystem Containment & Reparse-Point Guard

- `assertPathWithinBase(basePath, candidatePath)` in `backend/src/config/rootResolver.ts` resolves canonical paths and throws `PATH_TRAVERSAL_REJECTED` if any resolved path escapes `<ApplicationRoot>` or its target domain subfolder (`Backup`, `Update/Downloads`, `Logs`).
- `assertNoSymlinkOrReparsePoint(targetPath)` checks `fs.lstat` across path segments to block NTFS junctions or symlink escapes (`SYMLINK_OR_REPARSE_REJECTED`).

---

## 4. Backup Encryption (`SAMATT_ENC_V1`)

- Database and Full backups are encrypted with AES-256-GCM (`12`-byte random IV, `16`-byte GCM auth tag, `SAMATT_ENC_V1\0` header) using a host-bound 256-bit key (`Certs\backup-archive.key`).
- Decryption failures (`BACKUP_INTEGRITY_TAMPERED`) abort verify/restore immediately before touching target files or SQL schemas.

---

## 5. Endpoint & Service Hardening

- **Admin & Re-auth Gates:** All `/api/Sam_Att/management/*` routes require authenticated `ADMIN` role; mutating routes require CSRF protection; `request-install` additionally enforces password re-authentication and `DEPLOYMENT_WEB_UPDATE_ENABLED` gate.
- **`GET /api/Sam_Att/monitoring/sam-monitor`:** Accepts either an authenticated `ADMIN` session or Bearer `SAM_MONITOR_SHARED_TOKEN` using constant-time comparison (`crypto.timingSafeEqual`). Rejects unauthenticated or non-admin requests (`401`/`403`).
- **Windows Service Isolation (`SamAttV2Standalone`):** Runs via WinSW template (`Config/winsw-sam-att.template.xml`, staged to `Service/ServiceConfiguration/` in deployment packages) with automatic `ApplicationRoot` resolution (`%BASE%\..\..`), rolling logs (`Logs\Service\`), and local privilege boundaries.
- **Scanner Binary Integrity:** `ScannerReader/ScannerSyncCli.exe` integrity checksum (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) is verified during CI packaging and pre-flight checks.

---

## 6. Consolidated SAM-DEV V1.3 & HOTFIX #24 Compliance Evidence

Historical standalone compliance reports (`SAM_DEV_V1_3_COMPLIANCE.md` and `HOTFIX_24_CONSOLIDATION_REPORT.md`) have been consolidated here and in `CHANGELOG.md` (preserving full Git history):

- **HOTFIX #24 FINAL CONSOLIDATION (`P0-01`–`P0-06`, `Test 9d`, `7l-01`, `WIN_CI_UNEXPECTED_LASTEXITCODE`):** Extracted Release Artifact Parity Gate (`scripts/Build_Verify_Release_CI.ps1`), PS 5.1 `[object[]]` array safety, `yaml@2.9.1` lockfile integrity, immutable `ScannerSyncCli.exe` (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), zero `continue-on-error: true`, zero unsafe `-SkipTests` bypasses, `WIN_CI_UNEXPECTED_LASTEXITCODE` guard, `Test 9d` / `7l-01` harness isolation, and fail-closed NTFS ACL verification.
- **CI #100 Native Exit Code Contract (`PreflightProbeExitCode` & `Test6b`–`Test9`):** `scripts/ReleaseIdentity.ps1` captures native probe exit codes via `PreflightProbeExitCode` while normalizing caller `LASTEXITCODE = 0` inside `finally`, enforced across `Test6b`, `Test7`, `Test8b`, and `Test9`.
- **CI #108 Early Windows PS 5.1 Sandbox Precheck (`WIN108`):** `scripts/Test_Sandbox_Contract_Precheck_CI.ps1` validates nested ephemeral JWT & environment isolation prior to `npm ci` and full Windows Upgrade Harness execution.
- **Honest Verification Boundaries (`NOT_RUN` / `NOT_VERIFIED` / `NO_POWERSHELL_ON_LINUX`):** Windows-only checks (WinSW service registration, live NTFS ACL probes, `.NET 10 win-x86` execution, and GitHub Windows Actions runs) are always reported as `NOT_RUN` / `NOT_VERIFIED` (`NO_POWERSHELL_ON_LINUX`) when executed inside Linux containers.

