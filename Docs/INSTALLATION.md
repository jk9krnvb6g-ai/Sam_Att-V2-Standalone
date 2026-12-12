# คู่มือการติดตั้งระบบ SAM_ATT V2 Standalone (SAM-DEV V1.4)

## 1. ข้อกำหนดเบื้องต้นบน Windows Server

- Windows PowerShell 5.1 ขึ้นไป
- .NET 10.0 x86 Runtime (เฉพาะเครื่องที่เชื่อมต่อเครื่องสแกนผ่าน `ScannerTimeCli.exe` / `ScannerSyncCli.exe`)
- MariaDB / MySQL Client (`mariadb-dump`) และ MariaDB Server (ข้อมูล HOSOffice เป็น Read-Only หรือจำกัดสิทธิ์ตามนโยบาย)
- Node.js Private Binary วางไว้ที่ `<ApplicationRoot>\Runtime\Node\node.exe` (รองรับช่วง `>=22 <27`)

## 2. ขั้นตอนการติดตั้งใหม่ (Fresh Install)

สามารถติดตั้งได้บนทุก Drive และรองรับโฟลเดอร์ที่มีช่องว่าง เช่น `C:\Hospital Apps\Sam Att V2`:

```powershell
# 1. ทดสอบ Dry-Run ก่อนเขียนไฟล์จริง
.\Install.ps1 -Mode FreshInstall -ApplicationRoot "D:\Apps\Sam_Att_V2" -ConfirmDatabaseTarget -DbPassword "<DB_PASSWORD>" -DryRun

# 2. ติดตั้งจริงและสร้าง Config + ACL + Render WinSW XML
.\Install.ps1 -Mode FreshInstall -ApplicationRoot "D:\Apps\Sam_Att_V2" -ConfirmDatabaseTarget -DbPassword "<DB_PASSWORD>"
```

## 3. การตั้งค่าหลังติดตั้งและการเริ่มบริการ

```powershell
# ตรวจสอบค่า Configuration (ไม่แสดงความลับ)
.\Configure.ps1 -Mode Validate -ApplicationRoot "D:\Apps\Sam_Att_V2"

# สร้างและตรวจสอบ WinSW XML แบบ Relative Root
.\Configure.ps1 -Mode RenderServiceXml -ApplicationRoot "D:\Apps\Sam_Att_V2"

# ตรวจสอบสถานะและสุขภาพระบบ
.\Manage.ps1 -Action Status -ApplicationRoot "D:\Apps\Sam_Att_V2"
.\HealthCheck.ps1 -ApplicationRoot "D:\Apps\Sam_Att_V2"
```

## 4. การถอนการติดตั้งอย่างปลอดภัย

คำสั่งถอนการติดตั้งจะคงโฟลเดอร์ `Config`, `Certs`, `Data` และ `Backups` ไว้เสมอ และหยุดเฉพาะ `SamAttV2Standalone`:

```powershell
.\Uninstall.ps1 -ApplicationRoot "D:\Apps\Sam_Att_V2" -ConfirmUninstall
```
