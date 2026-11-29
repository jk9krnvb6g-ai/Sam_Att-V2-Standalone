# คู่มือการเตรียมเครื่องและติดตั้งบน Windows Server 2025 (`INSTALLATION_WINDOWS_SERVER.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.1` (`Easy Deployment & Migration Standard V1.1`)  
**เครื่องแม่ข่ายเป้าหมาย:** Windows Server 2025 Standard Evaluation (`10.2.0.23`, เครื่องเดิม `10.2.0.13`)  
**รูปแบบสถาปัตยกรรม:** Independent Standalone (`Browser -> HTTPS Port 4101 -> Node.js / Express -> MySQL 10.1.0.201:3306`, จัดการเซอร์วิสด้วย WinSW `SamAttV2Standalone`)

---

## 1. รายการซอฟต์แวร์และสิ่งจำเป็นก่อนติดตั้ง (Server Prerequisites — Phase 3)

ห้ามถอนหรือแก้ไขโปรแกรมเดิมบนเซิร์ฟเวอร์ที่ระบบอื่นอาจใช้งานอยู่ ให้ตรวจสอบเฉพาะรายการที่จำเป็นต่อไปนี้:

1. **ระบบปฏิบัติการและสิทธิ์:** Windows Server 2025 Standard (`10.2.0.23`), เปิด **Windows PowerShell 5.1 (Run as Administrator)**
2. **พื้นที่ดิสก์ (`D:\`):** มีพื้นที่ว่างอย่างน้อย `5 GB` (แนะนำ `>= 10 GB`) สำหรับโครงสร้างมาตรฐาน:
   - `D:\WebApps\Sam_Att\{App,Config,Service,Certs,Logs}`
   - `D:\Backups\Sam_Att`
   - `D:\Deployments\Sam_Att`
3. **Node.js & npm (ติดตั้งอยู่แล้วบนเครื่อง):**
   - **Node.js:** `v26.13.1` (รองรับช่วง `>=22.0.0 <27.0.0`, สามารถระบุพาธผ่าน `-NodeExecutablePath` ได้โดยไม่กระทบ Global PATH ของระบบอื่น)
   - **npm:** `11.20.0`
4. **Git for Windows:** `2.56.1`
5. **WinSW (Windows Service Wrapper x64):**
   - วางไฟล์ `WinSW-x64.exe` ไว้ที่ `D:\WebApps\Sam_Att\Service\SamAttV2Standalone.exe` (หรือในโฟลเดอร์โปรเจกต์ `Service\WinSW-x64.exe` เพื่อให้ Installer คัดลอกไปวางให้อัตโนมัติ)
6. **Scanner Runtime (สำหรับ `ScannerReader\ScannerSyncCli.exe`):**
   - **`.NET 10.0 Runtime (x86 / 32-bit)`** (`Microsoft.NETCore.App 10.0.x` ที่พาธ `C:\Program Files (x86)\dotnet\dotnet.exe`)
   - *หมายเหตุสำคัญ:* จากการตรวจ PE Binary Header จริง `ScannerSyncCli.exe` และไฟล์ `.dll` ทั้งหมดเป็น **32-bit `x86` (`0x014c`)** และเรียก Native SDK (`FK623Attend.dll`) ผ่าน P/Invoke โดยตรง **ไม่ต้องรัน `regsvr32`** และในช่วงทดลองติดตั้งระบบจะปิด `SCANNER_AUTO_SCHEDULER_ENABLED=false` (Standby Mode) ไว้เสมอเพื่อไม่ให้ชนกับเครื่องเดิม `10.2.0.13`
7. **การแยกฐานข้อมูลทดสอบ (Test Database Isolation สำหรับการทดลองติดตั้ง):**
   - ในช่วงทดลองติดตั้งบน `10.2.0.23` ให้ใช้ **MySQL Test Database** (เช่น `samchuk_attendance_v2_test`) และ **Test Account** (เช่น `sam_att_test`) ที่ไม่มีสิทธิ์แก้ไข Production Database จริง
   - ระบบบังคับ **Zero Auto-Migration / Zero Auto-Seed** ในโหมด Production Startup (`NODE_ENV=production`)

---

## 2. คำสั่งตรวจสอบความพร้อมก่อนติดตั้ง (Exact Preflight Command)

รันใน **Windows PowerShell 5.1 (Run as Administrator)** จากโฟลเดอร์ Source Code (ไม่เปลี่ยนแปลงเครื่องหรือฐานข้อมูลใดๆ ทั้งสิ้น):

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Preflight_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -HttpsPort 4101 -MysqlHost "10.1.0.201" -MysqlPort 3306
```

---

## 3. คำสั่งจำลองการติดตั้งโดยไม่แก้ไขระบบจริง (Exact Installer DryRun Command)

รันเพื่อตรวจสอบพารามิเตอร์ พาธ และสิทธิ์โดยไม่สร้างไฟล์ ไม่สร้าง Lock ไม่เปิด Firewall และไม่แก้ไขฐานข้อมูล (`-DryRun`):

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Install_Sam_Att.ps1 -Mode FreshInstall -SamAttRoot "D:\WebApps\Sam_Att" -BackupDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -ServerIpSan "10.2.0.23" -HttpsPort 4101 -FirewallRemoteAddress "10.2.0.0/24,10.1.0.201" -DbHost "10.1.0.201" -DbPort 3306 -DbName "samchuk_attendance_v2_test" -DbUser "sam_att_test" -ConfirmDatabaseTarget -DryRun
```

---

## 4. คำสั่งติดตั้งจริงเมื่อเข้าสู่ Phase 4 (FreshInstall ด้วย Test Database)

เมื่อ Preflight และ DryRun ผ่านเรียบร้อยแล้ว และผู้ดูแลระบบยืนยันชื่อ Test Database / Test Account แล้ว:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Install_Sam_Att.ps1 -Mode FreshInstall -SamAttRoot "D:\WebApps\Sam_Att" -BackupDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -ServerIpSan "10.2.0.23" -HttpsPort 4101 -FirewallRemoteAddress "10.2.0.0/24,10.1.0.201" -DbHost "10.1.0.201" -DbPort 3306 -DbName "samchuk_attendance_v2_test" -DbUser "sam_att_test" -GenerateSelfSignedCertIfMissing -TrustGeneratedCertInLocalMachineRoot
```

*(สคริปต์จะถามยืนยัน Target Database `YES` และรับรหัสผ่าน MySQL แบบ `SecureString` โดยไม่แสดงรหัสผ่านบนหน้าจอ จากนั้นจะสร้าง `D:\WebApps\Sam_Att\Config\.env` นอก Git Repo พร้อมจำกัดสิทธิ์ NTFS ACL ด้วย `icacls`, รัน `npm ci`, `typecheck`, `lint`, Isolated Sandbox Test Gate, `npm run build`,Read-Only `db:preflight`, ลงทะเบียนเซอร์วิส `SamAttV2Standalone` และตรวจ `HealthCheck_Sam_Att.ps1`)*

---

## 5. การตรวจสอบสถานะหลังติดตั้ง (Strict Production Health Check)

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\HealthCheck_Sam_Att.ps1 -HostName "10.2.0.23" -Port 4101 -ServiceName "SamAttV2Standalone" -AppDir "D:\WebApps\Sam_Att\App"
```

- **Production URL:** `https://10.2.0.23:4101/Sam_Att/`
- **API Health URL:** `https://10.2.0.23:4101/api/Sam_Att/health`

