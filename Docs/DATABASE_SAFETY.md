# มาตรการความปลอดภัยฐานข้อมูล Production (`DATABASE_SAFETY.md`)

เอกสารนี้อธิบายกลไกการป้องกันฐานข้อมูล Production **`samchuk_attendance_v2`** บนเครื่องแม่ข่าย MySQL **`10.1.0.201:3306`**

---

## 1. กฎเหล็กด้านความปลอดภัยฐานข้อมูล (Non-Negotiable Database Safety Rules)

1. **Zero Automatic Mutation on Production Startup:**
   - เมื่อเริ่มต้นระบบในโหมด `NODE_ENV=production` และ `SAM_ATT_DB_CLIENT=mysql` แอปพลิเคชันจะ**ไม่รันคำสั่ง** `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`, `TRUNCATE`, `INSERT`, `UPDATE` หรือ `DELETE` ใด ๆ โดยอัตโนมัติในขั้นตอน Startup (`initializeDatabase({ startupReadOnlyOnMysql: true })`)
   - ฟังก์ชัน `ensureBaselineSystemCatalog` ถูกบล็อกไม่ให้แก้ไขตารางหรือข้อมูลตั้งต้นเมื่อ `startupReadOnlyOnMysql === true`
2. **Read-Only Production Database Preflight (`npm run db:preflight`):**
   - ใช้คำสั่ง `SELECT` เท่านั้นในการตรวจสอบความพร้อมของฐานข้อมูลก่อนเริ่มหรืออัปเดตระบบ
   - ตรวจสอบการเชื่อมต่อ, ชื่อฐานข้อมูล (`samchuk_attendance_v2`), Character Set (`utf8mb4`), Timezone (`+07:00`), ตารางหลักทั้ง 16 ตาราง, คอลัมน์สำคัญ, จำนวนแถวข้อมูลเบื้องต้น และสถานะ `schema_migrations`
3. **Database Schema Change Block in One-Click Update:**
   - ระบบ GitHub Update Center จะตรวจสอบรายการไฟล์ที่เปลี่ยนแปลงระหว่าง Commit ปัจจุบันกับ Commit ใหม่ หากพบการแก้ไขไฟล์ใน `database/migrations/*` หรือ `schema.sql` ระบบจะบล็อกการอัปเดตอัตโนมัติ (`DB_SCHEMA_CHANGE_BLOCKED`) เพื่อป้องกันความเสียหายต่อฐานข้อมูล Production
4. **HOSOffice / HOSxP Read-Only Enforcement:**
   - การเชื่อมต่อฐานข้อมูลภายนอก HOSxP (`HOSXP_DB_*`) ผ่านฟังก์ชัน `hosxpQuery` บังคับให้รันเฉพาะคำสั่ง `SELECT` หรือ `SHOW` เท่านั้น หากมีคำสั่งแก้ไขข้อมูล ระบบจะโยนข้อผิดพลาด `HOSXP_READ_ONLY_VIOLATION` ทันที

---

## 2. การใช้งานคำสั่ง Read-Only Database Preflight

สามารถรันตรวจสอบฐานข้อมูลได้ตลอดเวลาโดยไม่กระทบข้อมูลจริง:

```powershell
# รันผ่าน npm script ในโฟลเดอร์ D:\WebApps\Sam_Att\App
npm run db:preflight

# หรือแสดงผลเป็น JSON
npm run db:preflight -- --json

# หรือรันผ่าน PowerShell Preflight Script
.\Preflight_Sam_Att.ps1 -MySqlHost 10.1.0.201 -MySqlPort 3306
```

---

## 3. รายการตารางหลักที่ตรวจสอบใน Read-Only Preflight (16 Core Tables)

- `users`
- `personnel`
- `personnel_type_rules`
- `shifts`
- `shift_assignments`
- `scanner_devices`
- `sync_schedules`
- `sync_runs`
- `raw_scans`
- `raw_scan_mappings`
- `fingerprint_mappings`
- `attendance`
- `attendance_notes`
- `hr_review_history`
- `deployment_history`
- `audit_logs`

---

## 4. มาตรการความถูกต้องของข้อมูลและ Fail-Closed (HOTFIX #22.1)

1. **Migration Immutability & Manual MySQL Migration:**
   - ไฟล์ SQL ที่ออก Release แล้ว (`database/migrations/001..007`) เป็น Immutable ห้ามแก้ไขย้อนหลัง (Checksum ตรวจเข้มงวดใน `schema_migrations`)
   - การปรับโครงสร้างฐานข้อมูล Production จาก Schema `006` เป็น `007` ต้องทำผ่าน CLI โดยตรงนอก Startup เท่านั้น:
     `npm run db:preflight` -> สำรองฐานข้อมูล -> `npm run db:migrate` -> `npm run db:preflight`
2. **Fail-Closed Holiday & Period Lock Queries:**
   - หากฐานข้อมูลขัดข้อง, `listExistingTableNames` / `getTableColumnsMetadata` ล้มเหลว หรือไม่พบตาราง `hospital_holidays` / `attendance_periods` ทั้งที่ Migration ถูกบันทึกแล้ว ระบบจะคืนค่า HTTP `503` (`HOLIDAY_DATA_UNAVAILABLE`, `PERIOD_LOCK_UNAVAILABLE`, `DB_UNAVAILABLE`) ทันที — ห้ามตีความ Error เป็น "ไม่มีวันหยุด" หรือ "งวดเปิดอยู่"
   - ใน Schema `007+` ข้อมูลวันหยุดที่ใช้ประมวลผลและแสดงผลต้องมี `approval_status = 'APPROVED'` เท่านั้น (ไม่อนุญาต `NULL`, `PENDING` หรือ `REJECTED`)
3. **Historical Integrity & Optimistic Concurrency:**
   - ห้ามแก้ไข/ยกเลิกนโยบายเวลาทำงานหรืออนุมัติชุดวันหยุดทับงวดที่ปิดรอบแล้ว (`409 PERIOD_CLOSED`)
   - ห้ามลบ/แทนที่กะงานที่มี `attendance.review_status = 'VERIFIED_APPROVED'` หรือ `is_locked_period = 1` (`409 VERIFIED_ATTENDANCE_PROTECTED`)
   - `processor.ts` จะไม่แก้ไขข้อมูลผลลงเวลาที่ `is_locked_period = 1` แม้เป็นรายแถว แต่จะแจ้งเตือน `late_scan_review_required = 1` และยังคงความไม่เปลี่ยนแปลงของ `raw_scans` (Append-Only)

### ตารางความเข้ากันได้ของ Schema (`006` vs `007`) สำหรับ Update & Rollback (HOTFIX #23)

| เวอร์ชันแอปพลิเคชัน | Schema `006` | Schema `007` | พฤติกรรม Web Update & Rollback |
| :--- | :---: | :---: | :--- |
| **HOTFIX #20 / #21** | ใช้งานได้ | ใช้งานได้ (Rollback App) | ยอมรับ `schema_migrations` ที่มี `007` เกินมาใน Read-Only Inspection |
| **HOTFIX #22** | บล็อก Web Update จนกว่าจะ Migrate `007` | ใช้งานได้เต็มรูปแบบ | ต้องการตาราง `work_schedule_policies`, `hospital_holiday_import_batches` ใน Schema `007` |
| **HOTFIX #22.1** | ใช้งานได้ (Fallback อัตโนมัติ) | ใช้งานได้เต็มรูปแบบ | ตรวจคอลัมน์ `approval_status` แบบ Dynamic; หากเป็น Schema `006` จะอ่านวันหยุดเดิมได้โดยไม่คิวรีคอลัมน์ที่ไม่มี และยัง Fail-Closed เมื่อตารางหาย/DB ล่ม |
| **HOTFIX #23** | ใช้งานได้ (Fallback อัตโนมัติ) / บล็อก Web Update หาก `minSchemaVersion: "007"` | ใช้งานได้เต็มรูปแบบ (`minSchemaVersion: "007"`) | ตรวจสอบ `minSchemaVersion` ของทั้ง Target Release และ Rollback Snapshot เทียบกับ `schema_migrations` จริงก่อนอนุญาตให้อัปเดตหรือ Rollback (`DB_SCHEMA_VERSION_TOO_LOW` / `ROLLBACK_DB_INCOMPATIBLE`) |

