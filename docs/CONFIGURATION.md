# คู่มือการตั้งค่าสภาพแวดล้อม, เครื่องสแกนลายนิ้วมือ และการแก้ไขปัญหา (`docs/CONFIGURATION.md`)

เอกสารมาตรฐานกลางสำหรับ **SAM_ATT V2 Standalone (SAM-DEV V1.4)** ที่รวมศูนย์รายละเอียดจาก `PRODUCTION_CONFIGURATION.md`, `SCANNER_CONFIGURATION.md`, `SERVER_REQUIREMENTS.md` และ `TROUBLESHOOTING.md` ไว้ในที่เดียว

---

## 1. ตำแหน่งไฟล์ Configuration มาตรฐาน (SAM-DEV V1.4 Unified Layout)

- **ค่าคอนฟิกโครงสร้าง (Zero Secrets):** `<ApplicationRoot>\Config\application.config.json` (ดูต้นแบบที่ `Config/application.config.example.json`) ครอบคลุม 17 โดเมนการตั้งค่า โดยล็อก `"autoUpdate": false` และ `"autoRestoreEnabled": false`
- **ค่าความลับและตัวแปรสภาพแวดล้อม (ACL Protected):** `<ApplicationRoot>\Config\.env` (หรือ `.env.production` เมื่อติดตั้งแบบ Unified) — แยกออกจากโฟลเดอร์ `App/` เพื่อไม่ให้ถูกเขียนทับระหว่างการอัปเดต
- **ไฟล์กุญแจเข้ารหัสและใบรับรอง (ACL Protected):** `<ApplicationRoot>\Certs\` (`cert.pem`, `key.pem`, `backup-archive.key`, `release-trust.key`) — ห้าม Commit ลง Git โดยเด็ดขาด

---

## 2. ข้อกำหนดเครื่องแม่ข่าย, Runtime และไฟร์วอลล์

| รายการ | ข้อกำหนดมาตรฐาน |
| :--- | :--- |
| **Operating System** | Windows Server 2022 / 2025 Standard (64-bit) |
| **CPU / RAM / Disk** | >= 4 vCPU, >= 8 GB RAM (แนะนำ 16 GB), พื้นที่ว่าง >= 20 GB (ขั้นต่ำที่ Preflight ตรวจ >= 5 GB) |
| **Timezone** | `SE Asia Standard Time` (`UTC+07:00` / `Asia/Bangkok`) |
| **Node.js Runtime (64-bit)** | `>=22.0.0 <27.0.0` (รองรับ Private Runtime ใน `<ApplicationRoot>\Runtime\Node\` และ Production `v26.13.1`) |
| **.NET 10.0 Runtime (x86 / 32-bit)** | **บังคับเฉพาะ 32-bit x86** (`C:\Program Files (x86)\dotnet\dotnet.exe` หรือ `Runtime\dotnet-x86`) สำหรับ `ScannerSyncCli.exe` และ `ScannerTimeCli.exe` |
| **Windows Service Wrapper** | WinSW v2.x / v3.x (x64) ภายใต้ชื่อบริการ `SamAttV2Standalone` |

### นโยบายไฟร์วอลล์แบบ Scoped (ห้ามเปิดกว้าง `0.0.0.0/0`)
- **Inbound:** TCP `4101` (HTTPS เท่านั้น) เฉพาะวงเครือข่ายภายในโรงพยาบาลที่ระบุผ่าน `-FirewallRemoteAddress`
- **Outbound:**
  - TCP `3306` ไปยังเซิร์ฟเวอร์ MySQL/MariaDB (`samchuk_attendance_v2` และ HOSOffice Read-Only `hr_person`)
  - TCP `5005` ไปยังเครื่องสแกนลายนิ้วมือของโรงพยาบาล
  - TCP `443` ไปยัง `github.com` / `api.github.com` (เฉพาะเมื่อใช้งาน Update Mode A)

---

## 3. ตัวแปรสำคัญใน `<ApplicationRoot>\Config\.env` และ Fail-Fast Validation

เมื่อเริ่มระบบในโหมด `NODE_ENV=production` ระบบจะตรวจสอบ Fail-Fast ทันที (`validateProductionConfig`):
1. `JWT_SECRET` ยาวอย่างน้อย 24 ตัวอักษร (แนะนำ >= 32 ตัวอักษร) และห้ามเป็นค่า Default
2. `INITIAL_ADMIN_PASSWORD` ยาวอย่างน้อย 10 ตัวอักษร และห้ามเป็นค่า Default
3. `SAM_ATT_DB_CLIENT=mysql` พร้อม `SAM_ATT_DB_HOST`, `SAM_ATT_DB_USER`, `SAM_ATT_DB_NAME` ครบถ้วน
4. `SSL_CERT_PATH` และ `SSL_KEY_PATH` มีอยู่จริง ไม่หมดอายุ และจับคู่ Private/Public Key ถูกต้อง (`x509.checkPrivateKey`)
5. รหัสผ่าน, Token และ Private Key จะถูกปกปิด (`[REDACTED]`) ในไฟล์ Log และ API Response เสมอ

---

## 4. การตั้งค่าเครื่องสแกนลายนิ้วมือ, Binary PE `0x014c` และ Standby Mode

- **สถาปัตยกรรม 32-bit x86 Native P/Invoke:** ไบนารีทั้งชุดใน `ScannerReader/` (`ScannerSyncCli.exe`, `ScannerTimeCli.exe`, `FK623Attend.dll`, `FKAttend.dll` และ Helper DLLs) มี PE Machine Type = **`0x014c` (32-bit x86) 100%** และเรียกใช้ `FK623Attend.dll` ผ่าน Win32 P/Invoke โดยตรง
- **ไม่ต้องรัน `regsvr32`:** ไม่มี DLL ใด Export `DllRegisterServer` และห้ามติดตั้ง Runtime หรือรัน `regsvr32` อัตโนมัติบน Production Server
- **Standby Mode ระหว่าง Cutover (`SCANNER_AUTO_SCHEDULER_ENABLED=false`):** ขณะที่เซิร์ฟเวอร์เดิมยังคงดึงข้อมูลเครื่องสแกน ให้คงค่า `SCANNER_AUTO_SCHEDULER_ENABLED=false` เพื่อไม่ให้สองเซิร์ฟเวอร์ชนกัน (หน้าเว็บและ `/api/Sam_Att/health/ready` ยังคงสถานะ `READY_OR_STANDBY` ตามปกติ) และเปลี่ยนเป็น `true` เฉพาะหลังหยุดเซิร์ฟเวอร์เดิมและได้รับอนุมัติ Cutover แล้วเท่านั้น
- **การตรวจสอบและปรับเวลาเครื่องสแกน (`ScannerTimeCli.exe`):** ทำงานแยกจาก `ScannerSyncCli.exe` (ซึ่งคง SHA-256 เดิม `40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) พร้อม Shared Device Lock — ดูรายละเอียดเชิงลึกได้ที่ `docs/SCANNER_TIME_MANAGEMENT.md`

---

## 5. แนวทางการตรวจสอบและแก้ไขปัญหาเบื้องต้น (Troubleshooting)

1. **ตรวจสุขภาพระบบแบบ Read-Only:** รัน `.\HealthCheck.ps1` (หรือ `.\HealthCheck_Sam_Att.ps1` สำหรับชุด Legacy) และตรวจสถานะบริการด้วย `.\Manage.ps1 -Action Status`
2. **บริการ `SamAttV2Standalone` สตาร์ทไม่ขึ้น:** ตรวจสอบ `<ApplicationRoot>\Logs\Service\service.err.log` และ `Logs\Application\error.log` (สาเหตุหลักมักมาจากค่า Default Secret, ใบรับรอง TLS ไม่ตรงคู่ หรือพอร์ต `4101` ซ้ำ)
3. **เชื่อมต่อฐานข้อมูล MySQL ไม่ได้:** ทดสอบ `Test-NetConnection -ComputerName <DB_HOST> -Port 3306` และรัน `npm run db:preflight`
4. **GitHub Update Center แจ้ง `GITHUB_RATE_LIMITED`:** ระบบมี Cache TTL 30 นาทีและ Single-Flight Coalescing หากต้องการเพิ่มโควตาเป็น 5,000 ครั้ง/ชั่วโมง ให้ตั้งค่า Read-Only `GITHUB_TOKEN` ใน `Config\.env` หรือใช้โหมดอัปเดตแบบ Manual ZIP Upload / Local Pre-staged Package (`docs/UPDATE.md`)
