# Sam_Att V2 Standalone — โรงพยาบาลสามชุก

ระบบบันทึกเวลาปฏิบัติงานและบริหารจัดการตารางเวรบุคลากร โรงพยาบาลสามชุก (Samchuk Hospital Attendance System V2 — Independent Standalone Application)

---

## 1. ข้อมูลระบบและสถาปัตยกรรม (Production Architecture)

| รายการ | รายละเอียด |
| :--- | :--- |
| **ชื่อระบบ** | Sam_Att V2 Standalone |
| **หน่วยงาน** | โรงพยาบาลสามชุก |
| **มาตรฐานการพัฒนา** | **SAM-DEV V1.3 FINAL EDITION** (Easy Deployment Kit & UAT Workflow Optimization) |
| **Windows Server (ใหม่)** | Windows Server 2025 Standard Evaluation (`10.2.0.23`) |
| **Windows Server (เดิม)** | `10.2.0.13` |
| **Runtime Mode** | Independent Standalone Node.js Application (`v26.13.1`, ไม่พึ่งพา IIS) |
| **Windows Service ID** | `SamAttV2Standalone` (`Sam_Att V2 Standalone` — WinSW, Automatic Delayed Start) |
| **HTTPS Port** | `4101` |
| **Frontend URL** | `https://10.2.0.23:4101/Sam_Att/` |
| **API Base URL** | `https://10.2.0.23:4101/api/Sam_Att/` |
| **Health Check Endpoints** | `/api/Sam_Att/health`, `/api/Sam_Att/health/live`, `/api/Sam_Att/health/ready`, `/Sam_Att/health` |
| **MySQL Server** | `10.1.0.201:3306` (Database: `samchuk_attendance_v2`, HOSOffice: `hosoffice`, Read-Only Startup) |
| **Scanner Bridge** | `ScannerSyncCli.exe` (.NET 10.0 Runtime x86 / 32-bit, Native SDK DLLs) |
| **Timezone** | `Asia/Bangkok` (UTC+07:00) |

---

## 2. โครงสร้างโฟลเดอร์มาตรฐานบน Drive D และการจัดระเบียบไฟล์ (SAM-DEV V1.3 Standard Layout)

```text
D:\WebApps\Sam_Att\
├── App\            # Source Code, Production Build (dist/), node_modules, BAT/, PowerShell/, Docs/
├── Config\         # Production .env (แยกนอก Git Working Tree เพื่อความปลอดภัยในการ Deploy)
├── Logs\           # application.log, error.log, scanner.log, security-audit.log, deployment.log, service logs
├── Service\        # SamAttV2Standalone.exe (WinSW) และ SamAttV2Standalone.xml
├── Certs\          # server.crt, server.key (HTTPS TLS Certificate & Private Key, IP SAN 10.2.0.23)
└── Tools\          # เครื่องมือที่ได้รับอนุมัติภายนอก App (จำกัดสิทธิ์แก้ไขเฉพาะ OS Administrators และ SYSTEM)

D:\Backups\Sam_Att\      # Application Release Snapshots, last_known_good.json & backup-manifest.json (SHA-256)
D:\Deployments\Sam_Att\  # Staging Workspace, approved-releases.json, Tools\ และ lifecycle.lock
```

การจัดระเบียบไฟล์ชุดปฏิบัติการตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:
- `BAT/` — ชุดคำสั่ง Batch Launchers 6 ไฟล์ พร้อม `BAT/README.txt` (UTF-8 ภาษาไทยและอังกฤษ)
- `PowerShell/` — ชุดสคริปต์ PowerShell 5.1 ที่ผ่านการตรวจสอบแล้ว พร้อม `PowerShell/README.txt` (UTF-8 ภาษาไทยและอังกฤษ)
- `Docs/` — เอกสารคู่มือระบบและรายงานความสอดคล้อง พร้อม `Docs/README.txt` (UTF-8 ภาษาไทยและอังกฤษ)

---

## 3. ชุดคำสั่ง Easy Deployment Kit (SAM-DEV V1.3 — 6 BAT Launchers & PowerShell 5.1)

| ไฟล์ BAT Launcher (`BAT/` และ Root) | สคริปต์ PowerShell (`PowerShell/` และ Root) | หน้าที่ |
| :--- | :--- | :--- |
| `Install_Sam_Att.bat` | `Install_Sam_Att.ps1` | ติดตั้งระบบ ซ่อมแซม (`Repair`) หรือตรวจความพร้อม (`PreflightOnly`) สร้างโฟลเดอร์บนไดรฟ์ D: (รวมถึง `Tools/` ที่จำกัดสิทธิ์แก้ไขเฉพาะ OS Administrators) ตั้งค่า NTFS ACL ลงทะเบียนบริการ `SamAttV2Standalone` และเปิด Firewall เฉพาะ TCP 4101 |
| `Update_Sam_Att.bat` | `Update_Sam_Att.ps1` / `Update.ps1` / `Deploy_Sam_Att.ps1` | อัปเดตระบบด้วย **Exact Approved Git Commit (40-hex)** เท่านั้น แสดง `Current Commit` และ `Target Commit` ปฏิเสธ `main`/`latest` ตรวจสอบ Working Tree สำรองข้อมูลพร้อมตรวจ SHA-256 แยกขั้นตอน Build สิทธิ์ต่ำ (`SamAttBuilder`) หยุดเฉพาะ `SamAttV2Standalone` ตรวจ HTTPS Health/DB/Commit และ Auto-Rollback เฉพาะ App หากล้มเหลว |
| `Rollback_Sam_Att.bat` | `Rollback_Sam_Att.ps1` | ย้อนกลับเฉพาะไฟล์ Application ไปยัง Snapshot ล่าสุดที่ผ่านการตรวจสอบ SHA-256 Manifest ก่อนหยุดบริการ โดยไม่กู้คืนหรือแก้ไขฐานข้อมูลอัตโนมัติ |
| `Backup_Sam_Att.bat` | `Backup_Sam_Att.ps1` | สำรองไฟล์ Application, `Config\.env`, Service XML และ `release-manifest.json` ไปยัง `D:\Backups\Sam_Att` พร้อมสร้าง `backup-manifest.json` (SHA-256 ทุกไฟล์) |
| `Check_Sam_Att.bat` | `Check_Sam_Att.ps1` / `Preflight_Sam_Att.ps1` / `HealthCheck_Sam_Att.ps1` | ตรวจสอบความพร้อมและสถานะระบบแบบ **Read-Only 100%** (Current Commit, Approved Releases, Working Tree, Lifecycle Lock, Preflight 14 ข้อ และ HTTPS Health 4101) |
| `Restart_Sam_Att.bat` | `Restart_Sam_Att.ps1` | รีสตาร์ทเฉพาะบริการ `SamAttV2Standalone` ภายใต้ `Shared Atomic Lifecycle Lock` พร้อมตรวจสอบ HTTPS Health, Database และ Actual Commit หลังรีสตาร์ท |

---

## 4. สารบัญเอกสารคู่มือ (Phase 2 Production Documentation)

1. [INSTALLATION_WINDOWS_SERVER.md](./INSTALLATION_WINDOWS_SERVER.md) — คู่มือการติดตั้งบน Windows Server 2025 (`10.2.0.23`)
2. [SERVER_REQUIREMENTS.md](./SERVER_REQUIREMENTS.md) — ข้อกำหนดด้าน Hardware, OS, Software และ Network
3. [PRODUCTION_CONFIGURATION.md](./PRODUCTION_CONFIGURATION.md) — คู่มือการตั้งค่า `D:\WebApps\Sam_Att\Config\.env`
4. [DATABASE_SAFETY.md](./DATABASE_SAFETY.md) — มาตรการความปลอดภัยฐานข้อมูล MySQL (`10.1.0.201`) แบบ Read-Only Preflight
5. [SCANNER_CONFIGURATION.md](./SCANNER_CONFIGURATION.md) — การตั้งค่าเครื่องสแกนลายนิ้วมือ, SDK 32-bit และ Standby Mode
6. [HTTPS_SETUP.md](./HTTPS_SETUP.md) — การติดตั้งและตรวจสอบใบรับรอง HTTPS บนพอร์ต `4101`
7. [DEPLOYMENT_GUIDE.md](./DEPLOYMENT_GUIDE.md) — คู่มือการอัปเดตระบบจาก GitHub (CLI และ GitHub Update Center)
8. [BACKUP_ROLLBACK.md](./BACKUP_ROLLBACK.md) — คู่มือการสำรองระบบและการย้อนกลับ (Rollback)
9. [TROUBLESHOOTING.md](./TROUBLESHOOTING.md) — คู่มือการแก้ไขปัญหาและการอ่านไฟล์ Log
10. [PRODUCTION_CHECKLIST.md](./PRODUCTION_CHECKLIST.md) — รายการตรวจสอบก่อนเปิดใช้งานจริง
11. [MIGRATION_CUTOVER.md](./MIGRATION_CUTOVER.md) — แผนการย้ายระบบจากเซิร์ฟเวอร์เดิม (`10.2.0.13`) มายังเซิร์ฟเวอร์ใหม่ (`10.2.0.23`)
12. [PHASE2_AUDIT_REPORT.md](./PHASE2_AUDIT_REPORT.md) — รายงานผลการตรวจสอบ Source Code และการแก้ไขใน Phase 2
13. [PHASE2_TEST_REPORT.md](./PHASE2_TEST_REPORT.md) — รายงานผลการทดสอบอัตโนมัติ (Automated Test Matrix)
14. [CHANGELOG.md](./CHANGELOG.md) — ประวัติการเปลี่ยนแปลงของระบบ

---

## 5. ความสามารถล่าสุดใน HOTFIX #24.4 FINAL (`v2.1.38` — Consolidated Completion Gate)

- **การประมวลผลการลงเวลาย้อนหลังจากฐานข้อมูล (`BUG-05`):**
  - รองรับ **6 Date Modes** (`TODAY`, `THIS_MONTH`, `PREVIOUS_MONTH`, `MONTHLY`, `CUSTOM_RANGE`, `FULL_HISTORICAL`) โดยสามารถประมวลผลซ้ำจาก `raw_scans` ในฐานข้อมูลได้โดยตรงผ่าน `POST /api/Sam_Att/attendance/process-historical` (`hardwarePullExecuted: false`) โดยไม่ต้องดึงจากเครื่องสแกนใหม่ และรองรับช่วงวันที่ขนาดใหญ่แบบ Chunked Execution + Mixed Open/Closed Periods + `retryBatches`
- **นโยบายศูนย์อัปเดต 3 โหมดและการส่งมอบ Release Artifact (`BUG-01..03`, `BUG-06`):**
  - **Mode A (Version Check):** เปิดใช้งานตลอดแบบ Read-Only (`POST /api/Sam_Att/deployment/check-updates`, Reject `GET` ด้วย HTTP `405`)
  - **Mode B (Manual Web Update):** ทำงานเมื่อผู้ดูแลระบบกดสั่งและผ่าน Readiness Gates + `SAM_ATT_WEB_UPDATE_ENABLED=true` + Approved Forward Release (**ไม่ถูกปิดด้วย `autoUpdate=false`**) พร้อมตรวจ GitHub Release URL Allowlist, `.sha256` Sidecar, `build-provenance.json` และ `ScannerTimeCli.manifest.json` รวมถึงการป้องกัน Downgrade แบบ Forward-Only
  - **Mode C (Automatic Update):** ปิดตายตัวด้วย `autoUpdate: false` ใน `approved-releases.json`
- **การปรับปรุง UX และความเสถียร (`BUG-04`, `UX-01..04`):**
  - ปุ่มซิงค์วันหยุดราชการพร้อมคำแนะนำวินิจฉัย, หน้าจอ Scanner Time แบบ Card View / Table View พร้อมข้อความเวลาคลาดเคลื่อนภาษาไทย และ HR Attendance Review Modal แบบ Centered Modal พร้อม Focus Trap และ Double-Submit Guard

