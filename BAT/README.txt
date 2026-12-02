================================================================================
SAM_ATT V2 STANDALONE — EASY DEPLOYMENT KIT (BAT LAUNCHERS)
โรงพยาบาลสามชุก (Samchuk Hospital) | มาตรฐาน SAM-DEV V1.3 FINAL EDITION
Encoding: UTF-8 (Thai / English Bilingual Documentation)
================================================================================

โฟลเดอร์ BAT/ บรรจุชุดคำสั่งเริ่มต้น (Batch Launchers) จำนวน 6 ไฟล์ สำหรับผู้ดูแลระบบ
เพื่อใช้ติดตั้ง อัปเดต ย้อนกลับ สำรองข้อมูล ตรวจสอบสถานะ และรีสตาร์ทบริการบน
Windows Server 2025 (10.2.0.23:4101) โดยเรียกใช้สคริปต์ในโฟลเดอร์ PowerShell/
ที่ผ่านการตรวจสอบแล้ว และคืนค่า Exit Code ตามผลการทำงานจริง

The BAT/ directory contains the 6 standard Easy Deployment Kit Batch Launchers
for Windows Server 2025 administrators. Each launcher invokes its verified
PowerShell counterpart in PowerShell/, enforces shared atomic operation locks,
writes auditable logs, and returns strict exit codes.

--------------------------------------------------------------------------------
1. Install_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Install_Sam_Att.bat (เรียกใช้ PowerShell\Install_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ติดตั้งระบบ Sam_Att V2 Standalone บน Windows Server 2025 (D:\WebApps\Sam_Att)
       สร้างโครงสร้างโฟลเดอร์มาตรฐาน (App, Config, Certs, Logs, Service, Tools,
       D:\Backups\Sam_Att, D:\Deployments\Sam_Att) กำหนดสิทธิ์ NTFS ACL แบบ
       Least-Privilege ลงทะเบียน Windows Service (SamAttV2Standalone) และตั้งค่า
       Windows Firewall เฉพาะพอร์ต TCP 4101
  [EN] Installs Sam_Att V2 Standalone on Windows Server 2025 (D:\WebApps\Sam_Att),
       provisions standard directories (including Tools/ restricted to OS
       Administrators), applies least-privilege NTFS ACLs, registers the
       SamAttV2Standalone Windows Service, and configures scoped TCP 4101 firewall.

- วิธีใช้งาน (How to Use):
  [TH] คลิกขวาเลือก "Run as administrator" หรือรันผ่าน Command Prompt (Admin):
       BAT\Install_Sam_Att.bat -Mode FreshInstall -FirewallRemoteAddress "10.2.0.0/24,10.1.0.0/24"
       ทดสอบแบบไม่แก้ไขระบบจริง:
       BAT\Install_Sam_Att.bat -Mode FreshInstall -DryRun
  [EN] Right-click and choose "Run as administrator", or run from elevated CMD:
       BAT\Install_Sam_Att.bat -Mode FreshInstall -FirewallRemoteAddress "10.2.0.0/24,10.1.0.0/24"
       Dry-run preview without modifying system state:
       BAT\Install_Sam_Att.bat -Mode FreshInstall -DryRun

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบของเครื่อง (Local / OS Administrator)
  [EN] Local Windows Server OS Administrator (Elevated Prompt)

- ผลกระทบ (System Impact):
  [TH] สร้างโฟลเดอร์ระบบ กำหนดสิทธิ์ NTFS ACL ลงทะเบียนและเปิดบริการ
       SamAttV2Standalone บนพอร์ต 4101 โดยไม่แก้ไขหรือรัน Migration บนฐานข้อมูล
       MySQL (10.1.0.201 / samchuk_attendance_v2) และไม่กระทบระบบอื่นบนเซิร์ฟเวอร์
  [EN] Creates directories, applies NTFS ACLs, registers and starts
       SamAttV2Standalone on TCP 4101. Performs zero DDL/DML mutations on the
       production MySQL database and leaves IIS/other services untouched.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] โหมด FreshInstall จะปฏิเสธการเขียนทับหากตรวจพบการติดตั้งเดิม (ต้องระบุ
       -Mode Repair หรือใช้ Update_Sam_Att.bat แทน) และต้องระบุช่วง IP ของ
       FirewallRemoteAddress อย่างชัดเจน ห้ามเปิดพอร์ตอื่นนอกจาก 4101
  [EN] FreshInstall refuses to overwrite an existing installation. Always specify
       an explicit hospital network CIDR in -FirewallRemoteAddress.

--------------------------------------------------------------------------------
2. Update_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Update_Sam_Att.bat (เรียกใช้ PowerShell\Update_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] อัปเดตแอปพลิเคชัน Sam_Att V2 ด้วยหมายเลข Git Commit 40 หลักที่ได้รับอนุมัติ
       ใน approved-releases.json เท่านั้น แสดง Current Commit และ Target Commit
       ตรวจสอบ Working Tree สำรองข้อมูลพร้อมตรวจ SHA-256 Manifest แยกขั้นตอน Build
       ภายใต้สิทธิ์ต่ำ (SamAttBuilder) หยุดเฉพาะบริการ SamAttV2Standalone ตรวจสอบ
       HTTPS Health / Database / Actual Commit และ Rollback แอปอัตโนมัติหากล้มเหลว
  [EN] Controlled application update using an exact approved 40-char Git Commit
       SHA from approved-releases.json. Displays Current Commit and Target Commit,
       rejects floating refs (main/latest), verifies working tree and preflight,
       creates a SHA-256 verified backup, builds in isolated low-privilege stage,
       stops only SamAttV2Standalone, verifies HTTPS/DB/Commit health, and
       automatically rolls back the application if verification fails.

- วิธีใช้งาน (How to Use):
  [TH] รันด้วยสิทธิ์ Administrator พร้อมระบุ Exact Approved Commit หรือ ReleaseId:
       BAT\Update_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
       หรือทดสอบแบบ Dry-Run:
       BAT\Update_Sam_Att.bat -TargetCommit <40-hex-commit-sha> -DryRun
  [EN] Run as Administrator with an exact approved commit SHA or release ID:
       BAT\Update_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
       Dry-run preview:
       BAT\Update_Sam_Att.bat -TargetCommit <40-hex-commit-sha> -DryRun

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบของเครื่อง (OS Administrator สำหรับควบคุม Service; ขั้นตอน
       npm ci / build จะถูกลดสิทธิ์รันภายใต้บัญชี SamAttBuilder โดยอัตโนมัติ)
  [EN] OS Administrator (for service activation; npm ci/build is automatically
       isolated under the low-privilege SamAttBuilder account).

- ผลกระทบ (System Impact):
  [TH] หยุดบริการ SamAttV2Standalone ชั่วคราวระหว่างสลับไฟล์ App (ประมาณ 5-10 วินาที)
       รักษาไฟล์ Config\.env และ Certs เดิมไว้ทั้งหมด และไม่แก้ไขหรือกู้คืนฐานข้อมูล
  [EN] Briefly stops SamAttV2Standalone during atomic file activation (~5-10s),
       preserves Config\.env and Certs, and never modifies or restores the database.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ระบบไม่อนุญาตให้ใช้ชื่อ Branch เช่น main, master หรือ latest โดยเด็ดขาด
       และไม่สามารถรันพร้อมกับ Rollback, Backup หรือ Restart ได้ (ป้องกันด้วย
       Shared Atomic Lifecycle Lock)
  [EN] Floating refs (main, master, latest) are strictly rejected. Cannot run
       concurrently with Rollback, Backup, or Restart due to LifecycleLock.

--------------------------------------------------------------------------------
3. Rollback_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Rollback_Sam_Att.bat (เรียกใช้ PowerShell\Rollback_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ย้อนกลับ (Rollback) เฉพาะไฟล์แอปพลิเคชันกลับไปยัง Snapshot ล่าสุดที่ผ่านการ
       ตรวจสอบ (last_known_good.json) หรือ Snapshot ที่ระบุ โดยตรวจสอบความถูกต้อง
       ของไฟล์และค่า SHA-256 Checksum ใน backup-manifest.json ก่อนหยุดบริการเสมอ
  [EN] Performs an Application-Only Rollback to the last known good snapshot (or
       a specified SnapshotDir), verifying backup-manifest.json and per-file
       SHA-256 hashes BEFORE stopping SamAttV2Standalone.

- วิธีใช้งาน (How to Use):
  [TH] ย้อนกลับไปยัง Snapshot ล่าสุดที่สมบูรณ์:
       BAT\Rollback_Sam_Att.bat
       หรือระบุโฟลเดอร์ Snapshot ที่ต้องการ:
       BAT\Rollback_Sam_Att.bat -SnapshotDir "D:\Backups\Sam_Att\Sam_Att_Backup_YYYYMMDD_HHMMSS"
  [EN] Roll back to the latest verified snapshot:
       BAT\Rollback_Sam_Att.bat
       Or specify an explicit snapshot folder:
       BAT\Rollback_Sam_Att.bat -SnapshotDir "D:\Backups\Sam_Att\Sam_Att_Backup_YYYYMMDD_HHMMSS"

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบของเครื่อง (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] หยุดและรีสตาร์ทเฉพาะบริการ SamAttV2Standalone เพื่อคืนค่าไฟล์ใน D:\WebApps\Sam_Att\App
       โดยไม่แตะต้องฐานข้อมูล MySQL (ห้าม Restore Database อัตโนมัติ)
  [EN] Stops and restarts ONLY SamAttV2Standalone while restoring D:\WebApps\Sam_Att\App.
       Never restores or modifies the MySQL database.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] หากไฟล์ใน Snapshot ถูกแก้ไขหรือค่า SHA-256 ไม่ตรงกับ Manifest ระบบจะยกเลิก
       การ Rollback ทันทีก่อนหยุดบริการเพื่อป้องกันระบบเสียหาย
  [EN] Aborts fail-closed BEFORE stopping the service if any file in the backup
       snapshot fails SHA-256 verification.

--------------------------------------------------------------------------------
4. Backup_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Backup_Sam_Att.bat (เรียกใช้ PowerShell\Backup_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] สำรองข้อมูลชุดไฟล์ Application (D:\WebApps\Sam_Att\App), ไฟล์ตั้งค่า Config,
       ไฟล์ Service XML และข้อมูลรุ่น (release-manifest.json) ไปยัง D:\Backups\Sam_Att
       พร้อมสร้างไฟล์ backup-manifest.json และค่าตรวจสอบ SHA-256 ทุกไฟล์
  [EN] Creates a verified snapshot backup of the Application, Config, Service XML,
       and Version metadata under D:\Backups\Sam_Att with a complete SHA-256
       file manifest (backup-manifest.json and backup-manifest.json.sha256).

- วิธีใช้งาน (How to Use):
  [TH] รันด้วยสิทธิ์ Administrator:
       BAT\Backup_Sam_Att.bat
       จำลองการทำงานโดยไม่สร้างไฟล์จริง:
       BAT\Backup_Sam_Att.bat -DryRun
  [EN] Run as Administrator:
       BAT\Backup_Sam_Att.bat
       Dry-run preview:
       BAT\Backup_Sam_Att.bat -DryRun

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบของเครื่อง (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] ไม่มีการหยุดบริการ (Zero Downtime) และไม่แก้ไขฐานข้อมูล ใช้พื้นที่ดิสก์ใน
       D:\Backups\Sam_Att และอัปเดตตัวชี้ last_known_good.json
  [EN] Zero service downtime and zero database impact. Writes snapshot to
       D:\Backups\Sam_Att and updates last_known_good.json.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ตรวจสอบพื้นที่ว่างในไดรฟ์ D: ให้มีอย่างน้อย 5 GB ก่อนสำรองข้อมูล และสคริปต์นี้
       ใช้ Shared Atomic Lifecycle Lock ร่วมกับ Update/Rollback/Restart
  [EN] Ensure Drive D: has at least 5 GB free space. Protected by LifecycleLock.

--------------------------------------------------------------------------------
5. Check_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Check_Sam_Att.bat (เรียกใช้ PowerShell\Check_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] ตรวจสอบความพร้อมและสถานะของระบบแบบอ่านอย่างเดียว (100% Read-Only) แสดง
       Current Commit, เวอร์ชันปัจจุบัน, รายการ Approved Releases, สถานะ Git Working
       Tree, สถานะ Lifecycle Lock, ผลตรวจสอบ Preflight 14 รายการ และผลตรวจสอบ
       HTTPS Health / Database / Service บนพอร์ต 4101
  [EN] Strictly Read-Only readiness and health diagnostic launcher. Displays
       Current Commit, installed version, approved releases policy, Git working
       tree status, lifecycle lock status, 14-point Preflight check, and live
       HTTPS 4101 / Service / Database health check.

- วิธีใช้งาน (How to Use):
  [TH] ตรวจสอบสถานะระบบทั้งหมด:
       BAT\Check_Sam_Att.bat
       ตรวจสอบว่า Commit เป้าหมายได้รับอนุมัติหรือไม่:
       BAT\Check_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
       แสดงผลลัพธ์เป็น JSON:
       BAT\Check_Sam_Att.bat -Json
  [EN] Run full read-only readiness & health check:
       BAT\Check_Sam_Att.bat
       Verify whether a target commit SHA is approved prior to update:
       BAT\Check_Sam_Att.bat -TargetCommit <40-hex-commit-sha>
       Output structured JSON:
       BAT\Check_Sam_Att.bat -Json

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] แนะนำให้รันด้วยสิทธิ์ Administrator เพื่อให้ตรวจรายการ PF-01 (สิทธิ์ Admin)
       และตรวจ Process Tree ของ Windows Service ได้ครบถ้วน
  [EN] Administrator recommended so PF-01 elevation check and Windows Service
       process tree inspection complete with full visibility.

- ผลกระทบ (System Impact):
  [TH] ไม่มีผลกระทบต่อระบบ 100% (Read-Only) ไม่แก้ไขไฟล์ ไม่สร้าง Lock ไม่หยุดบริการ
       และไม่แก้ไขข้อมูลในฐานข้อมูล
  [EN] 100% Read-Only. Zero modifications to files, locks, services, or database.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ควรรัน Check_Sam_Att.bat ทั้งก่อนและหลังการอัปเดตทุกครั้งเพื่อยืนยันความพร้อม
  [EN] Always run Check_Sam_Att.bat before and after maintenance operations.

--------------------------------------------------------------------------------
6. Restart_Sam_Att.bat
--------------------------------------------------------------------------------
- ชื่อไฟล์ (File Name):
  Restart_Sam_Att.bat (เรียกใช้ PowerShell\Restart_Sam_Att.ps1)

- หน้าที่ (Purpose / Role):
  [TH] รีสตาร์ทเฉพาะ Windows Service ชื่อ SamAttV2Standalone อย่างปลอดภัยภายใต้
       Shared Atomic Lifecycle Lock พร้อมตรวจสอบสถานะ HTTPS Health (พอร์ต 4101),
       การเชื่อมต่อฐานข้อมูล และหมายเลข Commit หลังรีสตาร์ทโดยอัตโนมัติ
  [EN] Safely restarts ONLY the SamAttV2Standalone Windows Service under the
       Shared Atomic Lifecycle Lock, followed by an automatic post-restart
       HTTPS 4101, Database, and Commit health check.

- วิธีใช้งาน (How to Use):
  [TH] รันด้วยสิทธิ์ Administrator:
       BAT\Restart_Sam_Att.bat
       จำลองการรีสตาร์ทโดยไม่หยุดบริการจริง:
       BAT\Restart_Sam_Att.bat -DryRun
  [EN] Run as Administrator:
       BAT\Restart_Sam_Att.bat
       Dry-run preview:
       BAT\Restart_Sam_Att.bat -DryRun

- สิทธิ์ที่ต้องใช้ (Required Permissions / Privileges):
  [TH] สิทธิ์ผู้ดูแลระบบของเครื่อง (OS Administrator)
  [EN] OS Administrator

- ผลกระทบ (System Impact):
  [TH] บริการ SamAttV2Standalone จะหยุดและเริ่มใหม่ (ใช้เวลาประมาณ 5-10 วินาที)
       โดยไม่กระทบ ProcurementStandalone, IIS หรือโปรเซส node.exe ของระบบอื่น
  [EN] Briefly stops and starts ONLY SamAttV2Standalone (~5-10s). Never affects
       ProcurementStandalone, IIS, or other node.exe processes on the server.

- ข้อควรระวัง (Precautions / Warnings):
  [TH] ห้ามรีสตาร์ทระหว่างที่ระบบกำลังอัปเดตหรือย้อนกลับ (สคริปต์จะตรวจสอบ
       lifecycle.lock และบล็อกอัตโนมัติหากมีงานอื่นกำลังทำงานอยู่)
  [EN] Automatically blocked by lifecycle.lock if an Update, Rollback, or Backup
       is currently in progress.
================================================================================
