# สถาปัตยกรรมระบบ SAM_ATT V2 Standalone (SAM-DEV V1.4)

## 1. Unified Root & Dynamic Resolution

- **Backend:** `backend/src/config/rootResolver.ts` คำนวณ `<ApplicationRoot>` แบบไดนามิกตามลำดับ: `explicitRoot` -> `SAM_ATT_ROOT` -> พาธแม่ของ `App/` -> ตำแหน่งที่มี `application-manifest.json` -> Fallback สำหรับโหมด Backward Compatibility
- **PowerShell:** `scripts/RootResolver.ps1` คำนวณพิกัดเดียวกันทั้งฝั่ง Windows Service Wrapper และ Management Scripts
- **Security Boundary:** ทุก Path ต้องผ่าน `assertPathWithinBase()` และ `assertNoSymlinkOrReparsePoint()` ป้องกัน Path Traversal และ Windows Junction/Symlink

## 2. Central Configuration Schema (17 หมวด)

- จัดเก็บใน `Config/application.config.json` (ดูต้นแบบ `Config/application.config.example.json`)
- คงความลับทั้งหมด (DB Passwords, `JWT_SECRET`, `GITHUB_TOKEN`, Backup Key) ไว้ใน `Config/.env` และ `Certs/backup-archive.key` เท่านั้น โดย `backend/src/config/centralConfig.ts` ห้ามส่งค่าความลับไปยัง Frontend

## 3. Private Runtime & Cross-Application Isolation

- **Private Node.js:** ติดตั้งใน `Runtime/Node/` (รองรับ `>=22.0.0 <27.0.0`) ไม่พึ่งพา Global System PATH
- **Windows Service Isolation:** ควบคุมเฉพาะ `SamAttV2Standalone` ผ่าน `Service/ServiceConfiguration/winsw-sam-att.template.xml` ห้ามหยุดหรือแก้ไข Procurement หรือแอปอื่นร่วมเครื่อง

## 4. Monitoring & Console

- **SAM-MONITOR:** `GET /api/Sam_Att/monitoring/sam-monitor` ทำงานแบบ Fail-Soft แยกอิสระ รองรับสิทธิ์ `ADMIN` หรือ `SAM_MONITOR_SHARED_TOKEN`
- **Unified System Management Console:** รวมศูนย์ทั้ง 10 ส่วนภายใน `SystemHealthView.tsx` และ `SystemManagementConsole.tsx`

## 5. สัญญาหลักของระบบงานและสถาปัตยกรรมพื้นฐาน (Consolidated Core Contracts)

- **Single-Port Standalone HTTPS & 3-Tier RBAC:** ให้บริการทั้ง Frontend (`/Sam_Att/`) และ REST API (`/api/Sam_Att/`) ผ่านพอร์ต HTTPS เดียว (`4101`), แบ่งสิทธิ์ 3 ระดับ (`ADMIN`, `HR_STAFF`, `GENERAL_USER`) พร้อม `HttpOnly` JWT Cookie และการตรวจสอบสิทธิ์ฝั่งเซิร์ฟเวอร์ทุกเส้นทาง
- **Scanner Reader 6-Field Contract (`ScannerReader/ScannerSyncCli.exe`):** คงสัญญา JSON 6 ฟิลด์ดั้งเดิม (`enroll_number`, `scan_time`, `verify_mode`, `in_out_mode`, `work_code`, `device_ip`) แบบ Immutable ใน `raw_scans` ห้ามแก้ไขหรือลบข้อมูลสแกนดิบ
- **Attendance & Period Lock Rules:** คำนวณเวลาปฏิบัติงานด้วยโซนเวลา `Asia/Bangkok`, เคารพลำดับความสำคัญของนโยบาย (`PERSONNEL > DEPARTMENT > HOSPITAL`), สูตร Net Late Minutes (`actualLateMinutes - graceMinutes`) และล็อกงวดที่ปิดแล้ว (`Period Lock`) รวมถึงคงสถานะรายการที่ HR อนุมัติแล้ว (`VERIFIED_APPROVED`) ระหว่าง Reprocess


