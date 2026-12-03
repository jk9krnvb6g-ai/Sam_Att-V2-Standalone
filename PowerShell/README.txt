================================================================================
SAM_ATT V2 STANDALONE — POWERSHELL LIFECYCLE & DEPLOYMENT SCRIPTS
โรงพยาบาลสามชุก (Samchuk Hospital) | มาตรฐาน SAM-DEV V1.3 FINAL EDITION
Encoding: UTF-8 (Thai / English Bilingual Documentation)
================================================================================

โฟลเดอร์ PowerShell/ รวบรวมสคริปต์ PowerShell มาตรฐานสำหรับการบริหารจัดการระบบ
Sam_Att V2 Standalone บน Windows Server 2025 โดยสคริปต์ทั้งหมดในโฟลเดอร์นี้และที่
Root ของระบบถูกบันทึกแบบ 7-bit ASCII 100% เพื่อความเข้ากันได้สูงสุดกับ Windows
PowerShell 5.1 และใช้ Engine เดิมร่วมกันโดยไม่มีการเขียน Logic ซ้ำซ้อน

The PowerShell/ directory organizes the verified Windows PowerShell 5.1 lifecycle
entrypoints for Sam_Att V2 Standalone. All .ps1 files are strictly 7-bit ASCII
encoded for Windows PowerShell 5.1 safety and share the canonical deployment
engine without duplicate business logic.

--------------------------------------------------------------------------------
1. Install_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Install_Sam_Att.ps1 (เชื่อมต่อไปยังสคริปต์หลัก Install_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ติดตั้ง ซ่อมแซม (Repair) หรือตรวจสอบความพร้อมก่อนติดตั้ง (PreflightOnly)
       สร้างโฟลเดอร์ D:\WebApps\Sam_Att\{App,Config,Certs,Logs,Service,Tools}
       จำกัดสิทธิ์แก้ไขโฟลเดอร์ Tools/ เฉพาะ OS Administrators และ SYSTEM สร้างไฟล์
       Config\.env แบบรักษาอักขระพิเศษในรหัสผ่าน ลงทะเบียน WinSW Service และตั้งค่า
       Firewall เฉพาะพอร์ต TCP 4101
  [EN] Production installer supporting FreshInstall, Repair, Upgrade, and
       PreflightOnly modes. Creates D:\WebApps\Sam_Att directories (including
       Tools/ with OS Administrators-only write ACLs), generates lossless .env,
       registers SamAttV2Standalone, and configures scoped TCP 4101 firewall.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Install_Sam_Att.ps1 -Mode FreshInstall -FirewallRemoteAddress "10.2.0.0/24"

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] สร้างโฟลเดอร์ ตั้งค่า NTFS ACL ลงทะเบียนบริการ SamAttV2Standalone และสร้าง
       Firewall Rule พอร์ต 4101 โดยไม่แก้ไขโครงสร้างหรือข้อมูลในฐานข้อมูล MySQL
  [EN] Creates directories, sets NTFS ACLs, registers SamAttV2Standalone, and
       adds TCP 4101 firewall rule. Zero database DDL/DML modifications.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ต้องยืนยันเป้าหมายฐานข้อมูล (-ConfirmDatabaseTarget หรือพิมพ์ YES) และระบุ
       -FirewallRemoteAddress เสมอ ส่วนโหมดซิงก์เครื่องสแกนอัตโนมัติจะถูกปิดไว้เป็น
       ค่าเริ่มต้น (SCANNER_AUTO_SCHEDULER_ENABLED=false) จนกว่าจะได้รับอนุมัติ
  [EN] Requires explicit database target confirmation and FirewallRemoteAddress.
       Scanner auto-scheduler remains disabled (Standby Mode) by default.

--------------------------------------------------------------------------------
2. Update_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Update_Sam_Att.ps1 (เชื่อมต่อไปยัง Update_Sam_Att.ps1 / Update.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ควบคุมการอัปเดตระบบตามมาตรฐาน SAM-DEV V1.3 โดยบังคับใช้ Exact Approved Git
       Commit (40 ตัวอักษรฐานสิบหก) แสดง Current Commit และ Target Commit ปฏิเสธ
       การใช้ main/latest ตรวจสอบ Working Tree เรียกการสำรองข้อมูลพร้อมตรวจ SHA-256
       รันขั้นตอน Build ภายใต้บัญชีสิทธิ์ต่ำ (Stage_Build_Sam_Att.ps1) และเปิดใช้งานผ่าน
       Deploy_Sam_Att.ps1 พร้อมระบบ Auto-Rollback เฉพาะแอปพลิเคชันเมื่อเกิดข้อผิดพลาด
  [EN] Canonical V1.3 update coordinator enforcing exact approved 40-char Git
       commit SHAs, rejecting main/latest floating refs, displaying Current vs
       Target Commit, verifying clean working tree, staging builds under low
       privilege, and activating via Deploy_Sam_Att.ps1 with automatic app-only
       rollback on failure.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Update_Sam_Att.ps1 -TargetCommit <40-hex-commit-sha>

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator) สำหรับการสลับไฟล์และควบคุม Service
  [EN] OS Administrator (build phase drops privileges to SamAttBuilder).

- ผลกระทบ (System Impact):
  [TH] สำรองข้อมูลเดิม สร้าง Staging Build หยุดและเริ่มบริการ SamAttV2Standalone
       ใหม่โดยไม่กระทบระบบอื่น และไม่แก้ไขหรือกู้คืนฐานข้อมูล
  [EN] Creates pre-update backup, stages build, restarts only SamAttV2Standalone,
       and never modifies or restores the database.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] Commit เป้าหมายต้องถูกระบุไว้ใน approved-releases.json และ autoUpdate ต้องเป็น false
  [EN] Target commit must exist in approved-releases.json with autoUpdate=false.

--------------------------------------------------------------------------------
3. Deploy_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Deploy_Sam_Att.ps1 (เชื่อมต่อไปยัง Deploy_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] สคริปต์เปิดใช้งานชุดไฟล์ที่ผ่านการ Stage และตรวจสอบ SHA-256 แล้ว (Privileged
       Activation Engine) โดยไม่มีการรันคำสั่ง npm ในสคริปต์นี้ ทำหน้าที่สร้าง Backup
       หยุดเฉพาะบริการ SamAttV2Standalone คัดลอกไฟล์ด้วย Root-Scoped Robocopy
       ตรวจสอบ Runtime Import และรัน HealthCheck_Sam_Att.ps1
  [EN] Privileged activation engine containing zero npm invocations. Acquires
       atomic lifecycle lock, runs pre-deploy backup, stops only
       SamAttV2Standalone, mirrors verified staged files, checks runtime module
       isolation, runs strict HealthCheck, and triggers automatic app-only
       rollback on failure.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Deploy_Sam_Att.ps1 -StagedReleaseDir "D:\Deployments\Sam_Att\staging\<release>"

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator หรือ SYSTEM Worker)
  [EN] OS Administrator or SYSTEM UpdateWorker

- ผลกระทบ (System Impact):
  [TH] อัปเดตไฟล์ใน D:\WebApps\Sam_Att\App และรีสตาร์ทเฉพาะ SamAttV2Standalone
  [EN] Updates D:\WebApps\Sam_Att\App and restarts only SamAttV2Standalone.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] แนะนำให้ผู้ดูแลระบบเรียกผ่าน Update_Sam_Att.bat เพื่อทำขั้นตอน Stage + Deploy ครบวงจร
  [EN] Operators should normally invoke Update_Sam_Att.bat for full stage+deploy.

--------------------------------------------------------------------------------
4. Rollback_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Rollback_Sam_Att.ps1 (เชื่อมต่อไปยัง Rollback_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ย้อนกลับเฉพาะไฟล์แอปพลิเคชันจาก Snapshot ใน D:\Backups\Sam_Att โดยตรวจสอบ
       ลายเซ็น SHA-256 ของ backup-manifest.json และไฟล์ทุกไฟล์ใน AppSnapshot ก่อน
       หยุดบริการ SamAttV2Standalone และตรวจสอบ HealthCheck หลังย้อนกลับเสร็จสิ้น
  [EN] Restores application files from a verified snapshot in D:\Backups\Sam_Att.
       Validates manifest and per-file SHA-256 hashes before stopping
       SamAttV2Standalone, then verifies service and HTTPS health.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Rollback_Sam_Att.ps1

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] คืนค่าโฟลเดอร์ D:\WebApps\Sam_Att\App และรีสตาร์ทเฉพาะ SamAttV2Standalone
       โดยไม่แตะต้องฐานข้อมูล MySQL
  [EN] Restores D:\WebApps\Sam_Att\App and restarts SamAttV2Standalone. Zero
       database modifications or restores.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ห้ามแก้ไขไฟล์ภายในโฟลเดอร์ D:\Backups\Sam_Att ด้วยมือ เพราะจะทำให้ค่า SHA-256
       ไม่ตรงและระบบจะปฏิเสธการ Rollback เพื่อความปลอดภัย
  [EN] Never manually edit files inside D:\Backups\Sam_Att snapshots; SHA-256
       tamper checks will reject modified snapshots.

--------------------------------------------------------------------------------
5. Backup_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Backup_Sam_Att.ps1 (เชื่อมต่อไปยัง Backup_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] สำรองไฟล์ Application, Config\.env, Service XML และ release-manifest.json
       ไปยัง D:\Backups\Sam_Att พร้อมคำนวณค่า SHA-256 Checksum ของทุกไฟล์ลงใน
       backup-manifest.json และอัปเดตไฟล์ last_known_good.json
  [EN] Backs up Application, Config\.env, Service XML, and release-manifest.json
       into D:\Backups\Sam_Att with per-file SHA-256 checksums and updates
       last_known_good.json.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Backup_Sam_Att.ps1

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] สร้างโฟลเดอร์สำรองข้อมูลใน D:\Backups\Sam_Att โดยไม่ต้องหยุดบริการ
  [EN] Writes snapshot folder under D:\Backups\Sam_Att with zero downtime.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ทำงานภายใต้ Shared Atomic Lifecycle Lock เพื่อป้องกันการสำรองข้อมูลซ้อนทับขณะอัปเดต
  [EN] Runs under Shared Atomic Lifecycle Lock to prevent mid-update snapshots.

--------------------------------------------------------------------------------
6. Check_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Check_Sam_Att.ps1 (เชื่อมต่อไปยัง Check_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ตรวจสอบสถานะระบบแบบอ่านอย่างเดียว (Read-Only 100%) ครอบคลุม Current Commit,
       Approved Release Policy, Git Working Tree, Lifecycle Lock, Last Known Good
       Backup, Preflight_Sam_Att.ps1 และ HealthCheck_Sam_Att.ps1
  [EN] 100% Read-Only diagnostic and readiness verifier combining release/commit
       inspection, working tree status, lock status, backup status, Preflight,
       and live HTTPS HealthCheck.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Check_Sam_Att.ps1
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Check_Sam_Att.ps1 -TargetCommit <40-hex-commit> -Json

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] ผู้ดูแลระบบ (แนะนำ) หรือผู้ปฏิบัติงานตรวจสอบระบบ
  [EN] Administrator (recommended) or operator

- ผลกระทบ (System Impact):
  [TH] ไม่มีผลกระทบใดๆ ต่อระบบ (Read-Only 100%)
  [EN] Zero system impact (100% Read-Only).

- ข้อควรระวัง (Precautions / Warnings):
  [TH] หากระบุ -TargetCommit เป็น main หรือ latest สคริปต์จะแจ้งเตือน FLOATING_REF_FORBIDDEN
       และคืนค่า Exit Code 1 ตามมาตรฐาน SAM-DEV V1.3
  [EN] Passing floating refs (-TargetCommit main/latest) fails closed with exit 1.

--------------------------------------------------------------------------------
7. Restart_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Restart_Sam_Att.ps1 (เชื่อมต่อไปยัง Restart_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] รีสตาร์ทเฉพาะ Windows Service ชื่อ SamAttV2Standalone ภายใต้การคุ้มครองของ
       Shared Atomic Lifecycle Lock (D:\Deployments\Sam_Att\lifecycle.lock) และ
       ตรวจสอบ HealthCheck_Sam_Att.ps1 หลังรีสตาร์ทเสร็จสิ้น
  [EN] Restarts ONLY the SamAttV2Standalone Windows Service under Shared Atomic
       Lifecycle Lock protection and verifies post-restart HTTPS/DB/Commit health.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Restart_Sam_Att.ps1

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] รีสตาร์ทเฉพาะบริการ SamAttV2Standalone (ไม่กระทบ ProcurementStandalone หรือ IIS)
  [EN] Restarts only SamAttV2Standalone; never affects other services.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] หากมีงาน Update, Rollback หรือ Backup กำลังถือครอง lifecycle.lock อยู่
       สคริปต์จะปฏิเสธการทำงานทันทีเพื่อป้องกันความเสียหาย
  [EN] Fails closed if lifecycle.lock is currently held by Update/Rollback/Backup.

--------------------------------------------------------------------------------
8. HealthCheck_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\HealthCheck_Sam_Att.ps1 (เชื่อมต่อไปยัง HealthCheck_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ตรวจสอบสถานะการทำงานจริงของบริการ SamAttV2Standalone, ความเป็นเจ้าของพอร์ต
       TCP 4101 ใน Process Tree, การเชื่อมต่อ HTTPS TLS 1.2/1.3 แบบเข้มงวด
       (/api/Sam_Att/health/live และ /health/ready), สถานะฐานข้อมูล และความตรงกัน
       ของ Version และ Commit SHA
  [EN] Strict production health verifier checking Windows Service status, TCP
       port 4101 PID tree ownership, strict TLS 1.2/1.3 HTTPS liveness/readiness
       endpoints, database connectivity, and exact installed Version/Commit SHA.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\HealthCheck_Sam_Att.ps1 -HostName 10.2.0.23 -Port 4101

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] ไม่มีผลกระทบต่อข้อมูล (Read-Only Health Probe)
  [EN] Read-Only health probe; zero data or service mutations.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] สคริปต์นี้ไม่ใช้การข้ามตรวจใบรับรอง (-SkipCertificateCheck) เพื่อรักษามาตรฐานความปลอดภัย
  [EN] Never bypasses TLS certificate validation.

--------------------------------------------------------------------------------
9. Preflight_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Preflight_Sam_Att.ps1 (เชื่อมต่อไปยัง Preflight_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ตรวจสอบความพร้อมของสภาพแวดล้อม 14 รายการแบบไม่ทำลายข้อมูล (สิทธิ์ Admin,
       OS, พื้นที่ว่างไดรฟ์ D >= 5GB, Node.js v26.13.1, npm, Git, .NET 10.0 x86
       และ DLL ของเครื่องสแกน, พอร์ต 4101, การเชื่อมต่อ MySQL 10.1.0.201:3306,
       การตรวจสอบโครงสร้างตารางฐานข้อมูลแบบ Read-Only, ใบรับรอง TLS, WinSW และ
       ความปลอดภัยในการทำงานร่วมกับระบบอื่น)
  [EN] Runs 14 non-destructive pre-flight checks covering OS, Drive D free space,
       Node.js v26.13.1, npm, Git, .NET 10.0 x86 & ScannerReader DLLs, TCP 4101,
       MySQL 10.1.0.201:3306 reachability, Read-Only DB schema check, TLS certs,
       WinSW binary, and multi-system coexistence.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Preflight_Sam_Att.ps1

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] ไม่มีผลกระทบต่อระบบ (Read-Only 100%)
  [EN] 100% Read-Only pre-flight inspection.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] หากมีรายการใดเป็น FAIL (Blocker) ระบบจะไม่อนุญาตให้ดำเนินการติดตั้งหรืออัปเดตต่อ
  [EN] Any FAIL blocker halts installation or update before changes are made.

--------------------------------------------------------------------------------
10. Uninstall_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Uninstall_Sam_Att.ps1 (เชื่อมต่อไปยัง Uninstall_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] หยุดและถอนการลงทะเบียนเฉพาะ Windows Service ชื่อ SamAttV2Standalone ภายใต้
       Shared Atomic Lifecycle Lock โดยเก็บรักษาฐานข้อมูล MySQL, โฟลเดอร์สำรองข้อมูล
       D:\Backups\Sam_Att, ไฟล์ตั้งค่า Config\.env, ใบรับรอง Certs และไฟล์ Logs ไว้ทั้งหมด
  [EN] Safely stops and unregisters ONLY the SamAttV2Standalone Windows Service
       under Shared Atomic Lifecycle Lock while preserving the MySQL database,
       Backups, Config\.env, Certs, and Logs.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Uninstall_Sam_Att.ps1

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] ถอนการลงทะเบียนบริการ SamAttV2Standalone ทำให้เว็บพอร์ต 4101 หยุดให้บริการ
       แต่ข้อมูลทั้งหมดในฐานข้อมูลและไฟล์ตั้งค่ายังคงอยู่ครบถ้วน
  [EN] Unregisters SamAttV2Standalone and stops HTTPS 4101 service while keeping
       all database records, backups, and configurations intact.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ใช้เฉพาะเมื่อต้องการถอนบริการออกจาก Windows Service Manager เท่านั้น หากต้องการ
       เพียงรีสตาร์ทบริการ ให้ใช้ BAT\Restart_Sam_Att.bat แทน
  [EN] Use only when unregistering the Windows Service. For normal service
       restarts, use BAT\Restart_Sam_Att.bat instead.

--------------------------------------------------------------------------------
11. Reconcile_BackupMetadata_Sam_Att.ps1
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1 (เชื่อมต่อไปยัง Reconcile_BackupMetadata_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] เครื่องมือปรับเทียบข้อมูลเมตาของ Snapshot สำรอง (backup-manifest.json และ
       last_known_good.json) สำหรับผู้ดูแลระบบเท่านั้น โดยทำงานแบบ DryRun เป็นค่าเริ่มต้น
       ตรวจสอบ checksum เดิม ค่า SHA-256 และขนาดของไฟล์ใน AppSnapshot ทุกไฟล์
       ตรวจสอบความครบถ้วนของชุดไฟล์ ตรวจสอบ AppSnapshot\release-manifest.json
       ตรวจสอบ approved-releases.json (rollbackAllowed=true) และตรวจสอบหลักฐาน
       การ Deploy อิสระ ก่อนอัปเดต Metadata ให้ตรงกับ Canonical Schema v2
       (commitSha และ commitHash)
  [EN] Administrator-only backup metadata reconciliation utility (DryRun by default)
       that verifies original manifest checksum, every AppSnapshot file SHA-256
       and size, exact file set, embedded AppSnapshot\release-manifest.json,
       approved rollback policy, and independent deployment evidence before
       atomically reconciling backup-manifest.json and last_known_good.json.

- วิธีใช้งาน (How to Use):
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1 -Apply -ConfirmReconciliation RECONCILE_BACKUP_METADATA

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบ (OS Administrator) พร้อมการยืนยัน RECONCILE_BACKUP_METADATA เมื่อใช้ -Apply
  [EN] OS Administrator with explicit RECONCILE_BACKUP_METADATA confirmation for -Apply

- ผลกระทบ (System Impact):
  [TH] สำรองไฟล์ Metadata เดิมไว้ภายนอก AppSnapshot แล้วอัปเดตเฉพาะไฟล์ Metadata
       และค่า .sha256 พร้อมบันทึก Log ใน backup_reconciliation_audit.log โดยไม่แก้ไข
       ไฟล์โปรแกรมใน AppSnapshot ไม่หยุดบริการ และไม่แตะต้องฐานข้อมูล MySQL
  [EN] Preserves original metadata files outside AppSnapshot, atomically updates
       metadata and .sha256 sidecars, and appends backup_reconciliation_audit.log.
       Never modifies AppSnapshot payloads, never stops services, and never
       touches any database.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ค่าเริ่มต้นเป็น DryRun เสมอ หากต้องการแก้ไขไฟล์จริงต้องระบุ -Apply ร่วมกับ
       รหัสยืนยัน RECONCILE_BACKUP_METADATA และห้ามแก้ไฟล์ใน AppSnapshot ด้วยมือ
  [EN] Defaults to DryRun. Requires -Apply and RECONCILE_BACKUP_METADATA token
       to apply changes; rejects any tampered or uncorroborated snapshot.
================================================================================
