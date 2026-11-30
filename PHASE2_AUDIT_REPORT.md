# รายงานการตรวจสอบความพร้อมและความปลอดภัยก่อนขึ้นระบบจริง (`PHASE2_AUDIT_REPORT.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานหลักที่อ้างอิง:** `SAM-DEV V1.2` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`) — หลักการ `SIMPLE FIRST`, `KISS`, `MVP`, `Production Safety`, `Least-Privilege Bounded Updates`  
**เครื่องแม่ข่ายเป้าหมาย:** Windows Server 2025 Standard (`10.2.0.23`, พอร์ต HTTPS `4101`, เครื่องเดิม `10.2.0.13`)  
**ฐานข้อมูลเป้าหมาย:** MariaDB `10.11.10` (`10.1.0.201:3306`, `samchuk_attendance_v2` — **Read-Only Startup & Preflight Policy / Zero Auto-Migration**)  
**อัปเดตล่าสุด:** 2026-11-29 (SAM-DEV V1.2 Production Fix A1–A8 & Bounded Update Architecture B1–C5)

> ดูรายละเอียดรายการแก้ไขทั้งหมดและตารางความสอดคล้อง SAM-DEV V1.2 เพิ่มเติมได้ใน [`PRODUCTION_FIX_REPORT.md`](./PRODUCTION_FIX_REPORT.md), [`SAM_DEV_V1_2_COMPLIANCE.md`](./SAM_DEV_V1_2_COMPLIANCE.md) และ [`UPGRADE_EXISTING_WINDOWS_SERVER.md`](./UPGRADE_EXISTING_WINDOWS_SERVER.md)

---

## 1. ตารางจำแนกปัญหาตามมาตรฐาน SAM-DEV V1.1 (`P0` / `P1` / `P2`)

จากการตรวจสอบ Source Code ล่าสุด (`82a93b47526d0bcb2d3e2b581497d61803c70a0d`) และ Detailed Log ของ GitHub Actions Run `46243820480` (`https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/actions/runs/46243820480`):

### 1.1 รายการ `P0` — Blocker (แก้ไขแล้วในรอบนี้)

| รหัส | ปัญหาที่พบจาก Detailed Error Log จริง | สาเหตุที่แท้จริง (Confirmed Root Cause) | การแก้ไขตามหลัก KISS & Fail-Closed | สถานะ |
| :---: | :--- | :--- | :--- | :---: |
| **P0-01** | **`SNAPSHOT_FILE_MISSING: Required file 'hot/package.json' listed in manifest is missing from AppSnapshot` (`Rollback_Sam_Att.ps1:97` ใน GitHub Actions Run `46243820480` Step 8):** บน Windows Runner ตัวแปร `$env:TEMP` คือพาธแบบ 8.3 Short Name (`C:\Users\RUNNER~1\AppData\Local\Temp\...`) ทำให้ `Backup_Sam_Att.ps1` บันทึก `relativePath` ใน `backup-manifest.json` ผิดเป็น `'hot/package.json'` แทนที่จะเป็น `'package.json'` | ใน Windows PowerShell 5.1 คำสั่ง `(Resolve-Path $appSnapDir).Path` **ยังคงรักษาชื่อโฟลเดอร์ 8.3 Short Name (`RUNNER~1`, ยาว 8 ตัวอักษร)** ไว้ใน `$normalizedRoot` (`C:\Users\RUNNER~1\...\AppSnapshot`) แต่คำสั่ง `Get-ChildItem -Path $appSnapDir -Recurse -File` เรียก Win32 `FindFirstFile` ซึ่ง**ขยาย `$fileItem.FullName` เป็นชื่อยาว (`runneradmin`, ยาว 11 ตัวอักษร)** (`C:\Users\runneradmin\...\AppSnapshot\package.json`) เนื่องจาก `"runneradmin".Length - "RUNNER~1".Length = 3` ตัวอักษร เมื่อสั่ง `$fileItem.FullName.Substring($normalizedRoot.Length)` ตำแหน่งการตัดสตริงจึงสั้นไป 3 ตัวอักษร เหลือท้ายคำว่า `AppSnapshot` อยู่ 3 ตัวอักษรคือ **`hot\package.json`** -> **`hot/package.json`**! | 1. เปลี่ยนการหา Canonical Root ทั้งใน `Backup_Sam_Att.ps1` และ `Rollback_Sam_Att.ps1` เป็น `[System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')` ซึ่งบังคับขยาย 8.3 Short Path ให้เป็น Long Path เดียวกันกับ `Get-ChildItem.FullName` 100%<br>2. ตรวจสอบ Prefix ด้วย `$canonicalFileFull.StartsWith($canonicalRootPrefix, OrdinalIgnoreCase)` ก่อนตัด `Substring($canonicalRootPrefix.Length)`<br>3. เพิ่มการป้องกัน Path Traversal (`..`), Rooted/Absolute Path และ Path Escape ทั้งตอน Backup และก่อนหยุด Service ใน `Rollback_Sam_Att.ps1` | **FIXED (แก้ไขแล้ว)** |

### 1.2 รายการ `P1` — Fix During Testing (ตรวจสอบและปรับจากผลรันจริงใน Phase 3 / Phase 4)

| รหัส | หัวข้อที่จะตรวจสอบระหว่างทดลองติดตั้งบน Windows Server จริง (`10.2.0.23`) | แนวทางดำเนินการใน Phase 3 – Phase 4 |
| :---: | :--- | :--- |
| **P1-01** | **การยืนยันชื่อ Test Database และ Test Account บน MySQL (`10.1.0.201:3306`):** ต้องใช้ฐานข้อมูลทดสอบและบัญชีผู้ใช้ทดสอบที่แยกขาดจาก Production Database ในช่วงทดลองติดตั้ง | ยืนยันกับผู้ดูแลระบบฐานข้อมูลก่อนรัน `Install_Sam_Att.ps1` จริง และตรวจผ่าน `Preflight_Sam_Att.ps1` |
| **P1-02** | **การติดตั้ง `.NET 10.0 Runtime (x86 / 32-bit)` และการเชื่อมต่อเครื่องสแกนลายนิ้วมือจริง:** `ScannerSyncCli.exe` และ Native DLL ทั้ง 12 ไฟล์เป็น 32-bit (`0x014c`) ต้องใช้ `C:\Program Files (x86)\dotnet\dotnet.exe` (`Microsoft.NETCore.App 10.0.x`) | ติดตั้ง `.NET 10.0 Runtime (win-x86)` บนเครื่อง `10.2.0.23` โดยคงค่า `SCANNER_AUTO_SCHEDULER_ENABLED=false` (Standby Mode) ไว้ตลอดช่วงทดลองติดตั้ง เพื่อไม่ให้ชนกับเครื่องเดิม `10.2.0.13` |
| **P1-03** | **ความเชื่อถือของใบรับรอง HTTPS (`10.2.0.23:4101`) บนเครื่อง Client โรงพยาบาล:** `HealthCheck_Sam_Att.ps1` บังคับตรวจ X.509 Chain Trust และ IP SAN `10.2.0.23` แบบเข้มงวด | ใช้ `-GenerateSelfSignedCertIfMissing -TrustGeneratedCertInLocalMachineRoot` สำหรับการทดสอบบนเครื่อง Server หรือนำเข้า Internal CA ด้วย `-TrustInternalCaCertPath` |
| **P1-04** | **การทดสอบ WinSW Service (`SamAttV2Standalone`) และ Manual Smoke Test:** ตรวจสอบการสตาร์ท/รีสตาร์ทบริการจริงบน Windows Server 2025 | วางไฟล์ `WinSW-x64.exe` เป็น `D:\WebApps\Sam_Att\Service\SamAttV2Standalone.exe` และตรวจสอบด้วย `HealthCheck_Sam_Att.ps1` |

### 1.3 รายการ `P2` — Future Improvement (เก็บเข้า Backlog ไม่ต้องรอก่อนเข้า Phase 3)

| รหัส | รายการ | สถานะ |
| :---: | :--- | :---: |
| **P2-01** | การปรับปรุงข้อความแจ้งเตือน/รายงานเสริมที่ไม่กระทบการทำงานหลัก | Backlog |
| **P2-02** | การปรับจูน Performance เพิ่มเติมหลังมีข้อมูลการใช้งานจริงบน Windows Server 2025 | Backlog |
| **P2-03** | การตั้งเวลาลบ Log เก่าอัตโนมัติเพิ่มเติมจาก Size-based Log Rotation ปัจจุบัน | Backlog |

---

## 2. สรุปผลการตรวจสอบความปลอดภัยและสถาปัตยกรรมตาม SAM-DEV V1.1

| หมวดหมู่ | สถานะ | รายละเอียดที่ยืนยันแล้วใน Source Code |
| :--- | :---: | :--- |
| **1. Independent Standalone Architecture** | **PASS** | `Browser -> HTTPS Port 4101 -> Node.js / Express -> MySQL (10.1.0.201:3306)` จัดการเซอร์วิสด้วย WinSW (`SamAttV2Standalone`) ไม่พึ่งพา IIS, Reverse Proxy หรือ PM2 |
| **2. Standard Drive D Directory Layout** | **PASS** | แยก `D:\WebApps\Sam_Att\{App,Config,Service,Certs,Logs}`, `D:\Backups\Sam_Att`, `D:\Deployments\Sam_Att` ออกจากกันอย่างชัดเจน (`Config\.env` และ `Certs` อยู่นอก Git Repo) |
| **3. Absolute Database Startup Safety** | **PASS** | ห้าม Auto-Migration, Auto-Seed, Auto-Reset หรือ SQLite Fallback ในโหมด Production อย่างเด็ดขาด หากพบ `SAM_ATT_AUTO_MIGRATE=true` ใน Production จะ Fail-Closed ทันที (`PRODUCTION_AUTO_MIGRATE_FORBIDDEN`) |
| **4. Atomic Lifecycle Lock & Recovery Guard** | **PASS** | ทั้ง `scripts/LifecycleLock.ps1` และ `backend/src/modules/deployment/jobStore.ts` ใช้ Atomic File Creation (`FileMode.CreateNew` / `'wx'`), กู้คืน Stale Lock ภายใต้ `.recovery_guard`, Fail-Closed เมื่อพบ Corrupt Lock, และตรวจ Ownership ก่อนปลดล็อก (ผ่านการพิสูจน์บน Windows Runner จริงใน Run `46242762344`) |
| **5. ScannerReader Binary Verification** | **PASS** | ยืนยันจากไฟล์จริงใน `ScannerReader/`: `ScannerSyncCli.exe` และ `.dll` ทั้งหมดเป็น PE 32-bit `x86` (`0x014c`), `ScannerSyncCli.runtimeconfig.json` ระบุ `net10.0` (`Microsoft.NETCore.App 10.0.0`), เรียก Native DLL ผ่าน P/Invoke โดยไม่ต้อง `regsvr32` และปิด `SCANNER_AUTO_SCHEDULER_ENABLED=false` เป็นค่าเริ่มต้น |
| **6. Strict HTTPS, Firewall & NTFS ACL** | **PASS** | ไม่มี TLS Validation Bypass, เปิด Firewall เฉพาะ TCP `4101` ตาม `-FirewallRemoteAddress` ที่ผู้ดูแลระบุเท่านั้น, จำกัดสิทธิ์ `icacls` บน `Config` และ `Certs`, และปกปิด Secret ใน Log ทุกจุด |
| **7. Multi-System Coexistence** | **PASS** | ไม่มี `taskkill /F /IM node.exe`, `Stop-Process -Name node`, `iisreset` หรือ `Restart-Computer` ในทุกสคริปต์ |

