# คู่มือการสำรองระบบและการย้อนกลับ (`BACKUP_ROLLBACK.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.1` (`Easy Deployment & Migration Standard V1.1`)  
**เครื่องแม่ข่ายเป้าหมาย:** Windows Server 2025 Standard (`10.2.0.23`)

---

## 1. โครงสร้างการสำรองข้อมูล (`D:\Backups\Sam_Att`)

ทุกครั้งที่มีการสั่งสำรองข้อมูล (`Backup_Sam_Att.ps1`) หรืออัปเดตระบบ (`Deploy_Sam_Att.ps1`) ระบบจะถือครอง **Shared Atomic Lifecycle Lock** (`D:\Deployments\Sam_Att\lifecycle.lock`) และสร้างโฟลเดอร์ Snapshot ภายใต้ `D:\Backups\Sam_Att`:

```text
D:\Backups\Sam_Att\
├── last_known_good.json                              # ตัวชี้ไปยัง Snapshot ล่าสุดที่ผ่านการตรวจสอบความสมบูรณ์
└── app_snapshot_20261129_143000_123_a1b2\
    ├── AppSnapshot\                                  # สำเนาโค้ด, dist/, package.json, server.ts, ScannerReader/
    ├── ConfigSnapshot\
    │   └── .env.backup                               # สำเนาไฟล์ Config\.env พร้อมบันทึกค่า SHA-256
    ├── ServiceSnapshot\
    │   └── SamAttV2Standalone.xml                    # สำเนาไฟล์ตั้งค่า WinSW Service
    ├── backup-manifest.json                          # รายการ SHA-256 File Manifest (files array ทุกไฟล์ใน AppSnapshot)
    └── backup-manifest.json.sha256                   # ค่า SHA-256 Checksum ของไฟล์ backup-manifest.json
```

### นโยบายความปลอดภัยของการสำรองและย้อนกลับ
- **Application-Only Snapshot:** ไม่รัน `mysqldump` และไม่สำรองหรือเขียนทับฐานข้อมูล MySQL (`10.1.0.201:3306`) โดยพลการ
- **Pre-Stop SHA-256 Verification:** ก่อนที่ `Rollback_Sam_Att.ps1` จะสั่งหยุดบริการ `SamAttV2Standalone` สคริปต์จะตรวจสอบ `backup-manifest.json.sha256` และคำนวณค่า SHA-256 ของ**ทุกไฟล์**ใน `AppSnapshot` เทียบกับ `backup-manifest.json` หากพบไฟล์สูญหายหรือ Hash ไม่ตรงแม้แต่ไฟล์เดียว จะยกเลิกทันทีโดยไม่หยุดบริการ
- **Preserve Config & Certs:** ระหว่างการ Rollback ระบบจะไม่เขียนทับ `D:\WebApps\Sam_Att\Config\.env` และ `D:\WebApps\Sam_Att\Certs` (และตรวจสอบ Hash ของ `Config\.env` ก่อนและหลังการคืนค่าไฟล์เสมอ)

---

## 2. คำสั่งสำรองระบบ (Application Snapshot Backup)

**จำลองการสำรองข้อมูลโดยไม่แก้ไขดิสก์ (`-DryRun`):**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Backup_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupRootDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -DryRun
```

**สำรองข้อมูลจริงพร้อมบันทึก SHA-256 Manifest และอัปเดต `last_known_good.json`:**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Backup_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupRootDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att"
```

---

## 3. คำสั่งย้อนกลับระบบ (Safe Application-Only Rollback)

**จำลองการย้อนกลับพร้อมตรวจ SHA-256 ของ Snapshot โดยไม่หยุดบริการ (`-DryRun`):**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Rollback_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupRootDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -UseLastKnownGood -DryRun
```

**ย้อนกลับไปยัง Last Known Good Snapshot จริง:**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Rollback_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupRootDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -UseLastKnownGood
```

**ย้อนกลับไปยังโฟลเดอร์ Snapshot ที่ระบุโดยเฉพาะ:**
```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass -Force; .\Rollback_Sam_Att.ps1 -SamAttRoot "D:\WebApps\Sam_Att" -BackupRootDir "D:\Backups\Sam_Att" -DeploymentsDir "D:\Deployments\Sam_Att" -SnapshotDir "D:\Backups\Sam_Att\app_snapshot_20261129_143000_123_a1b2"
```

---

## 4. ข้อมูลเมตาเวอร์ชันมาตรฐาน (Canonical v2) และการปรับเทียบ Metadata (`Reconcile_BackupMetadata_Sam_Att.ps1`)

- `Backup_Sam_Att.ps1` ใช้ไฟล์ `release-manifest.json` ของแอปที่ติดตั้งจริงเป็นแหล่งอ้างอิงหลัก (Authoritative Identity) เสมอ โดยไม่ให้ `.git HEAD` ที่ล้าสมัยทับซ้อน และจะปฏิเสธแบบ Fail-Closed หากไม่พบ Identity ที่เชื่อถือได้
- ไฟล์ `backup-manifest.json` และ `last_known_good.json` บันทึกแบบ Canonical Schema v2 (`commitSha` และ `commitHash` ตรงกัน พร้อม `last_known_good.json.sha256`) โดย `Check_Sam_Att.ps1` และ `Rollback_Sam_Att.ps1` รองรับทั้งไฟล์แบบเก่า (`commitHash` อย่างเดียว) และปฏิเสธทันทีหากพบค่าขัดแย้งหรือ Identity ไม่ตรงกับ `AppSnapshot\release-manifest.json`

**ตรวจสอบและจำลองการปรับเทียบ Metadata (ค่าเริ่มต้นเป็น `-DryRun` ไม่แก้ไฟล์):**
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1
```

**สั่งปรับเทียบ Metadata จริง (สำหรับผู้ดูแลระบบเท่านั้น หลังตรวจสอบผล DryRun และหลักฐานครบถ้วน):**
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1 -Apply -ConfirmReconciliation "RECONCILE_BACKUP_METADATA"
```

---

## 5. การย้อนกลับอัตโนมัติ (Automatic Application Rollback) และ Manual Web Rollback (HOTFIX #23)

1. **Pre-Activation Backup Integrity Verification:**
   - ก่อนหยุดบริการ `SamAttV2Standalone` ทุกครั้ง ระบบจะสร้าง `backup-manifest.json` พร้อมไฟล์คู่ขนาน `backup-manifest.json.sha256` และตรวจสอบค่า SHA-256 ของทุกไฟล์ใน Snapshot (`verifyBackupSnapshotIntegrity`) หากไม่สมบูรณ์จะยกเลิกทันทีโดยไม่แตะต้อง Active App
2. **Automatic Application Rollback & Loop Guard:**
   - หากหลังสลับเวอร์ชันแล้วไม่ผ่าน Post-Update Health Check (HTTPS `4101`, `/api/Sam_Att/health/ready`, หรือ Commit ใน `release-manifest.json` ไม่ตรง) ระบบจะย้อนกลับเฉพาะ Application จาก Snapshot ที่เพิ่งสำรองไว้โดยอัตโนมัติ (`UPDATE_FAILED_ROLLBACK_SUCCESS`) โดย**ไม่เขียนทับ** `last_known_good.json` ด้วยรุ่นที่ล้มเหลว
   - หากการย้อนกลับอัตโนมัติล้มเหลว ระบบจะเข้าสู่สถานะ `RECOVERY_REQUIRED` และแจ้งคำสั่งกู้คืนผ่าน `.\Rollback.bat`
   - ระบบป้องกันการวนลูปอัปเดตซ้ำบน Commit ที่เพิ่งล้มเหลวและย้อนกลับเกิน 2 ครั้งติดต่อกัน (`UPDATE_ROLLBACK_LOOP_BLOCKED`)
3. **Verified Manual Web Rollback:**
   - การสั่ง Rollback ผ่านหน้าเว็บ (`/api/Sam_Att/deployment/request-rollback` และ `/api/Sam_Att/deployment/rollback-app`) อนุญาตเฉพาะ Snapshot ที่อยู่ใน `D:\Backups\Sam_Att`, ผ่านการตรวจ `backup-manifest.json` + SHA-256 ทุกไฟล์ (`VERIFIED`), อยู่ใน `approved-releases.json` ที่ `rollbackAllowed: true`, และเข้ากันได้กับ Database Schema ปัจจุบัน


