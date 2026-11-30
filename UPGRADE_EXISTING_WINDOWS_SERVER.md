# คู่มืออัปเกรดเครื่องเซิร์ฟเวอร์จริง Windows Server 2025 (`10.2.0.23`) อย่างปลอดภัย

> **คำเตือนสำคัญ:** ห้ามรัน `Install_Sam_Att.ps1 -Mode FreshInstall` ทับเซิร์ฟเวอร์ที่ทำงานอยู่แล้ว (`10.2.0.23`) เพื่อป้องกันการรบกวนบริการที่รันอยู่ — ให้ใช้ขั้นตอน Non-Destructive Upgrade ด้านล่างซึ่งรักษา `D:\WebApps\Sam_Att\Config\.env`, `D:\WebApps\Sam_Att\Certs\`, ฐานข้อมูล MariaDB (`10.1.0.201:3306`) และข้อมูลทั้งหมดไว้ครบถ้วน

---

## ขั้นตอนที่ 1: ตรวจสอบไฟล์ Backup & อัปเดตโค้ดลง `D:\WebApps\Sam_Att\App` (PowerShell as Administrator)

```powershell
# 1. สำรอง Application Snapshot ก่อนอัปเดต (ไม่แตะฐานข้อมูล)
& "D:\WebApps\Sam_Att\App\Backup_Sam_Att.ps1"

# 2. อัปเดตซอร์สโค้ดและ Build ใหม่ผ่านคำสั่งมาตรฐาน SAM-DEV V1.2
Set-Location "D:\WebApps\Sam_Att\App"
& ".\Update.ps1" -NodeExecutablePath "C:\Program Files\nodejs\node.exe"
```

---

## ขั้นตอนที่ 2: ตรวจสอบ Database Preflight และ Reconcile Schema Drift (หากพบ Drift จาก Migration 006)

```powershell
Set-Location "D:\WebApps\Sam_Att\App"
$env:SAM_ATT_ENV_PATH = "D:\WebApps\Sam_Att\Config\.env"

# 1. ตรวจสอบแบบ Read-Only 100% (ไม่มี DDL/DML)
npm run db:preflight

# 2. เฉพาะกรณีที่รายงานพบ Schema Drift (เช่น ตาราง/คอลัมน์ 006 มีอยู่ครบแล้วแต่ไม่มีแถวใน schema_migrations):
npm run db:reconcile -- --confirm
npm run db:preflight
```

---

## ขั้นตอนที่ 3: ตั้งค่า Least-Privilege ACLs และลงทะเบียน Update Worker (`SamAttUpdateWorker`)

```powershell
Set-Location "D:\WebApps\Sam_Att\App"

# 1. ตั้งค่า NTFS ACLs (Read บน App/Config/Certs/Service, Modify บน Logs/requests/state) และลงทะเบียน Task SamAttUpdateWorker (NT AUTHORITY\SYSTEM)
& ".\scripts\Register_UpdateWorker.ps1"

# 2. ตรวจสอบความพร้อมของบริการ HTTPS (4101), WinSW PID Ownership, TLS Trust, Release Manifest และ /Sam_Att/favicon.ico
& ".\HealthCheck_Sam_Att.ps1" -HostName "10.2.0.23" -Port 4101 -ServiceName "SamAttV2Standalone" -AppDir "D:\WebApps\Sam_Att\App"
```

---

## ขั้นตอนที่ 4: หากต้องการ Rollback ฉุกเฉิน

```powershell
Set-Location "D:\WebApps\Sam_Att\App"
& ".\Update.ps1" -Rollback -UseLastKnownGood
```
