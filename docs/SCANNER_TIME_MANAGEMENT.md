# คู่มือระบบตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ (`docs/SCANNER_TIME_MANAGEMENT.md`)

เอกสารนี้อธิบายสถาปัตยกรรม การใช้งาน มาตรการความปลอดภัย และขั้นตอนแก้ปัญหาของระบบ **ตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ (Scanner Time Management — HOTFIX #24 FINAL)** ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**

---

## 1. สถาปัตยกรรมและหลักการทำงาน (`Read Time → Compare Time → Set Time → Verify Time`)

ระบบใช้โปรแกรมแยกเฉพาะ **`ScannerTimeCli.exe`** (`.NET 10.0` สถาปัตยกรรม `win-x86` 32-bit) แยกจาก **`ScannerSyncCli.exe`** เดิมอย่างชัดเจน เพื่อให้การดึงข้อมูลสแกนลายนิ้วมือเดิมทำงานต่อได้ 100% โดยไม่ถูกแก้ไขไบนารี (`ScannerSyncCli.exe` SHA-256 คงเดิม: `40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`)

### โครงสร้างการทำงาน
```text
Sam_Att Web UI (เมนู: เครื่องสแกนและซิงก์อัตโนมัติ -> ตรวจสอบและปรับเวลาเครื่องสแกน)
        │
        ▼
Sam_Att Backend (Node.js v26.13.1 — Device-Level Concurrency Lock & Server Time Trust Guard)
        │
        ├── ScannerSyncCli.exe  --> ดึงข้อมูลสแกน 6 ฟิลด์เดิม (ไม่ถูกแก้ไข)
        │
        └── ScannerTimeCli.exe  --> ตรวจสอบเวลา (GetTime) และปรับตั้งเวลา (SyncTime)
                │
                ▼
         FK623Attend.dll / FKAttend.dll (32-bit x86 Native SDK)
                │
                ├── FK_ConnectNet(machineNo, ip, port, timeoutMs, Protocol=0, Password=0, License=1261)
                ├── FK_GetDeviceTime / FK_GetDeviceTime_1
                ├── FK_SetDeviceTime / FK_SetDeviceTime_1
                ├── FK_EnableDevice
                ├── FK_GetLastError
                └── FK_DisConnect (เรียกใน finally เสมอ)
```

### สูตรการคำนวณความต่างของเวลา
$$\text{Time Difference (offsetSeconds)} = \text{Scanner Time} - \text{Server Time}$$
- **ค่าบวก (`+N วินาที` / `AHEAD`)**: เครื่องสแกนเดินเร็วกว่า Server (การปรับเวลาจะย้อนเวลาเครื่องสแกนกลับ)
- **ค่าลบ (`-N วินาที` / `BEHIND`)**: เครื่องสแกนเดินช้ากว่า Server (การปรับเวลาจะเดินหน้าเวลาเครื่องสแกน)
- **ค่า `0 วินาที` (`EXACT`)**: เวลาตรงกับ Server พอดี
- **เกณฑ์ยอมรับ (`Tolerance`)**: ค่าเริ่มต้น `±5 วินาที` (`IN_SYNC`)

---

## 2. การตรวจสอบความน่าเชื่อถือของเวลา Server (`Server Time Safety — Read-Only & Fail-Closed`)

ก่อนอนุญาตให้ปรับตั้งเวลาเครื่องสแกน (`SyncTime`) ระบบจะตรวจสอบเวลาของ Windows Server แบบ **Read-Only** และ **Fail-Closed** เท่านั้น:
1. เขตเวลาของระบบต้องเป็น `Asia/Bangkok` (`SE Asia Standard Time` / `UTC+07:00`)
2. บริการ `Windows Time Service` (`w32time`) ต้องทำงานอยู่ (`RUNNING`)
3. สถานะการซิงก์เวลา (`w32tm /query /status`) ต้องผ่านเกณฑ์ครบทุกข้อ:
   - มีแหล่งเวลา (`Time Source`) ที่เชื่อถือได้ (ไม่ใช่ `Local CMOS Clock` หรือ `Free-running System Clock`)
   - มีค่า `Stratum` เป็นตัวเลขในช่วง `1..15` เท่านั้น (หากไม่มีค่า, เป็น `0` หรือ `>= 16` ระบบจะบล็อกทันที)
   - ค่า `Leap Indicator` ต้องอยู่ในช่วง `0..2` (ห้ามเป็น `3 (not synchronized)`)
   - ค่า `Last Successful Sync Time` ต้องมีอยู่จริง แปลงค่าเวลาได้ และซิงก์สำเร็จล่าสุดไม่เกินเกณฑ์ (`SCANNER_SERVER_TIME_MAX_SYNC_AGE_SEC`, ค่าเริ่มต้น `14400 วินาที` / 4 ชั่วโมง)
   - ผลตรวจสอบความน่าเชื่อถือต้องมีอายุไม่เกิน `30 วินาที` (`SCANNER_SERVER_TIME_TRUST_TTL_MS`) ก่อนสั่ง `SetTime`

- หากไม่ผ่านเกณฑ์ข้อใดข้อหนึ่ง ระบบจะแสดงคำเตือนและ**บล็อกการกดปรับเวลา (`409 SERVER_TIME_UNTRUSTED`)** แต่ยังอนุญาตให้กด**ตรวจสอบเวลา (`GetTime`)** แบบ Read-Only ได้
- ระบบจะ**ไม่แก้ไข**เวลาของ Windows Server, NTP หรือ Timezone ของเครื่องแม่ข่ายเด็ดขาด

---

## 3. สิทธิ์การใช้งาน (RBAC) และการป้องกันการทำงานชนกัน (Device-Level Lock & Process Lifecycle)

| บทบาทผู้ใช้งาน | ดูสถานะเวลา / ประวัติ | ตรวจสอบเวลา (`GetTime`) | ปรับตั้งเวลา (`SyncTime`) |
| :--- | :---: | :---: | :---: |
| `ADMIN` | อนุญาต | อนุญาต | **อนุญาต** |
| `RESPONSIBLE_STAFF` | อนุญาต | อนุญาต | ไม่อนุญาต (`403` + บันทึก `SCANNER_TIME_SYNC_DENIED`) |
| `GENERAL_USER` | ไม่อนุญาต (`403`) | ไม่อนุญาต (`403`) | ไม่อนุญาต (`403`) |

- **Device-Level Concurrency Lock & Confirmed Exit**: หากรอบดึงข้อมูลสแกน (`ScannerSyncCli.exe`) กำลังทำงานอยู่ หรือกำลังตรวจสอบ/ปรับเวลาเครื่องสแกนอยู่ ระบบจะปฏิเสธคำขอซ้อนด้วย HTTP `409 Conflict` (`SCANNER_DEVICE_BUSY` / `SYNC_ALREADY_RUNNING`)
- เมื่อเกิด Timeout ระบบจะสั่งหยุดโปรเซสลูก (`SIGTERM` และยกระดับเป็น `SIGKILL`) โดย**ห้ามปลด Device Lock จนกว่าโปรเซสลูกจะจบจริง (`close` event)** หากไม่สามารถยืนยันการจบของโปรเซสได้ ระบบจะค้างสถานะ `SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS` เพื่อป้องกันความเสียหายต่อการเชื่อมต่ออุปกรณ์

---

## 4. ขั้นตอนการตรวจสอบและปรับเวลาผ่านหน้าเว็บ และการป้องกัน Race Condition เมื่อย้อนเวลา

1. เข้าสู่ระบบและเปิดเมนู **เครื่องสแกนและซิงก์อัตโนมัติ** จากแถบเมนูด้านซ้ายเดิม
2. เลือกแท็บ **ตรวจสอบและปรับเวลาเครื่องสแกน**
3. ตรวจสอบแถบ **เวลาอ้างอิงมาตรฐาน (Server Reference Clock)** ด้านบนว่าเวลา Server อยู่ในเขตเวลา `Asia/Bangkok (UTC+07:00)` และสถานะ `w32time` ปกติ
4. กดปุ่ม **ตรวจสอบเวลาทุกเครื่อง** (หรือปุ่ม **ตรวจเวลา** รายเครื่อง) เพื่ออ่านเวลาจริงจากเครื่องสแกน
5. หากพบเครื่องที่เวลาคลาดเคลื่อนเกิน `±5 วินาที` ผู้ดูแลระบบ (`ADMIN`) สามารถกดปุ่ม **ปรับเวลา** รายเครื่อง หรือ **ปรับเวลาทุกเครื่องที่คลาดเคลื่อน**
6. **มาตรการความปลอดภัยเมื่อปรับเวลาย้อนหลัง (`Backward Time Adjustment Safety — HOTFIX #24.1`)**:
   - เมื่อเครื่องสแกนเดินเร็วกว่า Server (`offsetSeconds > 0`) ผู้ดูแลระบบต้องติ๊กยืนยันรับทราบผลกระทบก่อนดำเนินการ
   - ทันทีที่ได้รับ Device Lock ระบบจะ**อ่านเวลาจริงจากเครื่องสแกนซ้ำอีกครั้ง (`Pre-Sync Live Re-Read`)** และตรวจสอบว่าค่าความต่างไม่ได้ขยับออกนอกขอบเขตที่ผู้ดูแลระบบยืนยันไว้ (หากคลาดเคลื่อนเกินเกณฑ์จะยกเลิกด้วย `409 BACKWARD_CONFIRMATION_SCOPE_MISMATCH`)
   - ประเมินความเสี่ยงแบบ Read-Only ต่อข้อมูลใน `raw_scans`, `attendance` และงวดเดือนที่ปิดรอบแล้ว (`monthly_closings`) พร้อมส่งพารามิเตอร์ `--allow-backward` และ `--confirmed-offset-sec` ให้ `ScannerTimeCli.exe` ตรวจสอบซ้ำอีกครั้งก่อนเรียก `FK_SetDeviceTime`
7. ระบบจะตั้งเวลาเครื่องสแกนและ**อ่านเวลาจากเครื่องกลับมาตรวจสอบซ้ำ (`Read-back Verification`)** ทันที หากความต่างหลังตั้งเวลาอยู่ในเกณฑ์ `±5 วินาที` จึงจะรายงานสำเร็จและบันทึกรายละเอียด (`Before`, `Applied`, `After`, `Offset Before/After`, `Actor`, `Verification Result`) ลง `audit_logs`

---

## 5. การคุ้มครองข้อมูลสแกนต้นฉบับ (`raw_scans`) และความสมบูรณ์ของไฟล์ Runtime แบบ Byte-Exact (`ScannerTimeCli.manifest.json` — HOTFIX #24.2)

- การตรวจสอบและปรับเวลาเครื่องสแกน**ไม่แก้ไขและไม่ลบ**ข้อมูลในตาราง `raw_scans`, `raw_scan_mappings`, `personnel`, `attendance`, `shift_assignments` หรือ `monthly_closings` และไม่มีการแก้ไขไฟล์ Migration `001..007`
- โฟลเดอร์ `ScannerReader/` บรรจุชุดไฟล์ `.NET 10.0 (win-x86)` ครบถ้วน ได้แก่ `ScannerTimeCli.exe`, `ScannerTimeCli.dll`, `ScannerTimeCli.deps.json` (`469 bytes`, UTF-8 No BOM + LF), `ScannerTimeCli.runtimeconfig.json` (`330 bytes`, UTF-8 No BOM + LF) และ `ScannerTimeCli.manifest.json` พร้อมควบคุมด้วย `.gitattributes` (`-text`) เพื่อป้องกันไม่ให้ Git แปลง `LF` เป็น `CRLF`
- ระบบตรวจสอบ Raw Byte Size, Raw Byte `SHA-256`, ตรวจห้าม UTF-8 BOM / CRLF (`0x0D`) ในไฟล์ JSON, ตรวจห้าม Duplicate JSON Keys ใน Manifest, ตรวจสถาปัตยกรรม PE `0x014c` และตรวจ Source Provenance (`baseCommitSha`, `sourceTreeDigestSha256`) แบบ Fail-Closed ก่อนรันทุกครั้ง (`SCANNER_TIME_RUNTIME_INCOMPLETE`, `SCANNER_TIME_MANIFEST_INVALID`, `SCANNER_TIME_ARTIFACT_TAMPERED`, `SCANNER_TIME_PROVENANCE_MISMATCH`)

---

## 6. Trusted Canonical Lock Directory, Atomic Cross-Process Locking และ Single-Use Cryptographic Ticket (`HOTFIX #24.2`)

- **Trusted Canonical Lock Directory (`<InstanceRoot>\State\scanner_locks`)**: ทั้ง Backend และ `ScannerTimeCli.exe` คำนวณพาธโฟลเดอร์ล็อกจากตำแหน่งติดตั้งจริงไปที่ `<InstanceRoot>\State\scanner_locks` (เช่น `D:\WebApps\Sam_Att\State\scanner_locks`) เท่านั้น และปฏิเสธการส่ง `--lock-dir` (`UNAUTHORIZED_LOCK_DIR_OVERRIDE`), การตั้ง `SAM_ATT_SCANNER_LOCK_DIR` นอกเหนือจากพาธมาตรฐาน (`UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE`), การใช้ `..` หรือ Symbolic Link / Junction (`LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN`)
- **Atomic Cross-Process Lock Protocol**: ใช้ Coordinator Gate (`scanner-coordinator-gate.lock`) ร่วมกับการสร้างไฟล์ล็อกแบบ Exclusive (`'wx'` / `FileMode.CreateNew`) ทั้งระดับ `scanner-device-ALL.lock`, `scanner-device-<machineNo>.lock` และระดับ Physical IP (`scanner-device-ip-<ipKey>.lock`) พร้อมบันทึกทั้ง `pid` (โปรเซสแม่) และ `childPid` (โปรเซสลูก เช่น `ScannerSyncCli.exe` หรือ `ScannerTimeCli.exe`) และเวลาเริ่มโปรเซส เพื่อป้องกันการขโมยล็อกขณะโปรเซสลูกยังทำงานอยู่ และปฏิเสธแบบ Fail-Closed หากไฟล์ล็อกเสียหาย (`SCANNER_LOCK_CORRUPTED_FAIL_CLOSED` / `SCANNER_DEVICE_LOCK_CORRUPTED`)
- **Atomic Single-Use Cryptographic SyncTime Ticket (`DIRECT_CLI_SYNCTIME_FORBIDDEN`)**: การสั่ง `--mode SyncTime` ต้องมีตั๋วอนุญาตที่ลงนามด้วย `HMAC-SHA256` (`SAM_ATT_SYNCTIME_HMAC_KEY`) + One-Time Token (`SAM_ATT_SYNCTIME_AUTH_TOKEN`), ผูกกับ `lockId` + `lockOwnershipTokenSha256` และขอบเขตการยืนยันปรับเวลาย้อนหลัง โดย `ScannerTimeCli.exe` จะเคลมตั๋วแบบ Atomic (`File.Move(..., overwrite: false)`) และลบทันทีเมื่อปิดไฟล์ (`FileOptions.DeleteOnClose`)

```powershell
# 1. ทดสอบความพร้อมของ 32-bit .NET 10 win-x86 Runtime (Runtime Smoke Test — ตรวจสอบ processArchitecture="x86", pointerSizeBits=32 และ NativeLibrary.TryLoad บน FK623Attend.dll)
D:\WebApps\Sam_Att\App\ScannerReader\ScannerTimeCli.exe --version

# 2. ตรวจสอบเวลาเครื่องสแกนแบบ Read-Only (GetTime — จองล็อกแบบ Atomic ใน D:\WebApps\Sam_Att\State\scanner_locks)
D:\WebApps\Sam_Att\App\ScannerReader\ScannerTimeCli.exe --mode GetTime --machine-no 1 --ip 10.2.0.51 --port 5005 --timeout-ms 5000 --tolerance-sec 5
```

### Exit Codes ของ `ScannerTimeCli.exe`
| Exit Code | Error Code | ความหมาย |
| :---: | :--- | :--- |
| `0` | *(สำเร็จ)* | ดำเนินการสำเร็จ (`SmokeTest`, `GetTime` หรือ `SyncTime` ที่ผ่าน Read-back Verification) |
| `2` | `INVALID_ARGUMENTS` / `CLI_PASSWORD_ARGUMENT_FORBIDDEN` | พารามิเตอร์ไม่ถูกต้อง หรือมีการส่งรหัสผ่าน/Secret ทาง CLI |
| `3` | `DEVICE_UNREACHABLE` | เชื่อมต่อเครื่องสแกนผ่านเครือข่ายไม่สำเร็จ (`FK_ConnectNet <= 0`) |
| `4` | `SDK_READ_TIME_FAILED` | อ่านเวลาจากเครื่องสแกนไม่สำเร็จ |
| `5` | `SDK_SET_TIME_FAILED` | สั่งตั้งเวลาเครื่องสแกนไม่สำเร็จ |
| `6` | `VERIFICATION_FAILED` | ตั้งเวลาแล้วแต่อ่านค่ากลับมายืนยันไม่ผ่านเกณฑ์ `±tolerance` วินาที |
| `7` | `SDK_DLL_MISSING_OR_INVALID` / `NATIVE_SDK_LOAD_FAILED` | ไม่พบ `FK623Attend.dll` หรือโหลด Native 32-bit DLL ไม่สำเร็จ |
| `8` | `UNHANDLED_EXCEPTION` | ข้อผิดพลาดอื่นๆ ที่ไม่คาดคิด |
| `9` | `BACKWARD_TIME_ADJUSTMENT_CONFIRMATION_REQUIRED` / `BACKWARD_CONFIRMATION_SCOPE_MISMATCH` | เวลาเครื่องสแกนเดินเร็วกว่า Server แต่ไม่ได้รับยืนยัน หรือค่าความต่างเปลี่ยนเกินขอบเขตที่ยืนยันไว้ |
| `10` | `SCANNER_DEVICE_BUSY` / `SCANNER_DEVICE_LOCK_CORRUPTED` | เครื่องสแกนกำลังถูกใช้งานโดยโปรเซสอื่น หรือไฟล์ล็อกเสียหาย (Fail-Closed) |
| `11` | `DIRECT_CLI_SYNCTIME_FORBIDDEN` / `SYNCTIME_TICKET_KEY_BINDING_MISMATCH` | ปฏิเสธการสั่ง `SyncTime` โดยตรงจาก CLI หรือคีย์ HMAC ไม่ตรงกับ `ticketHmacKeySha256` ในไฟล์ล็อก |
| `12` | `SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED` | โปรเซสแม่ Backend ไม่ได้บันทึก `childPid` ลงไฟล์ล็อกภายในเวลาที่กำหนด (Spawn-to-Registration Handshake Fail-Closed) |

---

## 7. Authoritative CI Build Model, Canonical Artifact Correspondence, State Directory Provisioning และ Authentic Backward-Compatible Rollback (`HOTFIX #24.3`, `HOTFIX #24.3.1` & `HOTFIX #24.3.2`)

1. **Authoritative CI Build Model & Canonical Artifact Directory (`HF242-R01`, `HF243-R01`, `HF243-R02`)**:
   - GitHub Actions Windows CI (`.NET SDK 10.0.404` + 32-bit x86 Runtime `C:\Program Files (x86)\dotnet\dotnet.exe`) คอมไพล์ `ScannerTimeCli` ลงใน `RawPublishDir` (`$tempPubDir`) จากนั้น `scripts\Generate_ScannerTimeCli_Manifest.ps1` เตรียมชุดไฟล์มาตรฐานใน `CanonicalArtifactDir` (`$tempCanonicalDir`) โดยคัดลอก `.exe`/`.dll` แบบไบต์ต่อไบต์โดยไม่แปลงข้อความ (PE `0x014c`), แปลงเฉพาะ `.deps.json` และ `.runtimeconfig.json` เป็น UTF-8 (No BOM) + LF เพียงครั้งเดียว, สร้าง `ScannerTimeCli.manifest.json` และ `build-provenance.json` จาก `GITHUB_SHA` จริง และคัดลอกเข้าสู่ `ScannerReader\` แบบไบต์ต่อไบต์ 100%
2. **Mandatory Fail-Closed Child Process Ownership, Spawn-to-Registration Handshake & Per-Process Test Lock Isolation (`HF242-R02`, `P0-01`)**:
   - ทั้ง `ScannerTimeCli.exe` และ `ScannerSyncCli.exe` บังคับบันทึก `childPid` ลงในไฟล์ล็อกทันทีหลัง Spawn สำหรับโปรเซสลูกจริง โดยห้ามกลืนข้อผิดพลาด (`catch {}` ถูกลบออกทั้งหมด) หากบันทึกไม่สำเร็จจะสั่ง `SIGTERM` -> `SIGKILL` โปรเซสลูกทันที กักกันล็อกเป็นสถานะ `BLOCKED_UNCONFIRMED_CHILD` หากยืนยันการจบของโปรเซสลูกไม่ได้ และปฏิเสธด้วย `SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED`
   - แยกสัญญา Mock Process Runner (`setScannerExeProcessRunnerForTests`) ไม่ให้ถูกปฏิบัติเสมือนเป็นโปรเซสลูกจริง และแยกโฟลเดอร์ล็อกเริ่มต้นต่อโปรเซสทดสอบใน `os.tmpdir()` (`sam_att_scanner_locks_test_pid_<pid>`) เพื่อไม่ให้ชุดทดสอบที่รันขนานกันชนกันบน `<repoRoot>/State/scanner_locks`
3. **Existing Installation State Directory Provisioning, Windows Token SID Verification & Quiescence (`HF242-R03`, `HF243-R04`, `P1-03`)**:
   - `Initialize-SamAttScannerStateDirectory` รองรับ `-LogFilePath` และแยกสถานะ `-DryRun` (`AclVerified = $false`, `WriteVerified = $false`, `Status = "PLANNED"`) ออกจากโหมดสร้างจริงที่ตั้งค่า NTFS ACL ตามบัญชีบริการของ `SamAttV2Standalone`
   - `Test-SamAttServiceIdentityLockProbe` ตรวจสอบ Windows Token และ SID จริงของโปรเซสที่รัน (`[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value` เทียบกับ `S-1-5-20` หรือ SID ของบัญชีบริการ) โดยไม่อนุญาตให้พารามิเตอร์ `-ExecutedUnderServiceIdentity` เพียงอย่างเดียวตั้งค่า `ServiceIdentityWriteVerified = $true` หรือ `ServiceWriteProbeStatus = "VERIFIED"` และแยกรายงานสถานะ `AdminProbeStatus`, `ServiceWriteProbeStatus` (`NOT_VERIFIED` เมื่อรันภายใต้บัญชี Administrator/CI Runner) และ `CrossAppIsolationStatus` (`NOT_VERIFIED` เมื่อแชร์ `NT AUTHORITY\NetworkService`)
4. **Database Rollback Guard Wiring, Migration 007 DDL Proof & Distinct Legacy Rollback Evidence (`HF242-R04`, `HF243-R03`, `HF243-R05`, `P0-02`, `P1-04`)**:
   - `Rollback_Sam_Att.ps1` เรียก `Get-SamAttAppliedDatabaseMigrations` เพื่อดึงรายการ Applied Migrations จริงจากฐานข้อมูลก่อนหยุดบริการและส่งเข้า `Test-SamAttRollbackDatabaseCompatibility` แบบ Fail-Closed (`ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED`)
   - ยกเลิกการ Hardcode `SqliteSandboxVerificationStatus = "VERIFIED"` (รายงาน `"NOT_VERIFIED"` จนกว่าจะมีหลักฐานการรัน Probe บน SQLite Sandbox จริงพร้อม `AppliedSchemaVersions`) และไม่อนุญาตให้ใช้เพียง Boolean Flag (`-MariaDbCompatibilityVerified`) โดยไม่มีหลักฐานการตรวจสอบฐานข้อมูลจริง
   - แยกประเภทหลักฐานการทดสอบ Rollback (`Get-SamAttLegacyRollbackVerificationEvidence` / `classifyLegacyRollbackVerificationEvidence`) ออกเป็น 3 หมวดชัดเจน:
     - `SYNTHETIC_FIXTURE` (`SyntheticFixtureStatus = "VERIFIED"`)
     - `HISTORICAL_CHECKOUT_STATIC_VERIFICATION` (`HistoricalCheckoutStaticVerificationStatus = "VERIFIED"` บน Git Commit จริง `7297ce867133bef666ff338a50318c9b7d1efa3b` และ `8b7eebea6017c72a85c2b6d4c9a9d8e20159502d`)
     - `ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST` (`ActualHistoricalRollbackStatus = "NOT_VERIFIED"` เนื่องจากใน CI ไม่ได้สั่ง Build → Activate Service → Health Check → Live Rollback จาก Historical Release เต็มวงจร)
5. **SyncTime Ticket HMAC Key Lock-File Binding (`HF242-R05`)**:
   - ผูก `ticketHmacKeySha256` ลงในไฟล์ Device Lock บนดิสก์เมื่อสร้างตั๋ว `SyncTime` และบังคับให้ `ScannerTimeCli.exe` ตรวจสอบทั้ง `ticket.IssuerPid == activeLockHandle.ParentOwnerPid` และ `SHA256(SAM_ATT_SYNCTIME_HMAC_KEY) == activeLockHandle.TicketHmacKeySha256`

---

## 8. การแยกสถานะการตรวจรับ (Automated CI Acceptance vs Physical Hardware & Live MariaDB Acceptance)

- **Automated CI Acceptance (ผ่านการตรวจสอบอัตโนมัติใน CI / Sandbox — `Groups A..K` ใน `scanner-time-management-hf24.test.ts`)**:
  - ตรวจสอบ Per-Process Test Lock Isolation (`P0-01`), Database Rollback Guard Wiring (`P0-02`), Windows Token SID Verification (`P1-03`: `AdminProbeStatus = "VERIFIED"`, `ServiceWriteProbeStatus = "NOT_VERIFIED"`, `CrossAppIsolationStatus = "NOT_VERIFIED"`), Legacy Rollback Evidence Classification (`P1-04`: `SyntheticFixtureStatus = "VERIFIED"`, `HistoricalCheckoutStaticVerificationStatus = "VERIFIED"`, `ActualHistoricalRollbackStatus = "NOT_VERIFIED"`), PowerShell Parameter Contracts, Canonical Artifact Byte Correspondence และ 32-bit `.NET 10 win-x86` Runtime Smoke Test
- **Live MariaDB Production Server Verification (`MariaDbVerificationStatus = "NOT_VERIFIED"` ใน CI)**:
  - การรันคำสั่งของ `HOTFIX #20` (`006`) บนฐานข้อมูล MariaDB จริงที่แปลง Schema `007` แล้ว ต้องตรวจสอบบนเครื่องแม่ข่ายฐานข้อมูลของโรงพยาบาล (`10.1.0.201`) ก่อนสั่ง Rollback ข้ามรุ่นใน Production
- **Actual Full-Lifecycle Historical Upgrade/Rollback (`ActualHistoricalRollbackStatus = "NOT_VERIFIED"` ใน CI)** และ **Physical Hardware Acceptance (`NOT_VERIFIED` — รอการตรวจรับกับเครื่องสแกนจริงบนเครือข่ายโรงพยาบาล `10.2.0.51..53`)**:
  - ต้องดำเนินการทดสอบบนเครื่องแม่ข่าย Windows Server 2025 Standard ที่เชื่อมต่อฐานข้อมูลจริงและเครือข่าย LAN เดียวกับเครื่องสแกนลายนิ้วมือจริงก่อนเปิดใช้งานปรับเวลาในสภาพแวดล้อม Production (`PRODUCTION ACCEPTANCE: PENDING`, `WEB UPDATE STATUS: DISABLED`)
