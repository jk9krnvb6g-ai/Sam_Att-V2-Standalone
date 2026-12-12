# มาตรฐาน SAM-DEV V1.4 — Unified Standalone Application Framework

**องค์กร:** โรงพยาบาลสามชุก  
**ระบบ:** SAM_ATT V2 Standalone  
**หลักการหลัก:** **ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD**

---

## 1. เป้าหมายเชิงสถาปัตยกรรม

มาตรฐาน **SAM-DEV V1.4** ยกระดับจากการติดตั้งแบบกระจายหลาย Root (`D:\WebApps\Sam_Att`, `D:\Deployments\Sam_Att`, `D:\Backups\Sam_Att`, `D:\Installers\Sam_Att`) ให้รวมศูนย์อยู่ภายใต้ **Application Root เดียว (`<ApplicationRoot>`)** เพื่อให้ง่ายต่อการติดตั้ง สำรองข้อมูล กู้คืน อัปเดต และย้ายเครื่องเซิร์ฟเวอร์ โดยไม่มี Path, IP หรือ Credential ฝังตายตัวในซอร์สโค้ด

## 2. โครงสร้างโฟลเดอร์มาตรฐาน

```text
<ApplicationRoot>/
├── App/            # โปรแกรมพร้อมรัน (dist/, backend/, database/, ScannerReader/)
├── Config/         # .env (Secrets) + application.config.json (17 หมวด Non-Secret)
├── Runtime/        # Private Node.js Runtime (>=22 <27) + RequiredRuntimeComponents
├── Service/        # WinSW wrapper (SamAttV2Standalone) + winsw-sam-att.xml
├── Certs/          # server.crt, server.key, backup-archive.key
├── Data/           # ข้อมูลถาวรของแอปพลิเคชัน
├── State/          # สถานะ runtime / automation / scanner_locks
├── Logs/           # บันทึกการทำงาน (ไม่ถูกแพ็กรวมใน Full Backup เพื่อกันซ้อน)
├── Update/         # Downloads/, Staging/, Releases/, Requests/, Policy/, History/
├── Backups/        # Application/, Database/, Full/
├── Tools/          # เครื่องมือดูแลระบบเพิ่มเติมและสคริปต์เสริม
└── Docs/           # คู่มือสถาปัตยกรรมและเอกสารปฏิบัติการ SAM-DEV V1.4
```

## 3. สคริปต์จัดการวงจรชีวิตมาตรฐาน 8 ไฟล์ (Root Management Scripts)

| สคริปต์ | หน้าที่หลัก |
| :--- | :--- |
| `Install.ps1` | ติดตั้ง Fresh / Repair / MigrateFromLegacy, ตั้งค่า ACL, ลงทะเบียน WinSW |
| `Configure.ps1` | แสดง ตรวจสอบ Render WinSW XML และตั้งค่า Non-Secret Configuration |
| `Manage.ps1` | ควบคุมเฉพาะ Service `SamAttV2Standalone` (`Status`/`Start`/`Stop`/`Restart`/`Logs`) |
| `HealthCheck.ps1` | ตรวจสอบ Service, Runtime, TLS, Disk, Scanner และ HTTPS Probe (Read-Only) |
| `Uninstall.ps1` | ถอนการติดตั้งแบบปลอดภัย (`-ConfirmUninstall`, เก็บ Config/Certs/Data/Backups ไว้) |
| `Backup.ps1` | สำรอง Application / Database (`mariadb-dump`) / Full พร้อมเข้ารหัส AES-256-GCM และ `.sha256` |
| `Restore.ps1` | ตรวจสอบ (`Verify`/`Preview`) และกู้คืนเมื่อยืนยัน `-ConfirmRestore` |
| `Migrate.ps1` | ย้ายจาก Multi-Root หรือย้ายเครื่องด้วยรูปแบบ Non-Destructive (`COPY -> CONFIGURE -> REGISTER -> START`) |
