# คู่มือการอัปเดตระบบแบบ 3 โหมด (SAM-DEV V1.4 Universal Update Guide)

## 1. นโยบายหลัก

- **`autoUpdate: false` ตลอดเวลา:** ห้ามอัปเดตหรือแก้ไขฐานข้อมูลอัตโนมัติโดยไม่มีผู้ดูแลระบบ (`ADMIN`) ยืนยันรหัสผ่าน
- **Pre-Built Release Package:** แพ็กเกจ Release ผ่านการ Build จาก CI แล้ว ไม่เรียก `npm install` บน Production Server
- **Detached Trust Anchor:** แพ็กเกจ `.zip` ต้องผ่านการตรวจจาก `Update\Policy\approved-releases.json` หรือไฟล์ `.trust.json` ภายนอกที่เซ็น HMAC-SHA256 ด้วย `release-trust.key` (ไม่อนุญาตให้เชื่อถือ Checksum ภายใน `.zip` เอง)

## 2. ช่องทางการอัปเดตทั้ง 3 โหมด

1. **Mode A (`GITHUB_RELEASE`):** ตรวจสอบเวอร์ชันใหม่จาก GitHub ผ่าน `POST /api/Sam_Att/deployment/check-updates` และส่งคิวอัปเดตเมื่อผ่าน Readiness Gate
2. **Mode B (`ZIP_UPLOAD`):** อัปโหลดไฟล์ Release `.zip` ผ่านหน้าเว็บ Update Center ระบบตรวจ ZIP-Slip, Manifest, `file-integrity-manifest.json`, เอกลักษณ์แอป (`SamAttV2Standalone`) และ Detached Trust Anchor
3. **Mode C (`LOCAL_PACKAGE`):** วางไฟล์แพ็กเกจ `.zip` ลงใน `<ApplicationRoot>\Update\Downloads\` สำหรับระบบที่แยกเครือข่าย (Air-Gapped) แล้วสแกนและสั่งติดตั้งจากหน้าเว็บหรือ Worker

## 3. ขั้นตอนมาตรฐาน 21 ขั้นตอน

ทุกโหมดใช้ Pipeline 21 ขั้นตอนเดียวกัน (`CANONICAL_21_UPDATE_STEPS`) ได้แก่ ยืนยันสิทธิ์และรหัสผ่าน -> รับ Lifecycle Lock -> ตรวจแหล่งแพ็กเกจ -> แยกแตกใน Staging ป้องกัน ZIP-Slip -> ตรวจ Manifest, Trust Anchor, เอกลักษณ์โปรแกรม และ Node Runtime -> ตรวจ DB Schema App-Only Gate -> สำรอง Snapshot -> หยุดเฉพาะ `SamAttV2Standalone` -> สลับรุ่น -> เริ่มบริการ -> ทดสอบ Health Check -> บันทึกประวัติ (พร้อม Rollback ทันทีหาก Health Check ล้มเหลว) -> ปลด Lock
