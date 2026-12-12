# Backup & Restore Guide (SAM-DEV V1.4)

**Standard:** SAM-DEV V1.4 — Unified Standalone Application Framework  
**Application:** `sam-att-v2-standalone` (`SAM_ATT V2 Standalone`)

---

## 1. Unified Backup Storage Layout

All backups reside inside `<ApplicationRoot>\Backups` (with optional off-site mirror copy via `-ExternalBackupDestination`):

```text
<ApplicationRoot>\Backups\
  Application\  # Application code & configuration archives
  Database\     # mysqldump / mariadb-dump logical SQL archives (+ AES-256-GCM encryption)
  Full\         # Combined App + Config + Database + Manifest archives
```

---

## 2. Backup Types & Encryption (`SAMATT_ENC_V1`)

| Backup Type | Script Command | Contents | Encryption |
| --- | --- | --- | --- |
| `Application` | `.\Backup.ps1 -BackupType Application` | `App/`, `Config/`, `application-manifest.json` | Optional (`-Encrypt`) |
| `Database` | `.\Backup.ps1 -BackupType Database` | Logical UTF-8 SQL dump (`--defaults-extra-file`) | Optional / Recommended (`-Encrypt`) |
| `Full` | `.\Backup.ps1 -BackupType Full -Encrypt` | `App/`, `Config/`, `Data/`, `Database` dump | `SAMATT_ENC_V1` (AES-256-GCM) |
| `External` | `.\Backup.ps1 -BackupType Full -Encrypt -ExternalBackupDestination "E:\Offsite\SamAtt"` | Off-site copy + `.sha256` sidecar | Preserves encrypted envelope |

### Envelope Format (`SAMATT_ENC_V1`)
- **Magic Header:** `SAMATT_ENC_V1\0` (14 bytes)
- **Nonce / IV:** 12 random bytes (`crypto.randomBytes(12)`)
- **GCM Auth Tag:** 16 bytes
- **Ciphertext:** AES-256-GCM payload encrypted with 64-hex (256-bit) key stored in `<ApplicationRoot>\Certs\backup-archive.key` (ACL protected, never stored inside archive)
- **Integrity Sidecar:** Every archive generates `<archive>.sha256` (`SHA-256  <filename>`).

### Anti-Recursion Exclusion Filter
Full backups (`Backup.ps1` and `isExcludedFromFullBackupRelativePath` in `backupEngine.ts`) strictly skip:
- `Backups/`
- `Update/Downloads/`, `Update/Staging/`
- `Logs/`
- `node_modules/.cache/`, `.cache/`, `.git/`

---

## 3. Verifying Backups Safely

Always verify an archive before relying on it or restoring:

### PowerShell CLI
```powershell
.\Restore.ps1 -Mode Verify -BackupPath "D:\Apps\Sam_Att\Backups\Full\SamAtt_Full_20261212_030000.zip.enc"
```

### Web Management Console / API
- Navigate to **System Management Console -> Backup & Recovery** (`POST /api/Sam_Att/management/backup/verify`)
- Confirms:
  1. Path resolves strictly within `<ApplicationRoot>\Backups` (rejects path traversal and symlinks).
  2. `.sha256` sidecar matches archive bytes on disk.
  3. AES-256-GCM authentication tag validates without tampering (`SAMATT_ENC_V1`).
  4. Inner ZIP structure passes ZIP-slip / CRC-32 inspection.

---

## 4. Non-Destructive Restore Workflow

> **CRITICAL SAFETY GUARDRAIL (`autoRestoreEnabled: false`)**  
> SAM-DEV V1.4 NEVER performs automatic database restores or unattended destructive overwrites.

### Step 1 — Dry-Run Preview (`Restore.ps1` / Web Console)
Running `Restore.ps1` in `Verify` or `Preview` mode (or without `-ConfirmRestore` / `-DryRun`), or clicking **Preview Restore Plan** (`POST /api/Sam_Att/management/restore/preview`) inspects the archive, validates checksum/encryption, and prints exact cutover actions **without modifying any live files or database tables**.

```powershell
.\Restore.ps1 -Mode Preview -BackupPath "D:\Apps\Sam_Att\Backups\Full\SamAtt_Full_20261212_030000.zip.enc"
```

### Step 2 — Explicit Operator Execution (`-ConfirmRestore`)
Restoring onto a target server requires local Administrator execution with explicit confirmation:

```powershell
.\Restore.ps1 `
  -Mode RestoreFull `
  -BackupPath "D:\Apps\Sam_Att\Backups\Full\SamAtt_Full_20261212_030000.zip.enc" `
  -ConfirmRestore
```

Execution sequence:
1. Verify archive integrity (`.sha256` + AES-256-GCM decrypt with `Certs\backup-archive.key` + ZIP-slip inspection).
2. Stop ONLY Windows Service `SamAttV2Standalone`.
3. Restore `App/` / `Config/` or execute SQL restore into target schema.
4. Run `.\HealthCheck.ps1 -Mode Quick` and restart Windows Service.

---

## 5. Cold-Metal Disaster Recovery (New Server)

1. Provision Windows Server + MariaDB server.
2. Copy the latest encrypted `Full` backup + `.sha256` AND securely transfer `Certs\backup-archive.key` via an out-of-band channel.
3. Extract clean release package to `<NewRoot>` and run `.\Install.ps1`.
4. Place `backup-archive.key` into `<NewRoot>\Certs\` with restricted ACLs.
5. Preview, then run `.\Restore.ps1 -Mode RestoreFull -BackupPath ... -ConfirmRestore`.
6. Run `.\HealthCheck.ps1 -Mode Full` and verify `/api/Sam_Att/monitoring/sam-monitor`.
