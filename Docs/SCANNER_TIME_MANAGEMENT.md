# คู่มือระบบตรวจสอบและปรับเวลาเครื่องสแกนลายนิ้วมือ (`Docs/SCANNER_TIME_MANAGEMENT.md`)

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

## 2. การตรวจสอบความน่าเชื่อถือของเวลา Server (`Server Time Safety — Read-Only`)

ก่อนอนุญาตให้ปรับตั้งเวลาเครื่องสแกน (`SyncTime`) ระบบจะตรวจสอบเวลาของ Windows Server แบบ **Read-Only** เท่านั้น:
1. เขตเวลาของระบบต้องเป็น `Asia/Bangkok` (`SE Asia Standard Time` / `UTC+07:00`)
2. บริการ `Windows Time Service` (`w32time`) ต้องทำงานอยู่ (`RUNNING`)
3. สถานะการซิงก์เวลา (`w32tm /query /status`) ต้องมีแหล่งเวลา (`Time Source`) ที่เชื่อถือได้

- หากไม่สามารถยืนยันความน่าเชื่อถือของเวลา Server ได้ ระบบจะแสดงคำเตือนและ**บล็อกการกดปรับเวลา (`SERVER_TIME_UNTRUSTED`)** แต่ยังอนุญาตให้กด**ตรวจสอบเวลา (`GetTime`)** แบบ Read-Only ได้
- ระบบจะ**ไม่แก้ไข**เวลาของ Windows Server, NTP หรือ Timezone ของเครื่องแม่ข่ายเด็ดขาด

---

## 3. สิทธิ์การใช้งาน (RBAC) และการป้องกันการทำงานชนกัน (Device-Level Lock)

| บทบาทผู้ใช้งาน | ดูสถานะเวลา / ประวัติ | ตรวจสอบเวลา (`GetTime`) | ปรับตั้งเวลา (`SyncTime`) |
| :--- | :---: | :---: | :---: |
| `ADMIN` | อนุญาต | อนุญาต | **อนุญาต** |
| `RESPONSIBLE_STAFF` | อนุญาต | อนุญาต | ไม่อนุญาต (`403` + บันทึก `SCANNER_TIME_SYNC_DENIED`) |
| `GENERAL_USER` | ไม่อนุญาต (`403`) | ไม่อนุญาต (`403`) | ไม่อนุญาต (`403`) |

- **Device-Level Concurrency Lock**: หากรอบดึงข้อมูลสแกน (`ScannerSyncCli.exe`) กำลังทำงานอยู่ หรือกำลังตรวจสอบ/ปรับเวลาเครื่องสแกนอยู่ ระบบจะปฏิเสธคำขอซ้อนด้วย HTTP `409 Conflict` (`SCANNER_DEVICE_BUSY` / `SYNC_ALREADY_RUNNING`) และรอให้โปรเซสลูกจบจริงก่อนปลดล็อกเสมอ

---

## 4. ขั้นตอนการตรวจสอบและปรับเวลาผ่านหน้าเว็บ

1. เข้าสู่ระบบและเปิดเมนู **เครื่องสแกนและซิงก์อัตโนมัติ** จากแถบเมนูด้านซ้ายเดิม
2. เลือกแท็บ **ตรวจสอบและปรับเวลาเครื่องสแกน**
3. ตรวจสอบแถบ **เวลาอ้างอิงมาตรฐาน (Server Reference Clock)** ด้านบนว่าเวลา Server อยู่ในเขตเวลา `Asia/Bangkok (UTC+07:00)` และสถานะ `w32time` ปกติ
4. กดปุ่ม **ตรวจสอบเวลาทุกเครื่อง** (หรือปุ่ม **ตรวจเวลา** รายเครื่อง) เพื่ออ่านเวลาจริงจากเครื่องสแกน
5. หากพบเครื่องที่เวลาคลาดเคลื่อนเกิน `±5 วินาที` ผู้ดูแลระบบ (`ADMIN`) สามารถกดปุ่ม **ปรับเวลา** รายเครื่อง หรือ **ปรับเวลาทุกเครื่องที่คลาดเคลื่อน**
6. ในหน้าต่างยืนยัน:
   - ตรวจสอบหมายเลขเครื่อง, IP Address, เวลาเครื่องปัจจุบัน และเวลา Server
   - **กรณีเครื่องสแกนเดินเร็วกว่า Server (`offsetSeconds > 0`)**: ระบบจะแสดงกล่องคำเตือนการปรับเวลาย้อนหลัง ผู้ดูแลระบบต้องติ๊กช่องรับทราบผลกระทบก่อนกดยืนยัน
7. ระบบจะตั้งเวลาเครื่องสแกนและ**อ่านเวลาจากเครื่องกลับมาตรวจสอบซ้ำ (`Read-back Verification`)** ทันที หากความต่างหลังตั้งเวลาอยู่ในเกณฑ์ `±5 วินาที` จึงจะรายงานสำเร็จและบันทึกลง `audit_logs`

---

## 5. การคุ้มครองข้อมูลสแกนต้นฉบับ (`raw_scans`)

- การตรวจสอบและปรับเวลาเครื่องสแกน**ไม่แก้ไขและไม่ลบ**ข้อมูลในตาราง `raw_scans`, `raw_scan_mappings`, `personnel`, `attendance_daily_summaries`, `shift_assignments` หรือ `attendance_periods`
- เวลาที่ปรับใหม่จะมีผลเฉพาะเหตุการณ์สแกนลายนิ้วมือใหม่ที่จะเกิดขึ้นบนตัวเครื่องสแกนหลังจากปรับเวลาแล้วเท่านั้น

---

## 6. การใช้งาน `ScannerTimeCli.exe` แบบ Command Line (สำหรับผู้ดูแลระบบ)

ผู้ดูแลระบบสามารถทดสอบรัน `ScannerTimeCli.exe` บน Windows Server ได้โดยตรงผ่าน `.NET 10.0 Runtime (x86)`:

```powershell
# 1. ตรวจสอบเวลาเครื่องสแกน (GetTime — Read-Only)
D:\WebApps\Sam_Att\App\ScannerReader\ScannerTimeCli.exe --mode GetTime --machine-no 1 --ip 10.2.0.51 --port 5005 --timeout-ms 5000 --tolerance-sec 5

# 2. ปรับเวลาเครื่องสแกนและอ่านค่ายืนยัน (SyncTime)
D:\WebApps\Sam_Att\App\ScannerReader\ScannerTimeCli.exe --mode SyncTime --machine-no 1 --ip 10.2.0.51 --port 5005 --timeout-ms 5000 --tolerance-sec 5
```

### Exit Codes ของ `ScannerTimeCli.exe`
| Exit Code | Error Code | ความหมาย |
| :---: | :--- | :--- |
| `0` | *(สำเร็จ)* | ดำเนินการสำเร็จ (และผ่าน Read-back Verification สำหรับ `SyncTime`) |
| `2` | `INVALID_ARGUMENTS` / `CLI_PASSWORD_ARGUMENT_FORBIDDEN` | พารามิเตอร์ไม่ถูกต้อง หรือมีการส่งรหัสผ่านทาง CLI |
| `3` | `DEVICE_UNREACHABLE` | เชื่อมต่อเครื่องสแกนผ่านเครือข่ายไม่สำเร็จ (`FK_ConnectNet <= 0`) |
| `4` | `SDK_READ_TIME_FAILED` | อ่านเวลาจากเครื่องสแกนไม่สำเร็จ |
| `5` | `SDK_SET_TIME_FAILED` | สั่งตั้งเวลาเครื่องสแกนไม่สำเร็จ |
| `6` | `VERIFICATION_FAILED` | ตั้งเวลาแล้วแต่อ่านค่ากลับมายืนยันไม่ผ่านเกณฑ์ `±tolerance` วินาที |
| `7` | `SDK_DLL_MISSING_OR_INVALID` | ไม่พบ `FK623Attend.dll` หรือสถาปัตยกรรมไม่ใช่ 32-bit x86 |
| `8` | `UNHANDLED_EXCEPTION` | ข้อผิดพลาดอื่นๆ ที่ไม่คาดคิด |
