# ตารางตรวจสอบความสอดคล้องตามมาตรฐาน SAM-DEV V1.2 (`SAM_DEV_V1_2_COMPLIANCE.md`)

**โครงการ:** Sam_Att V2 Standalone  
**มาตรฐานอ้างอิง:** `SAM-DEV V1.2` (`https://github.com/jk9krnvb6g-ai/SAM-DEV`)

| หัวข้อตามมาตรฐาน SAM-DEV V1.2 | ข้อกำหนดหลัก | การดำเนินการในระบบ | สถานะ |
| :--- | :--- | :--- | :---: |
| **1. Single-Command Update (`Update.ps1`)** | มีคำสั่งอัปเดตและ Rollback เดี่ยวที่รองรับ `-DryRun` และไม่ทำลายข้อมูล | `Update.ps1` รองรับการอัปเดตปกติ, `-TargetCommit`, `-Rollback`, `-SnapshotDir` และ `-DryRun` โดยเรียก `Deploy_Sam_Att.ps1` / `Rollback_Sam_Att.ps1` ภายใต้ Atomic Lifecycle Lock | **COMPLIANT** |
| **2. Single Source of Truth Versioning & `release-manifest.json`** | เวอร์ชันตรงกันทุกจุดและตรวจสอบ Commit/Release ได้แม้ไม่มี `.git` | `backend/src/config/release.ts` อ่านจาก `package.json` (`2.0.0`) + `release-manifest.json` ซึ่งถูกสร้างอัตโนมัติใน `Install_Sam_Att.ps1` และ `Deploy_Sam_Att.ps1` | **COMPLIANT** |
| **3. Bounded Web Update & Release Allowlist** | ปิด `autoUpdate` เสมอ, รับเฉพาะ `approvedReleaseId` ที่อนุญาต และแยกสิทธิ์ Execution | `approved-releases.json` (`autoUpdate: false`), `releasePolicy.ts` (SHA-256 Hash + Replay Ledger + Path Guard), `UpdateWorker.ps1` (`SYSTEM` Scheduled Task) และ Web Service รันด้วย `NT AUTHORITY\NetworkService` | **COMPLIANT** |
| **4. Explicit ADMIN Re-Auth & CSRF Protection** | การอัปเดตหรือ Rollback ผ่านเว็บต้องยืนยันรหัสผ่าน + Acknowledgement + Same-Origin | `POST /deployment/request-update`, `request-rollback`, `run-bat`, `rollback-app` บังคับตรวจ `Origin/Referer`, `impactAcknowledged: true`, และ `verifyActorReauthentication` | **COMPLIANT** |
| **5. Absolute Database Safety & Reconcile Policy** | ห้าม Auto-Migrate/Seed ใน Production, ตรวจ 35 ตารางครบ, มีคำสั่ง Reconcile แบบ explicit | `adapter.ts` ปฏิเสธ `SAM_ATT_AUTO_MIGRATE=true` ใน Production แบบ Fail-Closed, `preflight` ตรวจ 35 ตาราง + Drift, `npm run db:reconcile -- --confirm` บันทึกเฉพาะกรณีโครงสร้างจริงตรง 100% | **COMPLIANT** |
| **6. Least-Privilege Windows ACLs & TLS Health Check** | แยกสิทธิ์ Read/Modify บน Windows และตรวจ TLS Certificate แบบ Strict | `Install_Sam_Att.ps1` + `Register_UpdateWorker.ps1` ตั้งสิทธิ์ `NetworkService` เฉพาะจุด; `HealthCheck_Sam_Att.ps1` เปิด `Tls12`/`Tls13` และตรวจ SAN + Chain Trust + `/Sam_Att/favicon.ico` | **COMPLIANT** |
| **7. Zero-Destructive Coexistence** | ไม่แตะ IIS, Node ของระบบอื่น, หรือ Procurement | ทุกสคริปต์ใช้ Service Name `SamAttV2Standalone` และ Port `4101` เท่านั้น ไม่มี `taskkill /IM node.exe` หรือ `iisreset` | **COMPLIANT** |
