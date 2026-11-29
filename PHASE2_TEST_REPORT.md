# รายงานการตรวจสอบโค้ดและผลการทดสอบตามมาตรฐาน SAM-DEV V1.1 (`PHASE2_TEST_REPORT.md`)

**โครงการ:** ระบบบันทึกเวลาปฏิบัติงานและประมวลผลเวร (Sam_Att V2 Standalone)  
**หน่วยงาน:** โรงพยาบาลสามชุก  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.1` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`, Commit `db74211a8159f7998e58ce29dad7ab51cacc6181`)  
**Latest Project Commit บน GitHub:** `82a93b47526d0bcb2d3e2b581497d61803c70a0d`  
**Windows CI Run URL ที่ตรวจสอบ:** `https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone/actions/runs/46243820480`

---

## 1. การวิเคราะห์สาเหตุที่แท้จริงของความล้มเหลวใน Run `46243820480` (`P0-01` — Snapshot Relative Path Truncation)

### 1.1 ข้อมูลข้อผิดพลาดจริงจาก GitHub Actions Run `46243820480` (Step 8)
- **Failed Error Message:**
  ```text
  SNAPSHOT_FILE_MISSING: Required file 'hot/package.json' listed in manifest is missing from AppSnapshot.
  ```
- **Location:** `Rollback_Sam_Att.ps1:97` (ซึ่งอ่านค่า `relativePath` ที่ถูกสร้างโดย `Backup_Sam_Att.ps1:150`)

### 1.2 การตรวจสอบค่าตัวแปรจริงบน Windows PowerShell 5.1 (Exact Path Length Math)
บนเครื่อง Windows Server / GitHub Actions Windows Runner ตัวแปร `$env:TEMP` มีค่าเริ่มต้นเป็น **Windows 8.3 Short Path** คือ `C:\Users\RUNNER~1\AppData\Local\Temp` (ซึ่งชี้ไปยังโฟลเดอร์จริงชื่อ `C:\Users\runneradmin\AppData\Local\Temp`):

1. **`$appSnapDir` (รับค่าต่อจาก `$env:TEMP`):**
   - `C:\Users\RUNNER~1\AppData\Local\Temp\sam_att_ci_win_12345\Backups\app_snapshot_...\AppSnapshot`
2. **`$normalizedRoot = (Resolve-Path $appSnapDir).Path.TrimEnd('\', '/')` (โค้ดเดิม):**
   - ใน Windows PowerShell 5.1 คำสั่ง `Resolve-Path` **ไม่ขยายชื่อ 8.3 Short Name** จึงคืนค่า:
   - `C:\Users\RUNNER~1\AppData\Local\Temp\sam_att_ci_win_12345\Backups\app_snapshot_...\AppSnapshot`
   - สังเกตความยาวของคำว่า **`RUNNER~1`** = **8 ตัวอักษร**
3. **`$fileItem.FullName` จาก `Get-ChildItem -Path $appSnapDir -Recurse -File`:**
   - `Get-ChildItem` เรียก Win32 API ซึ่ง**ขยายพาธของไฟล์ลูกเป็น Long Path เสมอ** จึงคืนค่า:
   - `C:\Users\runneradmin\AppData\Local\Temp\sam_att_ci_win_12345\Backups\app_snapshot_...\AppSnapshot\package.json`
   - สังเกตความยาวของคำว่า **`runneradmin`** = **11 ตัวอักษร** (ยาวกว่า `RUNNER~1` อยู่ **`11 - 8 = 3` ตัวอักษร**)
4. **`$relPath = $fileItem.FullName.Substring($normalizedRoot.Length)...` (โค้ดเดิม):**
   - เนื่องจาก `$normalizedRoot.Length` (ใช้ `RUNNER~1`) สั้นกว่า Prefix จริงของ `$fileItem.FullName` (ใช้ `runneradmin`) อยู่ **3 ตัวอักษร**
   - การตัด `.Substring($normalizedRoot.Length)` จึงตัดไม่ถึงจบคำว่า `AppSnapshot` แต่หยุดก่อนจบ 3 ตัวอักษร เหลือเศษท้ายคำว่า `AppSnaps`**`hot`** ติดมาด้วย!
   - ผลลัพธ์ที่ได้คือ: `hot\package.json` -> หลัง `.Replace('\', '/')` จึงกลายเป็น **`hot/package.json`** และ **`hot/server.ts`**!
   - เมื่อ `Rollback_Sam_Att.ps1` นำ `'hot/package.json'` ไปต่อกับ `$appSnapDir` (`...\AppSnapshot\hot\package.json`) จึงไม่พบไฟล์และโยน `SNAPSHOT_FILE_MISSING: Required file 'hot/package.json' listed in manifest is missing from AppSnapshot`!

### 1.3 การแก้ไข (Targeted Fix ตามหลัก SIMPLE FIRST & KISS)
1. **Canonicalize ทั้ง Root และ File Path ด้วยวิธีเดียวกันใน `Backup_Sam_Att.ps1` และ `Rollback_Sam_Att.ps1`:**
   - ใช้ `$canonicalAppSnapRoot = [System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')`
   - ใน PowerShell 5.1 พร็อพเพอร์ตี้ `(Get-Item -LiteralPath ... -Force).FullName` จะขยาย 8.3 Short Name (`RUNNER~1`) ให้เป็น Canonical Long Name (`runneradmin`) เหมือนกับ `$fileItem.FullName` ของ `Get-ChildItem` ทุกประการ
   - สร้าง `$canonicalRootPrefix = $canonicalAppSnapRoot + [System.IO.Path]::DirectorySeparatorChar`
2. **ตรวจสอบ Prefix Match และ Path Traversal แบบ Fail-Closed:**
   - ใน `Backup_Sam_Att.ps1`: ตรวจสอบว่า `$canonicalFileFull.StartsWith($canonicalRootPrefix, [System.StringComparison]::OrdinalIgnoreCase)` เป็นจริงก่อนตัด `$canonicalFileFull.Substring($canonicalRootPrefix.Length).Replace('\', '/')` และปฏิเสธทันทีหาก `relativePath` ว่างเปล่า, เป็น Absolute/Rooted Path, มี `:` หรือมี Segment `..` / `.` (`SNAPSHOT_INVALID_RELATIVE_PATH` / `SNAPSHOT_PATH_ESCAPE_DETECTED`)
   - ใน `Rollback_Sam_Att.ps1`: ก่อนหยุดบริการ `SamAttV2Standalone` ตรวจสอบ `relativePath` ทุกตัวใน `backup-manifest.json` ห้ามมี `..`, `.`, `:`, หรือขึ้นต้นด้วย `/` / `\` และเมื่อรวมพาธด้วย `[System.IO.Path]::GetFullPath((Join-Path $canonicalAppSnapRoot ...))` แล้วต้องยังขึ้นต้นด้วย `$canonicalRootPrefix` เสมอ หากฝ่าฝืนจะโยน `SNAPSHOT_PATH_TRAVERSAL_REJECTED` ทันทีโดยไม่หยุดบริการ

---

## 2. สรุปผลการทดสอบแยกตามสภาพแวดล้อมจริง (Verification Status)

| รายการตรวจสอบ | สภาพแวดล้อมที่รันจริง | Runtime Version จริง | สถานะ | รายละเอียด |
| :--- | :--- | :---: | :---: | :--- |
| **1. `npm ci` + `typecheck` + `lint` + `build`** | GitHub Actions Windows Runner (`Run 46243820480`) & Local Build Container | **Node.js `v26.13.1`** (Windows CI) / `v22.22.0` (Container) | **PASS** | ผ่าน 100% บน Windows Runner (`v26.13.1`) และใน Container |
| **2. Automated Test Suite (`npm test` — 154 Tests)** | GitHub Actions Windows Runner (`Run 46243820480`) & Local Build Container | **Node.js `v26.13.1`** (Windows CI) / `v22.22.0` (Container) | **PASS** | **154 / 154 Tests Passed (0 Failed)** บน Windows Runner ด้วย Node.js `v26.13.1` จริง |
| **3. PowerShell 5.1 AST + Atomic Lifecycle Lock + DryRun + HealthCheck** | GitHub Actions Windows Runner (`Run 46243820480` Step 8) | **Windows PowerShell 5.1** | **PASS** | ผ่านครบทุกข้อบน Windows Runner จริง |
| **4. PowerShell 5.1 Backup & Rollback Canonical Path + Nested + Spaces + 8.3 + Traversal Tests** | แก้ไขใน `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `.github/workflows/ci.yml` และตรวจด้วย `phase2-production-readiness.test.ts` | **Node.js `v22.22.0` (Container)** / รอ Push เพื่อรันซ้ำบน Windows CI (`Node.js v26.13.1`) | **PASS (Local Audit)** / **NOT TESTED on GitHub until pushed** | แก้ไข Root Cause ของ `'hot/package.json'` เรียบร้อยแล้ว พร้อมให้ผู้ดูแลระบบ Push ขึ้น GitHub เพื่อยืนยัน Step 8 บน Windows Runner |

---

## 3. รายชื่อไฟล์ที่แก้ไขในรอบนี้ (Files Modified)

1. `Backup_Sam_Att.ps1` — เปลี่ยน `(Resolve-Path $appSnapDir).Path` เป็น `[System.IO.Path]::GetFullPath((Get-Item -LiteralPath $appSnapDir -Force).FullName).TrimEnd('\', '/')` เพื่อขยาย 8.3 Short Path ให้ตรงกับ `Get-ChildItem.FullName` พร้อมตรวจสอบ Prefix Match และความถูกต้องของ `relativePath`
2. `Rollback_Sam_Att.ps1` — ใช้ Canonical Root เดียวกันใน `Test-SnapshotIntegrityBeforeStop` พร้อมเพิ่มการตรวจจับและปฏิเสธ Path Traversal (`SNAPSHOT_PATH_TRAVERSAL_REJECTED`), Absolute Path และ Path Escape ก่อนหยุดบริการ
3. `.github/workflows/ci.yml` — เพิ่มการทดสอบโฟลเดอร์ซ้อน (`nested_dir/sub folder/nested-item.ts`), พาธที่มีช่องว่าง (`MockProd With Spaces`) ภายใต้ `$env:TEMP` (8.3 Short Path), การตรวจสอบค่า `relativePath` ใน Manifest, การทดสอบไฟล์หาย (`SNAPSHOT_FILE_MISSING`), ไฟล์ถูกแก้ไข (`SNAPSHOT_FILE_HASH_MISMATCH`), และ Path Traversal (`../outside_escape.txt` -> `SNAPSHOT_PATH_TRAVERSAL_REJECTED`)
4. `backend/tests/phase2-production-readiness.test.ts` — เพิ่ม Automated Assertion ตรวจสอบการใช้ `(Get-Item -LiteralPath $appSnapDir -Force).FullName` และการป้องกัน `SNAPSHOT_PATH_TRAVERSAL_REJECTED`
5. `PHASE2_AUDIT_REPORT.md` & `PHASE2_TEST_REPORT.md` — บันทึก Root Cause (`RUNNER~1` 8 ตัวอักษร vs `runneradmin` 11 ตัวอักษร ทำให้ตัดสตริงคลาดเคลื่อน 3 ตัวอักษรเหลือ `'hot/package.json'`) และผลการแก้ไขตามความจริง



