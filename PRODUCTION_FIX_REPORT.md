# รายงานการแก้ไขปัญหา Production บน Windows Server 2025 (`PRODUCTION_FIX_REPORT.md`)

**โครงการ:** Sam_Att V2 Standalone (`https://github.com/jk9krnvb6g-ai/Sam_Att-V2-Standalone`)  
**มาตรฐานอ้างอิง:** SAM-DEV V1.2 (`https://github.com/jk9krnvb6g-ai/SAM-DEV`)  
**เครื่องเป้าหมาย:** Windows Server 2025 Standard (`10.2.0.23`, HTTPS Port `4101`, Base Path `/Sam_Att/`)  
**ฐานข้อมูลเป้าหมาย:** MariaDB `10.11.10` (`10.1.0.201:3306`, Database `samchuk_attendance_v2`, User `sam_att`)

---

## สรุปรายการแก้ไขทั้งหมด (Phase A & Phase B/C)

| รหัส | ปัญหาที่พบ | การแก้ไขที่ดำเนินการ | ไฟล์ที่เกี่ยวข้อง |
| :--- | :--- | :--- | :--- |
| **A1** | `npm ci` กับ `npm v11` ล้มเหลวจาก `--scripts-prepend-node-path=true` และ TLS step เรียก `tsx` ก่อนติดตั้ง `node_modules` | ลบ `--scripts-prepend-node-path=true` ออกทั้งหมด ใช้ `Invoke-NativeCliSafe` กับ `$resolvedNpmCmd` ผ่าน `$env:PATH` และย้าย Step `npm ci` (Step 5) มาก่อน Step TLS generation (Step 6) พร้อมตรวจ `node_modules\tsx` | `Install_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `.github/workflows/ci.yml` |
| **A2** | `SslStream.AuthenticateAsClient` ไม่ได้ระบุ `Tls12`/`Tls13` ชัดเจน และ Exception ถูกครอบไว้ทำให้วิเคราะห์สาเหตุ TLS ยาก | ระบุ `[System.Security.Authentication.SslProtocols]::Tls12` (และ `Tls13` เมื่อรองรับ) ชัดเจน พร้อมจำแนก Nested `InnerException` (`TLS_UNTRUSTED_ROOT`, `TLS_IP_SAN_MISMATCH`, `TLS_CERT_EXPIRED`, `TLS_REVOCATION_OFFLINE`, `TLS_HANDSHAKE_FAILED`) | `HealthCheck_Sam_Att.ps1` |
| **A3** | Service รันด้วยสิทธิ์ที่ไม่จำกัด และโฟลเดอร์ Production ไม่มี Least-Privilege ACL แยก Read กับ Modify | ตั้งค่า Default `-ServiceAccount "NT AUTHORITY\NetworkService"` และกำหนด ACL แยกชัดเจน (`App/`, `Service/`, `Config/`, `Certs/` เป็น `Read`; `Logs/`, `requests/`, `state/` เป็น `Modify`) | `Install_Sam_Att.ps1`, `scripts/Register_UpdateWorker.ps1` |
| **A4** | Preflight ตรวจตารางน้อยกว่า 35 ตารางหลัก และ `006_part_b_governance.sql` ใช้ `ADD COLUMN` ที่อาจไม่ idempotent บน MariaDB 10.11 | ขยาย `REQUIRED_PRODUCTION_TABLES` เป็น **35 ตารางหลัก** (+ `fingle_scan` เป็น optional integration), เพิ่มตรวจ `users.must_change_password` และแก้ `006_part_b_governance.sql` เป็น `ADD COLUMN IF NOT EXISTS` | `backend/src/database/adapter.ts`, `database/migrations/006_part_b_governance.sql` |
| **A5** | พบ Schema Drift เมื่อตาราง/คอลัมน์จาก `006` มีอยู่จริงแต่ไม่มีประวัติใน `schema_migrations` | เพิ่มการตรวจ `schemaDrift` ใน `inspectMigrationsDetailedReadOnly()` และเพิ่มคำสั่ง Admin-Explicit Read-Only Reconcile (`npm run db:reconcile -- --confirm`) ที่ตรวจ schema จริงก่อน INSERT ลง `schema_migrations` โดยไม่รัน DDL/DML | `backend/src/database/adapter.ts`, `backend/src/database/cli-migrate.ts`, `package.json` |
| **A6** | Node / Windows scripts ปนข้อความ non-ASCII และไม่มีเครื่องมือตรวจใน CI | บังคับ 100% 7-bit ASCII ในไฟล์ `.ps1`/`.bat` ทุกไฟล์ และเพิ่ม Gate ตรวจใน `.github/workflows/ci.yml` + `phase2-production-readiness.test.ts` | `.github/workflows/ci.yml`, `backend/tests/phase2-production-readiness.test.ts` |
| **A7** | เวอร์ชันไม่สอดคล้องกัน (`2.0.0-standalone` vs `2.0.0`) และเมื่อไม่มี `.git` บนเครื่องผลิต `commitHash` เป็น `unknown` | รวมศูนย์เป็น SSOT (`2.0.0` จาก `package.json`) สร้าง `release-manifest.json` ใน `Install_Sam_Att.ps1` / `Deploy_Sam_Att.ps1` และใช้เป็น Fallback ทั้งใน API (`/health`, `/settings/connections`, `/deployment/status`), `Backup_Sam_Att.ps1` และ `HealthCheck_Sam_Att.ps1` | `backend/src/config/release.ts`, `backend/src/app.ts`, `Install_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1` |
| **A8** | Browser ขอ `/Sam_Att/favicon.ico` ได้ 404 HTML | เพิ่ม `public/favicon.ico` (5,430 bytes Multi-Res 16x16+32x32), `<link rel="icon">` ใน `index.html` และ Explicit Route `/favicon.ico` & `/Sam_Att/favicon.ico` ใน `app.ts` | `public/favicon.ico`, `index.html`, `backend/src/app.ts` |
| **B1–B6** | การอัปเดตผ่านเว็บควรแยกสิทธิ์, ยืนยันตัวตนซ้ำ และใช้ Bounded Release Allowlist ตาม SAM-DEV V1.2 | เพิ่ม `approved-releases.json` (`autoUpdate: false`), `releasePolicy.ts` (Replay Ledger + SHA-256 + Path Traversal Guard), `POST /deployment/request-update` & `request-rollback` (CSRF Origin + Password Re-Auth + `impactAcknowledged`), Privileged `scripts/UpdateWorker.ps1` (`SYSTEM`), `scripts/Register_UpdateWorker.ps1`, และ `Update.ps1` | `approved-releases.json`, `backend/src/modules/deployment/releasePolicy.ts`, `backend/src/modules/settings/routes.ts`, `frontend/src/components/deployment/*`, `scripts/UpdateWorker.ps1`, `scripts/Register_UpdateWorker.ps1`, `Update.ps1` |

---

## ข้อจำกัดด้านความปลอดภัยที่รักษาไว้ครบถ้วน
- ไม่รัน `FreshInstall` ทับข้อมูลจริงบน `10.2.0.23`
- ไม่แก้ไขรหัสผ่าน, ไม่รีเซ็ตฐานข้อมูล, และไม่รัน DDL/DML อัตโนมัติใน `production` startup
- คง HTTPS Port `4101`, Base Path `/Sam_Att/`, `SCANNER_AUTO_SCHEDULER_ENABLED=false` (Standby), และ `HOSOFFICE_LIVE_PUSH_ENABLED=false`
- ไม่เพิ่ม PM2 / IIS / Docker / Reverse Proxy และไม่กระทบระบบ `Procurement`
