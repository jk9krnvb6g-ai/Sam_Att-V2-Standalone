# คู่มือการใช้งาน Easy Deployment Kit (SAM-DEV V1.3 FINAL EDITION)
## โครงการ: Sam_Att V2 Standalone — โรงพยาบาลสามชุก

---

## 1. ภาพรวมโครงสร้างไฟล์ตามมาตรฐาน SAM-DEV V1.3

ระบบ Sam_Att V2 Standalone ได้รับการจัดระเบียบไฟล์ชุดปฏิบัติการออกเป็น 3 กลุ่มหลัก พร้อมคงไฟล์ระดับ Root และ `scripts/` ไว้เพื่อความเข้ากันได้ย้อนหลัง (100% Backward Compatibility):

```text
Sam_Att-V2-Standalone/
├── BAT/                         # ชุดคำสั่ง Batch Launchers 6 ไฟล์สำหรับผู้ดูแลระบบ
│   ├── Install_Sam_Att.bat
│   ├── Update_Sam_Att.bat
│   ├── Rollback_Sam_Att.bat
│   ├── Backup_Sam_Att.bat
│   ├── Check_Sam_Att.bat
│   ├── Restart_Sam_Att.bat
│   └── README.txt               # คำอธิบายรายไฟล์ (UTF-8 ภาษาไทย & อังกฤษ)
├── PowerShell/                  # ชุดสคริปต์ PowerShell 5.1 ที่ผ่านการตรวจสอบแล้ว (7-bit ASCII)
│   ├── Install_Sam_Att.ps1
│   ├── Update_Sam_Att.ps1
│   ├── Deploy_Sam_Att.ps1
│   ├── Rollback_Sam_Att.ps1
│   ├── Backup_Sam_Att.ps1
│   ├── Check_Sam_Att.ps1
│   ├── Restart_Sam_Att.ps1
│   ├── HealthCheck_Sam_Att.ps1
│   ├── Preflight_Sam_Att.ps1
│   ├── Uninstall_Sam_Att.ps1
│   └── README.txt               # คำอธิบายรายไฟล์ (UTF-8 ภาษาไทย & อังกฤษ)
└── Docs/                        # เอกสารคู่มือระบบและมาตรฐาน SAM-DEV V1.3
    ├── EASY_DEPLOYMENT_KIT_GUIDE.md
    ├── SAM_DEV_V1_3_COMPLIANCE.md
    ├── DEPLOYMENT_GUIDE.md
    ├── BACKUP_ROLLBACK.md
    ├── DATABASE_SAFETY.md
    ├── HTTPS_SETUP.md
    ├── INSTALLATION_WINDOWS_SERVER.md
    ├── PRODUCTION_CHECKLIST.md
    └── README.txt               # คำอธิบายรายไฟล์ (UTF-8 ภาษาไทย & อังกฤษ)
```

บนเซิร์ฟเวอร์ Production (`10.2.0.23`) โครงสร้างโฟลเดอร์บนไดรฟ์ `D:` เป็นดังนี้:
- `D:\WebApps\Sam_Att\App` — ซอร์สโค้ดและชุด Build ของระบบ
- `D:\WebApps\Sam_Att\Config\.env` — ไฟล์ตั้งค่า Production (อยู่นอก Git Repository)
- `D:\WebApps\Sam_Att\Certs` — ใบรับรอง `server.crt` และ `server.key` (IP SAN `10.2.0.23`)
- `D:\WebApps\Sam_Att\Logs` — ไฟล์บันทึกการทำงาน (`application.log`, `deployment.log`, `security-audit.log`)
- `D:\WebApps\Sam_Att\Service` — บริการ Windows Service `SamAttV2Standalone`
- `D:\WebApps\Sam_Att\Tools` — เครื่องมือที่ได้รับอนุมัติภายนอก `App` (จำกัดสิทธิ์แก้ไขเฉพาะ OS Administrators และ SYSTEM)
- `D:\Backups\Sam_Att` — โฟลเดอร์เก็บ Snapshot สำรองข้อมูลพร้อม `backup-manifest.json` (SHA-256)
- `D:\Deployments\Sam_Att` — โฟลเดอร์ Staging, `approved-releases.json`, `Tools` และ `lifecycle.lock`

---

## 2. วิธีใช้งานชุดคำสั่ง BAT ทั้ง 6 ไฟล์

### 2.1 `Check_Sam_Att.bat` — ตรวจสอบความพร้อมและสถานะระบบ (Read-Only 100%)
ใช้ตรวจสอบรุ่นปัจจุบัน (`Current Commit`), นโยบาย `approved-releases.json`, สถานะ Git Working Tree, สถานะ Lock, ผลตรวจ Preflight 14 ข้อ และสถานะ HTTPS Health พอร์ต 4101 โดยไม่แก้ไขข้อมูลใดๆ:
```cmd
BAT\Check_Sam_Att.bat
```
หากต้องการตรวจสอบล่วงหน้าว่าหมายเลข Commit เป้าหมายได้รับอนุมัติหรือไม่:
```cmd
BAT\Check_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
```

### 2.2 `Backup_Sam_Att.bat` — สำรองข้อมูลระบบพร้อม SHA-256 Manifest
ใช้สำรองข้อมูล `App`, `Config\.env`, `Service XML` และ `release-manifest.json` ไปยัง `D:\Backups\Sam_Att`:
```cmd
BAT\Backup_Sam_Att.bat
```

### 2.3 `Update_Sam_Att.bat` — อัปเดตระบบด้วย Exact Approved Git Commit
ใช้อัปเดตระบบไปยัง Commit ที่ระบุไว้ใน `approved-releases.json` เท่านั้น (ระบบไม่อนุมัติ `main` หรือ `latest` อัตโนมัติ):
```cmd
BAT\Update_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
```
**ลำดับการทำงานอัตโนมัติของ `Update_Sam_Att.bat`**:
1. ตรวจสอบและปฏิเสธชื่อ Branch/Tag ลอยตัว (`main`, `master`, `latest`, `HEAD`) ทันที
2. แสดง `Current Commit` และ `Target Commit` บนหน้าจออย่างชัดเจน
3. ตรวจสอบความสะอาดของ Git Working Tree และความพร้อมของระบบ
4. จอง `Shared Atomic Lifecycle Lock` (`D:\Deployments\Sam_Att\lifecycle.lock`)
5. รันขั้นตอน `npm ci --include=dev`, `typecheck`, `lint`, `test` (ใน Isolated OS Temp Sandbox) และ `build` ภายใต้บัญชีสิทธิ์ต่ำ (`SamAttBuilder`)
6. สำรองข้อมูลชุดปัจจุบันด้วย `Backup_Sam_Att.ps1` และตรวจสอบ `backup-manifest.json` + SHA-256 Checksum
7. หยุดเฉพาะบริการ `SamAttV2Standalone` เท่านั้น (ไม่กระทบ `ProcurementStandalone` หรือ IIS)
8. สลับไฟล์เข้าสู่ `D:\WebApps\Sam_Att\App` และตรวจสอบ Runtime Module Isolation
9. เริ่มบริการ `SamAttV2Standalone` และรัน `HealthCheck_Sam_Att.ps1` ตรวจสอบ HTTPS พอร์ต 4101, Database และ Actual Commit
10. หากขั้นตอนเปิดใช้งานหรือ HealthCheck ล้มเหลว ระบบจะเรียก `Rollback_Sam_Att.ps1` เพื่อย้อนกลับเฉพาะ Application อัตโนมัติทันที (โดยไม่แตะต้องฐานข้อมูล)

### 2.4 `Rollback_Sam_Att.bat` — ย้อนกลับเฉพาะ Application (Application-Only Rollback)
ใช้ย้อนกลับไปยัง Snapshot ล่าสุดที่ผ่านการตรวจสอบ (`last_known_good.json`):
```cmd
BAT\Rollback_Sam_Att.bat
```
หรือระบุโฟลเดอร์ Snapshot ที่ต้องการ:
```cmd
BAT\Rollback_Sam_Att.bat -SnapshotDir "D:\Backups\Sam_Att\Sam_Att_Backup_YYYYMMDD_HHMMSS"
```

### 2.5 `Restart_Sam_Att.bat` — รีสตาร์ทบริการอย่างปลอดภัยภายใต้ Operation Lock
ใช้รีสตาร์ทเฉพาะบริการ `SamAttV2Standalone` พร้อมตรวจสอบ HTTPS Health พอร์ต 4101 หลังรีสตาร์ท:
```cmd
BAT\Restart_Sam_Att.bat
```

### 2.6 `Install_Sam_Att.bat` — ติดตั้งหรือซ่อมแซมโครงสร้างระบบ
ใช้สำหรับการติดตั้งครั้งแรก (`FreshInstall`) หรือซ่อมแซมโครงสร้างโฟลเดอร์และสิทธิ์ NTFS ACL (`Repair`):
```cmd
BAT\Install_Sam_Att.bat -Mode FreshInstall -FirewallRemoteAddress "10.2.0.0/24,10.1.0.0/24"
BAT\Install_Sam_Att.bat -Mode Repair -FirewallRemoteAddress "10.2.0.0/24,10.1.0.0/24"
```
