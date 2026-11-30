# ประวัติการเปลี่ยนแปลงของระบบ (`CHANGELOG.md`)

---

## [v2.0.0 — SAM-DEV V1.2] — 2026-11-29 (Windows Production Fix & SAM-DEV V1.2 Compliance)

### Production Installer & Operational Fixes (Phase A)
- **Fix A1 (`npm v11` & Pre-TLS `tsx` Ordering):** ลบ `--scripts-prepend-node-path=true` ที่ไม่รองรับใน `npm 11.x` ออกทั้งหมด ใช้ `Invoke-NativeCliSafe` และย้าย Step `npm ci` (ตรวจ `node_modules\tsx`) มาก่อน Step สร้างใบรับรอง TLS
- **Fix A2 (Strict TLS 1.2/1.3 & Diagnostics):** บังคับใช้ `Tls12`/`Tls13` ใน `HealthCheck_Sam_Att.ps1` พร้อมจำแนก Nested Exception (`TLS_UNTRUSTED_ROOT`, `TLS_IP_SAN_MISMATCH`, `TLS_CERT_EXPIRED`, `TLS_REVOCATION_OFFLINE`, `TLS_HANDSHAKE_FAILED`)
- **Fix A3 (Least-Privilege `NetworkService` ACLs):** ตั้งค่า WinSW Service Default เป็น `NT AUTHORITY\NetworkService` พร้อมแยก NTFS ACL ระดับ `Read` (`App/`, `Config/`, `Certs/`, `Service/`) และ `Modify` (`Logs/`, `requests/`, `state/`)
- **Fix A4 & A5 (35-Table Preflight, MariaDB 006 Idempotency & Safe Reconcile):** ขยายการตรวจ Preflight เป็น 35 ตารางหลัก (+ `users.must_change_password`), ปรับ `006_part_b_governance.sql` เป็น `ADD COLUMN IF NOT EXISTS`, เพิ่มตรวจ Schema Drift และคำสั่ง `npm run db:reconcile -- --confirm` (Read-Only Verify + INSERT `schema_migrations` เท่านั้น)
- **Fix A6 (7-bit ASCII Scripts Gate):** บังคับ 100% 7-bit ASCII ในไฟล์ `.ps1`/`.bat` ทุกไฟล์พร้อม CI Gate
- **Fix A7 (`release-manifest.json` & SSOT `2.0.0`):** รวมศูนย์เวอร์ชันเป็น `2.0.0` จาก `package.json` และสร้าง `release-manifest.json` เป็น Fallback เมื่อไม่มี `.git` บนเครื่องผลิต
- **Fix A8 (`favicon.ico` HTTP 200):** เพิ่ม `public/favicon.ico` และ Explicit Route `/favicon.ico` และ `/Sam_Att/favicon.ico`

### Bounded Self-Update Architecture & Security Hardening (Phase B & C)
- **Approved Release Allowlist (`approved-releases.json`):** บังคับ `autoUpdate: false` และตรวจสอบ Repository/Branch/40-hex Commit/Min Schema Version ผ่าน `backend/src/modules/deployment/releasePolicy.ts`
- **Bounded Queue & Privileged `UpdateWorker.ps1`:** Web API (`NT AUTHORITY\NetworkService`) เขียนได้เฉพาะคำขอแบบมีขอบเขตใน `D:\Deployments\Sam_Att\requests\pending\` พร้อม SHA-256 Hash และ Replay Ledger เพื่อให้ Scheduled Task `SamAttUpdateWorker` (`NT AUTHORITY\SYSTEM`) ดำเนินการอัปเดต/Rollback แทน
- **Admin Re-Auth, Impact Acknowledgement & CSRF Protection:** เพิ่มการยืนยัน `confirmPassword`, `impactAcknowledged`, และ Same-Origin Check ใน `DeploymentUpdateCenter.tsx`, `GitHubUpdateCenter.tsx` และ `settings/routes.ts`
- **Operator CLI Wrapper (`Update.ps1`) & Registration (`scripts/Register_UpdateWorker.ps1`)**

---

## [v2.0.0-phase2] — 2026-11-28 (Phase 2: Windows Server 2025 Production Readiness)

### Security & Database Safety
- **100% Read-Only MySQL Startup:** ปิดการรัน `INSERT IGNORE` และ `UPDATE` อัตโนมัติใน `ensureBaselineSystemCatalog()` เมื่อเริ่มต้นระบบในโหมด Production MySQL (`startupReadOnlyOnMysql: true`)
- **Read-Only Database Preflight CLI (`npm run db:preflight`):** เพิ่มระบบตรวจสอบความพร้อมของฐานข้อมูล `samchuk_attendance_v2` บน `10.1.0.201:3306` ด้วยคำสั่ง `SELECT` เท่านั้น (ตรวจสอบ 16 ตารางหลัก, คอลัมน์สำคัญ, Charset `utf8mb4`, Timezone `+07:00` และ `schema_migrations`)
- **Cryptographic TLS Verification:** เพิ่ม `validateTlsCertificatePair()` ตรวจสอบรูปแบบ PEM, วันหมดอายุ และความตรงกันของคู่กุญแจ X.509 Certificate กับ Private Key (`x509.checkPrivateKey`) พร้อมรองรับ SAN `IP:10.2.0.23`

### Architecture & Operational Standards
- **Drive D Standard Directory Layout:** กำหนดมาตรฐานโฟลเดอร์ `D:\WebApps\Sam_Att\{App,Config,Logs,Service,Certs}`, `D:\Backups\Sam_Att` และ `D:\Deployments\Sam_Att`
- **Externalized Production Config:** รองรับการโหลดไฟล์ `D:\WebApps\Sam_Att\Config\.env` แยกออกจาก Git Working Tree เพื่อไม่ให้ถูกเขียนทับระหว่างการ Deploy
- **Scanner Standby Mode by Default in Production:** กำหนดค่าเริ่มต้น `SCANNER_AUTO_SCHEDULER_ENABLED=false` เมื่อ `NODE_ENV=production` เพื่อป้องกันการดึงข้อมูลเครื่องสแกนซ้ำซ้อนกับเซิร์ฟเวอร์เดิม (`10.2.0.13`) ก่อนขั้นตอน Cutover
- **Health Probes & Graceful Shutdown:** เพิ่ม `/api/Sam_Att/health/live`, `/api/Sam_Att/health/ready`, ระบบ Structured JSON Logging พร้อม Size Rotation (10 MB) & Secret Redaction และ Graceful Shutdown สำหรับ Windows Service `SamAttV2Standalone`

### Windows Server 2025 Automation Scripts (PowerShell 5.1)
- เพิ่มสคริปต์ `Install_Sam_Att.bat`, `Install_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1` และ `Uninstall_Sam_Att.ps1`

---

## [v2.0.0-phase0] — 2026-11-26 (Phase 0: GitHub Update Center & Infinite Loop Fix)
- แก้ไขปัญหา Infinite API Request Loop ในหน้า GitHub Update Center
- เพิ่มระบบ Single-Flight Coalescing, GitHub Check Cache TTL 30 นาที และ Rate Limit Cooldown Guard
- รองรับ One-Click Application Update และ Rollback โดยไม่กระทบฐานข้อมูล Production
