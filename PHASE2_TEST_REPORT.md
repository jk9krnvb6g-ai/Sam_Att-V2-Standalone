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

| รายการตรวจสอบ | สภาพแวดล้อมที่รันจริง | สถานะ | รายละเอียด |
| :--- | :--- | :---: | :--- |
| **1. TypeScript `typecheck`, `lint` & Vite `build`** | Linux Build Container (`Node.js v22.22.0`) & Windows CI (`Node.js v26.13.1` เมื่อ Push) | **PASS (Container)** | ตรวจสอบ TypeScript, Vite production bundle และ 7-bit ASCII scripts |
| **2. Automated Test Suite (`npm test` + `sam-dev-v12-compliance.test.ts`)** | Isolated SQLite Sandbox (`SAM_ATT_TEST_ISOLATION=true`, `NODE_ENV=test`) | **PASS (Container)** | ครอบคลุม 35-Table Preflight, Schema Drift & Reconcile, `release-manifest.json` SSOT, `favicon.ico`, Approved Release Allowlist, Replay/Traversal Guards, CSRF Origin และ Admin Password Re-Auth |
| **3. PowerShell 5.1 AST, ASCII, `Update.ps1`, `UpdateWorker.ps1`, `Register_UpdateWorker.ps1` & DryRun** | กำหนดใน `.github/workflows/ci.yml` (`windows-latest`, `Node.js v26.13.1`, Windows PowerShell 5.1) | **PENDING LIVE WINDOWS CI RUN** | ต้อง Push ขึ้น GitHub Actions และ/หรือรันขั้นตอนใน `UPGRADE_EXISTING_WINDOWS_SERVER.md` บนเครื่อง `10.2.0.23` เพื่อยืนยันบน Windows จริง |

---

## 3. รายชื่อไฟล์หลักที่เพิ่มและปรับปรุงในรอบ SAM-DEV V1.2 (2026-11-29)

1. `backend/src/config/release.ts`, `backend/src/app.ts`, `public/favicon.ico`, `index.html` — SSOT Versioning (`2.0.0`), `release-manifest.json` Fallback และ Explicit `favicon.ico` Routes
2. `backend/src/database/adapter.ts`, `backend/src/database/cli-migrate.ts`, `database/migrations/006_part_b_governance.sql`, `package.json` — 35-Table Core Preflight, MariaDB 006 Idempotency, Schema Drift Detection และ `--reconcile --confirm`
3. `approved-releases.json`, `backend/src/modules/deployment/releasePolicy.ts`, `backend/src/modules/deployment/jobStore.ts`, `backend/src/modules/settings/routes.ts` — Release Allowlist, Bounded Request Queue, Replay/Path-Traversal Guard, Same-Origin CSRF และ Password Re-Auth
4. `frontend/src/components/common/SharedComponents.tsx`, `frontend/src/components/deployment/DeploymentUpdateCenter.tsx`, `frontend/src/components/deployment/GitHubUpdateCenter.tsx` — หน้าจอแสดงผล Approved vs Informational Release, Schema Drift Notice และ Dialog ยืนยันรหัสผ่าน + Acknowledgement
5. `Install_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Update.ps1`, `scripts/UpdateWorker.ps1`, `scripts/Register_UpdateWorker.ps1`, `.github/workflows/ci.yml` — สคริปต์ Windows PowerShell 5.1 (100% 7-bit ASCII) และ Least-Privilege Scheduled Task
6. `backend/tests/sam-dev-v12-compliance.test.ts` และชุดทดสอบที่อัปเดตใน `backend/tests/`



