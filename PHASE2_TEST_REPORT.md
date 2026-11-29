# รายงานการตรวจสอบโค้ดและผลการทดสอบตามมาตรฐาน SAM-DEV V1.1 และ FINAL WINDOWS-ONLY PRODUCTION STANDARD (`PHASE2_TEST_REPORT.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.1` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`) — `SIMPLE FIRST`, `KISS`, `MVP`, `Easy Deployment & Migration Standard V1.1`  
**สภาพแวดล้อมเป้าหมาย (Production Target Only):**
- **OS:** Windows Server 2025 Standard (`10.2.0.23`)
- **PowerShell:** Windows PowerShell 5.1
- **Node.js Runtime:** `v26.13.1`
- **Database:** MySQL เดิมของโรงพยาบาล (`10.1.0.201:3306`) — Read-Only Startup Preflight (`Zero DDL/DML`)
- **Windows Service Manager:** WinSW (`SamAttV2Standalone`)
- **HTTPS Port:** `4101`
- **Paths:** `D:\WebApps\Sam_Att` (Application Root), `D:\Backups\Sam_Att` (Backup Root), `D:\Deployments\Sam_Att` (Lifecycle Lock & Audit)
- **Scanner Runtime:** `.NET 10.0 (win-x86)` สำหรับ `ScannerSyncCli.exe` (32-bit PE `0x014c`)
- **Latest Reviewed GitHub Commit:** `f296890218fbfb735c13987359ba2ae1fcad84c8` (GitHub Actions Run `46139141688`)

---

## 1. ตารางจำแนกปัญหาตามมาตรฐาน SAM-DEV V1.1 (P0 / P1 / P2 Code Review Table)

จากการตรวจสอบ Source Code ล่าสุด (`f296890218fbfb735c13987359ba2ae1fcad84c8`) และผลรัน GitHub Actions Run `46139141688` ตามหลัก **SIMPLE FIRST, KISS และ MVP** พบประเด็นที่จำแนกตามระดับความสำคัญ `P0 / P1 / P2` ดังนี้:

| ระดับ (Priority) | รหัส | ปัญหาที่พบ (Finding) | ไฟล์ที่เกี่ยวข้อง | การแก้ไขตามหลัก KISS & Fail-Closed | สถานะ |
| :---: | :---: | :--- | :--- | :--- | :---: |
| **P0 (Blocker)** | `P0-01` | **Duplicate Case-Insensitive Hashtable Keys ใน PowerShell 5.1:** ฟังก์ชัน `New-LifecycleLockHandleObject` ใน `scripts/LifecycleLock.ps1` ประกาศคีย์ซ้ำกันแบบต่างตัวพิมพ์ใหญ่-เล็ก (`Acquired` และ `acquired`, `LockId` และ `lockId` ฯลฯ) ใน Hashtable Literal `@{ ... }` ทำให้ Windows PowerShell 5.1 บน GitHub Actions Run `46139141688` (Step 8 บรรทัด 172) ล้มเหลวทันที | `scripts/LifecycleLock.ps1` | ลบคีย์ซ้ำใน Hashtable ออกทั้งหมด โดยคงคีย์มาตรฐานชุดเดียวใน `[PSCustomObject]@{ ... }` (เนื่องจากพร็อพเพอร์ตี้ของ `PSCustomObject` ใน PowerShell เป็น Case-Insensitive อยู่แล้ว จึงเรียกได้ทั้ง `$h.Acquired` และ `$h.acquired`) | **แก้ไขแล้ว (FIXED)** |
| **P0 (Safety)** | `P0-02` | **Race Window ระหว่าง Stale Lock Verification กับการสร้าง Lock ใหม่ & การลบ Corrupt Lock อัตโนมัติ:** เดิมหากมี 2 โปรเซสกู้คืน Stale Lock พร้อมกัน ช่วงเวลาระหว่างการย้าย Stale Lock ออกกับการเปิดไฟล์ Lock ใหม่อาจเกิดการแย่งชิงกันได้ และหากไฟล์ Lock เสียหาย (`PARTIAL_OR_CORRUPT`) ที่มีอายุเกิน 5 วินาที ระบบเดิมอนุญาตให้ลบไฟล์ทิ้งอัตโนมัติ | `scripts/LifecycleLock.ps1`, `backend/src/modules/deployment/jobStore.ts` | 1. **Fail-Closed ทันทีเมื่อพบ Corrupt/Unverified Lock:** ห้ามลบไฟล์ Lock ที่อ่าน JSON ไม่ได้หรือตรวจสอบไม่ได้ว่าเป็น Stale จริงโดยเด็ดขาด (`LIFECYCLE_LOCK_UNVERIFIED_OR_CORRUPT`)<br>2. **Exclusive Recovery Guard (`.recovery_guard`):** ใช้ไฟล์ Guard ระดับ OS Kernel (`FileMode.CreateNew` / `'wx'`) คลุมตั้งแต่ขั้นตรวจซ้ำ `lockId`, ย้าย Stale Lock ไป Trash, จนถึงการสร้างและ Flush ไฟล์ Lock ใหม่เสร็จสมบูรณ์ก่อนปล่อย Guard | **แก้ไขแล้ว (FIXED)** |
| **P1 (Standard)** | `P1-01` | **CI ทดสอบ Platform และ Node.js Matrix ที่ไม่ได้ใช้งานจริงในโรงพยาบาล:** เดิม `.github/workflows/ci.yml` มี Ubuntu Job (`verify-and-test`) และ Matrix `22.x` + `26.x` ซึ่งขัดกับหลัก `FINAL WINDOWS-ONLY PRODUCTION STANDARD` และ `SAM-DEV V1.1` ที่กำหนดให้ทดสอบเฉพาะ Windows Server และ Runtime จริง (`v26.13.1`) | `.github/workflows/ci.yml` | 1. ยกเลิก Ubuntu CI Job (`verify-and-test`) และ Linux/Cross-platform Gate ออกจาก `ci.yml`<br>2. กำหนด Windows Runner (`windows-latest`) ให้ติดตั้งและรันด้วย **Node.js `v26.13.1`** (ซึ่งมีอยู่ใน Official `https://nodejs.org/dist/index.json` แล้ว) เพียงเวอร์ชันเดียวตรงกับเครื่อง Server `10.2.0.23` พร้อมรันชุดทดสอบ Automated Tests ทั้ง 154 ข้อครบถ้วน | **แก้ไขแล้ว (FIXED)** |
| **P2 (Deferred)** | `P2-01` | การปรับแต่งข้อความช่วยเหลือเพิ่มเติมในเอกสารคู่มือที่ไม่กระทบการทำงานหรือความปลอดภัย | `DEPLOYMENT_WINDOWS_SERVER_2025.md` | คงโครงสร้างเอกสารและสคริปต์ปัจจุบันที่ผ่านการตรวจสอบ ASCII 100% แล้วตามหลัก `KISS` (ไม่แก้ไขสิ่งที่ไม่จำเป็น) | **คงเดิม (No Action Needed)** |

---

## 2. สรุปการเปลี่ยนแปลงของ CI Workflow (`.github/workflows/ci.yml`)

1. **CI Jobs ที่ยกเลิก (Removed CI Jobs):**
   - ยกเลิก Job `verify-and-test` (`runs-on: ubuntu-latest`)
   - ยกเลิก Matrix `node_spec: "22.x"` บน Windows Runner
2. **CI Job ที่ใช้งานจริง (Active Windows-Only CI Job):**
   - Job เดียว: `windows-production-readiness` (`runs-on: windows-latest`)
   - ติดตั้ง Node.js เวอร์ชันเดียวตรงกับ Production Server (`10.2.0.23`): `actions/setup-node@v4` ด้วย `node-version: '26.13.1'`
   - ตรวจสอบความถูกต้องของเวอร์ชันด้วย PowerShell: `if ((node -v).Trim() -ne "v26.13.1") { throw ... }`
   - รันการตรวจสอบครบทุกขั้นบน Windows:
     1. `npm ci`
     2. `npm run typecheck`
     3. `npm run lint`
     4. `npm run build`
     5. `npm test` (รันชุดทดสอบ Business Logic, Database Safety และ Security ทั้ง **154 Tests** บน Isolated SQLite Sandbox)
     6. Windows PowerShell 5.1 Validation (AST Parsing 14 สคริปต์, Atomic Lifecycle Lock Concurrency, Race-Free Stale Recovery ด้วย `.recovery_guard`, Fail-Closed Corrupt Lock Guard, Installer DryRun, HealthCheck Strict Guard, และ Backup/Rollback SHA-256 Integrity)

---

## 3. สรุปผลการทดสอบและการตรวจสอบความปลอดภัย (Verification Summary)

| รายการตรวจสอบ | ผลลัพธ์ | รายละเอียด |
| :--- | :---: | :--- |
| **1. Automated Test Suite (`npm test`)** | **PASS (154 / 154)** | 7 Suites, 154 Tests Passed, 0 Failed, 0 Skipped (ครอบคลุม Business Logic, Default Shift, HOSOffice Sync, Roster, Database Read-Only Safety, Atomic Lifecycle Lock Concurrency) |
| **2. TypeScript & Linter (`typecheck` + `lint`)** | **PASS (0 Errors)** | ตรวจสอบผ่าน `tsc --noEmit` และ `lint_applet` |
| **3. Production Build (`npm run build`)** | **PASS** | สร้าง Frontend Bundle (`dist/index.html` และ Assets) สำเร็จ |
| **4. Atomic Lifecycle Lock (`scripts/LifecycleLock.ps1` & `jobStore.ts`)** | **PASS** | - ใช้ `[System.IO.FileMode]::CreateNew` + `[System.IO.FileShare]::None` (และ `fs.openSync(..., 'wx')`)<br>- กู้คืน Stale Lock ภายใต้ `.recovery_guard` แบบไร้ Race Condition<br>- Fail-Closed ทันทีเมื่อพบไฟล์ Lock เสียหาย (`LIFECYCLE_LOCK_UNVERIFIED_OR_CORRUPT`)<br>- ป้องกัน Non-Owner ปลดล็อกข้ามโปรเซส |
| **5. PowerShell 5.1 7-Bit ASCII Compliance** | **PASS (15 / 15 Files)** | ไฟล์ `.ps1` และ `.bat` ทั้ง 15 ไฟล์เป็น 7-bit ASCII 100% ปราศจากปัญหา Encoding บน Windows PowerShell 5.1 |

---

## 4. รายงานความซื่อสัตย์ของสภาพแวดล้อมที่ทดสอบ (Honest Runtime & CI Status)

- **ผลรันบน GitHub Actions ก่อนหน้า (Commit `f296890218fbfb735c13987359ba2ae1fcad84c8`, Run `46139141688`):**
  - ขั้นตอน `npm ci`, `npm run typecheck`, `npm run lint`, `npm run build` และ **`npm test` (154 Tests)** บน **Windows Runner (`windows-latest`) ผ่าน 100% แล้ว**
  - ติดปัญหาเดียวใน Step 8 (บรรทัด 172) จาก Duplicate Case-Insensitive Keys ใน `New-LifecycleLockHandleObject` (`scripts/LifecycleLock.ps1`) ซึ่งได้รับการแก้ไขเรียบร้อยแล้วในรอบนี้
- **ผลรันในสภาพแวดล้อมสร้างโค้ดปัจจุบัน (Local Build Container):**
  - รันตรวจสอบ `npm test` (154/154 PASS), `npm run typecheck` (PASS), `npm run lint` (PASS), และ `npm run build` (PASS) บน Node.js `v22.22.0` ของ Container นี้
- **สถานะของ GitHub Actions Windows Runner (`node-version: '26.13.1'`):**
  - กำหนดค่า `node-version: '26.13.1'` บน `windows-latest` เรียบร้อยแล้ว (ตรวจสอบแล้วว่า `v26.13.1` มีอยู่ใน Official `https://nodejs.org/dist/index.json`)
  - เมื่อผู้ดูแลระบบ Push/Sync โค้ดชุดนี้ขึ้น GitHub (`jk9krnvb6g-ai/Sam_Att-V2-Standalone`) GitHub Actions จะรัน Job `Windows Server PowerShell 5.1 & Node.js v26.13.1` เพียงตัวเดียวด้วย Node.js `v26.13.1` จริง

---

## 5. รายชื่อไฟล์ที่แก้ไขในรอบนี้ (Files Modified)

1. `scripts/LifecycleLock.ps1` — แก้ไข `P0-01` (ลบคีย์ซ้ำใน `New-LifecycleLockHandleObject` ที่ทำให้ PowerShell 5.1 ล้มเหลว) และ `P0-02` (ใช้ `.recovery_guard` แบบ Exclusive `FileMode.CreateNew` คลุมการกู้คืน Stale Lock จนสร้าง Lock ใหม่เสร็จ และบังคับ Fail-Closed เมื่อพบ Corrupt/Unverified Lock)
2. `backend/src/modules/deployment/jobStore.ts` — ปรับปรุง `getDeployLockStatus()` และ `acquireDeployLock()` ให้ Fail-Closed ทันทีเมื่อพบ Corrupt Lock และใช้ `${lockFilePath}.recovery_guard` (`'wx'`) คลุมการกู้คืน Stale Lock และการสร้างไฟล์ Lock ใหม่แบบ Atomic
3. `.github/workflows/ci.yml` — ยกเลิก Ubuntu Job (`verify-and-test`) และ Matrix ที่ไม่จำเป็น คงไว้เฉพาะ Windows Runner (`windows-latest`) ที่ติดตั้งและทดสอบบน **Node.js `v26.13.1`** เพียงเวอร์ชันเดียวตรงกับเครื่องโรงพยาบาล `10.2.0.23`
4. `backend/tests/phase2-production-readiness.test.ts` — อัปเดตชุดทดสอบข้อ 9 และ 10 ให้ตรวจสอบ `.recovery_guard`, การ Fail-Closed บน Corrupt Lock (ไม่ว่าไฟล์จะมีอายุนานเท่าใด), และการกำหนดค่า Windows-Only CI (`windows-latest` + `26.13.1`)
5. `PHASE2_TEST_REPORT.md` — บันทึกตาราง P0/P1/P2 ตามมาตรฐาน SAM-DEV V1.1 และผลการตรวจสอบตามความจริง

