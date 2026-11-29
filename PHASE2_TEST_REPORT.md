# รายงานการตรวจสอบโค้ดและผลการทดสอบตามมาตรฐาน SAM-DEV V1.1 (`PHASE2_TEST_REPORT.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.1` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`, Commit `db74211a8159f7998e58ce29dad7ab51cacc6181`)  
**Latest Project Commit บน GitHub:** `2ec9f9a6bc36d127be1728b1bc05df3ddb38ba37`  
**Windows CI Run URL ที่ตรวจสอบ:** `https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/actions/runs/46242762344`

---

## 1. ผลการตรวจสอบ GitHub Actions Windows CI ล่าสุด (Run `46242762344` — Commit `2ec9f9a6bc36d127be1728b1bc05df3ddb38ba37`)

จากการตรวจสอบผลรันจริงของ Job **`Windows Server PowerShell 5.1 & Node.js v26.13.1`** (`job_id: 141283065678`) บน `windows-latest`:

| Step | ชื่อขั้นตอนบน Windows Runner (`windows-latest`) | Runtime ที่รันจริง | สถานะบน GitHub Actions Run `46242762344` |
| :---: | :--- | :---: | :---: |
| **1–2** | `Set up job` & `Checkout repository` | Windows Server Runner | **PASS** |
| **3** | `Set up Production Node.js v26.13.1 on Windows` | **Node.js `v26.13.1`** | **PASS** |
| **4** | `Verify Exact Production Node.js Runtime (v26.13.1)` | **Node.js `v26.13.1`** | **PASS** |
| **5** | `Install dependencies cleanly (npm ci)` | **Node.js `v26.13.1`** | **PASS** |
| **6** | `Run TypeScript typecheck, lint & production build on Windows` | **Node.js `v26.13.1`** | **PASS** |
| **7** | `Run automated test suite on Windows Runner (Isolated SQLite Sandbox)` (`154 Tests`) | **Node.js `v26.13.1`** | **PASS (154/154)** |
| **8** | `Validate Windows PowerShell 5.1 AST Parsing, Atomic Lifecycle Lock Concurrency, Stale Recovery, Fail-Closed Corrupt Guard, DryRun, HealthCheck & Backup/Rollback Integrity` | **Windows PowerShell 5.1** | **FAIL ที่บรรทัด 198** (หลังผ่าน AST 14 ไฟล์, Lifecycle Lock, DryRun และ HealthCheck แล้ว) |

### การวิเคราะห์ Root Cause ของ Step 8 บรรทัด 198 ใน Run `46242762344`:
- **สิ่งที่ผ่านแล้วใน Step 8 บน Windows Runner จริง:**
  1. PowerShell 5.1 AST Parsing ทั้ง 14 สคริปต์ (`[PASS]`)
  2. Atomic Lifecycle Lock Concurrency, ParentLockId Inheritance, Race-Free Stale Recovery (`.recovery_guard`), Fail-Closed Corrupt Lock Guard & Ownership Protection (`[PASS]`)
  3. `Install_Sam_Att.ps1 -Mode FreshInstall ... -DryRun` (`[PASS]`, `$LASTEXITCODE -eq 0`)
  4. `HealthCheck_Sam_Att.ps1 -SkipServiceCheck -Json` Fail-Closed Guard (`[PASS]`)
- **จุดที่เกิดข้อผิดพลาด (บรรทัด 198 ของ `.github/workflows/ci.yml`):**
  ```powershell
  $backupJson = & .\Backup_Sam_Att.ps1 -SamAttRoot $mockRoot -BackupRootDir $testBackup -DeploymentsDir $testDeploy -Json
  if ($LASTEXITCODE -ne 0) { throw "Backup_Sam_Att.ps1 failed on Windows runner" }
  ```
- **สาเหตุที่แท้จริง (Root Cause):**
  - ภายใน `Backup_Sam_Att.ps1` มีการเรียกคำสั่ง `& robocopy @roboArgs | Out-Null` เพื่อคัดลอกไฟล์จาก `$mockApp` ไปยัง `$appSnapDir`
  - บน Windows คำสั่ง `robocopy.exe` คืนค่า Exit Code **`1`** เมื่อคัดลอกไฟล์สำเร็จ (`0` = ไม่มีการเปลี่ยนแปลง, `1` = คัดลอกไฟล์สำเร็จ, `>= 8` = ล้มเหลว)
  - แม้ `Backup_Sam_Att.ps1` จะตรวจ `if ($LASTEXITCODE -ge 8)` แล้วทำงานต่อจนจบด้วย `exit 0` แต่เนื่องจากโฟลเดอร์ `$mockApp` ในการทดสอบไม่มี `.git` จึงไม่มีการเรียก `git.exe` มาทับค่า `$global:LASTEXITCODE` ส่งผลให้ใน PowerShell Session เดียวกันเมื่อเรียกสคริปต์ด้วย `& .\Backup_Sam_Att.ps1` ตัวแปร `$LASTEXITCODE` ยังคงค้างเป็นค่า `1` จาก `robocopy.exe`!
- **การแก้ไข (Corrective Action):**
  - เพิ่ม `$global:LASTEXITCODE = 0` ทันทีหลังตรวจ `if ($LASTEXITCODE -ge 8)` ใน `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1` และ `Install_Sam_Att.ps1`
  - ปรับรูปแบบชื่อโฟลเดอร์ Snapshot ใน `Backup_Sam_Att.ps1` ให้เป็น `app_snapshot_yyyyMMdd_HHmmss_fff_<4hex>` เพื่อป้องกันชื่อโฟลเดอร์ซ้ำหากรันสำรองข้อมูลหลายครั้งในวินาทีเดียวกัน

---

## 2. สรุปผลการทดสอบแยกตามสภาพแวดล้อมจริง (Actual vs Expected Verification)

| รายการตรวจสอบ | สภาพแวดล้อมที่รันจริง | Runtime Version จริง | สถานะ | รายละเอียด |
| :--- | :--- | :---: | :---: | :--- |
| **1. `npm ci` + `typecheck` + `lint` + `build`** | GitHub Actions Windows Runner (`Run 46242762344`) & Local Build Container | **Node.js `v26.13.1`** (บน Windows CI) / `v22.22.0` (ใน Container) | **PASS** | ผ่าน 100% ทั้งบน Windows Runner (`v26.13.1`) และใน Container |
| **2. Automated Test Suite (`npm test` — 154 Tests)** | GitHub Actions Windows Runner (`Run 46242762344`) & Local Build Container | **Node.js `v26.13.1`** (บน Windows CI) / `v22.22.0` (ใน Container) | **PASS** | **154 / 154 Tests Passed (0 Failed)** บน Windows Runner ด้วย Node.js `v26.13.1` จริง |
| **3. PowerShell 5.1 AST + Atomic Lifecycle Lock + DryRun + HealthCheck** | GitHub Actions Windows Runner (`Run 46242762344` Step 8 บรรทัด 112–187) | **Windows PowerShell 5.1** | **PASS** | ผ่านครบทุกข้อบน Windows Runner จริงก่อนถึงบรรทัด 198 |
| **4. PowerShell Backup & Rollback `$LASTEXITCODE` Reset (`P0-01` Fix)** | แก้ไขใน `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `Install_Sam_Att.ps1` และตรวจ ASCII + Static Test | **Node.js `v22.22.0` (Container)** / รอ Push เพื่อรันซ้ำบน Windows CI | **PASS (Local Audit)** / **NOT TESTED on GitHub until pushed** | แก้ไข `$global:LASTEXITCODE = 0` หลัง `robocopy` เรียบร้อยแล้ว พร้อมสำหรับ Push ขึ้น GitHub |
| **5. การติดตั้งและรันจริงบนเครื่องโรงพยาบาล `10.2.0.23`** | Windows Server 2025 Standard (`10.2.0.23`) | Node.js `v26.13.1` + MySQL `10.1.0.201:3306` | **NOT TESTED (Phase 3 / Phase 4)** | จะดำเนินการใน Phase 3 (Server Preparation) และ Phase 4 (Deploy & Run) ด้วย Test Database |

---

## 3. รายชื่อไฟล์ที่แก้ไขในรอบนี้ (Files Modified)

1. `Backup_Sam_Att.ps1` — รีเซ็ต `$global:LASTEXITCODE = 0` หลัง `robocopy` คัดลอกไฟล์สำเร็จ (`ExitCode < 8`) และใช้ Timestamp ระดับมิลลิวินาทีพร้อม Random Suffix 4 หลัก (`app_snapshot_yyyyMMdd_HHmmss_fff_<4hex>`)
2. `Rollback_Sam_Att.ps1` — รีเซ็ต `$global:LASTEXITCODE = 0` หลัง `robocopy` คืนค่าไฟล์สำเร็จ (`ExitCode < 8`)
3. `Install_Sam_Att.ps1` — รีเซ็ต `$global:LASTEXITCODE = 0` หลัง `robocopy` คัดลอกไฟล์เข้า `D:\WebApps\Sam_Att\App` สำเร็จ
4. `PHASE2_AUDIT_REPORT.md` — อัปเดตรายงานการตรวจสอบตามมาตรฐาน SAM-DEV V1.1 (`P0 / P1 / P2`) และความพร้อมเข้าสู่ Phase 3
5. `PHASE2_TEST_REPORT.md` — บันทึกผลรันจริงของ Commit `2ec9f9a6bc36d127be1728b1bc05df3ddb38ba37` (Run `46242762344`) บน Node.js `v26.13.1` และการแก้ไข `P0-01`
6. `INSTALLATION_WINDOWS_SERVER.md` — อัปเดตคู่มือเตรียมเครื่องและการทดลองติดตั้งบน Windows Server 2025 (`10.2.0.23`) ด้วย Node.js `v26.13.1`, `.NET 10.0 Runtime (x86)`, WinSW และการแยก Test Database
7. `BACKUP_ROLLBACK.md` — อัปเดตคู่มือการสำรองและย้อนกลับ Application พร้อมการตรวจ SHA-256 Manifest ก่อนหยุดบริการ


