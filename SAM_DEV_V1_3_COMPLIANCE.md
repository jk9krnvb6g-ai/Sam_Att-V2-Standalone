# รายงานความสอดคล้องตามมาตรฐาน SAM-DEV V1.3 FINAL EDITION
## โครงการ: Sam_Att V2 Standalone — โรงพยาบาลสามชุก

---

## 1. ข้อมูลสภาพแวดล้อม Production (Production Environment)
- **Server IP**: `10.2.0.23`
- **HTTPS Port**: `4101`
- **Windows Service**: `SamAttV2Standalone`
- **Runtime**: Node.js `v26.13.1` (รองรับช่วง `>=22.0.0 <27.0.0`)
- **Application Root**: `D:\WebApps\Sam_Att`
- **External Approved Tools**: `D:\WebApps\Sam_Att\Tools` และ `D:\Deployments\Sam_Att\Tools` (จำกัดสิทธิ์แก้ไขเฉพาะ OS Administrators และ SYSTEM)
- **Backup Root**: `D:\Backups\Sam_Att`
- **Deployment Root**: `D:\Deployments\Sam_Att`
- **Database Host**: `10.1.0.201` (`samchuk_attendance_v2` และ `hosoffice` แบบ Read-Only Startup)

---

## 2. ตารางตรวจสอบความสอดคล้องตามข้อกำหนด SAM-DEV V1.3 FINAL EDITION

| หมวดข้อกำหนด SAM-DEV V1.3 | รายละเอียดการดำเนินงานใน Sam_Att V2 Standalone | สถานะ |
| :--- | :--- | :---: |
| **Easy Deployment Kit (6 BAT Launchers)** | จัดทำ `Install_Sam_Att.bat`, `Update_Sam_Att.bat`, `Rollback_Sam_Att.bat`, `Backup_Sam_Att.bat`, `Check_Sam_Att.bat`, `Restart_Sam_Att.bat` ทั้งใน `BAT/` และที่ Root โดยเรียก PowerShell Script ที่ผ่านการตรวจสอบแล้วและคืนค่า Exit Code ตามจริง | ครบถ้วน |
| **Reuse Existing Deployment Engine (KISS)** | สคริปต์ใน `PowerShell/` และ `Update_Sam_Att.ps1` เรียกใช้ Engine เดิม (`Update.ps1`, `Stage_Build_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`) โดยไม่มีการเขียน Logic ซ้ำซ้อน | ครบถ้วน |
| **Exact Approved Git Commit Only** | บังคับระบุ Commit SHA 40 หลักที่อยู่ใน `approved-releases.json` แสดง `Current Commit` และ `Target Commit` และปฏิเสธ `main`, `master`, `latest`, `HEAD` ทันทีด้วย `FLOATING_REF_FORBIDDEN` | ครบถ้วน |
| **Pre-Update Readiness & Backup SHA-256** | ตรวจสอบ Git Working Tree และความพร้อมระบบ สำรองข้อมูล Application + Config + Version พร้อมตรวจสอบ `backup-manifest.json` และ SHA-256 Checksum ก่อนสลับเวอร์ชัน | ครบถ้วน |
| **Low-Privilege Build & Scoped Service Control** | แยกขั้นตอน `npm ci` / `build` / `test` ภายใต้บัญชีสิทธิ์ต่ำ (`SamAttBuilder`) และหยุดเฉพาะบริการ `SamAttV2Standalone` เท่านั้น | ครบถ้วน |
| **Post-Update Verification & Auto App-Only Rollback** | ตรวจสอบ Build, Runtime Import (`Test-SamAttNodeModuleIsolation`), HTTPS Health พอร์ต 4101, Database Readiness และ Actual Commit หากล้มเหลวจะ Rollback เฉพาะ Application อัตโนมัติ (ห้าม Restore Database อัตโนมัติ) | ครบถ้วน |
| **Shared Atomic Operation Lock** | `Update`, `Rollback`, `Backup`, `Restart`, `Install` และ `Uninstall` ใช้ `scripts/LifecycleLock.ps1` (`D:\Deployments\Sam_Att\lifecycle.lock`) ร่วมกัน ป้องกันการทำงานซ้อนกัน 100% | ครบถ้วน |
| **File & Folder Organization + Bilingual UTF-8 README.txt** | จัดระเบียบโฟลเดอร์ `BAT/`, `PowerShell/`, `Docs/` พร้อมไฟล์ `README.txt` (UTF-8 ภาษาไทยและอังกฤษ) อธิบายครบทั้ง 6 หัวข้อ (ชื่อไฟล์, หน้าที่, วิธีใช้งาน, สิทธิ์ที่ต้องใช้, ผลกระทบ, ข้อควรระวัง) | ครบถ้วน |
| **External Tools Directory ACL (`Tools/`)** | `Install_Sam_Att.ps1` สร้างโฟลเดอร์ `D:\WebApps\Sam_Att\Tools` และ `D:\Deployments\Sam_Att\Tools` พร้อมจำกัดสิทธิ์แก้ไข (Modify/Full) เฉพาะ `BUILTIN\Administrators` และ `NT AUTHORITY\SYSTEM` | ครบถ้วน |
| **Preservation of All UAT Improvements** | รักษาความสามารถทั้งหมดจาก UAT Improvement (Searchable ComboBox, เมนู 6 กลุ่ม, Net Late Minutes & Grace Period, Auto Scanner Sync 60 นาที, Scoped Auto Attendance Processing, HR Exception Review, Initial Go-Live Mode, Raw Scans Search, Manual HOSOffice Sync) | ครบถ้วน |
| **HOTFIX #22.1 Security & Integrity Hardening** | เสริม SSRF + Socket IP Pinning (`HF22-R01`), Streaming 2MB + 8s + MIME Guard (`HF22-R02`), Fail-Closed Holiday & Period Lock 503 (`HF22-R03`), Read-Only Startup & Immutable Migration 007 (`HF22-R04`), Honest Holiday Endpoint Validation (`HF22-R05`), Closed-Period Policy/Batch & `VERIFIED_APPROVED` Protection (`HF22-R06`) พร้อมชุดทดสอบ `HF221-01..37` | ครบถ้วน |
| **HOTFIX #23 Secure Web Update & Rollback** | ยกระดับ Update Center ครบวงจร: `release-manifest.json` Authoritative Identity (`HF23-06..07`), Read-Only Approved Policy (`POLICY_MUTATION_FORBIDDEN`), Archive & Staging Tamper Guard (`HF23-09..16`), Queue 16KB/5-item/Expiration/Orphan Worker Recovery + Heartbeat (`HF23-17..24`), Pre-Activation Backup SHA-256 + Automatic Rollback & Loop Guard (`HF23-25..32`), Verified Manual Web Rollback & DB Compatibility Matrix (`HF23-33..40`), 9-Stage Thai Progress + Multi-System Isolation (`HF23-41..48`), และ Optimistic Concurrency CAS Fix (`HF23-53`) พร้อมชุดทดสอบ `HF23-01..54` | ครบถ้วน |
| **HOTFIX #24 Scanner Time Management (All-In-One)** | เพิ่ม `ScannerTimeCli.exe` (`.NET 10 win-x86`, PE `0x014c`) แยกจาก `ScannerSyncCli.exe` เดิมโดยไม่แก้ไฟล์เดิม (SHA-256 คงเดิม), ทำงานตามหลัก `Read Time → Compare Time → Set Time → Verify Time`, ตรวจความน่าเชื่อถือเวลา Server (`w32time`, `Asia/Bangkok`) แบบ Read-Only, ล็อกระดับเครื่องร่วมกับ `ScannerSyncCli.exe`, ป้องกัน Client Parameter Override, แจ้งเตือนเมื่อย้อนเวลาเครื่องสแกนกลับ, คุ้มครอง `raw_scans` 100% พร้อมชุดทดสอบ `HF24-01..42` | ครบถ้วน |
| **HOTFIX #24.1 Scanner Time Security & Lifecycle Hardening** | แก้ไข `HF24-24` ให้รองรับ CRLF/LF และทดสอบการค้างล็อกจริงระหว่างรอโปรเซสลูกจบ (`close` event + Force Kill Escalation + `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS`), บังคับตรวจ `Stratum 1..15` / `Leap Indicator` / `Sync Age`, อ่านเวลาซ้ำก่อนปรับเวลาย้อนหลัง (`BACKWARD_CONFIRMATION_SCOPE_MISMATCH`) พร้อมชุดทดสอบ `HF241-01..16` | ครบถ้วน |
| **HOTFIX #24.2 Artifact Integrity, Windows x86 Runtime & Execution Safety** | บังคับ Byte-Exact Artifact Integrity ด้วย `.gitattributes` (`-text`) + Canonical LF สำหรับ `ScannerTimeCli.deps.json` (`469 bytes`) และ `ScannerTimeCli.runtimeconfig.json` (`330 bytes`) (`HF241-R01`), ใช้ Trusted Canonical Lock Directory `<InstanceRoot>\State\scanner_locks` + Atomic Single-Use `HMAC-SHA256` Ticket (`HF241-R02`), ใช้ Atomic Cross-Process Lock (`'wx'` / `FileMode.CreateNew` + Physical IP Lock + Child PID Ownership) (`HF241-R03`), ตรวจสอบ 32-bit `.NET 10 x86` Runtime จริงบน Windows CI (`processArchitecture="x86"`, `pointerSizeBits=32`, `nativeSdkLoadVerified=true`) (`HF241-R04`), และตรวจสอบ Build Provenance + 100% CI Build Correspondence (`HF241-R05`) พร้อมชุดทดสอบ `HF242-01..34` | ครบถ้วน |
| **HOTFIX #24.3 CI-Built Release Artifact & Backward-Compatible Deployment Safety** | กำหนดให้ Windows CI เป็น Authoritative Build Environment สำหรับ `ScannerTimeCli` พร้อมสร้าง `ScannerTimeCli.manifest.json` + `build-provenance.json` จาก CI Build จริงและอัปโหลด Release Bundle (`actions/upload-artifact@v4`) (`HF242-R01`), บังคับ Fail-Closed Child Process Ownership Registration + Spawn-to-Registration Handshake (`HF242-R02`), สร้างและตรวจสอบ `<InstanceRoot>\State\scanner-locks` อัตโนมัติสำหรับเครื่องเดิม (`Initialize-SamAttScannerStateDirectory` + `Assert-SamAttScannerOperationsQuiescent`) (`HF242-R03`), รองรับ Backward-Compatible Rollback แบบแยกประเภท (`LEGACY_PRE_SCANNER_TIME` vs `SCANNER_TIME_CAPABLE`) พร้อมป้องกัน Manifest Deletion Downgrade Attack (`ROLLBACK_SCANNER_ARTIFACT_TAMPERED`) (`HF242-R04`), ผูก `ticketHmacKeySha256` ลงในไฟล์ Device Lock (`SYNCTIME_TICKET_KEY_BINDING_MISMATCH`) และตรวจสอบขอบเขตบัญชีบริการ (`HF242-R05`) พร้อมชุดทดสอบ `HF243-01..40` | ครบถ้วน |

