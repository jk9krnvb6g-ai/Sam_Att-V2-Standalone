# คู่มืออัปเกรดเครื่องเซิร์ฟเวอร์จริง Windows Server 2025 (`10.2.0.23`) อย่างปลอดภัย (SAM-DEV V1.2)

> **คำเตือนสำคัญ:** ห้ามรัน `Install_Sam_Att.ps1 -Mode FreshInstall` ทับเซิร์ฟเวอร์ที่ทำงานอยู่แล้ว (`10.2.0.23`) — ให้ใช้ขั้นตอน Non-Destructive Upgrade ด้านล่างซึ่งรักษา `D:\WebApps\Sam_Att\Config\.env`, `D:\WebApps\Sam_Att\Certs\`, ฐานข้อมูล MariaDB (`10.1.0.201:3306`) และข้อมูลทั้งหมดไว้ครบถ้วน โดย**ไม่แก้ไข Schema อัตโนมัติ** และ**ไม่เขียนทับฐานข้อมูล**

---

## ขั้นตอนที่ 1: เตรียมนโยบายรุ่นที่ผ่านการอนุมัติ (`approved-releases.json`)

ตรวจสอบไฟล์ `D:\Deployments\Sam_Att\approved-releases.json` (หรือในโฟลเดอร์ชุดอัปเกรดที่แตกออกมา) ให้มีรายการรุ่นล่าสุดพร้อมค่าจริง:
- `autoUpdate`: `false`
- `commitSha`: 40-hex เต็มของรุ่นที่อนุมัติ
- `artifactSha256`: 64-hex ของไฟล์ Archive (`.zip`) ของรุ่นนั้น
- `provenance`: แหล่งที่มาที่ตรวจสอบได้
- `artifactUrl` (กรณีดาวน์โหลดจาก GitHub Releases HTTPS อัตโนมัติ) หรือวางไฟล์ `.zip` ไว้ที่ `D:\Deployments\Sam_Att\artifacts\<releaseId>.zip` หรือส่งผ่านพารามิเตอร์ `-SourceArchivePath`

---

## ขั้นตอนที่ 2: อัปเกรดระบบด้วยคำสั่งเดียว (`One-Command Safe Upgrade`)

เปิด **PowerShell (Run as Administrator ไม่ใช่ `NT AUTHORITY\SYSTEM`)** ในโฟลเดอร์ชุดอัปเกรดใหม่ (ไม่จำเป็นต้องมี `.git` ใน `D:\WebApps\Sam_Att\App` หรือ `node_modules` ในโฟลเดอร์ชุดอัปเกรด):

```powershell
# กรณีตั้งค่า approved-releases.json + artifactUrl หรือ artifacts\<releaseId>.zip ไว้แล้ว:
.\Update.ps1

# หรือระบุไฟล์ Zip แบบ Offline โดยตรง:
.\Update.ps1 -SourceArchivePath "D:\Packages\Sam_Att-V2-Standalone-v2.0.1.zip"

# หรือระบุรุ่น / Commit เป้าหมายเฉพาะ:
.\Update.ps1 -ApprovedReleaseId "rel-2.0.1" -SourceArchivePath "D:\Packages\Sam_Att-V2-Standalone-v2.0.1.zip"
```

### สิ่งที่ระบบทำงานอัตโนมัติตามลำดับ
1. **Isolated Staging & Auto-Bootstrap (`scripts\Stage_Build_Sam_Att.ps1`):**
   - สร้าง Trusted Verifier Runtime แยกใน `D:\Deployments\Sam_Att\bootstrap\runtime` (หากเครื่องเดิมยังไม่มี `cli-stage.ts` หรือ `node_modules`)
   - ตรวจ SHA-256 จริงของไฟล์ Archive เทียบกับ `approved-releases.json` (ปฏิเสธทันทีหากไฟล์หายหรือ Hash ไม่ตรง)
   - คัดลอกไฟล์ด้วย Robocopy แบบ **Root-Scoped `/XD` เท่านั้น** (รักษา `backend\src\config\env.ts` และ `release.ts` ครบถ้วน)
   - ติดตั้งแพ็กเกจด้วย `npm ci --include=dev` (บังคับติดตั้ง `typescript`/`vite`/`tsx` แม้ตั้ง `NODE_ENV=production`) พร้อมตรวจความแยกขาดของ `node_modules`
   - รัน `typecheck`, `lint`, Isolated SQLite Sandbox Tests, `vite build` และ Read-Only DB Preflight (`cli-preflight.ts`)
   - เขียน `release-manifest.json` และ `staged-verification.json` + `.sha256` ใน `D:\Deployments\Sam_Att\staging\` โดยยังไม่แตะบริการจริง
2. **Pre-Stop Verification & Snapshot (`Deploy_Sam_Att.ps1`):**
   - ตรวจความถูกต้องของ `staged-verification.json` ผ่าน Trusted Verifier Runtime ก่อนหยุดบริการ
   - สร้าง Pre-Activation Snapshot พร้อม SHA-256 Manifest ใน `D:\Backups\Sam_Att\app_snapshot_*`
3. **Activation & Strict Health Check:**
   - หยุดเฉพาะบริการ `SamAttV2Standalone`
   - Mirror ไฟล์แอปที่ตรวจแล้วเข้า `D:\WebApps\Sam_Att\App` และยืนยัน SHA-256 ของ `Config\.env` และ `Certs\server.crt` / `server.key` ไม่เปลี่ยนแปลง
   - เริ่มบริการ `SamAttV2Standalone` และรัน `HealthCheck_Sam_Att.ps1` เทียบ `ExpectedVersion` + `ExpectedCommit`
   - หากล้มเหลว ระบบจะเรียก `Rollback_Sam_Att.ps1` อัตโนมัติทันที

### ตำแหน่งไฟล์ Log สำหรับตรวจสอบ
- Log ทุกขั้นตอนถูกบันทึก (พร้อมปกปิด Secret อัตโนมัติ) ที่ `D:\Deployments\Sam_Att\logs\upgrade_<timestamp>_<pid>.log` และ `stage_build_*.log`

---

## ขั้นตอนที่ 3: อัปเดต Protected Worker & Scheduled Tasks (เมื่อมีการปรับ Script Worker)

```powershell
Set-Location "D:\WebApps\Sam_Att\App"
.\scripts\Register_UpdateWorker.ps1
.\HealthCheck_Sam_Att.ps1 -HostName "10.2.0.23" -Port 4101 -ServiceName "SamAttV2Standalone" -AppDir "D:\WebApps\Sam_Att\App"
```

---

## ขั้นตอนที่ 4: Rollback ฉุกเฉิน (กรณีต้องการย้อนรุ่นด้วยคำสั่งเดียว)

```powershell
Set-Location "D:\WebApps\Sam_Att\App"
.\Update.ps1 -Rollback -UseLastKnownGood
```
> คำสั่ง Rollback ตรวจสอบ `backup-manifest.json.sha256` และ SHA-256 ของทุกไฟล์ก่อนหยุดบริการ `SamAttV2Standalone` และไม่แตะต้องฐานข้อมูล MariaDB หรือ `Config\.env` / `Certs\*`
