# รายงานการตรวจสอบความพร้อมและความปลอดภัยก่อนขึ้นระบบจริง (`PHASE2_AUDIT_REPORT.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานหลักที่อ้างอิง:** `SAM-DEV V1.1` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`, Commit `db74211a8159f7998e58ce29dad7ab51cacc6181`) — หลักการ `SIMPLE FIRST`, `KISS`, `MVP`, `Easy Deployment & Migration Standard V1.1`  
**เครื่องแม่ข่ายเป้าหมาย:** Windows Server 2025 Standard Evaluation (`10.2.0.23`, พอร์ต HTTPS `4101`, เครื่องเดิม `10.2.0.13`)  
**ฐานข้อมูลเป้าหมาย:** MySQL (`10.1.0.201:3306` — **Read-Only Startup & Preflight Policy / Zero Auto-Migration**)  
**Latest Reviewed Project Commit:** `2ec9f9a6bc36d127be1728b1bc05df3ddb38ba37` (GitHub Actions Run `46242762344`)

---

## 1. ตารางจำแนกปัญหาตามมาตรฐาน SAM-DEV V1.1 (`P0` / `P1` / `P2`)

จากการตรวจสอบ Source Code ล่าสุด (`2ec9f9a6bc36d127be1728b1bc05df3ddb38ba37`) และผลรัน GitHub Actions Run `46242762344` (`https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/actions/runs/46242762344`):

### 1.1 รายการ `P0` — Blocker (ต้องแก้ไขก่อนเข้าสู่ Phase 3)

| รหัส | ปัญหาที่พบ (Finding & Evidence) | สาเหตุที่แท้จริง (Root Cause) | การแก้ไขตามหลัก KISS & Fail-Closed | สถานะ |
| :---: | :--- | :--- | :--- | :---: |
| **P0-01** | **Robocopy Non-Zero Exit Code (`1`) ตกค้างใน `$LASTEXITCODE` ของ `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1` และ `Install_Sam_Att.ps1`:** ใน GitHub Actions Run `46242762344` (Commit `2ec9f9a6`) ขั้นตอนที่ 1–7 (`npm ci`, `typecheck`, `lint`, `build`, และ `npm test` ทั้ง 154 ข้อบน Windows Runner Node.js `v26.13.1`) รวมถึงการทดสอบ PowerShell AST, Atomic Lifecycle Lock, Installer DryRun และ HealthCheck **ผ่านทั้งหมด** แต่ล้มเหลวที่บรรทัด 198 (`if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 failed on Windows runner" }`) | คำสั่ง `robocopy` บน Windows คืนค่า Exit Code `1` เมื่อคัดลอกไฟล์สำเร็จ (`0–7` คือสำเร็จ, `>= 8` คือล้มเหลว) เมื่อสคริปต์ PowerShell ไม่มีการเรียกคำสั่ง `.exe` ภายนอกอื่นหลัง `robocopy` (ในสภาพแวดล้อมที่ไม่มี `.git` หรือข้าม `git`) ตัวแปร `$global:LASTEXITCODE` ของ PowerShell จะยังคงค้างเป็น `1` แม้สคริปต์จะจบด้วย `exit 0` ทำให้ผู้เรียกที่ตรวจ `if ($LASTEXITCODE -ne 0)` ตีความว่าล้มเหลว | รีเซ็ต `$global:LASTEXITCODE = 0` ทันทีหลังจากตรวจสอบ `if ($LASTEXITCODE -ge 8) { throw ... }` ใน `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, และ `Install_Sam_Att.ps1` พร้อมปรับชื่อ Snapshot ใน `Backup_Sam_Att.ps1` ให้มี `yyyyMMdd_HHmmss_fff` + Random Suffix 4 หลัก ป้องกันชื่อซ้ำเมื่อรันต่อเนื่องในวินาทีเดียวกัน | **FIXED (แก้ไขแล้ว)** |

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

