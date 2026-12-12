# Sam_Att V2 Standalone — โรงพยาบาลสามชุก

ระบบบันทึกเวลาปฏิบัติงานและบริหารจัดการตารางเวรบุคลากร โรงพยาบาลสามชุก (Samchuk Hospital Attendance System V2 — Unified Standalone Application Framework)

---

## 1. ภาพรวมสถาปัตยกรรมมาตรฐาน SAM-DEV V1.4

**ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD**

| รายการ | รายละเอียด |
| :--- | :--- |
| **ชื่อระบบ (`appId`)** | `sam-att-v2-standalone` (`Sam_Att V2 Standalone`) |
| **หน่วยงาน** | โรงพยาบาลสามชุก |
| **เวอร์ชันฐาน (`package.json`)** | `2.0.0` (HF24.4 Business Logic + HF03 Intelligent Workspace + SAM-DEV V1.4 Architecture) |
| **มาตรฐานสถาปัตยกรรม** | **SAM-DEV V1.4 — Unified Standalone Application Framework** |
| **Windows Service ID** | `SamAttV2Standalone` (WinSW — ค้นหา `<ApplicationRoot>` แบบไดนามิก) |
| **Frontend Base Path** | `/Sam_Att/` |
| **API Base Path** | `/api/Sam_Att/` |
| **Health & Monitor Endpoints** | `/api/Sam_Att/health`, `/api/Sam_Att/health/ready`, `/api/Sam_Att/monitoring/sam-monitor` |
| **Scanner Bridge** | `ScannerReader/ScannerSyncCli.exe` (.NET 10.0 x86, Private Runtime support) |
| **Timezone** | `Asia/Bangkok` (UTC+07:00) |

---

## 2. โครงสร้าง Unified Standalone Layout (`<ApplicationRoot>`)

ทุกองค์ประกอบของระบบอยู่ภายใต้โฟลเดอร์หลัก `<ApplicationRoot>` เพียงโฟลเดอร์เดียว (ไม่มีการบังคับแยกพาธบน Drive ภายนอก หรือ Hardcode IP/Drive ในโค้ด):

```text
<ApplicationRoot>\
├── Install.ps1 / Configure.ps1 / Manage.ps1 / HealthCheck.ps1
├── Backup.ps1 / Restore.ps1 / Migrate.ps1 / Uninstall.ps1
├── application-manifest.json
├── App\          # Application Build (dist/), Backend, scripts/, ScannerReader/
├── Runtime\      # Private Node.js (Runtime\Node) & RequiredRuntimeComponents
├── Service\      # WinSW Service Wrapper (WinSW\ + ServiceConfiguration\)
├── Config\       # application.config.json (Zero Secrets) + .env.production (ACL protected)
├── Data\         # Local runtime data & uploaded assets
├── State\        # Isolated runtime state (e.g. automation engine state)
├── Backups\      # Application/, Database/, Full/ (.zip.enc + .sha256)
├── Update\       # Engine/, Downloads/, Releases/, Staging/, Requests/, Policy/, History/
├── Logs\         # Application/, Service/, Update/, Backup/, Audit/, Scanner/, Health/
├── Certs\        # TLS certs, backup-archive.key, release-trust.key (ACL protected)
├── Tools\        # Authorized administrative utilities
└── Docs\         # SAM-DEV V1.4 documentation suite
```

---

## 3. สคริปต์จัดการระบบหลัก 9 ตัว (`scripts/` Single Lifecycle Interface)

| สคริปต์ | หน้าที่หลัก |
| :--- | :--- |
| `scripts/Install.ps1` | เตรียมโครงสร้างโฟลเดอร์มาตรฐานใต้ `<ApplicationRoot>`, สร้างคีย์ท้องถิ่นที่จำเป็น, ตรวจ Private Runtime และติดตั้งสภาพแวดล้อมเริ่มต้น |
| `scripts/Configure.ps1` | สร้าง/อัปเดต `Config/application.config.json`, ตั้งค่า NTFS ACLs และลงทะเบียนบริการ `SamAttV2Standalone` |
| `scripts/Manage.ps1` | เริ่ม/หยุด/รีสตาร์ท และตรวจสถานะบริการ `SamAttV2Standalone` (`Start`, `Stop`, `Restart`, `Status`) |
| `scripts/Update.ps1` | อัปเดตและย้อนกลับเวอร์ชันตามนโยบาย Commit Pinning / Approved Release (`-TargetCommit`, `-SourceArchivePath`, `-Rollback`, `-DryRun`) |
| `scripts/HealthCheck.ps1` | ตรวจสอบสุขภาพระบบแบบ **Read-Only** (`Quick` / `Full`) ครอบคลุมพอร์ต, Config, ACLs, DB Connectivity และ `.sha256` |
| `scripts/Backup.ps1` | สำรองข้อมูล `-BackupType Application | Database | Full` พร้อมเข้ารหัส `SAMATT_ENC_V1` (AES-256-GCM) และ `.sha256` sidecar |
| `scripts/Restore.ps1` | ตรวจยืนยัน/พรีวิวแบบ Read-Only (`-Mode Verify | Preview | IsolatedRecoveryTest`) และกู้คืนเมื่อระบุ `-ConfirmRestore` เท่านั้น |
| `scripts/Migrate.ps1` | ค้นหาโครงสร้าง Multi-Root เดิมแบบ Read-Only (`-DiscoverOnly`) และย้าย/ส่งออกข้ามเซิร์ฟเวอร์แบบไม่ทำลายข้อมูลเดิม (`COPY -> CONFIGURE -> REGISTER -> START`) |
| `scripts/Uninstall.ps1` | ถอนการติดตั้งบริการและกฎ Firewall อย่างปลอดภัย พร้อมรักษา `Backups/`, `Config/` และ `Data/` ตามนโยบาย |

*(สคริปต์ Legacy Recovery / Compatibility ที่ CI และ Historical Rollback ยังใช้งานถูกจัดระเบียบไว้เฉพาะใน `scripts/migration/`)*

---

## 4. เอกสารคู่มือมาตรฐาน SAM-DEV V1.4 (`docs/`)

1. [`docs/SAM-DEV-V1.4.md`](./docs/SAM-DEV-V1.4.md) — มาตรฐานและหลักการออกแบบสถาปัตยกรรม SAM-DEV V1.4
2. [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) — สถาปัตยกรรม 12 โฟลเดอร์, Central Config 17 โดเมน และสัญญาระบบงานหลัก
3. [`docs/INSTALLATION.md`](./docs/INSTALLATION.md) — คู่มือติดตั้งและใช้งานสคริปต์ Lifecycle บน Windows Server
4. [`docs/CONFIGURATION.md`](./docs/CONFIGURATION.md) — คู่มือการตั้งค่าสภาพแวดล้อม, ข้อกำหนดเครื่องแม่ข่าย, เครื่องสแกนนิ้ว x86 และการแก้ไขปัญหา
5. [`docs/UPDATE.md`](./docs/UPDATE.md) — ระบบอัปเดต **3 โหมด** (GitHub Release / Manual ZIP Upload / Local Pre-staged) และ Pipeline 21 ขั้นตอน
6. [`docs/BACKUP-RESTORE.md`](./docs/BACKUP-RESTORE.md) — ระบบสำรองข้อมูลเข้ารหัส `SAMATT_ENC_V1` และการพรีวิว/กู้คืนอย่างปลอดภัย
7. [`docs/MIGRATION.md`](./docs/MIGRATION.md) — คู่มือการย้ายจาก Multi-Root เดิม และ Server-to-Server Portability
8. [`docs/SECURITY.md`](./docs/SECURITY.md) — มาตรการความปลอดภัย, Detached Trust Anchor, Traversal/ZIP-Slip Guards, V1.3/HF24 Compliance และ Secret Isolation
9. [`docs/SCANNER_TIME_MANAGEMENT.md`](./docs/SCANNER_TIME_MANAGEMENT.md) — สถาปัตยกรรม `ScannerTimeCli.exe` (.NET 10 win-x86) และ Shared Device Lock
10. [`docs/TEST-REPORT.md`](./docs/TEST-REPORT.md) — รายงานผลการตรวจสอบอัตโนมัติและรายการที่ต้องทดสอบบนเครื่องเป้าหมาย
11. [`docs/IMPLEMENTATION-STATUS.md`](./docs/IMPLEMENTATION-STATUS.md) — สถานะการพัฒนาองค์ประกอบทั้งหมดและ Production Guardrails
12. [`docs/CLEANUP-REPORT.md`](./docs/CLEANUP-REPORT.md) — รายงานผลการปรับโครงสร้างและลดความซับซ้อนของ Source Code (SAM-DEV V1.4)
13. [`docs/api.openapi.yaml`](./docs/api.openapi.yaml) — สัญญา OpenAPI 3.0.3 ของระบบ
14. [`CHANGELOG.md`](./CHANGELOG.md) — ประวัติการเปลี่ยนแปลงของระบบทั้งหมด
