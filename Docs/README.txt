================================================================================
SAM_ATT V2 STANDALONE — DOCUMENTATION DIRECTORY (DOCS/)
โรงพยาบาลสามชุก (Samchuk Hospital) | มาตรฐาน SAM-DEV V1.3 FINAL EDITION
Encoding: UTF-8 (Thai / English Bilingual Documentation)
================================================================================

โฟลเดอร์ Docs/ รวบรวมเอกสารคู่มือการติดตั้ง การอัปเดตด้วย Easy Deployment Kit
การสำรองและย้อนกลับข้อมูล ความปลอดภัยของฐานข้อมูล การตั้งค่า HTTPS และรายงาน
ความสอดคล้องตามมาตรฐาน SAM-DEV V1.3 FINAL EDITION สำหรับผู้ดูแลระบบโรงพยาบาลสามชุก

The Docs/ directory organizes the production runbooks, Easy Deployment Kit
guides, backup/rollback procedures, database safety policies, HTTPS setup
instructions, and SAM-DEV V1.3 compliance documentation for Samchuk Hospital.

--------------------------------------------------------------------------------
1. EASY_DEPLOYMENT_KIT_GUIDE.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\EASY_DEPLOYMENT_KIT_GUIDE.md

- หน้าที่ (Purpose / Role):
  [TH] คู่มือการใช้งานชุด Easy Deployment Kit (ไฟล์ BAT ทั้ง 6 ไฟล์ และสคริปต์
       PowerShell) ตามมาตรฐาน SAM-DEV V1.3 FINAL EDITION รวมถึงขั้นตอนการตรวจสอบ
       Current Commit / Target Commit และการจัดการโฟลเดอร์ Tools/ บน Production
  [EN] Complete operator guide for the SAM-DEV V1.3 Easy Deployment Kit (all 6
       BAT launchers and PowerShell scripts), exact approved commit update flow,
       and external Tools/ directory ACL management.

- วิธีใช้งาน (How to Use):
  [TH] เปิดอ่านด้วยโปรแกรมอ่านข้อความหรือ Markdown Viewer ก่อนปฏิบัติงานบนเซิร์ฟเวอร์
  [EN] Read with any text editor or Markdown viewer prior to server maintenance.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารคู่มือ ไม่มีผลกระทบต่อการทำงานของระบบ
  [EN] Documentation file only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ปฏิบัติตามลำดับขั้นตอนในคู่มืออย่างเคร่งครัด โดยเฉพาะการรัน Check_Sam_Att.bat
       ก่อนและหลังการอัปเดตทุกครั้ง
  [EN] Follow the documented checklist strictly, always running Check_Sam_Att.bat
       before and after updates.

--------------------------------------------------------------------------------
2. SAM_DEV_V1_3_COMPLIANCE.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\SAM_DEV_V1_3_COMPLIANCE.md (และไฟล์คู่ขนานที่ Root: SAM_DEV_V1_3_COMPLIANCE.md)

- หน้าที่ (Purpose / Role):
  [TH] เอกสารสรุปความสอดคล้องของระบบ Sam_Att V2 Standalone กับมาตรฐาน SAM-DEV V1.3
       FINAL EDITION (Easy Deployment Kit, Exact Approved Git Commit, Atomic
       Lifecycle Lock, การจัดระเบียบโฟลเดอร์ BAT/ PowerShell/ Docs/ และการรักษา
       ความสามารถจากการปรับปรุง UAT ทั้งหมด)
  [EN] Compliance matrix and architectural verification report demonstrating
       adherence to SAM-DEV V1.3 FINAL EDITION and full preservation of UAT
       workflow improvements.

- วิธีใช้งาน (How to Use):
  [TH] ใช้สำหรับตรวจรับงาน (UAT / Compliance Audit) และอ้างอิงสถาปัตยกรรมการอัปเดต
  [EN] Reference during compliance audits, UAT reviews, and change management.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารอ้างอิง ไม่มีผลกระทบต่อระบบ
  [EN] Reference documentation only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ห้ามเปิดใช้งาน autoUpdate หรืออนุญาต branch main/latest โดยไม่ระบุ Commit SHA 40 หลัก
  [EN] Never enable autoUpdate or allow floating branch refs (main/latest).

--------------------------------------------------------------------------------
3. DEPLOYMENT_GUIDE.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\DEPLOYMENT_GUIDE.md

- หน้าที่ (Purpose / Role):
  [TH] คู่มือการนำระบบขึ้นใช้งานจริง (Production Deployment) บน Windows Server 2025
       (10.2.0.23 พอร์ต 4101) โครงสร้างโฟลเดอร์บนไดรฟ์ D: และการตั้งค่าบัญชีบริการ
  [EN] Step-by-step production deployment guide for Windows Server 2025
       (10.2.0.23:4101), Drive D directory architecture, and service accounts.

- วิธีใช้งาน (How to Use):
  [TH] ใช้ประกอบการติดตั้งครั้งแรกด้วย BAT\Install_Sam_Att.bat และการอัปเดตด้วย BAT\Update_Sam_Att.bat
  [EN] Use alongside BAT\Install_Sam_Att.bat and BAT\Update_Sam_Att.bat.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารคู่มือ ไม่มีผลกระทบต่อระบบ
  [EN] Documentation file only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ตรวจสอบให้แน่ใจว่าไฟล์ Config\.env อยู่นอกโฟลเดอร์ Git (D:\WebApps\Sam_Att\Config\.env)
  [EN] Ensure production Config\.env is stored outside the Git working directory.

--------------------------------------------------------------------------------
4. BACKUP_ROLLBACK.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\BACKUP_ROLLBACK.md

- หน้าที่ (Purpose / Role):
  [TH] คู่มือขั้นตอนการสำรองข้อมูล (BAT\Backup_Sam_Att.bat) และการย้อนกลับแอปพลิเคชัน
       (BAT\Rollback_Sam_Att.bat) รวมถึงโครงสร้างไฟล์ backup-manifest.json และ SHA-256
  [EN] Operational guide for snapshot backups (BAT\Backup_Sam_Att.bat),
       application-only rollback (BAT\Rollback_Sam_Att.bat), and SHA-256 manifest verification.

- วิธีใช้งาน (How to Use):
  [TH] อ้างอิงเมื่อต้องการสำรองข้อมูลก่อนปรับปรุงระบบ หรือเมื่อต้องการย้อนกลับรุ่นแอปพลิเคชัน
  [EN] Consult before planned maintenance or when rolling back an application release.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารคู่มือ ไม่มีผลกระทบต่อระบบ
  [EN] Documentation file only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ระบบย้อนกลับจะกู้คืนเฉพาะ Application เท่านั้น ห้ามกู้คืนฐานข้อมูลอัตโนมัติเพื่อป้องกันข้อมูลเวลาปฏิบัติงานสูญหาย
  [EN] Rollback is strictly Application-Only; never auto-restore the production database.

--------------------------------------------------------------------------------
5. DATABASE_SAFETY.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\DATABASE_SAFETY.md

- หน้าที่ (Purpose / Role):
  [TH] นโยบายความปลอดภัยของฐานข้อมูล MySQL/MariaDB (10.1.0.201 / samchuk_attendance_v2
       และฐานข้อมูล HOSOffice) กฎการตรวจสอบ Schema แบบ Read-Only และการห้ามรันคำสั่ง
       DROP / TRUNCATE / Auto-Migrate บน Production
  [EN] Database safety policy for MySQL 10.1.0.201 (samchuk_attendance_v2 and
       hosoffice), enforcing Read-Only startup preflight and prohibiting
       DROP/TRUNCATE/Auto-Migrate in production.

- วิธีใช้งาน (How to Use):
  [TH] ใช้ตรวจสอบข้อกำหนดสิทธิ์ของบัญชีฐานข้อมูลและขั้นตอนการตรวจสอบ db:preflight
  [EN] Reference for database account privileges and read-only db:preflight verification.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารนโยบายความปลอดภัย ไม่มีผลกระทบต่อระบบ
  [EN] Policy documentation only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ห้ามตั้งค่า SAM_ATT_AUTO_MIGRATE=true บนเซิร์ฟเวอร์ Production โดยเด็ดขาด (ระบบจะบล็อกการทำงานทันที)
  [EN] Never set SAM_ATT_AUTO_MIGRATE=true in production (enforced fail-closed).

--------------------------------------------------------------------------------
6. HTTPS_SETUP.md & INSTALLATION_WINDOWS_SERVER.md & PRODUCTION_CHECKLIST.md
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Docs\HTTPS_SETUP.md, Docs\INSTALLATION_WINDOWS_SERVER.md, Docs\PRODUCTION_CHECKLIST.md

- หน้าที่ (Purpose / Role):
  [TH] คู่มือการติดตั้งใบรับรอง X.509 TLS (IP SAN 10.2.0.23 พอร์ต 4101), การเตรียม
       Windows Server 2025 (Node.js v26.13.1, .NET 10.0 x86, WinSW) และรายการตรวจเช็ค
       ความพร้อมก่อนเปิดใช้งานจริง (Go-Live Checklist)
  [EN] Guides for X.509 TLS certificate provisioning (IP SAN 10.2.0.23, TCP 4101),
       Windows Server 2025 prerequisites (Node.js v26.13.1, .NET 10.0 x86, WinSW),
       and the Production Go-Live Checklist.

- วิธีใช้งาน (How to Use):
  [TH] ใช้ตรวจสอบรายการเตรียมความพร้อมของเซิร์ฟเวอร์และใบรับรองความปลอดภัย
  [EN] Follow during server provisioning, certificate renewal, and Go-Live audits.

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์การอ่านไฟล์ทั่วไป (Read Access)
  [EN] Standard Read Access

- ผลกระทบ (System Impact):
  [TH] เป็นเอกสารคู่มือ ไม่มีผลกระทบต่อระบบ
  [EN] Documentation files only; zero runtime impact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ไฟล์กุญแจส่วนตัว (D:\WebApps\Sam_Att\Certs\server.key) ต้องจำกัดสิทธิ์ NTFS ACL
       ให้อ่านได้เฉพาะ SYSTEM, Administrators และบัญชีบริการ SamAttV2Standalone เท่านั้น
  [EN] Keep D:\WebApps\Sam_Att\Certs\server.key NTFS ACL restricted strictly to
       SYSTEM, Administrators, and the SamAttV2Standalone service account.
================================================================================
