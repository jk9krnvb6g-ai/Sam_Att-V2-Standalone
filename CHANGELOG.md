# ประวัติการเปลี่ยนแปลงของระบบ (`CHANGELOG.md`)

---

## [v2.0.0 — SAM-DEV V1.4 STRICT SOURCE TREE SIMPLIFICATION: Single Lifecycle Interface, Minimal Root & Canonical Lowercase Docs] — 2026-12-12

ปรับโครงสร้าง Source Tree ของ **SAM_ATT V2 Standalone** ตามหลัก **REPLACE / CONSOLIDATE / REMOVE** เพื่อลดความซับซ้อนและกำจัดไฟล์ซ้ำซ้อนโดยคงมาตรฐานความปลอดภัยและชุดทดสอบครบ 100% (`package.json` `"version": "2.0.0"` คงเดิม, ไม่แก้ไข `ScannerSyncCli.exe` / `ScannerTimeCli` / Database Migrations `001–007` / `approved-releases.json`, ไม่ Deploy Production):

1. **Minimal Root Directory (`68 -> 44 -> 15` ไฟล์ที่ Root):**
   - เหลือเฉพาะ 15 ไฟล์หลักของ Framework, AI Studio, Entry Point และ Configuration (`.env.example`, `.gitattributes`, `.gitignore`, `.nvmrc`, `README.md`, `CHANGELOG.md`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `index.html`, `server.ts`, `metadata.json`, `application-manifest.json`, `approved-releases.json`)
   - ลบ `bun.lock`, `HOTFIX_24_CONSOLIDATION_REPORT.md` และ `SAM_DEV_V1_3_COMPLIANCE.md` (รวมเนื้อหาเข้า `docs/SECURITY.md` และ `CHANGELOG.md`)
2. **Single PowerShell Lifecycle Interface & Legacy Isolation (`scripts/`, `scripts/migration/`, `Config/`):**
   - รวมสคริปต์หลัก SAM-DEV V1.4 ทั้ง **9 สคริปต์**ไว้ใน `scripts/` (`Install.ps1`, `Configure.ps1`, `Manage.ps1`, `Update.ps1`, `Backup.ps1`, `Restore.ps1`, `Migrate.ps1`, `HealthCheck.ps1`, `Uninstall.ps1`)
   - แยกสคริปต์เก่าที่จำเป็นต่อ CI/การกู้คืนฐานผลิต HF24 ทั้ง **9 สคริปต์**ไว้ใน `scripts/migration/` และย้าย `Service/ServiceConfiguration/winsw-sam-att.template.xml` ไปที่ `Config/winsw-sam-att.template.xml`
   - ลบโฟลเดอร์และสคริปต์ซ้ำซ้อนทั้งหมด: `BAT/`, `PowerShell/`, `Service/`, Root `*_Sam_Att.bat`, `deployment/Deploy_Sam_Att.bat`, `Restart_Sam_Att.ps1`, `Uninstall_Sam_Att.ps1` และสคริปต์ Phase-1 เดิม 5 ไฟล์ (`scripts/backup.ps1`..`restore-test.ps1`)
3. **Single Canonical Lowercase `docs/` (`38 -> 13` ไฟล์):**
   - แทนที่ `Docs/` ด้วยโฟลเดอร์ `docs/` พิมพ์เล็กเพียงโฟลเดอร์เดียว (13 ไฟล์ UTF-8 No-BOM LF-only, ปราศจาก Windows NTFS Case Collision) พร้อมอัปเดต `.gitattributes` (`/docs/** text eol=lf`), `.github/workflows/ci.yml`, Backend Routes และชุดทดสอบทั้งหมด
   - **VERIFIED (Linux Container):** `npm run typecheck` PASS, `npm run build` PASS, `npm run test:ci` **25/25 PASS**, `npm test` **346/346 PASS**, All 31 `.ps1` 7-bit ASCII PASS — ดูรายละเอียดใน `docs/CLEANUP-REPORT.md`
   - **Git / Windows CI (`#115+`) / Live Windows Server:** `NOT_RUN` (Container ไม่มี `.git` หรือ Windows Runner)

---

## [v2.0.0 — SAM-DEV V1.4 MASTER SOURCE CODE CLEANUP #01: Repository Simplification, Consolidation & Dead Code Removal] — 2026-12-12

จัดระเบียบและลดความซับซ้อนของ Source Code ทั้งหมดตามมาตรฐาน **SAM-DEV V1.4** โดยคงฟังก์ชันการทำงานและชุดทดสอบทั้งหมดไว้ครบ 100% (`package.json` `"version": "2.0.0"` คงเดิม, ไม่แก้ไข `ScannerSyncCli.exe` / `ScannerTimeCli` / Database Migrations `001–007` / `approved-releases.json` / Legacy Scripts ที่ CI และระบบใช้งานจริง):

1. **Dead Assets & Unused Dependencies Removal (`public/assets/aistudio/`, `package.json`, `package-lock.json`):**
   - ลบไฟล์ภาพและข้อความชั่วคราวที่ไม่ได้ใช้งานใต้ `public/assets/aistudio/` จำนวน **17 ไฟล์ (`1.60 MB`)** ซึ่งเคยถูกคัดลอกเข้าไปในทุก Production Build (`dist/`) โดยคง `public/favicon.ico` ไว้ครบถ้วน
   - ลบ Dependency ที่ยืนยันว่าไม่ถูกใช้งานจำนวน **3 รายการ** (`@google/genai`, `motion`, `autoprefixer`) พร้อมซิงก์ `package-lock.json` ลดแพ็กเกจรวมลง **53 แพ็กเกจ** (`0 vulnerabilities`, คง `yaml@2.9.1`, `npm ci` PASS)
2. **Documentation Consolidation & Root Simplification (`Docs/CONFIGURATION.md`, `Docs/MIGRATION.md`, `Docs/CLEANUP-REPORT.md`, `README.md`):**
   - สร้างเอกสารกลาง `Docs/CONFIGURATION.md` (รวม `PRODUCTION_CONFIGURATION.md`, `SCANNER_CONFIGURATION.md`, `SERVER_REQUIREMENTS.md`, `TROUBLESHOOTING.md`) และรวมแนวทาง Cutover/Upgrade เข้า `Docs/MIGRATION.md`
   - ลบไฟล์ `.md` ซ้ำซ้อน/ชื่อ URL-encoded ผิดพลาด/เอกสารเก่าที่หมดหน้าที่ที่ Root จำนวน **23 ไฟล์** (ลดไฟล์ที่ Root จาก `68` เหลือ `44` ไฟล์) โดยคงไฟล์ที่ CI ตรวจสอบไว้ครบ (`README.md`, `CHANGELOG.md`, `HOTFIX_24_CONSOLIDATION_REPORT.md`, `SAM_DEV_V1_3_COMPLIANCE.md`)
3. **Dead Code Removal & Repository Hygiene (`.gitignore`, 8 Source Files):**
   - ลบ Unused Imports และตัวแปรที่ไม่ได้ใช้ (`startTime`) ในไฟล์ Backend/Frontend 8 ไฟล์ และขยาย `.gitignore` ครอบคลุมโครงสร้างลับ/Runtime ของ SAM-DEV V1.4 (`Config/.env*`, `Certs/*.{key,crt,pem,pfx}`, `Backups/`, `Update/Downloads/`, `Runtime/`, `Temp/`, `Logs/`, `*.zip.enc`)
   - **VERIFIED (Linux Container):** `npm ci` PASS, `npm run typecheck` PASS, `npm run lint` PASS, `npm run build` PASS, `npm run test:ci` **25/25 PASS**, `npm test` **346/346 PASS** — ดูรายละเอียดฉบับเต็มได้ที่ `Docs/CLEANUP-REPORT.md`

---

## [v2.0.0 — SAM-DEV V1.4 MASTER HOTFIX #01: Windows CI #114 Git Working Tree Integrity Regression] — 2026-12-12

แก้ไขปัญหา **Windows CI #114 (`Run ID: 48943646242`)** ที่ตรวจพบ `M Docs/ARCHITECTURE.md` ระหว่างขั้นตอนตรวจสอบความสะอาดของ Git Working Tree หลังสร้าง `ScannerTimeCli` โดยไม่ลดระดับความปลอดภัยของ CI และไม่กระทบ Logic เดิม:

1. **Root Cause Resolution — Case-Insensitive Path Collision (`docs/` vs `Docs/`):**
   - ขจัดความขัดแย้งระหว่างโฟลเดอร์ `docs/` (13 ไฟล์เดิม) และ `Docs/` (โฟลเดอร์มาตรฐาน SAM-DEV V1.4) ที่ทำให้ `docs/architecture.md` เขียนทับ `Docs/ARCHITECTURE.md` ระหว่าง `actions/checkout@v4` บน Windows NTFS (`core.ignorecase=true`)
   - ย้ายเอกสารเดิมทั้ง 13 ไฟล์เข้าสู่ `Docs/` โดยครบถ้วนไม่มีข้อมูลสูญหาย (คงเอกสารเดิม `docs/architecture.md` ไว้ที่ `Docs/LEGACY_ARCHITECTURE.md` พร้อมลิงก์อ้างอิงจาก `Docs/ARCHITECTURE.md`) และลบโฟลเดอร์ `docs/` ออก
2. **Git Attributes & Windows CI Working Tree Gates (`.gitattributes`, `.github/workflows/ci.yml`):**
   - เพิ่มกฎ `/Docs/** text eol=lf` ใน `.gitattributes` โดยคงกฎ `-text` ทั้งหมดของ `/ScannerReader/*` และ `/ScannerTimeCli/*` เดิมไว้ครบถ้วน
   - เพิ่มขั้นตอนตรวจสอบความสมบูรณ์ของ Git Checkout ตั้งแต่ต้น Workflow (`CASE_INSENSITIVE_PATH_COLLISION` ทั้งระดับไฟล์และโฟลเดอร์, `DIRTY_CHECKOUT_WORKING_TREE`, `DOCS_ENCODING_OR_EOL_VIOLATION`) และเพิ่มการตรวจ `SCANNER_TIME_PRE_BUILD_DIRTY_WORKING_TREE` ก่อนสร้าง `ScannerTimeCli` โดยคงการตรวจ `unexpectedDirtyGit` หลังสร้างไว้ครบ 100%
3. **Regression Tests (`tests/ci/repository-ci-compliance.test.ts`):**
   - เพิ่มเคสทดสอบที่ 24 ตรวจสอบ Case-Insensitive Path Collision ทั้ง Repository, การคงเนื้อหาเอกสารเดิม, รูปแบบ UTF-8 (No BOM) + LF ทุกไฟล์ใน `Docs/` และกฎความปลอดภัยใน `.gitattributes` / `.github/workflows/ci.yml`
   - **VERIFIED (Linux Container):** `npm run typecheck` PASS, `npm run lint` PASS, `npm run build` PASS, `npm run test:ci` **25/25 PASS**, `npm test` **346/346 PASS**
   - **Windows GitHub Actions CI Run (`#115+`):** `NOT_RUN` (รอการ Commit & Push จากเจ้าของ Repository เนื่องจาก Container ไม่มี `.git` หรือ Windows GitHub Actions Runner)

---

## [v2.0.0 — SAM-DEV V1.4: Unified Standalone Application Framework & Full Architecture Refactoring] — 2026-12-12

ปรับโครงสร้างสถาปัตยกรรมของ **SAM_ATT V2 Standalone** ตามมาตรฐาน **SAM-DEV V1.4 (`ONE APPLICATION — ONE ROOT FOLDER — ONE MANAGEMENT STANDARD`)** บนฐาน **HF24.4 + MASTER HOTFIX #03 (`package.json` `"version": "2.0.0"` คงเดิม, ไม่แก้ไข Database Migrations `001–007`, ไม่แก้ไข `ScannerSyncCli.exe` หรือ `approved-releases.json`, ไม่ปล่อยขึ้น Production อัตโนมัติ)**:

1. **Dynamic Unified `<ApplicationRoot>` & Zero Hardcoded Production Paths (`rootResolver.ts`, `RootResolver.ps1`, `centralConfig.ts`, `application-manifest.json`, `winsw-sam-att.template.xml`):**
   - รวมศูนย์โครงสร้างโฟลเดอร์ไว้ใต้ `<ApplicationRoot>` เพียงจุดเดียวครบ **12 โฟลเดอร์มาตรฐาน** (`App/`, `Runtime/`, `Service/`, `Config/`, `Data/`, `Backup/`, `Update/`, `Logs/`, `Temp/`, `Certs/`, `Tools/`, `Docs/`) พร้อม Path Traversal Guard (`assertPathWithinBase`) และ Symlink/Reparse Guard (`assertNoSymlinkOrReparsePoint`)
   - สร้างตัวจัดการค่าคอนฟิกกลาง **17 โดเมน (`Config/application.config.json`)** ปราศจาก Secret และล็อก `autoUpdate: false` ถาวร พร้อมเทมเพลต WinSW `SamAttV2Standalone` ที่ค้นหา `<ApplicationRoot>` แบบไดนามิก (`%BASE%\..\..`) และตรวจสอบ Private Runtime (`Runtime\node`, `Runtime\dotnet-x86`, `Runtime\vc_redist`, `Runtime\database-tools`)
2. **Unified 8 Root PowerShell Lifecycle Scripts (`Install.ps1`, `Configure.ps1`, `Manage.ps1`, `HealthCheck.ps1`, `Backup.ps1`, `Restore.ps1`, `Migrate.ps1`, `Uninstall.ps1`):**
   - สคริปต์ PowerShell 5.1 7-bit ASCII พร้อมพารามิเตอร์มาตรฐาน, Read-Only `HealthCheck.ps1`, Safe Preview `Restore.ps1` (บังคับ `-ConfirmRestore` และไม่กู้คืน DB อัตโนมัติ), และ Non-Destructive `Migrate.ps1` (`COPY -> CONFIGURE -> REGISTER -> START`) รองรับทั้ง `LegacyToUnified`, `ServerExport` และ `ServerImport`
3. **Hardened Universal 3-Mode Update Engine, Encrypted Backup & Migration Engine (`zipUtil.ts`, `universalUpdateEngine.ts`, `backupEngine.ts`, `migrationEngine.ts`, `UpdateWorker.ps1`):**
   - Zero-dependency ZIP reader/writer (`node:zlib`) ที่ปฏิเสธ ZIP-slip (`..`), Symlinks (`0o120000`), Zip Bomb และ CRC-32 ผิดพลาด
   - รองรับอัปเดต **3 โหมด** (Mode A: GitHub Release, Mode B: Manual ZIP Upload, Mode C: Local Pre-staged Package ใน `Update\Downloads`) พร้อม Pipeline **21 ขั้นตอนมาตรฐาน (`CANONICAL_21_UPDATE_STEPS`)**, ตรวจ Application Identity (`WRONG_APPLICATION_PACKAGE`) และ **Detached Trust Anchor** (`approved-releases.json` หรือ External `.trust.json` HMAC ใน `Update\Policy`)
   - รองรับการเข้ารหัสไฟล์สำรองข้อมูลแบบ **`SAMATT_ENC_V1` (`AES-256-GCM`)**, ตัวกรอง Anti-Recursion ไม่สำรอง `Backup/`/`Temp/`/`Logs/`/`Certs/*.key` ซ้อนทับ, sidecar `.sha256`, และ Restore Dry-Run Preview (`autoRestoreEnabled: false`)
4. **10-Section System Management Console, Monitoring Endpoint & Portable CI Packaging (`SystemManagementConsole.tsx`, `UniversalUpdateModesPanel.tsx`, `SystemHealthView.tsx`, `DeploymentUpdateCenter.tsx`, `settings/routes.ts`, `Build_SamDev_V14_Package_CI.ps1`):**
   - เพิ่มหน้าจอคอนโซลจัดการระบบกลาง **10 ส่วน** (Overview, Health & Diagnostics, Configuration, Update Center 3 Modes, Backup, Restore Preview, Automation Controls, Log Viewer, Migration Tool, Application Info) และ Endpoint `GET /api/Sam_Att/monitoring/sam-monitor` (รองรับ `ADMIN` Session หรือ Bearer `SAM_MONITOR_SHARED_TOKEN`)
   - เพิ่มสคริปต์ CI `scripts/Build_SamDev_V14_Package_CI.ps1`, ชุดเอกสารครบ 9 ฉบับใน `Docs/` และชุดทดสอบสถาปัตยกรรม `backend/tests/sam-dev-v14-architecture.test.ts`

---

## [v2.0.0-iw-hf03 (Development Candidate) — MASTER HOTFIX #03 FINAL: Intelligent Automation Experience — Premium Interactive UI, Real-Time Workflow & Autonomous Operations (SAM-DEV V1.3)] — 2026-12-11

ยกระดับ **SAM_ATT V2 — Intelligent Workspace** สู่ **Intelligent Automation Experience** ครบทั้ง 10 เฟส บนฐาน **MASTER HOTFIX #02 FINAL (`package.json` `"version": "2.0.0"` คงเดิม, ไม่มี Database Migration ใหม่, ไม่แก้ไข `approved-releases.json`, `ScannerSyncCli.exe` หรือ `scripts/backup.ps1`, ไม่ปล่อยขึ้น Production)**:

1. **Offline Intranet Design Tokens & 12-Component Smart Motion Engine (`index.html`, `frontend/src/index.css`, `SmartMotionEngine.tsx`, `SharedComponents.tsx`):**
   - ลบลิงก์ Google Fonts CDN ภายนอกออกจาก `index.html` ให้ทำงานแบบ **100% Offline Intranet** ด้วยฟอนต์ไทยท้องถิ่น (`Noto Sans Thai` / `Sarabun`)
   - เพิ่มพื้นผิว Dark Mode ระดับ HF03 (`#111722`, `#182334`, `#1B2535`), สีเน้น Cyan (`#60CDE9`) & Teal (`#5ADBB2`) และเงาเรืองแสงนุ่มนวล พร้อมคอมโพเนนต์ Smart Motion Engine มาตรฐาน **12 ตัว** (`AnimatedNumber`, `AnimatedMetricCard`, `AnimatedChart`, `LiveStatusIndicator`, `WorkflowStage`, `AnimatedConnector`, `JobProgress`, `ActivityTimeline`, `InteractiveTopology`, `ExpandablePanel`, `MotionDrawer`, `MotionDialog`) ที่รองรับ `IntersectionObserver`, ยกเลิก RAF เมื่อ Unmount, `prefers-reduced-motion` และไม่มี WebGL/Three.js
2. **Real-Time Workflow Event Stream (`backend/src/modules/automation/events.ts`, `routes.ts`, `frontend/src/hooks/useAutomationEventStream.ts`, `api.ts`):**
   - สร้าง Event Bus ฝั่งเซิร์ฟเวอร์ครบ **13 ประเภทเหตุการณ์** และ **6 ขั้นตอนมาตรฐาน (`CANONICAL_PIPELINE_STAGES`)** พร้อมลำดับ `sequence` เพิ่มขึ้นเสมอ, สถานะ `NOT_APPLICABLE` แบบตรงไปตรงมา (ห้ามอนุมานขั้นตอนจาก `progressPercent`) และ `sanitizeEventText()` กรอง Bearer Token/รหัสผ่าน/เลขบัตรประชาชน 13 หลัก
   - เปิดช่องทาง Authenticated SSE (`GET /automation/events/stream`, Heartbeat 15 วินาที, ปิด Listener สะอาดเมื่อหลุดการเชื่อมต่อ) + Catch-up (`GET /automation/events`) และ Client Hook พร้อมตรวจจับ Stale 38 วินาที, Exponential Backoff และ Controlled 15s Polling Fallback
3. **Autonomous Operations Engine & Safety Control Plane (`backend/src/modules/automation/engine.ts`, `routes.ts`, `notifications/service.ts`, `notifications/routes.ts`):**
   - ขยาย Allowlisted Task Registry เป็น **12 งานที่ผ่านการอนุมัติ** (ทุกงานปิดเป็นค่าเริ่มต้น `enabled: false`, `triggerOnParentSuccess: false`), เพิ่ม Dependency Chaining ที่ทำงานเฉพาะเมื่อต้นทาง **`SUCCESS`** จริง, เพิ่มคำสั่ง **Pause / Resume** และ **Emergency Stop** (`503 AUTOMATION_EMERGENCY_STOP_ACTIVE`) เฉพาะ `ADMIN`, เพิ่มตัวชี้วัดครบ **10 Operations Command Center Metrics** และคงการบล็อก **`403 HUMAN_APPROVAL_REQUIRED`** ครบทั้ง **9 การกระทำที่ต้องอนุมัติโดยมนุษย์** (รวม `SCANNER_CLOCK_ADJUSTMENT`)
   - อัปเกรด Notification Center ครบ **8 หมวดเหตุการณ์ปฏิบัติการ**, แหล่งที่มา (`source`), `cooldownMinutes`, ปุ่มรับทราบ (`POST /notifications/:id/acknowledge`) และคงสิทธิ์ `GENERAL_USER` Own-Only อย่างเคร่งครัด
4. **Intelligent Operations Command Center & Workspace Upgrades (`AutomationCenterView.tsx`, `DashboardView.tsx`, `SystemHealthView.tsx`, `RawScansView.tsx`, `ScannerTimeManagementPanel.tsx`, `DeploymentUpdateCenter.tsx`, `NotificationCenterPopover.tsx`):**
   - ปรับโฉม `AutomationCenterView.tsx` เป็น **Intelligent Operations Command Center** เชื่อม SSE จริง ครบ 10 KPIs, 6-Stage Server-Driven Pipeline + Stage Detail `MotionDrawer`, Live Event Feed (`ExpandablePanel`), Pause/Resume & Emergency Stop (`MotionDialog`) และ Allowlisted Rule Builder 12 งาน
   - แก้ไข `DashboardView.tsx` (`/notifications/center` -> `/notifications`) พร้อม `AnimatedMetricCard` + Sparklines จริง + `AnimatedChart`; อัปเกรด `SystemHealthView.tsx` (`InteractiveTopology` + 5-Minute Stale Detection + `MotionDrawer`), `RawScansView.tsx` & `ScannerTimeManagementPanel.tsx` (Read-Only Clock Drift Badges), และ `DeploymentUpdateCenter.tsx` (Manual Approval & LKG Governance Panel) โดยคง `HrAttendanceView.tsx` (`CenteredModal` + `reviewSubmitLockRef`) ครบ 100%
5. **Root `ECONNRESET` Resolution, Verification & Phase 10 Documentation (`scanner-time-management-hf24.test.ts`, `intelligent-workspace-hotfix03.test.ts`, `Docs/INTELLIGENT_WORKSPACE_HOTFIX_03_REPORT.md`):**
   - แก้ไขรากเหง้า `ECONNRESET` ใน `backend/tests/scanner-time-management-hf24.test.ts` ด้วย `startIsolatedTestServer(app)` (`Connection: close` + Clean Request Drain โดยไม่ใช้ Retry Masking) — ผ่าน **23/23 กลุ่มใน 7.6 วินาที**
   - เพิ่มชุดทดสอบ `backend/tests/intelligent-workspace-hotfix03.test.ts` (**11/11 PASS**) และจัดทำรายงานครบ 16 Deliverables (`Docs/INTELLIGENT_WORKSPACE_HOTFIX_03_REPORT.md`)
   - **VERIFIED (Linux Container `Node.js v22.23.5`):** `npm run typecheck` PASS, `npm run lint` PASS, `npm run build` PASS, `npm test` **337/337 PASS**, `npm run test:ci` **24/24 PASS**, Clean Extracted Release Parity ใน `/tmp` **337/337 PASS**
   - **Screenshots, Screen Recordings, Browser FPS & Windows CI Artifact:** **`NOT RUN / BLOCKED`** (ไม่มี Browser Binary และ Windows Runner ใน Linux Container)
   - **สถานะสุดท้าย:** **`DEVELOPMENT COMPLETE — PENDING HUMAN VISUAL ACCEPTANCE`**

---

## [v2.0.0-iw-hf02 (Development Candidate) — MASTER HOTFIX #02 FINAL: Complete Visual Redesign & UX/UI Parity (SAM-DEV V1.3)] — 2026-12-11

ปรับโฉมส่วนติดต่อผู้ใช้ (Frontend Visual Redesign & UX/UI Parity) ของ **SAM_ATT V2 — Intelligent Workspace** ครบทั้ง 6 เฟส บนฐาน **MASTER HOTFIX #01 (`package.json` `"version": "2.0.0"` คงเดิม, ไม่เปลี่ยน Backend Architecture, ไม่มี Database Migration ใหม่, ไม่แก้ไข `approved-releases.json` หรือ `ScannerSyncCli.exe`, ไม่ปล่อยขึ้น Production)**:

1. **Phase 1 — Global Design Tokens & Shared Intelligent Workspace UI Kit (`index.html`, `frontend/src/index.css`, `ThemeContext.tsx`, `IntelligentWorkspaceKit.tsx`, `SharedComponents.tsx`):**
   - กำหนดชุด Token กลาง `--iw-*` รองรับ **Light Mode** และ **Dark Mode** (`@custom-variant dark`): Primary `#7965B2`, Hover `#6851A2`, Soft `#EAE3F7`, Canvas `#F5F6FA`, Surface `#FFFFFF`, Text `#29263B`, Secondary `#777487`, Border `#E6E3ED`, Success `#19866C`, Warning `#D69A32`, Error `#C54F5C`, Info `#5278C4` พร้อมโหลดฟอนต์ไทย **`Noto Sans Thai`** + `Plus Jakarta Sans` + `IBM Plex Mono` (`tabular-nums`) และรักษา Alias ความเข้ากันได้ย้อนหลัง `--iw-brand-legacy: #8066B5` / `--his-*` / `--brand-*`
   - สร้าง Shared Component Kit (`frontend/src/components/workspace/IntelligentWorkspaceKit.tsx`) และ Re-export ผ่าน `SharedComponents.tsx`: `useAnimatedNumber`, `MetricCard`, `SkeletonLoader`, `FilterBar`, `SmartDataTable`, `ActionCenter`, `DetailDrawer`, `EvidenceDrawer`, `JobProgress`, `WorkflowPipeline`, `DeviceCard`, `SystemTopology`, `normalizeTopologyHealthState`, `DeploymentTimeline`
2. **Phase 2 — Enterprise Application Shell, 64px Topbar & 10-Group Sidebar (`App.tsx`, `Topbar.tsx`, `Sidebar.tsx`, `LoginView.tsx`):**
   - สร้าง `Topbar.tsx` ความสูง `64px` ครบ Breadcrumb, ปุ่ม **Global Search (`Ctrl+K`)**, ป้ายสถานะโหมด **`DEMO` / `PRODUCTION`** ชัดเจน, ทางลัด System Health เฉพาะ `ADMIN`, ทางลัด Automation Center สำหรับ Staff/Admin, `NotificationCenterPopover`, ปุ่มลดการเคลื่อนไหว (**Motion Reduction Toggle**), ปุ่มสลับ **Light/Dark**, และเมนูปรับโปรไฟล์
   - เพิ่มโครงสร้างแถบนำทาง **10 กลุ่ม (`WORKSPACE_SIDEBAR_GROUPS`)** ครอบคลุมครบทั้ง **20 หน้าจอ** พร้อมโหมดย่อ/ขยาย `240px`/`72px` (`localStorage: sam_att_sidebar_collapsed`), ตัวกรองเมนู, คีย์บอร์ด `ArrowUp`/`ArrowDown`, การกรอง RBAC เข้มงวด, และตัวเลขแจ้งเตือนจริง พร้อมคง `SIDEBAR_GROUPS` เดิม (`6 กลุ่ม / 19 เมนู`) เพื่อ Backward Compatibility
   - ยกเลิกข้อจำกัดความกว้าง `max-w-[1440px]` ใน `App.tsx` เพื่อให้พื้นที่ทำงานใช้ความกว้างเต็มหน้าจอ (`w-full px-4 sm:px-6`)
3. **Phase 3 — Complete Page Redesigns (`DashboardView.tsx`, `HrWorkCenterView.tsx`, `HrAttendanceView.tsx`, `RawScansView.tsx`, `ScannerTimeManagementPanel.tsx`, `AutomationCenterView.tsx`, `SystemHealthView.tsx`, `DeploymentUpdateCenter.tsx`):**
   - **Executive Dashboard:** แผนผังผู้บริหาร 5 แถว (5 `MetricCard`s, กราฟการลงเวลาแยกหน่วยงานจากข้อมูลจริง, `ActionCenter`, สรุปหน่วยงาน + สัดส่วนสถานะ, สถานะระบบ + `ActivityTimeline`, และตารางจัดอันดับ/Drill-Down Modal)
   - **HR Workspace & Smart Next:** อัปเกรด `HrWorkCenterView.tsx` ด้วย 5 `MetricCard`s และเพิ่มปุ่ม **Smart Next (`hr-review-smart-next-btn`)** ใน `HrAttendanceView.tsx` เพื่อเลื่อนตรวจรายการถัดไปหลังยืนยันบันทึกจริง โดยรักษา `<CenteredModal testId="hr-review-modal">` และ `reviewSubmitLockRef` ครบ 100%
   - **Scanner Command Center & Time Management:** ลบข้อความ Hardcode `'เชื่อมต่อผ่านพอร์ต 4370'`, เพิ่ม 5 `MetricCard`s แยกสถานะเปิดใช้งานกับสถานะออนไลน์จริง, เพิ่ม **5-Stage Data Flow Monitor (`WorkflowPipeline`)**, เพิ่ม **`DeviceCard` Grid** แสดง IP/Port จริงของแต่ละเครื่อง และเพิ่ม 5 `MetricCard`s + **5-Stage Scanner Time Workflow** ใน `ScannerTimeManagementPanel.tsx`
   - **Automation Center:** เพิ่ม 5 `MetricCard`s, แผง **6-Stage Workflow Monitor (`WorkflowPipeline`)** + `JobProgress` แบบ Indeterminate (ไม่มีการจำลองเปอร์เซ็นต์ปลอม) และ `DetailDrawer` ตรวจสอบรายละเอียดงาน
   - **System Health & Deployment Update Center:** เพิ่มแผนผัง **2D `SystemTopology`** แบบโต้ตอบคลิกเปิด `DetailDrawer` แยกสถานะ `HEALTHY`/`WARNING`/`CRITICAL`/`UNKNOWN`/`DISABLED`/`STALE` ใน `SystemHealthView.tsx` และเพิ่ม **7-Stage `DeploymentTimeline`** ใน `DeploymentUpdateCenter.tsx` โดยคง `POST`-Only `/deployment/check-updates` และนโยบายความปลอดภัยเดิมครบถ้วน
4. **Phase 4–6 — Smart Motion, Full Verification & Documentation (`backend/tests/intelligent-workspace-hotfix02.test.ts`, `Docs/INTELLIGENT_WORKSPACE_HOTFIX_02_REPORT.md`):**
   - Smart Motion ระดับ Compositor (`transform`/`opacity`), รองรับ `@media (prefers-reduced-motion: reduce)` และปุ่มผู้ใช้ `html[data-motion="reduced"]` (`sam_att_motion_reduced`), ตรวจไม่พบ Global JS Identifier Collision (`var top|name|status|event`)
   - **VERIFIED (Linux Container `Node.js v22.23.5`):** `npm run typecheck` PASS, `npm run lint` PASS, `npm run build` PASS, `npm test` **326/326 PASS** (รวม 7 เคสใหม่ใน `intelligent-workspace-hotfix02.test.ts`, 0 fail, 0 skipped), `npm run test:ci` **24/24 PASS**, และ Clean Extracted Release Parity ใน `/tmp` **326/326 PASS**
   - **Visual Screenshots & Screen Recordings:** **`NOT RUN / BLOCKED`** (สภาพแวดล้อม Linux Container ไม่มี Chromium/Playwright Binary ติดตั้ง — รอการตรวจรับเชิงภาพโดยมนุษย์)
   - **สถานะสุดท้าย:** **`DEVELOPMENT COMPLETE — PENDING HUMAN VISUAL ACCEPTANCE`**

---

## [v2.0.0-iw-hf01 (Development Candidate) — MASTER HOTFIX #01 FINAL: Automation Safety, UX/UI Completion & Production Readiness (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-10

ดำเนินการแก้ไขข้อบกพร่องด้านความปลอดภัยของระบบอัตโนมัติ ความสมบูรณ์ของ UX/UI ความสอดคล้องของเวอร์ชัน และสุขอนามัยของข้อมูลอ่อนไหว (**IW-01 ถึง IW-13**) บนฐาน **Production Baseline HF24.4 (`package.json` `"version": "2.0.0"`, `releaseChannel: "DEVELOPMENT_CANDIDATE"`, `candidateDesignation: "2.0.0-iw-hf01"`, ไม่มี Database Migration ใหม่, ไม่แก้ไข `approved-releases.json` หรือ `ScannerSyncCli.exe`)**:

1. **IW-01 / IW-03 — Unified Concurrency Coordinator, Dual-Scheduler Reentrancy Guard & Honest Execution Termination (`backend/src/modules/automation/coordinator.ts`, `engine.ts`, `scanners/routes.ts`, `scanners/scheduler.ts`, `scanners/exeRunner.ts`):**
   - รวมศูนย์ล็อกการทำงานร่วมกัน (`SCANNER_IO`, `ATTENDANCE_CALC`, `HOLIDAY_SYNC`, `DIAGNOSTICS`) ระหว่างระบบซิงก์เครื่องสแกนเดิม (`executeScannerReaderSync`), ตัวตั้งเวลาเดิม (`evaluateDueSyncSchedules`) และ Central Automation Engine พร้อมตัวป้องกัน Synchronous Reentrancy และป้องกัน Dual-Scheduler ทำงานทับซ้อน
   - เพิ่มสถานะ `CANCELLATION_PENDING` และ `TERMINATION_UNCONFIRMED`, ส่งต่อ `AbortSignal` ไปยังงานและโปรเซสย่อย (`SIGTERM` -> `SIGKILL` + ตรวจ PID), คงล็อกแบบ Fail-Closed และไม่อนุญาต Auto-Retry เมื่อยังไม่ยืนยันการยุติงาน พร้อม Endpoint เฉพาะ `ADMIN` (`POST /api/Sam_Att/automation/jobs/:jobId/acknowledge-termination`) ที่ปลดล็อกได้เฉพาะหลังโปรเซสพื้นหลังจบจริงเท่านั้น
2. **IW-02 / IW-05 / IW-12 / IW-13 — Strict Input & RBAC Hardening, Payload-Preserving Retry & Bounded Attendance Windows (`backend/src/modules/automation/engine.ts`, `routes.ts`):**
   - ลบ `allowWhenDisabledInTest` ออกทั้งหมด, บังคับ Allowlist ของ Payload/Request Body, ตรวจสิทธิ์ `allowedRolesToRun` ภายใน Engine, ตรวจ `machineNo` กับตาราง `scanner_devices` และตรวจ `SCANNER_SYNC_ENABLED` ฝั่ง Server พร้อมจำกัด Test Hooks ไม่ให้ใช้งานได้ใน Production
   - แก้ไข `retryAutomationJob()` ให้ใช้ `validatedPayload` เดิมไม่เปลี่ยนแปลง, บันทึก `originalJobId` / `retriedFromJobId` / `retryChainDepth` (สูงสุด `3`), ตรวจสิทธิ์และ Period Lock ใหม่ทุกครั้ง และปฏิเสธการสั่ง Retry งานที่ยังทำงานหรืออยู่ในสถานะ `TERMINATION_UNCONFIRMED`
   - ปรับ `updateAutomationRule()` เป็น Atomic Validation ปฏิเสธชนิดข้อมูลผิดรูป (เช่น `"false"`, ทศนิยม, ฟิลด์แปลกปลอม) โดยไม่แก้ไขสถานะบางส่วน และบังคับขอบเขตวันประมวลผลใน `ATTENDANCE_PROCESS` (ตรวจวันจริงตามปฏิทิน, `ADMIN <= 31 วัน`, `RESPONSIBLE_STAFF <= 7 วัน`, `confirmed: true` สำหรับช่วงกำหนดเอง, และเคารพ Period Lock `409 PERIOD_CLOSED`)
3. **IW-04 / IW-11 — External Persistent Automation State, Corruption Quarantine & Atomic Storage (`backend/src/modules/automation/engine.ts`, `settings/routes.ts`, `.env.example`):**
   - ย้ายไฟล์สถานะ Automation ออกนอกโฟลเดอร์แอปไปยัง `<deploymentsDir>/state/automation/automation_engine_state.json` (หรือ `SAM_ATT_AUTOMATION_STATE_DIR`), ตรวจสอบ Path Traversal และ Symlink/Reparse Point, เขียนแบบ Atomic + `fsyncSync`, แยกกักไฟล์เสียหาย (`.corrupt.*`), รายงาน `persistenceHealth` ใน `/automation/summary` และ `/system/health-center` (`CRITICAL`), บล็อกงานควบคุม/งานตั้งเวลาแบบ Fail-Closed (`503 AUTOMATION_STATE_UNAVAILABLE`) เมื่อพื้นที่จัดเก็บไม่พร้อม, และเพิ่ม `AUTOMATION_EXTERNAL_STATE` ใน `/deployment/preflight`
4. **IW-06 / IW-07 — Official Holiday Source Diff-Staging & Unified Cryptographic Backup Inspector (`backend/src/modules/automation/engine.ts`, `backend/src/modules/deployment/backupStatus.ts`, `backend/src/modules/settings/routes.ts`, `SystemHealthView.tsx`):**
   - ขยาย `HOLIDAY_SOURCE_CHECK` ให้ตรวจสอบแหล่งข้อมูลวันหยุดทางการ (`checkRemoteSource: true`), สร้าง Diff Batch สถานะ `PENDING_APPROVAL` พร้อมกันซ้ำด้วย `source_hash` และรายงาน `HONEST_UPSTREAM_LIMITATION` โดยไม่อนุมัติหรือคำนวณเวลาย้อนหลังอัตโนมัติ
   - สร้าง `backupStatus.ts` แทนที่พาธ Hardcode `C:\SamAttBackups` ทั้งหมดด้วย `loadConfig().paths.backupDir`, ตรวจสอบ SHA-256 จริงจากไฟล์ `.sha256` (ตรวจจับ `VERIFIED_MATCH`, `CHECKSUM_MISMATCH`, `UNREADABLE_LEAST_PRIVILEGE`, `OUTDATED_UNVERIFIED` >48 ชม.), และคง `autoRestoreEnabled: false`, `recoveryVerified: false`
5. **IW-08 / IW-09 / IW-10 — HR Review Context Completion, Version SSOT Consistency & Sensitive-Info Hygiene (`HrAttendanceView.tsx`, `AutomationCenterView.tsx`, `RawScansView.tsx`, `release.ts`, `app.ts`, `.env.example`, `Docs/INTELLIGENT_WORKSPACE_HOTFIX_01_REPORT.md`):**
   - เติมเต็ม `HrAttendanceView.tsx` ภายใน `<CenteredModal data-testid="hr-review-modal">` ด้วยข้อมูลตารางเวรและชั่วโมงคาดหวัง, แบนเนอร์เหตุผลความผิดปกติ, ประวัติการตรวจสอบก่อนหน้า และปุ่มประมวลผลซ้ำรายรายการแยกจากปุ่มบันทึกหมายเหตุ/ลา/ยืนยัน พร้อมรองรับ Light/Dark Mode
   - คง `package.json` `"version": "2.0.0"` เป็น SSOT และแยก `releaseChannel: "DEVELOPMENT_CANDIDATE"` + `candidateDesignation: "2.0.0-iw-hf01"` ใน `/health` และรายงานต่างๆ; ลบ IP เครือข่ายภายในที่ไม่จำเป็นออกจาก `.env.example`, `RawScansView.tsx` และเอกสารใหม่
   - **สถานะการปล่อยขึ้น Production (`Production Release Eligibility`):** **`BLOCKED`** จนกว่าจะผ่าน Windows CI (`windows-latest` / PowerShell 5.1 / Node.js `v26.13.1` / `.NET 10 win-x86`), การทดสอบฐานข้อมูล MySQL / HOSOffice / เครื่องสแกน FK623 จริง และการตรวจรับ UI/Screenshot โดยเจ้าของระบบ

---

## [v2.0.0-iw-dev (Development Candidate) — SAM_ATT V2 INTELLIGENT WORKSPACE (PHASES 1–6) — Modern Hospital Workforce & Central Automation Platform (SAM-DEV V1.3)] — 2026-12-10

ยกระดับ **Sam_Att V2 Standalone (โรงพยาบาลสามชุก)** สู่ **SAM_ATT V2 — Intelligent Workspace** แบบ Incremental Modernization ครบทั้ง 6 เฟส บนฐาน **Production Baseline HF24.4 (`package.json` `"version": "2.0.0"`, ไม่มี Database Migration ใหม่, Zero Regression)**:

1. **Phase 1 — Design Foundation, Theme System, Shared Components & Modern App Shell (`frontend/src/index.css`, `ThemeContext.tsx`, `SharedComponents.tsx`, `GlobalSearchModal.tsx`, `NotificationCenterPopover.tsx`, `Sidebar.tsx`, `App.tsx`):**
   - รองรับ **Light Mode (ค่าเริ่มต้น)** และ **Dark Mode** (`@custom-variant dark (&:where(.dark, .dark *));`, บันทึกใน `localStorage` คีย์ `sam_att_theme_mode`) คงสีหลักม่วงอ่อนโรงพยาบาล `#8066B5`, ฟอนต์ไทย `Sarabun` + `Plus Jakarta Sans` + `IBM Plex Mono` (`tabular-nums`), และอนิเมชันเบาระดับ Compositor (`150–240ms`) ที่เคารพ `prefers-reduced-motion`
   - ขยาย Shared Component Library (`KpiCard`, `SearchInput`, `DateRangeSelector`, `ProgressBar`, `SkeletonBlock`, `ErrorState`, `ActivityTimeline`, `JobStatusCard`) โดยคงคอมโพเนนต์เดิมครบถ้วน
   - ปรับปรุง App Shell ด้วย **Global Search (`Ctrl+K`)** กรองตามสิทธิ์, **Notification Center Popover**, ตัวแสดงสถานะ `/health` จริง, ปุ่มสลับ Light/Dark, เมนูโปรไฟล์ผู้ใช้, และทางลัดเข้า **Automation Center** พร้อมคงโครงสร้าง `SIDEBAR_GROUPS` เดิม **6 กลุ่ม / 19 เมนู** (`UAT-F01`)
2. **Phase 2 — Core Workforce Workspace (`DashboardView.tsx`, `PersonnelView.tsx`, `HospitalHolidaysTab.tsx`, `backend/src/modules/holidays/syncService.ts`):**
   - **Role-Based Dashboard:** เพิ่ม **แผงควบคุมผู้ดูแลระบบ (Admin Command Strip)** สำหรับ `ADMIN` แสดงสถานะสุขภาพระบบ 9 องค์ประกอบ, สรุป Automation Engine และทางลัดสู่หน้าปฏิบัติการ
   - **Personnel Management:** เพิ่มปุ่มสลับมุมมอง **ตาราง / จัดกลุ่มตามหน่วยงาน** พร้อม **Read-Only Personnel Detail Drawer** (`SlideOverDrawer`) สำหรับตรวจสอบข้อมูล HOSOffice และสถานะ `FINGLE_ID` โดยไม่แก้ไขต้นทาง
   - **Holiday Canonical 9-Field JSON Import & Manual Protection:** รองรับโหมดนำเข้า `JSON` 9 ฟิลด์มาตรฐาน (`parseHolidayImportRowsFromJson`) ทั้งอัปโหลด `.json` และวางข้อความพร้อมปุ่มใส่ตัวอย่าง 9 ฟิลด์, บังคับ Diff Preview + Audit Log (`HOLIDAY_IMPORT_PREVIEW_CREATED`), และคุ้มครองวันหยุดที่ HR เพิ่ม/อนุมัติด้วยตนเอง (`isManualProtected`, บล็อกการเขียนทับด้วย HTTP `409 MANUAL_HOLIDAY_PROTECTED` เว้นแต่ยืนยัน `allowOverwriteManual: true`, และระบุ `historicalAttendanceAutoRecalculated: false` อย่างชัดแจ้ง)
3. **Phase 3 — Central Automation Engine & Workspace (`backend/src/modules/automation/engine.ts`, `routes.ts`, `app.ts`, `server.ts`, `frontend/src/pages/AutomationCenterView.tsx`):**
   - สร้าง **Internal Node.js Automation Engine** (ไม่ใช้ Redis/Docker/External Broker) รองรับครบ **8 สถานะงาน** (`QUEUED`, `RUNNING`, `SUCCESS`, `FAILED`, `RETRYING`, `CANCELLED`, `SKIPPED`, `WAITING_APPROVAL`), **6 กฎที่ผ่านการรับรอง** (ทุกกฎ `enabled: false` เป็นค่าเริ่มต้น), **Concurrency Lock**, **Idempotency Deduplication**, **Bounded Retry & Timeout**, **Safe Cancellation**, **Atomic Disk State & Restart Crash Recovery (`INTERRUPTED_BY_RESTART`)**, และ **Fail-Closed Blocklist** (`HUMAN_APPROVAL_ONLY_ACTIONS` -> HTTP `403 HUMAN_APPROVAL_REQUIRED` + Audit Log `AUTOMATION_JOB_BLOCKED`)
   - สร้างหน้าจอ **ศูนย์ควบคุมระบบอัตโนมัติ (`AutomationCenterView.tsx`)** แบ่งสิทธิ์ `ADMIN` (ตั้งค่ากฎ/ยกเลิก) กับ `RESPONSIBLE_STAFF` (สั่งรันงานที่อนุญาต/ดูคิวงาน) พร้อมบล็อก `GENERAL_USER` (`403`)
4. **Phase 4 & Phase 5 — Intelligent Operations, Notifications, System Health 9-Subsystems, Backup & Recovery Center & Help Guides (`backend/src/modules/notifications/*`, `backend/src/modules/settings/routes.ts`, `SystemHealthView.tsx`, `RawScansView.tsx`, `helpGuides.ts`):**
   - **Intelligent Notification Center (`GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all`):** กฎแจ้งเตือนแบบ Deterministic 100% (ไม่เรียก External AI), รวมกลุ่มด้วย `dedupeKey` กัน Alert Storm, และแยกสิทธิ์ `GENERAL_USER` Own-Only อย่างเด็ดขาด
   - **System Health Center (9 Subsystems):** เพิ่มองค์ประกอบที่ 9 (`automationEngine`) ใน `GET /system/health-center` และหน้า `SystemHealthView.tsx`
   - **Scanner Command Strip:** เพิ่มแถบสรุปเครื่องสแกน 4 มิติและทางลัด Automation Center ใน `RawScansView.tsx`
   - **Backup & Recovery Center (`GET /backup-recovery/status`, `ADMIN`-only):** แยก **Application Snapshots (`Last Known Good`, `.\Update.ps1 -Rollback`)** ออกจาก **Database Backups (`.sql` + `.sha256`)** อย่างชัดเจน, บังคับ `autoRestoreEnabled: false`, และแสดงสถานะตามความจริง (`UNVERIFIED_FILE_ONLY` / `recoveryVerified: false`) โดยไม่กล่าวอ้างว่าฐานข้อมูลพร้อมกู้คืนเพียงเพราะพบไฟล์ `.sql`
   - **Help Center (`helpGuides.ts`):** เพิ่มคู่มือ **ศูนย์ควบคุมระบบอัตโนมัติ (`automation`)**, อัปเดตคู่มือ `systemHealth` และเพิ่ม FAQ ระบบอัตโนมัติและการนำเข้าวันหยุด JSON
5. **Phase 6 — Automated Verification & Deliverables (`backend/tests/intelligent-workspace-phases.test.ts`, `Docs/INTELLIGENT_WORKSPACE_DELIVERABLES.md`):**
   - **VERIFIED (Linux Container `Node.js v22.23.5`):** `npm run typecheck` PASS, `npm run lint` PASS, `npm test` **309/309 PASS** (รวม 10 ชุดทดสอบใหม่สำหรับ Phases 1–5, 0 fail, 0 skipped), `npm run test:ci` **24/24 PASS**, `npm run build` PASS, และ Clean Extracted Release Parity ใน `/tmp` PASS; คง `package.json` `"version": "2.0.0"`, `approved-releases.json` (`autoUpdate: false`, `approvedReleases: []`), `database/migrations/001–007` และ `ScannerSyncCli.exe` SHA-256 ครบถ้วน
   - **`NOT RUN` บน Linux Container:** Windows Server 2025, PowerShell 5.1, Node.js `v26.13.1`, `.NET 10 win-x86`, WinSW Service, Live Production MySQL, HOSOffice Live DB และเครื่องสแกน FK623 จริง

---

## [v2.1.38 — HOTFIX #24.4 FINAL (CONSOLIDATED COMPLETION GATE) — Production Acceptance, Historical Attendance & Update Delivery (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-09

แก้ไขปัญหาจากการตรวจรับบน Production Acceptance Test และ Consolidated Completion Gate (**SAM-DEV V1.3 FINAL EDITION**, Production Commit: `4b966eedfa5d1be524599509bf6b34696763d2e4`, Candidate Commit: `9cda5976b83a0820de01032149d267b4fd474245`, `package.json` `"version": "2.0.0"` คงเดิม, ไม่มี Database Migration ใหม่) ครอบคลุม **BUG-01..06** และ **UX-01..04** พร้อมคงมาตรการ Fail-Closed Security ทั้งหมด:

1. **BUG-01 / BUG-02 / BUG-03 — Update Center Method Guard, Central Release Selection & Forward-Only Downgrade Protection (`backend/src/modules/deployment/releaseSelection.ts`, `githubUpdateCenter.ts`, `settings/routes.ts`, `DeploymentUpdateCenter.tsx`, `GitHubUpdateCenter.tsx`):**
   - **Strict POST-Only Method Guard (`BUG-01`):** ยกเลิก GET Fallback ของ `/api/Sam_Att/deployment/check-updates` ทั้งหมด ปฏิเสธ `GET`/`PUT`/`DELETE`/`PATCH` ด้วย `405 METHOD_NOT_ALLOWED` (`Allow: POST`) พร้อมตรวจสอบ Bundle ใน `dist/assets/*.js` ยืนยันว่าไม่มีการเรียกแบบ GET
   - **Central Release Selection & Ancestry Proof (`BUG-02`):** สร้าง `releaseSelection.ts` (`resolveCentralReleaseSelection`, `proveCommitAncestry`) ยกเลิก Fallback `approvedReleases[0]` โดยพิสูจน์ลำดับ Commit ผ่าน `git merge-base --is-ancestor` หรือ GitHub Compare API เท่านั้น (Fail-Closed เป็น `ORDERING_UNPROVABLE` เมื่อพิสูจน์ไม่ได้) และแยกชัดเจนระหว่าง `installedRelease`, `informationalLatest`, `approvedUpdateCandidate`, `historicalApprovedReleases`, `rollbackCandidates` และ `lastKnownGood`
   - **Forward-Only Guard & Downgrade Prevention (`BUG-03`):** `approvedUpdateAvailable` เป็น `true` เฉพาะเมื่อมี Approved Forward Descendant จริงในทุก 7 สถานการณ์, บล็อกการ Downgrade (`DOWNGRADE_NOT_ALLOWED`) และการอัปเดตซ้ำ (`NO_UPDATE_AVAILABLE`) ใน `/deployment/request-update` และ `/deployment/run-bat` (รวมถึงฝั่ง PowerShell ใน `scripts/UpdateWorker.ps1`, `Deploy_Sam_Att.ps1`, `Update.ps1`, `deployment/Deploy_Sam_Att.ps1`) โดยคงเส้นทาง `-Rollback` / `/deployment/rollback`, `SAM_ATT_WEB_UPDATE_ENABLED=false` และ `autoUpdate: false`
2. **BUG-04 — Government Holiday Sync Diagnostics & `RESPONSIBLE_STAFF` Accessibility (`frontend/src/components/shifts/HospitalHolidaysTab.tsx`):**
   - แก้ไขปุ่มซิงค์วันหยุดราชการ (`holiday-sync-run-btn`) ไม่ให้ถูก Disabled ถาวรเมื่อ `official_source_url` ยังไม่ได้ตั้งค่า พร้อม `diagnoseHolidaySourceUrl`, การ์ดวินิจฉัย `holiday-sync-status-card`, การแสดงคำแนะนำแก้ไข/Focus Input (`syncUrlInputRef`), รองรับการมองเห็นสำหรับ `RESPONSIBLE_STAFF` และคงการป้องกัน SSRF/DNS Rebinding/Allowlist/Redirect/TLS/HTML Limitation + `PENDING_APPROVAL` staging ครบถ้วน
3. **BUG-05 — Historical Attendance Processing, 6 Date Modes & Chunked Batch Isolation (`backend/src/modules/attendance/processor.ts`, `attendance/routes.ts`, `completeness.ts`, `scanners/syncRange.ts`, `scanners/routes.ts`, `frontend/src/pages/RawScansView.tsx`):**
   - รองรับ **6 Date Modes** (`TODAY`, `THIS_MONTH`, `PREVIOUS_MONTH`, `MONTHLY`, `CUSTOM_RANGE`, `FULL_HISTORICAL`) พร้อมประมวลผลย้อนหลังจากฐานข้อมูล `raw_scans` โดยตรงผ่าน `POST /api/Sam_Att/attendance/process-historical` (`hardwarePullExecuted: false` — ไม่เรียก `ScannerSyncCli.exe`) และเปิดให้การประมวลผลจาก DB รองรับช่วงวันที่กว้างขึ้นเกินขีดจำกัด `365`/`420` วัน (สูงสุด `3,660` วัน ในขณะที่การดึงจากฮาร์ดแวร์ `ScannerSyncCli.exe` ยังคงจำกัดสูงสุด `365` วัน)
   - เพิ่ม **`chunkedReprocessAttendanceRange`** สำหรับแบ่งช่วงเวลายาวแบบ Chunk พร้อมแยก Batch ที่ล้มเหลว (`PARTIAL_SUCCESS` + `retryBatches`), จัดการช่วงผสม **Open + Closed Payroll Periods** (ข้ามเฉพาะเดือนที่ปิดงวดและประมวลผลเดือนเปิดได้ครบ), แยกผล **`scannerImportSummary`** ออกจาก **`attendanceProcessingSummary`** ใน `ingestSixFieldEventsBatch`, ปรับสิทธิ์ `FULL_HISTORICAL` เฉพาะ `ADMIN` (`FULL_HISTORICAL_ADMIN_ONLY`), รักษา `raw_scans` แบบ Append-Only 100%, และเพิ่มปุ่ม **ประมวลผลจากฐานข้อมูล (ไม่ดึงเครื่องสแกน)** พร้อมแสดง `attendanceProcessingSummary` และ Retry Failed Batches บน `RawScansView.tsx`
4. **BUG-06 — GitHub Update Center 3-Mode Decoupling, Exact Reasons & Secure Artifact Delivery (`backend/src/modules/deployment/githubUpdateCenter.ts`, `settings/routes.ts`, `DeploymentUpdateCenter.tsx`, `GitHubUpdateCenter.tsx`, `scripts/Stage_Build_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`, `Deploy_Sam_Att.ps1`, `Update.ps1`, `deployment/Deploy_Sam_Att.ps1`):**
   - **แยก 3 โหมดชัดเจน (3-Mode Policy Decoupling):** **Mode A** (Version Check) เปิดตลอดแบบ Read-Only, **Mode B** (Manual Web Update) ควบคุมด้วย `SAM_ATT_WEB_UPDATE_ENABLED` + Approved Forward Release + Readiness Gates **โดยไม่ถูกปิดด้วย `autoUpdate=false`**, และ **Mode C** (Automatic/Unattended Update) ปิดตายตัวด้วย `autoUpdate: false`
   - แสดงสาเหตุการปิดปุ่ม Mode B แบบละเอียด (`blockingReasonCodes` / `manualUpdateDisabledReasons`) และรหัสวินิจฉัยใหม่ใน `diagnoseDeploymentFailure` (`WEB_UPDATE_DISABLED_PENDING_ACCEPTANCE`, `DOWNGRADE_NOT_ALLOWED`, `ARTIFACT_NOT_AVAILABLE`, `ARTIFACT_SHA256_MISMATCH`, `PROVENANCE_MISMATCH`, `SCANNER_MANIFEST_MISMATCH`)
   - เสริม **`scripts/Stage_Build_Sam_Att.ps1`** ด้วย HTTPS GitHub Release Allowlist & Non-Redirect Hop Check (`Test-SamAttAllowedGitHubUrl`, `Invoke-SamAttGitHubDownload`), Sidecar `.sha256` + `build-provenance.json` + `ScannerTimeCli.manifest.json` Fail-Closed Verification โดยคง 7-bit ASCII ไร้ BOM, PS 5.1 Compatibility, Zero `npm` ใน `UpdateWorker.ps1`/`Deploy_Sam_Att.ps1` และ Fallback Code `ARTIFACT_ARCHIVE_REQUIRED: ARTIFACT_NOT_AVAILABLE` ครบถ้วน
5. **UX-01 / UX-02 / UX-03 — Scanner Time Layout, Distinct Badges & Thai Offset Formatter (`frontend/src/utils/thaiFormat.ts`, `backend/src/modules/scanners/timeService.ts`, `frontend/src/components/scanners/ScannerTimeManagementPanel.tsx`):**
   - เพิ่ม `formatThaiDuration` และ `formatThaiTimeOffset` แสดงผลเวลาคลาดเคลื่อนภาษาไทยอ่านง่าย (เช่น `-100` -> `ช้ากว่า Server 1 นาที 40 วินาที`) ทั้งฝั่ง Backend (`classifyScannerTimeOffset`) และ Frontend พร้อมคง Tolerance `±5s`
   - ปรับ Section 3 เป็น **Card View (ค่าเริ่มต้น)** + ปุ่มสลับ **Table View** (`localStorage`: `sam_att_scanner_time_view_mode`), แยก Badge สถานะเปิดใช้งาน (`เปิดใช้งาน`/`ปิดใช้งานเครื่อง`) ออกจากสถานะเครือข่าย (`ออนไลน์`/`ออฟไลน์`/`ยังไม่ทราบ`), ล็อกรายเครื่องระหว่างซิงค์ (`syncingDeviceId`), Modal ยืนยันพร้อมเตือนย้อนเวลาและการอ่านตรวจซ้ำ
6. **UX-04 — HR Attendance Review Centered Modal (`frontend/src/pages/HrAttendanceView.tsx`, `SharedComponents.tsx`, `SearchableComboBox.tsx`, `helpGuides.ts`):**
   - เปลี่ยนจาก `SlideOverDrawer` เป็น `<CenteredModal testId="hr-review-modal">` (`max-w-[min(1160px,95vw)]`, `max-h-[90dvh]`) แบบ 2 คอลัมน์พร้อม Sticky Header/Footer, Focus Trap (`Tab`/`Shift+Tab`), คืนโฟกัสเมื่อปิด, คำเตือนก่อนปิดเมื่อมีข้อมูลแก้ไขค้าง (`isDirty`), Synchronous `useRef` Lock ป้องกัน Double-Submit (`reviewSubmitLockRef`), คง Error Banner บน Modal เมื่อบันทึกล้มเหลว, และอัปเดต `SearchableComboBox` เป็น `position: fixed` อิง Viewport เพื่อกัน Dropdown ถูกตัดขอบ
7. **Windows CI #103 Regression Correction (`P0-01..P0-03` — `scripts/Stage_Build_Sam_Att.ps1`, `scripts/BootstrapRuntime.ps1`, `scripts/UpdateWorker.ps1`, `Deploy_Sam_Att.ps1`, `Update.ps1`, `Update_Sam_Att.ps1`, `PowerShell/*.ps1`, `deployment/Deploy_Sam_Att.ps1`, `backend/src/modules/deployment/*`, `backend/src/modules/settings/routes.ts`, `scripts/Test_Windows_Upgrade_CI.ps1`):**
   - **`P0-01` — PowerShell 5.1 Provenance Parameter Binding & Modern/Legacy Metadata Contract:** แก้ไข `ParameterArgumentValidationErrorEmptyStringNotAllowed,Assert-SamAttProvenanceAndScannerManifest` ที่ `scripts/Stage_Build_Sam_Att.ps1:749` ด้วย `[AllowEmptyString()][AllowNull()]` และตรวจสอบ Fail-Closed ภายในฟังก์ชันสำหรับ Modern Authoritative Releases (`PROVENANCE_REQUIRED`, `PROVENANCE_MALFORMED`, `PROVENANCE_MISMATCH`, `SCANNER_MANIFEST_REQUIRED`, `SCANNER_MANIFEST_MISMATCH`) พร้อมแยกสิทธิ์ `LEGACY_PRE_SCANNER_TIME` ที่ได้รับอนุญาตอย่างชัดแจ้ง (`LEGACY_COMPATIBILITY_AUTHORIZED` และปฏิเสธแพ็กเกจ Legacy ที่มี `ScannerTimeCli.exe` แฝง)
   - **`P0-02` — Complete 7-Path Artifact & Metadata Resolution:** รองรับครบทั้ง 7 เส้นทาง (`-SourceArchivePath`, local `$ArtifactsDir`, `artifactUrl` + sibling sidecars, GitHub Release Asset, bundled archive metadata, per-release/per-archive sidecars และ legacy compatibility) โดยคง `approved-releases.json` (`autoUpdate: false`, `approvedReleases: []`) ไม่ถูกแก้ไข
   - **`P0-03` — Non-`.git` Fail-Closed Forward-Only Protection Across All Entrypoints:** ยกเลิกการข้ามการตรวจเมื่อไม่มี `.git` และการกลืนข้อยกเว้น `catch {}` ในทุก Entrypoint (`Stage_Build_Sam_Att.ps1`, `UpdateWorker.ps1`, `Deploy_Sam_Att.ps1` Phase A & Phase B `-ActivateOnly`, `Update.ps1`, `Update_Sam_Att.ps1`, `PowerShell/*.ps1`, `deployment/Deploy_Sam_Att.ps1`, Backend `/deployment/queue` & `/deployment/run-bat`) ผ่าน `Invoke-SamAttForwardAncestryCheck` + `cli-stage.ts verify-ancestry` และ `BoundForwardAncestryProof` ที่ลงนาม HMAC-SHA256 (ปฏิเสธ bare boolean, ลายเซ็นปลอม, หมดอายุ, Commit ไม่ตรง, `INVALID_INSTALLATION_IDENTITY`, `NO_UPDATE_AVAILABLE`, `DOWNGRADE_NOT_ALLOWED`, `HISTORY_DIVERGED`, `ORDERING_UNPROVABLE`) โดยคงเส้นทาง Rollback และการติดตั้งครั้งแรกครบถ้วน พร้อมปรับ Fixture และเพิ่ม **Gate `7m` (`7m-01..7m-08`)** ใน `scripts/Test_Windows_Upgrade_CI.ps1`
8. **Windows CI #104 — Cross-Platform Regression Correction (`P0-01` & `P0-02` — `backend/src/database/cli-migrate.ts`, `backend/src/database/adapter.ts`, `backend/tests/ci103-provenance-forward-only.test.ts`, `backend/tests/scanner-time-management-hf24.test.ts`):**
   - **`P0-01` — Cross-Platform Windows Path Resolution:** แทนที่ `new URL(import.meta.url).pathname` (ซึ่งคืน `"/D:/a/..."` บน Windows จนเกิด `ENOENT: D:\D:\a\...` ที่บรรทัด `103`, `312`, `601`, `683`) และ `'file://' + ...` (ซึ่งสร้าง `file://D:/a/...` ที่ผิดรูปบน Windows) ด้วย `fileURLToPath(import.meta.url)` และ `pathToFileURL(TSX_LOADER_PATH).href` จาก `'node:url'`, ตรวจสอบทุกไฟล์ทดสอบใน `backend/tests/` ไม่ให้มีรูปแบบดังกล่าวหลงเหลือ, และปรับ `runCliStage` เป็น `spawnSync` (`timeout: 30_000`, `maxBuffer: 4 MiB`, แยก `env`) พร้อม Secret-Redacted Diagnostics (`executable`, `cliPath`, `cwd`, `args`, `status`, `signal`, `error`, `durationMs`, `stdout`, `stderr`)
   - **`P0-02` — `HF24P0-16` Migration Child Process Lifecycle:** ลบ Top-Level Static Import ของ `../modules/attendance/processor.ts` ออกจาก `cli-migrate.ts` (เปลี่ยนเป็น Dynamic Import เฉพาะในโหมด `DEMO` ลดภาระ Transpile/Load ของ `express`/`zod`/`xlsx` ในโหมด `REAL` และ `--verify-schema`/`--check-only`/`--reconcile`), เพิ่ม `PRAGMA wal_checkpoint(TRUNCATE);` ก่อน `dbToClose.close()` ใน `adapter.ts` `closeDatabaseConnections()`, คง `await closeDatabaseConnections()` ใน `finally` และ `process.exitCode` (ไม่ใช้ `process.exit(0)` ปกปิด Leak), ลบไฟล์ `-wal`/`-shm` ใน Test Cleanup, และปรับ `HF24P0-05..08`/`HF24P0-15..16` ให้ใช้ `runBoundedDatabaseCli` + `assertBoundedCliExit` ที่ปฏิเสธ `status === null` / `signal !== null` / `error !== undefined` เสมอพร้อม Secret-Redacted Diagnostics (คง Migrations `001–007` ไม่ถูกแก้ไข)
9. **Windows CI #105 — Clean Extracted Release Parity Correction (`P0-01` & `P0-02`, Base Commit `1571318ad4c7e6f4f78b938503806cc36581f8be`, GitHub Actions Run `48471268077` — `backend/src/config/env.ts`, `backend/tests/bug06-update-center-delivery.test.ts`, `backend/src/modules/scanners/timeService.ts`, `scripts/Test_Windows_Upgrade_CI.ps1`, `scripts/Build_Verify_Release_CI.ps1`, `scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`, `backend/tests/scanner-time-management-hf24.test.ts`):**
   - **`P0-01` — Clean Extracted Test Environment Isolation (`bug06-update-center-delivery.test.ts:472`):** แยก `SAM_ATT_ENV_PATH` และไฟล์ชั่วคราวทั้งหมดของ `bug06-update-center-delivery.test.ts` ไว้ใน Sandbox ภายใต้ `os.tmpdir()` (`fs.mkdtempSync`) ก่อน Import โมดูล Backend พร้อมคืนค่า Environment Variables และลบ Sandbox ใน `finally` (รวมถึงคืน `globalThis.fetch` ใน Test 7), และปรับ `resolveDotEnvFilePath()` / `assertTestEnvironmentIsolated()` ใน `backend/src/config/env.ts` ด้วย `isPathWithinTempDir()` ที่ตรวจ Canonical Realpath (รองรับ 8.3 short path / case-insensitive drive บน Windows, ปฏิเสธ Symlink Escape และ Cross-Drive แบบ Fail-Closed) โดยยังคง `UNSAFE_TEST_ENV_PATH` เข้มงวด 100% และให้ `/deployment/status` กับ `/deployment/readiness` คืน HTTP 200 จริงพร้อม `autoUpdate: false`
   - **`P0-02` — `ScannerTimeCli.manifest.json` Byte-Exact Integrity (`scanner-time-management-hf24.test.ts:1259` `HF242-03`):** แก้ไข `scripts/Test_Windows_Upgrade_CI.ps1:248` ที่เขียน Fixture `ScannerReader\ScannerTimeCli.manifest.json` ด้วย `ConvertTo-Json` + ``"`r`n"`` (สร้างไบต์ CR `0x0D` บน Windows PowerShell 5.1) ให้แปลงเป็น UTF-8 without BOM + LF-only (`\n`) และตรวจ Zero BOM / Zero CR (`0x0D`) + SHA-256 Parity ก่อนสร้าง Release Archive; แปลงการเขียน JSON ใน `scripts/Test_Windows_Upgrade_CI.ps1`, `scripts/Build_Verify_Release_CI.ps1`, และ `.github/workflows/ci.yml` ให้เป็น Canonical UTF-8 without BOM + LF-only; และบังคับ Fail-Closed Rejection เมื่อพบ UTF-8 BOM หรือ CR (`0x0D`) ใน `ScannerTimeCli.manifest.json` ทั้งใน `backend/src/modules/scanners/timeService.ts`, `scripts/BootstrapRuntime.ps1`, `scripts/Build_Verify_Release_CI.ps1`, และ `.github/workflows/ci.yml` (ไม่ Normalize ไฟล์ระหว่าง Verify)
10. **Windows CI #106 — Forward-Only Gate `7m` Fixture Contract Correction (Failed Run `48499964456`, Base Commit `2b35d91d456956061f7664edfe238e810aa00ce2` — `scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/ci103-provenance-forward-only.test.ts`):**
    - **Root Cause (`CI103_GATE_7M_FAILED` at `7m-08b`):** ใน `scripts/Test_Windows_Upgrade_CI.ps1` (Gate `7m-08b` และ `7m-08c`/`7m-08d`) ชุดทดสอบจำลองการติดตั้งเขียนไฟล์ `release-manifest.json` ไม่สมบูรณ์ (`{"commitSha":"..."}` ขาด `version` และฟิลด์ตาม Canonical Schema) ทำให้ `inspectInstalledReleaseIdentity()` (`backend/src/config/release.ts`) ปฏิเสธแบบ Fail-Closed ด้วย `INVALID_INSTALLATION_IDENTITY` ก่อนถึงขั้นเทียบ `NO_UPDATE_AVAILABLE` / `INVALID_ANCESTRY_PROOF` / `FORWARD_DESCENDANT`
    - **Fix (ไม่ลดมาตรฐาน Production Identity Validator):** เพิ่มฟังก์ชันช่วย `Write-Gate7mReleaseManifest` ภายใน Gate `7m` (`scripts/Test_Windows_Upgrade_CI.ps1`) สำหรับเขียน Canonical `release-manifest.json` ครบทุกฟิลด์ (`serviceName`, `version`, `releaseId`, `commitSha`, `buildTimestamp`, `provenance`) แบบ LF-only + UTF-8 without BOM ตรงกับ Schema การผลิตจริงใน `backend/src/config/release.ts` และ `scripts/Build_Verify_Release_CI.ps1`; คง `7m-08a` (ไม่มี manifest -> `INVALID_INSTALLATION_IDENTITY`), เพิ่ม `7m-08a2` (ขาด `version` -> `INVALID_INSTALLATION_IDENTITY`), เพิ่ม `7m-08a3` (`commitSha` ผิดรูป -> `INVALID_INSTALLATION_IDENTITY`), ใช้ Canonical Manifest สำหรับ `7m-08b` (`NO_UPDATE_AVAILABLE`), `7m-08c` (bare boolean proof -> `INVALID_ANCESTRY_PROOF`), `7m-08c2` (tampered signed proof -> `INVALID_ANCESTRY_PROOF`), และ `7m-08d` (valid signed proof -> `FORWARD_DESCENDANT`), เพิ่มการตรวจ PS 5.1 AST + 7-bit ASCII บนสคริปต์ Probe `probe_ci103_ps51.ps1`, และเพิ่มชุดทดสอบ **`WIN106-01..WIN106-12`** ครบทั้ง 12 กรณีใน `backend/tests/ci103-provenance-forward-only.test.ts` โดยไม่แก้ไข `backend/src/config/release.ts` หรือผ่อนปรนการตรวจสอบความปลอดภัยใดๆ
11. **Windows CI #107 — Ancestry Proof Signing Context & Environment Isolation Correction (Failed Run `48504389888`, Base Commit `43a02d37c6a047e8f97ec4354abe367f69531330` — `backend/src/modules/deployment/releaseSelection.ts`, `backend/src/modules/deployment/cli-stage.ts`, `scripts/BootstrapRuntime.ps1`, `scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/ci103-provenance-forward-only.test.ts`):**
    - **Root Cause (`CI103_GATE_7M_FAILED` at `7m-08d` — `INVALID_ANCESTRY_PROOF`):** (1) ใน `scripts/Test_Windows_Upgrade_CI.ps1` บล็อก `try` ของ Test 9 ไม่ได้ปิดก่อน Gate `7l` และ Gate `7m` ทำให้ Environment ที่ถูก Pollute (`NODE_ENV=production`, `SAM_ATT_ENV_PATH=$extCfgEnv` ที่มี `JWT_SECRET` คนละตัวกับ `$prodEnvFilePath`) รั่วไหลเข้าสู่ Gate `7m-08d` ก่อนที่ `finally` ของ Test 9 จะคืนค่า `$origRunnerEnvSnap`, อีกทั้ง `Get-SamAttTestSandboxEnvVarNames` และ `$envNamesToTrack` ขาด `SAM_ATT_ANCESTRY_PROOF_SECRET`; (2) เมื่อ `cli-stage.ts verify-ancestry` ถูกเรียกใน `7m-08d` พร้อม `--env-file $prodEnvFilePath`, การ Import `backend/src/config/env.ts` โหลด `$extCfgEnv` จาก `SAM_ATT_ENV_PATH` เข้าสู่ `process.env.JWT_SECRET` อัตโนมัติ และ `resolveAncestryProofSecret()` เก่าตรวจสอบ `process.env.JWT_SECRET` ก่อนพารามิเตอร์ `--env-file` จึงใช้ Secret ของ Test 9 มาตรวจลายเซ็นของ `$prodEnvFilePath`; (3) `resolveAncestryProofSecret()` เก่ายังเคย Fallback ไปยัง `loadConfig().auth.jwtSecret` (`EPHEMERAL_DEV_JWT_SECRET` แบบสุ่มในโหมด non-production) แทนที่จะ Fail-Closed
    - **Fix (`P0-01`..`P0-04`, ไม่ลดความเข้มงวดของ HMAC-SHA256 / `timingSafeEqual`):**
      - **`P0-01` Signing Secret Resolution Contract (`releaseSelection.ts`, `cli-stage.ts`):** เพิ่ม `resolveAncestryProofSecretContext()` กำหนดลำดับความสำคัญแบบ Deterministic: (1) พารามิเตอร์ `secret` โดยตรง -> `EXPLICIT_SECRET_PARAM`, (2) เมื่อระบุ `--env-file` ใช้เฉพาะไฟล์นั้นผ่าน `parseDotEnvContentLossless` + ปฏิเสธ Symlink (`SAM_ATT_ANCESTRY_PROOF_SECRET` -> `JWT_SECRET` -> Fail-Closed `EXPLICIT_ENV_FILE_MISSING_OR_INVALID` โดยห้าม Fallback ไป `process.env` หรือ `EPHEMERAL_DEV_JWT_SECRET`), (3) เมื่อไม่ระบุ `--env-file` ใช้เฉพาะ `process.env` (`SAM_ATT_ANCESTRY_PROOF_SECRET` -> `JWT_SECRET` -> Fail-Closed `UNAVAILABLE`); บังคับ `cli-stage.ts create-ancestry-proof` Fail-Closed (`ORDERING_UNPROVABLE`) หากไม่สามารถลงนาม HMAC ได้
      - **`P0-02` Environment Snapshot & Restoration (`BootstrapRuntime.ps1`, `Test_Windows_Upgrade_CI.ps1`):** เพิ่ม `SAM_ATT_ANCESTRY_PROOF_SECRET` ใน `Get-SamAttTestSandboxEnvVarNames`, เพิ่ม `JWT_SECRET` + `SAM_ATT_ANCESTRY_PROOF_SECRET` ใน `$envNamesToTrack` / `$pollutedEnv` และทดสอบ Nested Sandbox Restoration, แยก `Save/Restore-SamAttProcessEnvSnapshot` รอบการสร้าง Proof และ Gate `7m`, และปิด `try/finally` ของ Test 9 **ก่อน** Gate `7l` และ Gate `7m` พร้อม Assert คืนค่า Environment ก่อนเข้า Gate `7l`/`7m`
      - **`P0-03` Proof File Immutability (`Test_Windows_Upgrade_CI.ps1`):** บันทึก SHA-256 ของ `ci_upgrade_ancestry_proof.json` ทันทีหลังสร้างและตรวจ Byte-Exact Parity (`Assert-CiAncestryProofUnchanged`) ครบทุกจุด: หลังสร้าง, ก่อน/หลัง `Stage_Build`, ก่อน/หลัง Test 9, ก่อน/หลัง Gate `7m`, และภายใน `probe_ci103_ps51.ps1` (`-ExpectedProofSha256`) หลัง `7m-08c2` (ยืนยัน `tampered_proof.json` แยกไฟล์) และก่อน `7m-08d`
      - **`P0-04` Safe Case-Level Diagnostics (`releaseSelection.ts`, `cli-stage.ts`, `BootstrapRuntime.ps1`, `Test_Windows_Upgrade_CI.ps1`):** เพิ่ม `[GATE-7M] START/PASS` ครบทุกกรณี (`7m-01..7m-08e`), ส่ง Safe Non-Secret Diagnostics (`signingContextSource`, `explicitEnvFileSupplied`, `envOverridePresent`, `proofFileSha256`, `proofDigest`, `canonicalPayloadDigest`, `installedCommitSha`, `targetCommitSha`, `approvedReleaseId`, `verifierRuntimeSource`, `verifierExitCode`) โดยตรวจยืนยันว่าไม่มีการรั่วไหลของ Secret ใดๆ, เพิ่มเคส `7m-08e` ทดสอบ Conflicting Inherited Env + `NODE_ENV=production` + `SAM_ATT_ENV_PATH`, และเพิ่มชุดทดสอบ **`WIN107-01..WIN107-14`** ครบทั้ง 14 กรณีใน `backend/tests/ci103-provenance-forward-only.test.ts`
12. **Windows CI #108 — Sandbox Ephemeral JWT & Nested Environment Contract Correction (Failed Run `48521121682`, Base Commit `12a9c518200d0dd4897cee7e96a13f1842d2bbbb` — `scripts/Test_Windows_Upgrade_CI.ps1`, `scripts/Test_Sandbox_Contract_Precheck_CI.ps1`, `.github/workflows/ci.yml`, `backend/tests/ci103-provenance-forward-only.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
    - **Root Cause (`[Win CI Upgrade Test 9/9]` `WIN_CI_ASSERTION_FAILED: Sandbox must scrub inherited production MySQL/HOSOffice/Root/signing/omit env vars`):** `New-SamAttIsolatedTestSandbox` (`scripts/BootstrapRuntime.ps1`) ทำงานถูกต้องตามสัญญาโดยแทนที่ `JWT_SECRET` ของเครื่องผลิตด้วย Ephemeral Random 32-byte Hex (`^[a-f0-9]{64}$`) ทั้งใน Sandbox `.env` และ Process Environment (และ Scrub `SAM_ATT_ANCESTRY_PROOF_SECRET`, MySQL, HOSOffice, `SAM_ATT_ROOT`, `npm_config_omit`/`NPM_CONFIG_OMIT` เป็น `$null`) แต่ Assertion ของ Test 9 (`scripts/Test_Windows_Upgrade_CI.ps1:1707` และ `:1722`) กลับตรวจผิดสัญญาว่า `$null -eq $env:JWT_SECRET` ใน Outer Sandbox และตรวจว่า `JWT_SECRET` เป็น `$null` หลังปิด Nested Sandbox (ซึ่งตามสัญญาต้องคืนค่า `$outerSandboxJwt` ของ Outer Sandbox ไม่ใช่ `$null`); **หมายเหตุสำคัญ:** Gate `7l` และ Gate `7m` (`CI #107` HMAC Verification) ยัง `NOT_RUN` ใน CI #108
    - **Fix (`P0-01`..`P0-04`, ไม่แก้ไขโค้ด Production Sandbox ใน `BootstrapRuntime.ps1` และคง CI #107 Security Corrections ครบ 100%):**
      - **`P0-01` & `P0-02` Outer & Nested Ephemeral JWT Contract (`scripts/Test_Windows_Upgrade_CI.ps1`):** แทนที่ Assertion ที่ผิดสัญญาด้วย `Assert-WinCiSandboxEphemeralJwt` ตรวจว่า Outer Sandbox มี `JWT_SECRET` รูปแบบ `^[a-f0-9]{64}$`, แตกต่างจาก Production `JWT_SECRET`, และตรงกับ Sandbox `.env`; ตรวจว่า Nested Sandbox สร้าง Ephemeral `JWT_SECRET` อิสระแตกต่างจากทั้ง `$outerSandboxJwt` และ Production `JWT_SECRET` และตรงกับ Nested `.env`; ตรวจว่าการปิด Nested Sandbox คืนค่า `$outerSandboxJwt` และ `$unitSandbox.SandboxEnv` แม่นยำพร้อมคง `SAM_ATT_ANCESTRY_PROOF_SECRET` เป็น `ABSENT`; ตรวจว่าการปิด Outer Sandbox คืนค่า Caller `JWT_SECRET` & `SAM_ATT_ANCESTRY_PROOF_SECRET` เดิมครบถ้วน; และเพิ่มเคส `9a-1b-absent-signing` ยืนยันว่า Signing Vars ที่เดิมว่างยังคงเป็น `ABSENT` หลังปิด Sandbox
      - **`P0-03` Granular Secret-Safe Diagnostics (`scripts/Test_Windows_Upgrade_CI.ps1`):** แยก Assertion แบบรวมออกเป็น `Assert-WinCiSandboxVarAbsent`, `Assert-WinCiSandboxVarExact`, `Format-WinCiSafeEnvDiagnostic` ที่รายงานเฉพาะ `Case`, `Var`, `Expected`, `Actual` (`ABSENT`/`PRESENT`/`ISOLATED`/`RESTORED`), และ `Match` (`True`/`False`) โดยห้ามพิมพ์ Secret, รหัสผ่าน DB หรือ Hash ใดๆ พร้อมเพิ่ม Marker `[TEST9-SANDBOX] START/PASS` ครบทุกช่วง (`9a-1-outer`, `9a-1-nested`, `9a-1-outer-close`, `9a-1b-absent-signing`, `9a-2-exception-restore`, `9a-3-partial-init-rollback`, `9-final-cleanup`)
      - **`P0-04` Audit, Early Windows PS 5.1 Precheck & `WIN108-01..12` Regression Suite:** ตรวจสอบ Caller ของ `New-SamAttIsolatedTestSandbox` ทั้ง Repository (`Install_Sam_Att.ps1`, `Stage_Build_Sam_Att.ps1`, `Build_Verify_Release_CI.ps1`, `BootstrapRuntime.ps1`, `Test_Windows_Upgrade_CI.ps1`) ยืนยันว่ามีเพียง 2 จุดใน Test 9; เพิ่ม **`scripts/Test_Sandbox_Contract_Precheck_CI.ps1`** (7-bit ASCII, ไร้ BOM, Valid PS 5.1 `ParamBlock`) รันใน `.github/workflows/ci.yml` ทันทีหลังตรวจ Node.js `v26.13.1` และก่อน `npm ci`/Build/Upgrade Harness เพื่อตรวจจับปัญหา Sandbox ภายในไม่กี่วินาทีโดยไม่ข้าม Full Harness; เพิ่ม **`WIN108-01..WIN108-12`** ใน `backend/tests/ci103-provenance-forward-only.test.ts` และ **Subtest 23** ใน `tests/ci/repository-ci-compliance.test.ts`
13. **Regression Suites & Verification Status:**
    - เพิ่ม `backend/tests/hotfix-24-4-production-acceptance.test.ts` (Sections A–D, 10 groups), `backend/tests/bug05-historical-attendance.test.ts` (6 subtests), `backend/tests/bug06-update-center-delivery.test.ts` (9 subtests รวม `WIN105-01..WIN105-05`), `backend/tests/ci103-provenance-forward-only.test.ts` (22 scenarios + `WIN104-01..WIN104-06` + `WIN106-01..WIN106-12` + `WIN107-01..WIN107-14` + **`WIN108-01..WIN108-12`**), `WIN104-07..WIN104-10` + Group W (`WIN105-06..WIN105-11`) ใน `backend/tests/scanner-time-management-hf24.test.ts`, และ **Subtest 23** ใน `tests/ci/repository-ci-compliance.test.ts`
    - **VERIFIED (Linux Container `Node.js v22.23.5`):** Environment A (Source Checkout): `npm test` (**`299/299 PASS`**, 0 fail, 0 skipped), `npm run test:ci` (**`24/24 PASS`**, Subtests `1..23`), `npm run typecheck`, `npm run lint`, `npm run build`; Environment B (Clean Extracted Release ใน `/tmp` ปราศจาก `.git`/`.github`/`Tools`/`tests`/`State` พร้อม Canonical `release-manifest.json`, เชื่อมต่อ `node_modules` ใน Container ออฟไลน์): `typecheck`, `lint`, Full `npm test` (**`299/299 PASS`**, 0 fail, 0 skipped), `npm run build`, และ `ScannerTimeCli.manifest.json` Byte-Exact (`0` CR, `0` BOM); 41 `.ps1` 100% 7-bit ASCII / Zero BOM, `package.json` `"version": "2.0.0"`, `approved-releases.json` (`autoUpdate: false`, `approvedReleases: []`), `database/migrations/001–007` คงเดิม, และ `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`)
    - **`NOT_RUN` / `NOT_VERIFIED` บน Linux Container:** Git Push / Live GitHub Actions Run, การรันจริงของ `scripts/Test_Sandbox_Contract_Precheck_CI.ps1` บน Windows PowerShell 5.1, `Test_Windows_Upgrade_CI.ps1` Test 9 / Gate `7l` / Gate `7m` (`CI #107` HMAC Verification และ `CI #108` Sandbox Contract บน Windows จริง), Module 04/05, Node.js `v26.13.1`, `.NET 10 win-x86`, Windows Server 2025 (`10.2.0.23`), MySQL `10.1.0.201`, 3/3 Consecutive Windows CI Runs, และเครื่องสแกน FK623 จริง (`192.168.111.163–165`)

---

## [v2.1.37 — HOTFIX #24 FINAL CONSOLIDATION — MODULE 05 NATIVE EXIT CODE CONTRACT ALIGNMENT (CI #100)] — 2026-12-09

แก้ไขข้อขัดแย้งของสัญญา Exit Code ใน Module 05 หลัง **CI #100** (`2b8421f1fd93c348a38609618a66318cebdad1a5`) ผ่านครบทั้ง Clean Extracted Release Artifact Parity Gate, `npm ci`, `typecheck`, `lint`, Production Build, ชุดทดสอบแอปพลิเคชัน **`259/259 PASS`**, `Group A–V`, Module 04, และ Module 05 Tests `1`–`5` กับ `Test 6a` แล้วไปชน Assertion เก่าจากยุค **CI #95** ที่ `scripts/Build_Verify_Release_CI.ps1:898` (`Test6b_MissingScannerSyncCliDllContract`):

1. **Confirmed CI #100 Root Cause (`scripts/ReleaseIdentity.ps1`, `Rollback_Sam_Att.ps1`, `scripts/Build_Verify_Release_CI.ps1:897-898`):**
   - ใน **CI #95** (`Test 6b`, `Test 7`, `Test 8b`, `Test 9`) ฟังก์ชัน `Get-SamAttAppliedDatabaseMigrations` (`scripts/ReleaseIdentity.ps1`) เรียก `cli-preflight.ts --json` ต่อ `Config\.env` ใน CI Sandbox ที่ไม่มี MySQL จริง ซึ่งคืน Exit Code `1` แล้วรั่วไหลออกมายัง `$global:LASTEXITCODE` ก่อนที่ `Rollback_Sam_Att.ps1:234` จะโยนข้อยกเว้น `ROLLBACK_SCANNER_ARTIFACT_TAMPERED` ทำให้ `Test6b`/`Test7`/`Test8b`/`Test9` ใน `Build_Verify_Release_CI.ps1` คาดหวังค่า `PostInvokeLastExit = 1`
   - เมื่อ `P0-06` เพิ่ม `$global:LASTEXITCODE = 0` ใน `finally` ของ `Get-SamAttAppliedDatabaseMigrations` เพื่อหยุดการรั่วไหลของ Optional Fallback Probe คำสั่ง In-Process PowerShell `throw "ROLLBACK_SCANNER_ARTIFACT_TAMPERED: ..."` (ซึ่งไม่ได้เปลี่ยน `$global:LASTEXITCODE`) จึงคืนค่า `ThrewException = True`, `PostInvokeLastExit = 0`, และ `PostAssertLastExit = 0` ตามที่ควรเป็น ทำให้ Assertion เก่า `$trace6b.PostInvokeLastExit -ne 1` ปฏิเสธผลลัพธ์ที่ถูกต้อง
2. **Exact Fix & 5-Layer Exit/Error Contract Alignment (`scripts/ReleaseIdentity.ps1`, `scripts/Build_Verify_Release_CI.ps1`, `tests/ci/repository-ci-compliance.test.ts`, `backend/tests/scanner-time-management-hf24.test.ts`):**
   - **แยก 5 สถานะอย่างชัดเจน:** (1) Native Child Exit Code (`cli-preflight.ts`), (2) Optional Offline DB Probe Exit (`PreflightProbeExecuted` / `PreflightProbeExitCode` ที่เก็บบันทึกแยกภายใน `Get-SamAttAppliedDatabaseMigrations` ก่อนรีเซ็ต `$global:LASTEXITCODE = 0` ใน `finally`), (3) PowerShell Terminating Exception (`ROLLBACK_SCANNER_ARTIFACT_TAMPERED`), (4) Caller-Visible `$LASTEXITCODE`, และ (5) Final CI Exit Code
   - เพิ่ม **`OptionalOfflineDbProbeContract`** (ตรวจ `Source=OFFLINE_SANDBOX_DISK_MIGRATIONS`, `PreflightProbeExecuted=$true`, `PreflightProbeExitCode=1`, Caller `$LASTEXITCODE=0`), **`MandatoryDbProbeFailClosedContract`** (ไม่ระบุ `-AllowFallbackToDiskWhenOfflineSandbox` ต้อง Fail-Closed ด้วย `ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED` พร้อม `PreflightProbeExitCode=1`), ปรับ **`Test6b` / `Test7` / `Test8b` / `Test9`** ให้ตรวจ `ThrewException -eq $true -and PostInvokeLastExit -eq 0 -and PostAssertLastExit -eq 0`, เพิ่ม **`Test9b_OutOfProcessChildRollbackExitNonZero`** (รัน `powershell.exe -File Rollback_Sam_Att.ps1` แบบ Out-of-Process แล้วยืนยัน OS `ExitCode -ne 0`), เพิ่ม **`-AllowedPostInvokeExitCodes`** และ **`M05-ST09` / `M05-ST10`** ใน Self-Test Matrix, รวมถึง **`HF24P0-15..HF24P0-17`** (`Group V`) และ **CI Subtest 22**
   - **Verification Status:** `npm test` (รวม bounded `cli-preflight.ts --json` exit `1`/`0`), `npm run test:ci` (`Subtests 1..22`), Typecheck/Lint/Build, Clean Extracted Parity (Linux `Node.js v22.23.5`), และ `ScannerSyncCli.exe` SHA-256 ผ่านครบ (**VERIFIED**); การรันจริงบน Windows PowerShell 5.1 (`Test6b`, `Test9b`, `M05-ST01..10`) และ 3/3 Consecutive Clean GitHub Actions CI Runs ยังระบุ **`NOT_RUN` / `NOT_VERIFIED`** บน Linux Container

---

## [v2.1.36 — HOTFIX #24 FINAL CONSOLIDATION: Production Staging Parity, Deterministic Testing & Deployment Reliability (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-09

แก้ไขรากเหง้าของปัญหาที่ชุด Release Artifact ซึ่งผ่าน **CI #99** เกิดความล้มเหลวระหว่างการจำลองติดตั้งจริงบน Windows Server 2025 Standard Evaluation (`252/257 PASS`, `5` รายการล้มเหลวและหยุดการทำงานก่อนสลับ Production ได้อย่างปลอดภัย โดย Active App/Database ไม่ถูกเปลี่ยนแปลงและ Lifecycle Lock ถูกปล่อยเรียบร้อย) ครอบคลุมครบ **`P0-01`..`P0-06`**:

1. **`P0-01` — Clean Extracted Release Parity (`backend/tests/scanner-time-management-hf24.test.ts`, `backend/tests/p0-windows-upgrade-remediation.test.ts`, `backend/tests/sam-dev-v12-compliance.test.ts`, `scripts/Build_Verify_Release_CI.ps1`):**
   - **Root Cause:** (1) `HF2431-40` ใช้ค่า Commit จาก Git Checkout (`41d33978...`) แทน `release-manifest.json` เมื่อทำงานภายใน Release ZIP หรือสภาพแวดล้อม Staging ที่ไม่มี `.git`; (2) การตรวจสอบ `UNSAFE_TEST_ENV_PATH` ใน `p0-windows-upgrade-remediation.test.ts` (`path.resolve('D:\\WebApps\\Sam_Att\\Config\\.env')` บน POSIX) และ `sam-dev-v12-compliance.test.ts` (`path.resolve(process.cwd(), 'unsafe_non_tmpdir.env')`) ล้มเหลวเมื่อ `cwd` อยู่ภายในโฟลเดอร์ชั่วคราว `os.tmpdir()` ของ Extracted Parity Gate
   - **Fix:** อัปเดต `HF2431-40` ให้ตรวจสอบ `readReleaseManifest(repoRoot)` เมื่อมี `release-manifest.json` ควบคู่กับการตรวจ Snapshot มรดก (`LEGACY_PRE_SCANNER_TIME`), Fixture แยกส่วน, และ Fail-Closed เมื่อ `sourceCommitSha` ไม่ตรง; เปลี่ยนการทดสอบ `UNSAFE_TEST_ENV_PATH` ทั้งสองจุดให้ใช้พาธอ้างอิงจาก Root นอก `os.tmpdir()` (`sam_att_unsafe_non_tmpdir_probe`); และเพิ่ม **Extracted Release Artifact Parity Gate** (`$cleanParityApp`) ใน `scripts/Build_Verify_Release_CI.ps1` เพื่อรัน `npm ci --include=dev`, `npm run typecheck`, `npm run lint`, `npm test`, และ `npm run build` (`NODE_ENV=production`) ภายใน Release ZIP ที่ไม่มี `.git`/`.github`/`Tools`/`tests` ก่อนอัปโหลด Artifact
2. **`P0-02` — HTTP Keep-Alive & `ECONNRESET` Immunity (`backend/tests/update-center-loop-protection.test.ts`, `backend/tests/github-update-center.test.ts`):**
   - ย้ายชุดทดสอบ HTTP ใน `update-center-loop-protection.test.ts` (Part B) และ `github-update-center.test.ts` ทั้งหมดมาใช้ `startIsolatedTestServer(app)` (`backend/tests/helpers/httpTestServer.ts` ซึ่งปิด Keep-Alive และจัดการ Socket/Connection Teardown แบบ Deterministic) ยกเลิก `app.listen(0)` และ raw `fetch` เพื่อกำจัด Socket Reset race (`TypeError: fetch failed` / `ECONNRESET`) พร้อมเพิ่ม Stress Test ยิงพร้อมกัน 10 คำขอ + ต่อเนื่อง 25 คำขอโดยคงการส่งต่อข้อผิดพลาด Transport จริงไม่ซ่อน Failure
3. **`P0-03` — Deterministic Update Center Clock (`backend/src/modules/deployment/githubUpdateCenter.ts`, `backend/tests/update-center-loop-protection.test.ts`):**
   - เพิ่ม `getGitHubUpdateNowMs()` และ Hook สำหรับทดสอบที่จำกัดสิทธิ์เฉพาะ Sandbox (`setGitHubUpdateClockForTests`, ปฏิเสธด้วย `GITHUB_UPDATE_TEST_HOOK_FORBIDDEN_IN_PRODUCTION` เมื่อทำงานใน Production Runtime) แทนการใช้ Real-Time `Date.now()` ในการคำนวณ TTL / Rate-Limit Cooldown และเปลี่ยนการทดสอบ `Backend 10`, `Backend 11, 12 & 13` ให้ตรวจขอบเขตเวลาแบบแม่นยำ (`-1ms` ก่อนหมดอายุ, จุดตัด `+1ms`, และการฟื้นตัวหลังหมด Cooldown) โดยไม่พึ่ง `setTimeout`
4. **`P0-04` — Bounded CLI Pool Shutdown (`backend/src/database/cli-migrate.ts`, `backend/src/database/cli-preflight.ts`):**
   - ปรับโครงสร้าง `cli-migrate.ts` เป็น `runCli(): Promise<number>` ภายใต้ `try / catch / finally { await closeDatabaseConnections(); }` พร้อมกำหนด `process.exitCode = exitCode` ให้ตรงแนวทางเดียวกับ `cli-preflight.ts` เพื่อปิด Connection Pool ครบทุกเส้นทาง (`REAL`, `DEMO`, `--check-only`, `--verify-schema`, `--reconcile`, และกรณี Error) และยืนยันผ่าน Child Process แบบมี Timeout (`10,000 ms`) บน SQLite Sandbox แล้วเสร็จทันทีโดยไม่ค้าง Event Loop
5. **`P0-05` & `P0-06` — Windows PowerShell 5.1 Pre-Activation Abort Diagnostics & `LASTEXITCODE` Isolation (`scripts/Stage_Build_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Update.ps1`, `Update_Sam_Att.ps1`, `PowerShell/Update_Sam_Att.ps1`, `scripts/ReleaseIdentity.ps1`, `HealthCheck_Sam_Att.ps1`, `Install_Sam_Att.ps1`):**
   - เพิ่มการสรุปสถานะการหยุดล่วงหน้าแบบชัดเจน (`[SUMMARY] Outcome=STAGING_ABORTED`, `Outcome=PRE_ACTIVATION_ABORTED`, `Outcome=ACTIVATION_FAILED_ROLLED_BACK`) โดยยัง Rethrow ข้อผิดพลาดเดิมเพื่อให้ `STAGING_TEST_FAILED` และ Gate ความปลอดภัยทำงานครบถ้วน; ป้องกันการอ่าน `$LASTEXITCODE` ภายใต้ `Set-StrictMode -Version Latest` ด้วย `Test-Path -LiteralPath variable:\LASTEXITCODE`; และรีเซ็ต `$global:LASTEXITCODE = 0` ใน `finally` หลัง Optional Fallback Probe (`git` / `cli-preflight.ts`) พร้อมปฏิบัติตามกฎ PowerShell 5.1 (`[object[]]` ใน `Build_Verify_Release_CI.ps1`) และเพิ่ม **Group V (`HF24P0-01`..`HF24P0-14`)**, **Update Center Scenarios 19–20**, และ **CI Subtest 21**
6. **สรุปผลการตรวจสอบตามความจริง (Workspace Linux `Node.js v22.23.5`):**
   - **VERIFIED:** `npm test`, `npm test` + `typecheck` + `lint` + `vite build` รันจริงใน Clean `.git`-free Extracted Release Bundle ชั่วคราวใน `/tmp` (มี `release-manifest.json`, ไม่มี `.git`/`.github`/`Tools`/`tests`), `npm run test:ci`, `cli-migrate.ts` Bounded Child-Process Exit Checks, และ `ScannerReader/ScannerSyncCli.exe` SHA-256 (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) + `NO_STATE_DIR`
   - **`NOT_RUN` / `NOT_VERIFIED` บน Linux Container:** การรันจริงบน Windows PowerShell 5.1, Node.js `v26.13.1`, `.NET 10 win-x86`, 3/3 Consecutive Clean GitHub Actions CI Runs + Uploaded Artifacts, และการทดสอบจริงบนเครื่องแม่ข่ายโรงพยาบาลสามชุก / เครื่องสแกน FK623

---

## [v2.1.35 — HOTFIX #24 FINAL CONSOLIDATION — WORKFLOW SIZE LIMIT FIX (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

แก้ไขปัญหา GitHub Actions ปฏิเสธไฟล์ `.github/workflows/ci.yml` ก่อนสร้าง Runner Job ใน **CI #98** (`583131aff5373102189550b9ed08adcc623a649e`: `Invalid workflow file (Line: 1826, Col: 14): Exceeded max expression length 21000`) โดยแยกบล็อก PowerShell ของ Release Packaging, Module 04 และ Module 05 ออกเป็นสคริปต์ภายนอก `scripts/Build_Verify_Release_CI.ps1` พร้อมตรวจความสอดคล้องของ JSON Schema จริง:

1. **Confirmed CI #98 Root Cause & External Script Extraction (`.github/workflows/ci.yml:1825`, `scripts/Build_Verify_Release_CI.ps1`):**
   - เมื่อมีนิพจน์ `${{ ... }}` (เช่น `'${{ runner.temp }}'`) ปรากฏอยู่ในบล็อก `run: |` ของ GitHub Actions ตัวแปล Workflow ของ GitHub จะแปลงสตริงทั้งบล็อกเป็นนิพจน์เดียวซึ่งมีขีดจำกัดความยาวสูงสุดไม่เกิน `21,000` ตัวอักษร แต่บล็อก Release Packaging + Module 04 + Module 05 เดิมมีความยาวประมาณ `84,000` ตัวอักษร
   - แยกบล็อกดังกล่าวออกเป็น **`scripts/Build_Verify_Release_CI.ps1`** โดยคงลำดับการทำงาน ตัวแปร การตรวจสอบ Fixture การทำ Cleanup การจัดการข้อผิดพลาด การแยก `LASTEXITCODE` (`Invoke-Module05ExpectedNegativeAction` และ `M05-ST01..M05-ST08`) และ `$bundleRoot = Join-Path $env:RUNNER_TEMP "sam_att_ci_release_bundle"` ไว้ครบถ้วน 100%
   - แทนที่บล็อกใน `.github/workflows/ci.yml` ด้วยการเรียก `& .\scripts\Build_Verify_Release_CI.ps1 -WorkspaceRoot $PWD.Path -RunnerTempDir $env:SAM_ATT_GHA_RUNNER_TEMP -CommitSha $env:SAM_ATT_GHA_COMMIT_SHA` โดยส่งค่า `${{ runner.temp }}` และ `${{ github.sha }}` ผ่าน `env:` ของขั้นตอน ทำให้ไม่มีนิพจน์ `${{ ... }}` ตกค้างใน `scripts/Build_Verify_Release_CI.ps1` และนิพจน์ทุกจุดใน `.github/workflows/ci.yml` มีความยาวสูงสุดเพียง 35 ตัวอักษร (ต่ำกว่าขีดจำกัด 21,000 ตัวอักษร)
2. **Actual JSON Schema Alignment & Workflow Expression Length Validator (`scripts/Build_Verify_Release_CI.ps1`, `scripts/Test_Workflow_PowerShell_Ast.ps1`, `tests/ci/repository-ci-compliance.test.ts`):**
   - ปรับการตรวจสอบ `ScannerTimeCli.manifest.json` และ `build-provenance.json` หลัง Cleanup ใน `scripts/Build_Verify_Release_CI.ps1` ให้ตรงกับ Schema ที่สร้างจริงโดย `scripts/Generate_ScannerTimeCli_Manifest.ps1` (`runtimeArtifacts`, `nativeSdkDependencies`, `buildProvenance.sourceCommitSha`, `releasePackageFileName`, `releasePackageSha256`, `sourceCommitSha`, `artifactFiles`, `nativeSdkFiles`) โดยไม่สร้างฟิลด์สมมติ (`$finalManObj.files`)
   - เพิ่มการตรวจสอบขีดจำกัดความยาวนิพจน์ GitHub Actions (`21,000` ตัวอักษร) และการตรวจ AST ของ `scripts/Build_Verify_Release_CI.ps1` ใน `scripts/Test_Workflow_PowerShell_Ast.ps1`, `scripts/BootstrapRuntime.ps1` และ `tests/ci/repository-ci-compliance.test.ts` (`Subtest 20`)
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **257/257**, `scanner-time-management-hf24.test.ts` **22/22** (`Group A..U`), `npm run test:ci` **21/21** (`Subtests 1..20`), `NO_STATE_DIR`; ส่วนการรันและอัปโหลด `sam-att-v2-win-x86-release-bundle` จริงบน Windows PowerShell 5.1 (`windows-latest`), `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` และ 3/3 GitHub Actions CI Runs ยังระบุสถานะ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.34 — HOTFIX #24 FINAL CONSOLIDATION — ARTIFACT PATH ALIGNMENT (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

ปรับตำแหน่งโฟลเดอร์ส่งออกชุดไฟล์ Release Bundle ใน `.github/workflows/ci.yml` ให้ตรงกับ `${{ runner.temp }}` ของ `actions/upload-artifact@v4` หลังจาก **CI #97** (`6f402a4c83c23f54d4b6584db035dca6c3218ba0`) ยืนยันว่าชุดทดสอบแอปพลิเคชันทั้งหมด, Windows Upgrade Harness, Module 04, Module 05, การแยก Exit Code และการตรวจ Completion Boundary ผ่านครบ 100% (`exit 0`) และติดเฉพาะขั้นตอนอัปโหลด Artifact เนื่องจากไม่พบไฟล์ใน `${{ runner.temp }}\sam_att_ci_release_bundle\*`:

1. **Confirmed CI #97 Root Cause & Artifact Path Alignment (`.github/workflows/ci.yml:1837`):**
   - บน GitHub Actions `windows-latest` ตัวแปร `$env:TEMP` ชี้ไปยัง `C:\Users\runneradmin\AppData\Local\Temp` ในขณะที่ `${{ runner.temp }}` (`$env:RUNNER_TEMP`) ชี้ไปยัง `D:\a\_temp`
   - เปลี่ยน `$bundleRoot` จาก `Join-Path $env:TEMP "sam_att_ci_release_bundle"` เป็น `Join-Path $env:RUNNER_TEMP "sam_att_ci_release_bundle"` พร้อมตรวจสอบว่า `$env:RUNNER_TEMP` ถูกกำหนดค่า มีโฟลเดอร์อยู่จริง และตรงกับ `${{ runner.temp }}`
2. **Post-Cleanup 4-Artifact Existence, Size & Recalculated SHA-256 Verification (`.github/workflows/ci.yml`):**
   - หลังลบโฟลเดอร์ทดสอบชั่วคราว (`$stageBundleApp`, `$cleanExtractDir`, `$hf20UpgradeTestRoot`, `$rbTestRoot`) และก่อนจบขั้นตอน (`exit 0`) ตรวจสอบว่าไฟล์ทั้ง 4 รายการ (`sam-att-2.0.0-<shortSha>-win-x86.zip`, `.zip.sha256`, `build-provenance.json`, `ScannerTimeCli.manifest.json`) ยังคงอยู่ใน `$bundleRoot`, มีขนาดมากกว่า 0 ไบต์, คำนวณ SHA-256 ของไฟล์ ZIP ซ้ำและตรวจเทียบกับไฟล์ `.sha256` และ `build-provenance.json` (`releasePackageFileName`, `releasePackageSha256`) พร้อมพิมพ์โฟลเดอร์แบบเต็ม (Absolute Path), ชื่อไฟล์, ขนาดไฟล์ และค่า SHA-256 ก่อนส่งต่อให้ `actions/upload-artifact@v4` (คง `if-no-files-found: error` ไว้ครบถ้วน)
   - **Strict Scope Freeze:** แก้ไขเฉพาะตำแหน่งโฟลเดอร์ส่งออก Artifact และการตรวจสอบความสมบูรณ์ของไฟล์ทั้ง 4 ก่อนอัปโหลดเท่านั้น ไม่แก้ไขโค้ดแอปพลิเคชัน, ไบนารี Scanner, ฐานข้อมูล, Backup/Rollback, Module 04, Module 05 หรือ Test Assertions เดิม
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **257/257**, `scanner-time-management-hf24.test.ts` **22/22** (`Group A..U`), `npm run test:ci` **21/21** (`Subtests 1..20`), `NO_STATE_DIR`; ส่วนการรันและอัปโหลด `sam-att-v2-win-x86-release-bundle` จริงบน Windows PowerShell 5.1 (`windows-latest`), `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` และ 3/3 GitHub Actions CI Runs ยังระบุสถานะ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.33 — HOTFIX #24 FINAL CONSOLIDATION — TEST ASSERTION ALIGNMENT (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

ปรับข้อความตรวจยืนยันผลการทดสอบทางลบใน Module 05 (`Test9_MissingModernManifestNoDowngrade`) ให้ตรงตามสัญญาข้อผิดพลาดจริงของโค้ด Production หลังจาก **CI #96** (`a9f55c5d73359da90e6f708c392a00a313823908`) ยืนยันว่า `IncompleteFixturePreflight`, `Test 6a`, `Test 6b`, `Test 7`, `Test 8a`, และ `Test 8b` ผ่าน `Invoke-Module05ExpectedNegativeAction` และรีเซ็ต `PostAssertLastExit=0` ได้ถูกต้องทั้งหมด และ `Test 9` บล็อกการขาดหายของ `ScannerTimeCli.manifest.json` ด้วย `ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing ScannerTimeCli.manifest.json in '...'` ตามที่ออกแบบไว้ แต่ติดที่ `MODULE05_NEG_WRONG_ERROR_REASON (Test9_MissingModernManifestNoDowngrade)`:

1. **Confirmed CI #96 Root Cause & Test 9 Assertion Fix (`.github/workflows/ci.yml:2678`, `scripts/BootstrapRuntime.ps1:421`):**
   - ใน `scripts/BootstrapRuntime.ps1:421` ฟังก์ชัน `Assert-SamAttScannerTimeCliIntegrity` ตรวจสอบการมีอยู่ของไฟล์ Manifest ก่อนวนลูปไฟล์ย่อย และโยนข้อความ `${FailureCode}: Missing ScannerTimeCli.manifest.json in '$scannerReaderDir'.` (ไม่ได้ใช้รูปแบบ `Missing scanner artifact '...'` ของบรรทัด `497`)
   - ปรับ `-ExpectedErrorReason` ของ `Test9_MissingModernManifestNoDowngrade` ใน `.github/workflows/ci.yml` เป็น `"Missing ScannerTimeCli\.manifest\.json in '"` พร้อม `-ExpectedErrorCode "ROLLBACK_SCANNER_ARTIFACT_TAMPERED"` และ `-AdditionalErrorPatterns @("ScannerReader")` โดยคงการตรวจ Anti-Downgrade (`SCANNER_TIME_CAPABLE`), การไม่แก้ไขโฟลเดอร์ `App` ที่ทำงานอยู่ (`-VerifyActiveAppUnchanged`), การปกป้องทรัพยากรสำคัญ, การลบโฟลเดอร์ทดสอบชั่วคราว และ `PostInvokeLastExit -eq 1` -> `PostAssertLastExit -eq 0` ไว้ครบถ้วน
2. **Full Module 05 Error Reason Contract Audit & Cross-Verification (`.github/workflows/ci.yml`, `tests/ci/repository-ci-compliance.test.ts`):**
   - ตรวจสอบและปรับ `-ExpectedErrorReason` ของทั้ง 7 สถานการณ์ทางลบใน Module 05 (`IncompleteFixturePreflight`, `Test 6a`, `Test 6b`, `Test 7`, `Test 8a`, `Test 8b`, `Test 9`) ให้ตรงกับประโยค `throw` จริงใน `scripts/BootstrapRuntime.ps1` (`:421`, `:497`, `:509`) และ `scripts/ReleaseIdentity.ps1` (`:509`, `:529`) และเพิ่มการตรวจเทียบข้ามไฟล์ใน **Subtest 20** ของ `tests/ci/repository-ci-compliance.test.ts`
   - **Strict Scope Freeze:** แก้ไขเฉพาะ Test Assertion เท่านั้น ไม่แก้ไขโค้ด Production Rollback, ไบนารี Scanner, โครงสร้างฐานข้อมูล หรือลดทอนการตรวจความปลอดภัยและ `LASTEXITCODE`
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **257/257**, `scanner-time-management-hf24.test.ts` **22/22** (`Group A..U`), `npm run test:ci` **21/21** (`Subtests 1..20`), `NO_STATE_DIR`; ส่วนการรันจริงของ Module 05 + `M05-ST01..M05-ST08` บน Windows PowerShell 5.1 (`windows-latest`), `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` และ 3/3 GitHub Actions CI Runs ยังระบุสถานะ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.32 — HOTFIX #24 FINAL CONSOLIDATION — MODULE 05 EXIT CODE ISOLATION (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

แก้ไขปัญหา `MODULE0405_UNEXPECTED_LASTEXITCODE: Unexpected non-zero LASTEXITCODE (1) at completion boundary` หลังจาก **CI #95** (`968a1bdb40a5d7e37abce8aa7358077dbdda71f6`) ยืนยันผล PASS ครบทั้ง Authoritative Release ZIP & Clean Extraction, Module 04 SID-based ACL Provisioning, ไฟล์ Scanner Runtime ทั้ง 25 ไฟล์, Legacy Rollback (23 ไฟล์), Modern Rollback (28 ไฟล์), Fresh PowerShell 5.1 Extracted Bundle Rollback, Module 05 Tests 1–12, พฤติกรรม Fail-Closed เมื่อไฟล์ Scanner หายหรือถูกแก้ไข, การป้องกัน Anti-Downgrade และการคงสภาพโฟลเดอร์ `App` และทรัพยากรที่ต้องปกป้อง:

1. **Confirmed CI #95 Root Cause (`Rollback_Sam_Att.ps1:215` -> `scripts/ReleaseIdentity.ps1:1435` -> `.github/workflows/ci.yml:2614`):**
   - ใน Module 05 มีการสร้างไฟล์ `$rbEnvFile = Join-Path $rbCfg ".env"` (`$rbTestRoot\Config\.env`) เพื่อทดสอบการปกป้องทรัพยากรใน `Test 11`
   - เมื่อ `Rollback_Sam_Att.ps1` ทำงานถึงบรรทัด `215` (`Get-SamAttAppliedDatabaseMigrations`) และพบไฟล์ `Config\.env` บนดิสก์ ฟังก์ชันใน `scripts/ReleaseIdentity.ps1:1429-1435` จะเรียก `& $nodeCmd.Source --import tsx backend\src\database\cli-preflight.ts --json 2>$null` ซึ่งคืนค่า Exit Code `1` (`$global:LASTEXITCODE = 1`) เนื่องจากไม่มีเซิร์ฟเวอร์ MySQL จริงใน Sandbox ของ CI ก่อนที่จะตกลงมาใช้ `OFFLINE_SANDBOX_DISK_MIGRATIONS`
   - ในการทดสอบทางลบ **`Test 6b`, `Test 7`, `Test 8b` และ `Test 9`** ขั้นตอน `Test-SnapshotIntegrityBeforeStop` (บรรทัด `203`) ผ่านเพราะ `Update-Module05SnapshotManifestAfterTamper` ลงนาม `backup-manifest.json` ใหม่ ทำให้สคริปต์รันผ่านบรรทัด `215` (ตั้งค่า `$global:LASTEXITCODE = 1`) แล้วจึงโยนข้อยกเว้น `ROLLBACK_SCANNER_ARTIFACT_TAMPERED` ที่บรรทัด `234` (`Assert-SamAttScannerTimeCliIntegrity`) ก่อนจะไปถึง `Invoke-SamAttRobocopyMirror` (บรรทัด `308` ซึ่งรีเซ็ต `$global:LASTEXITCODE = 0`) และเนื่องจาก **`Test 9`** เป็นการทดสอบ Rollback ตัวสุดท้ายก่อนถึงบรรทัด `2614` ค่า `$global:LASTEXITCODE = 1` จึงค้างอยู่จนชน `MODULE0405_UNEXPECTED_LASTEXITCODE`
2. **Reuse Consolidation Pattern (`Invoke-Module05ExpectedNegativeAction`) & Full Module 05 Instrumentation (`.github/workflows/ci.yml`):**
   - เพิ่ม **`Invoke-Module05ExpectedNegativeAction`** และ `$module05NegativeTrace` ครอบทุกสถานการณ์ทางลบทั้ง 7 จุดใน Module 05 (`IncompleteFixturePreflight`, `Test6a_MissingScannerSyncCliDllDisk`, `Test6b_MissingScannerSyncCliDllContract`, `Test7_MissingScannerTimeCliDll`, `Test8a_TamperedScannerTimeCliExe`, `Test8b_TamperedScannerSyncCliDll`, `Test9_MissingModernManifestNoDowngrade`) พร้อมตรวจ `New-Module05IsolatedSnapshotCopy` ห้ามมี `PreLastExit != 0` ค้างก่อนคัดลอก (`MODULE05_SNAPSHOT_COPY_DIRTY_PRE_EXIT`)
   - บันทึก `PreLastExit`, `ChildExit`, `PostInvokeLastExit`, `ExpectedErrorCode`, `ExpectedErrorReason`, `PostAssertLastExit`, และ `CleanupResult` โดยรีเซ็ต `$global:LASTEXITCODE = 0` เฉพาะ **หลังจาก** เงื่อนไขทั้ง 7 ข้อผ่านครบถ้วน: (1) เกิดความล้มเหลวตามที่คาดหวังจริง, (2) ตรงตามรหัสและสาเหตุข้อผิดพลาดที่ระบุ, (3) ปฏิเสธกรณีสำเร็จโดยไม่คาดคิด, (4) ส่งต่อความล้มเหลวที่ไม่ตรงตามคาด, (5) ไฟล์ในโฟลเดอร์ `App` ที่ทำงานอยู่ไม่เปลี่ยนแปลง, (6) ทรัพยากรที่ปกป้อง (`Config/.env`, `Certs`, Database Sentinel, `State\scanner_locks`) ไม่เปลี่ยนแปลง, และ (7) การลบโฟลเดอร์ทดสอบชั่วคราวสำเร็จครบถ้วน
3. **Mandatory Windows PowerShell 5.1 Self-Test Matrix (`M05-ST01`..`M05-ST08`) & Strict Scope Freeze:**
   - เพิ่มชุดทดสอบ **`M05-ST01`..`M05-ST08`** ใน Module 05 (`.github/workflows/ci.yml`) ตรวจสอบครบทั้ง 8 กรณี: (`M05-ST01`) สำเร็จโดยไม่คาดคิดต้องล้มเหลว, (`M05-ST02`) รหัสข้อผิดพลาดผิดต้องล้มเหลวและคง `LASTEXITCODE=1`, (`M05-ST03`) สาเหตุข้อผิดพลาดผิดต้องล้มเหลวและคง `LASTEXITCODE=1`, (`M05-ST04`) คำสั่ง Native คืนค่าล้มเหลวโดยไม่คาดคิดต้องล้มเหลว, (`M05-ST05`) ทรัพยากรที่ปกป้องหรือ `App` ถูกแก้ไขต้องล้มเหลวและคง `LASTEXITCODE=1`, (`M05-ST06`) Cleanup ล้มเหลวต้องล้มเหลวและคง `LASTEXITCODE=1`, (`M05-ST07`) ผ่านครบทุกข้อต้องจบด้วย `LASTEXITCODE=0`, และ (`M05-ST08`) ทดสอบบน Fresh `powershell.exe -NoProfile` ว่า `LASTEXITCODE=1` ที่ไม่ถูกจัดการยังถูกจับด้วย `MODULE0405_UNEXPECTED_LASTEXITCODE`
   - เพิ่ม **Subtest 20** ใน `tests/ci/repository-ci-compliance.test.ts` และ **`HF24MOD05-05..06`** ใน `backend/tests/scanner-time-management-hf24.test.ts`
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **257/257**, `scanner-time-management-hf24.test.ts` **22/22** (`Group A..U`), `npm run test:ci` **21/21** (`Subtests 1..20`), `NO_STATE_DIR`; ส่วนการรันจริงของ Module 05 + `M05-ST01..M05-ST08` บน Windows PowerShell 5.1 (`windows-latest`), `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` และ 3/3 GitHub Actions CI Runs ยังระบุสถานะ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.31 — HOTFIX #24 FINAL CONSOLIDATION — MODULE 05 ROLLBACK FIXTURE COMPLETENESS & DEPENDENCY LOCKFILE SYNC (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

แก้ไขความสมบูรณ์ของชุดข้อมูลทดสอบ Rollback ใน Module 05 หลังจาก **CI #93** (`fa7d2f435798f658f1d7d5883f6543702333a4bf` — ซิงค์ `package-lock.json` สำหรับ `yaml@2.9.1`) และ **CI #94** (`5fcd59f1200a3f8b698027cf0067bb163a451593`) ยืนยันผล PASS ครบทั้ง Workflow PowerShell AST Validation, `npm ci`, `ScannerTimeCli` x86 Build & Smoke Tests, Application Regression Tests, Windows Upgrade Harness `9/9`, Consolidation Gate `7l`, Authoritative Release ZIP Creation & Clean Extraction, Module 04 Scanner State / SID-based ACL / Service Identity Verification, Historical Static Checkout Verification และ Legacy Application-Only Rollback แต่ล้มเหลวใน **Module 05 Modern `SCANNER_TIME_CAPABLE` Rollback** ที่ `scripts/BootstrapRuntime.ps1:497` (`ROLLBACK_SCANNER_ARTIFACT_TAMPERED: Missing scanner artifact 'ScannerSyncCli.dll'`):

1. **Confirmed CI #93 Dependency Lockfile Sync (`package-lock.json`):**
   - ซิงค์ `package-lock.json` ให้ตรงกับ `package.json` (`"yaml": "^2.9.1"`) ด้วย `npm@11.20.0 install --package-lock-only` และตรวจสอบด้วย `npm ci` โดยเพิ่มเฉพาะ `yaml@2.9.1` พร้อม URL และ SHA-512 Integrity โดยไม่เปลี่ยนแปลง Dependency อื่น
2. **Confirmed CI #94 Module 05 Rollback Fixture Completeness & Mandatory Preflight (`.github/workflows/ci.yml`):**
   - กำหนดรายการไฟล์ Scanner Runtime ที่ต้องมีอย่างชัดเจนโดยคัดลอกจาก `$cleanExtractDir\ScannerReader` ที่ผ่านการตรวจสอบแล้ว:
     - `$requiredScannerSyncRuntimeFiles` (7 ไฟล์: `ScannerSyncCli.exe`, `ScannerSyncCli.dll`, `ScannerSyncCli.deps.json`, `ScannerSyncCli.runtimeconfig.json`, `MySqlConnector.dll`, `Microsoft.Extensions.DependencyInjection.Abstractions.dll`, `Microsoft.Extensions.Logging.Abstractions.dll`)
     - `$requiredScannerNativeSdkFiles` (13 ไฟล์: `FK623Attend.dll`, `FKAttend.dll`, `FKPwdEncDec.dll`, `FKViaDev.dll`, `LFWViaDev.dll`, `FpDataConv.dll`, `FaceDataConv.dll`, `UniversalOfflineSDK.dll`, `Interop.RealSvrOcxTcpLib.dll`, `LIBCURL.DLL`, `mb.dll`, `ShockwaveFlashObjects.dll`, `stdole.dll`)
     - `$requiredScannerTimeRuntimeFiles` (5 ไฟล์: `ScannerTimeCli.exe`, `ScannerTimeCli.dll`, `ScannerTimeCli.deps.json`, `ScannerTimeCli.runtimeconfig.json`, `ScannerTimeCli.manifest.json`)
   - คัดลอกครบทั้ง 20 ไฟล์ใน Legacy Fixture (`$legacyScannerArtifactInventory`) และครบทั้ง 25 ไฟล์ใน Modern Fixture (`$modernScannerArtifactInventory`)
   - เพิ่ม **`Assert-Module05ModernScannerFixturePreflight`** ตรวจสอบก่อนสร้าง Modern Snapshot ครบทั้ง 25 ไฟล์, `ScannerTimeCli.manifest.json`, `ScannerSyncCli.deps.json`, ขนาดไฟล์และค่า SHA-256 เทียบกับ `$cleanExtractDir\ScannerReader`, `Assert-SamAttScannerTimeCliIntegrity`, และการจัดประเภท `SCANNER_TIME_CAPABLE` พร้อมรวบรวมรายชื่อไฟล์ที่ขาดหรือไม่ตรงทั้งหมดในครั้งเดียว (และมี Negative Preflight Self-Test จำลองอาการของ CI #94)
3. **12 Mandatory Rollback Regression Checks & Strict Scope Freeze (`.github/workflows/ci.yml`, `tests/ci/repository-ci-compliance.test.ts`, `backend/tests/scanner-time-management-hf24.test.ts`):**
   - ทดสอบครบทั้ง 12 ข้อใน Module 05 (`Test 1`..`Test 12`): (1) Legacy Rollback สำเร็จ, (2) Modern Rollback สำเร็จ, (3) `ScannerSyncCli.exe` และ Dependencies ทั้ง 20 ไฟล์กู้คืนครบตรง SHA-256, (4) `ScannerTimeCli.exe` และ Dependencies ทั้ง 5 ไฟล์กู้คืนครบตรง SHA-256, (5) Fresh `powershell.exe -NoProfile` รัน Rollback จาก `$cleanExtractDir\Rollback_Sam_Att.ps1` สำเร็จ, (6) ลบ `ScannerSyncCli.dll` ต้อง Fail-Closed (`ROLLBACK_SCANNER_ARTIFACT_TAMPERED`), (7) ลบ `ScannerTimeCli.dll` ต้อง Fail-Closed, (8) แก้ไขไบนารี (`ScannerSyncCli.dll`) ต้องล้มเหลวที่การตรวจ SHA-256, (9) ลบ `ScannerTimeCli.manifest.json` ต้องป้องกัน Downgrade เป็น `LEGACY_PRE_SCANNER_TIME`, (10) Rollback ที่ล้มเหลว (`Test 6`–`9`) ต้องไม่แก้ไขโฟลเดอร์ `App` ที่กำลังทำงานอยู่, (11) `Config/.env`, `Certs`, Database Sentinel และ `State\scanner_locks` + ACL ไม่ถูกกระทบ, และ (12) แยกสถานะ `HISTORICAL_CHECKOUT_STATIC_VERIFICATION` ออกจาก `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` อย่างชัดเจน
   - เพิ่ม **Subtest 19** ใน `tests/ci/repository-ci-compliance.test.ts` และ **Group U (`HF24MOD05-01..04`)** ใน `backend/tests/scanner-time-management-hf24.test.ts`
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **257/257**, `scanner-time-management-hf24.test.ts` **22/22** (`Group A..U`), `npm run test:ci` **20/20** (`Subtests 1..19`), `NO_STATE_DIR`; ส่วนการรันจริงของ Module 05 บน Windows PowerShell 5.1 (`windows-latest`), การทดสอบ Rollback ข้ามเวอร์ชันจริง (`ActualHistoricalRollbackStatus = "NOT_VERIFIED"`) และ 3/3 GitHub Actions CI Runs ยังระบุสถานะ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.30 — HOTFIX #24 FINAL CONSOLIDATION — CI SYNTAX PATCH STABILIZATION (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

ปรับปรุงเสถียรภาพของ `scripts/Test_Workflow_PowerShell_Ast.ps1` หลังผลรัน **CI #92** (`3b6f654ce83d7d8cceaf83572ae02d099c8d13b2`) ยืนยันว่า Gate ตรวจ AST ทำงานจริง (`ST-01`..`ST-04`) และจับ `InvalidVariableReferenceWithDrive` พร้อม Non-Zero Exit ได้ถูกต้อง แต่ล้มเหลวที่ `SELF_TEST_5_FAILED` (บรรทัด `772`) เนื่องจาก Windows PowerShell 5.1 ตัดบรรทัดข้อความ `stderr` (`Step=Step With\r\nInvalid Variable Colon`):

1. **Structured Machine-Readable JSON + Wrap-Normalized Human Diagnostics (`scripts/Test_Workflow_PowerShell_Ast.ps1`):**
   - เพิ่มการส่งออก JSON แบบบรรทัดเดียวไม่ถูกตัดคำ (`-IncludeJsonOutput` ผ่าน `[Console]::Out.WriteLine(...)` และ `-JsonDiagnosticsPath`) แยกออกจากข้อความ Human-Readable (`Format-SamAttWorkflowAstHumanDiagnostic`, `[Console]::Error.WriteLine(...)`)
   - เพิ่ม `Normalize-SamAttAstDiagnosticText` และ `Test-SamAttAstFailureDiagnosticContract` ตรวจครบ `ExitCode -ne 0`, `WorkflowFile`, `JobId`, `JobName`, `StepName`, `ErrorId`, `Line`, `Column`, `Message` และปฏิเสธ False Success Markers; ยกระดับ `ST-05` ทั้งโหมด JSON (`ST-05a`) และ Human-Readable (`ST-05b`) และเพิ่ม **`ST-07`** ทดสอบ Single-line, CRLF/LF, Multi-space/Indent, 4 Console Widths (`40`/`60`/`80`/`120`) และ 16 Negative Fail-Closed Cases (ตรวจ Audit Assertions อื่นใน `scripts/` และ `ci.yml` แล้วไม่พบจุดพึ่งพา Raw Stderr Wrapping แบบเดียวกัน)
2. **Regression Coverage & Scope Freeze (`tests/ci/repository-ci-compliance.test.ts`, `backend/tests/scanner-time-management-hf24.test.ts`):**
   - เพิ่ม **Subtest 18** ใน `tests/ci/repository-ci-compliance.test.ts` และอัปเดต **Group T (`HF24SYNTAX-04..05`)** โดยไม่แก้โค้ด Application/Scanner/Security/Lifecycle/Backup/Rollback และคง Early AST Gate ไว้ครบถ้วน
   - **ผลทดสอบใน Workspace (Linux Node.js `v22.23.5`):** `npm test` **256/256**, `scanner-time-management-hf24.test.ts` **21/21**, `npm run test:ci` **19/19** (Subtests `1..18`), `NO_STATE_DIR`; ส่วนการรันจริงของ `ST-01`..`ST-07` บน Windows PowerShell 5.1 และ 3/3 GitHub Actions CI Runs ยังระบุ **`NOT_RUN` / `NOT_VERIFIED`**

---

## [v2.1.29 — HOTFIX #24 FINAL CONSOLIDATION — CI SYNTAX PATCH (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-08

แพตช์แก้ไข Syntax ของ GitHub Actions Workflow หลังจาก **CI #91** (`e3e35734185838830245709bc14dd9aff0270ee3`) ยืนยันผล PASS ครบทั้ง Early Gate, Node.js `v26.13.1`, `.NET 10 x86`, `ScannerTimeCli` Build & Smoke Test, Typecheck/Lint/Build, App Tests, Backup/Rollback Integrity, Windows Upgrade Harness `9/9`, Consolidation Gate `7l-01..7l-08` และ Harness Exit `0` (คงทุกส่วนที่ผ่านแล้วไว้ครบ 100%):

1. **Confirmed CI #91 Blocker Fix (`.github/workflows/ci.yml:1920`):**
   - ขั้นตอน `Package Authoritative CI Release Bundle` ล้มเหลวจาก PowerShell 5.1 Parser Error `InvalidVariableReferenceWithDrive` ที่บรรทัดสคริปต์ที่สร้าง `108` (`throw "DryRun repetition violation #$dryIter: State directory created during -DryRun"`)
   - แก้ไขเป็น `throw "DryRun repetition violation #${dryIter}: State directory created during -DryRun at $hf20UpgradeTestRoot"`
2. **Real YAML PowerShell Syntax Audit & Early Workflow AST Validation Gate (`scripts/Test_Workflow_PowerShell_Ast.ps1`, `.github/workflows/ci.yml`):**
   - ตรวจทั้ง `.github/workflows/*.yml` ด้วย YAML AST Parser จริง (`yaml`) ครบ 12 PowerShell `run` blocks โดยไม่กระทบ `$env:`, `$global:`, `$script:` และ `${env:DOTNET_ROOT(x86)}`
   - เพิ่มขั้นตอน **`Early Workflow PowerShell AST Validation Gate (HOTFIX #24 CI Syntax Patch)`** ทันทีหลัง `actions/checkout@v4` และ **ก่อน** `Early Gate`, Node setup, `npm ci` และการ Build หนัก ใช้ `[System.Management.Automation.Language.Parser]::ParseInput(...)` ตรวจสคริปต์ชั่วคราวแบบแยกโดยไม่รันคำสั่ง แทนที่ `${{ ... }}` อย่างปลอดภัย และรายงาน `WorkflowFile`, `JobName`, `StepName`, `ErrorId`, `Line`, `Column`, `Message` พร้อม Self-Tests **`ST-01..ST-06`**
3. **Regression Tests & Honest Verification Scope:**
   - เพิ่ม **Subtest 17** (`tests/ci/repository-ci-compliance.test.ts` + `yaml` devDependency) และ **Group T (`HF24SYNTAX-01..04`)** (`backend/tests/scanner-time-management-hf24.test.ts`), อัปเดต `HOTFIX_24_CONSOLIDATION_REPORT.md`
   - **ผลทดสอบที่รันจริงใน Workspace (Linux Node.js `v22.23.5`):** `npm test` ผ่าน **256/256**, `scanner-time-management-hf24.test.ts` ผ่าน **21/21** (`Group A..T`), `npm run test:ci` ผ่าน **18/18** (`Subtest 1..17`), และ `NO_STATE_DIR`
   - **รายการที่ยังรอผลบน Runner จริง (`windows-latest`):** การรัน `Early Workflow PowerShell AST Validation Gate` + `ST-01..ST-06` ด้วย Windows PowerShell 5.1 จริง และการผ่าน CI ติดต่อกัน 3/3 รอบ + `sam-att-v2-win-x86-release-bundle` ยังระบุสถานะ `NOT_RUN` / `NOT_VERIFIED` บน Linux Workspace

---

## [v2.1.28 — HOTFIX #24 FINAL CONSOLIDATION — FULL SYSTEM AUDIT, STABILIZATION & PRODUCTION READINESS (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release สรุปรวมการตรวจสอบและแก้ไขความเสถียรทั้ง Repository ต่อเนื่องจาก HOTFIX #24.3.10 FINAL (แก้ไขความล้มเหลวของ **Run #90** ที่ `scripts/Test_Windows_Upgrade_CI.ps1` หลัง `[PASS] Test 9/9` จาก `ab3f69437ca98b5be4bc875c5409adec00eac439` โดยคง HOTFIX #24–#24.3.10, `hf19ReadinessTail`, Early Gate `1..14`, Module 04/05, และ `ScannerSyncCli.exe` SHA-256 ไว้ครบถ้วน) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Confirmed CI #90 Root Cause & Harness Isolation (`scripts/Test_Windows_Upgrade_CI.ps1`):**
   - ใน Run `#90` การทดสอบ `Test 9d` เรียก `& $stageScriptClean ... -ApprovedReleaseId "rel-ext-fail"` ใน Process เดียวกัน (`STAGING_TEST_FAILED` + `INTENTIONAL_STAGE_4B_FAILURE`) ทำให้ `$global:LASTEXITCODE = 1` ค้างอยู่หลัง Assert ผ่านครบ จนไปชน Guard ท้ายไฟล์ (`WIN_CI_UNEXPECTED_LASTEXITCODE`) ทั้งที่งานทั้งหมด `[PASS]`
   - เพิ่มฟังก์ชันร่วม `Invoke-WinCiExpectedNegativeAction` (บันทึก `PreLastExit`, `ChildExit`, `PostInvokeLastExit`, `PostAssertLastExit`, บังคับ Failure จริง + Error Pattern + No Forbidden Output แล้วค่อยรีเซ็ต `$global:LASTEXITCODE = 0` หลัง Assert ผ่าน) ใช้ครอบ `Test 2/7`, `Test 5a`, `Test 5b`, `Test 7d`, `Test 7e` และ `Test 9d` (พร้อมตรวจ `7g-1..7g-3` หลัง Assert)
   - เพิ่มการมองเห็นข้อผิดพลาดของ Cleanup และ `Restore-SamAttProcessEnvSnapshot` ในบล็อก `finally` ของ Test 9, Stage outer และ `$ciTemp` (`WIN_CI_CLEANUP_FAILED`, `WIN_CI_ENV_RESTORE_FAILED`) โดยออกเพียง `Write-Warning` (`WIN_CI_CLEANUP_WARN`) เมื่อมี Primary Failure เกิดขึ้นก่อนหน้าเพื่อไม่กลบ Error หลัก และไม่มี `exit 0` ใน `finally`/`catch`
   - เพิ่ม Gate ใหม่ **Section `7l` (`7l-01..7l-08`)** ทดสอบบน Fresh `powershell.exe -NoProfile` ครอบคลุม Stage 4b Isolation (`TRACE_7L01=0:1:1:0`), Unisolated leak trigger `WIN_CI_UNEXPECTED_LASTEXITCODE`, Wrong Error Code / Missing Reason / Unexpected Success / Failed Positive, Cleanup fail หลัง Pass vs หลัง Fail, Sequential Negatives (`TRACE_7L07=3:0:1:0`), และ AST self-check
2. **Audit-Driven Fixes (`scripts/UpdateWorker.ps1`, `.github/workflows/ci.yml`):**
   - `scripts/UpdateWorker.ps1`: อัปเดต `Test-RequestHashValid` ให้เรียก `Invoke-SamAttNativeCommand ... -AllowNonZeroExit`, แยก `$global:LASTEXITCODE = 0` หลังตรวจ Exit Code และเปลี่ยน Temp cleanup error เป็น `Write-Warning` (ไม่ Fail-Open)
   - `.github/workflows/ci.yml`: แยก `$global:LASTEXITCODE = 0` หลัง Assert ล้มเหลวที่ตั้งใจในขั้นตอน `Readiness & HOTFIX #12` และเพิ่ม `READINESS_UNEXPECTED_LASTEXITCODE` Guard ก่อน `hf19ReadinessTail` โดยคง `hf19ReadinessTail` ไว้ตามเดิมทุกตัวอักษร
3. **Consolidation Report, Regression Suites & Honest Scope (`HOTFIX_24_CONSOLIDATION_REPORT.md`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - เพิ่ม **Group S (`HF24FINAL-01..06`)** ใน `scanner-time-management-hf24.test.ts` (รวม Global PS1/BAT 7-bit ASCII, zero BOM, zero `exit 0` in `finally`/`catch`, zero `Encoding::new()`) และ **Subtest 16** ใน `tests/ci/repository-ci-compliance.test.ts` พร้อมจัดทำ **`HOTFIX_24_CONSOLIDATION_REPORT.md`** ครบทั้ง 11 หัวข้อ
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`):** `npm test` ผ่าน **255/255** (`0` failed, `0` skipped), `scanner-time-management-hf24.test.ts` ผ่าน **20/20** (`Group A..S`), `npm run test:ci` ผ่าน **17/17** (`Subtest 1..16`), และ `NO_STATE_DIR`
   - **รายการที่ยังรอการยืนยันบน Runner จริง (`windows-latest`) และอุปกรณ์จริง (`NOT_RUN` / `NOT_VERIFIED` บน Linux):** Windows PowerShell 5.1 Harness (`Test 9d` + `7l-01..7l-08`), `.NET 10 win-x86`, 3/3 GHA CI Runs, ฐานข้อมูลจริง `samchuk_attendance_v2`, WinSW `SamAttV2Standalone`, และเครื่องสแกนจริง (`10.2.0.51`–`53`)

---

## [v2.1.27 — HOTFIX #24.3.10 FINAL — POWERSHELL 5.1 EXPECTED NEGATIVE TEST EXIT CODE ISOLATION (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.9 FINAL (แก้ไขความล้มเหลวของ **Early Windows PowerShell 5.1 Gate** ใน GitHub Actions Run #89 — Base Commit `73bd6e2d76392f06fb3c201e0169de23ea7bd2ca` โดยคงการแก้ไข HOTFIX #24.3.3–24.3.9, `hf19ReadinessTail`, Early Gate `1..14`, และ `7i-17`/`7i-17b` ทั้งหมดไว้ครบถ้วน) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 & P0-02 — Confirmed Root Cause (`scripts/BootstrapRuntime.ps1` + `.github/workflows/ci.yml` + GitHub Actions `shell: powershell`):**
   - ใน Run #89 ขั้นตอน Early Gate รายงาน `[PASS] Early Gate HF24.3.8 + HF24.3.9 (14/14 checks)` แล้วจบขั้นด้วย `Error: Process completed with exit code 1.` ทำให้ CI ข้ามขั้นตอนที่เหลือทั้งหมด
   - **สาเหตุที่แท้จริง:** `Invoke-SamAttNativeCommand ... -AllowNonZeroExit` ใน `scripts/BootstrapRuntime.ps1:146` ตั้งค่า `$global:LASTEXITCODE = $exitCode` เมื่อรัน Negative Probe ที่ตั้งใจให้ล้มเหลว (`#2..#8, #12, #13` จนจบที่ `#13` `Test-SamAttDirectoryAccessRulesCompliant`) ส่งผลให้ตัวแปร `$global:LASTEXITCODE` ของ PowerShell ตัวแม่ค้างอยู่ที่ `1` แม้การตรวจ Assert จะผ่านครบและบล็อก `finally` ลบไฟล์ชั่วคราวเสร็จแล้ว เมื่อถึงท้ายบล็อก `run:` GitHub Actions `shell: powershell` จึงรันคำสั่งปิดท้ายอัตโนมัติ `if ((Test-Path -LiteralPath variable:\LASTEXITCODE)) { exit $LASTEXITCODE }` และคืนรหัสออก `1`
   - **Before:** `$global:LASTEXITCODE` จาก Negative Probe ค้างข้ามขอบเขตของ Test จนทำให้ Step ที่ `[PASS]` ล้มเหลวด้วย Exit Code `1` และ `finally` ใช้ `-ErrorAction SilentlyContinue` โดยไม่รายงานความล้มเหลวของ Cleanup
   - **After:** คง `Invoke-SamAttNativeCommand` ใน `scripts/BootstrapRuntime.ps1` ไว้ตามเดิม (ไม่ลดทอนหรือซ่อน Exit Code ใน Helper ร่วม), เพิ่ม `Invoke-EarlyGateExpectedNegative` ใน Early Gate (`.github/workflows/ci.yml`) เพื่อบันทึก `PreLastExitCode`, `ChildExitCode` และ `PostInvokeLastExit`, ตรวจยืนยัน `ExitCode -ne 0` + `MANDATORY_DEPENDENCY_MISSING` + ชื่อฟังก์ชัน + No `EARLY_HF2438_PS51_OK_COUNT` + No `State/`, แล้วแยกค่า `$global:LASTEXITCODE = 0` เฉพาะ **หลัง** การยืนยันทั้งหมดผ่านพร้อมคง `ChildExitCode` เดิมไว้ใน Result, เพิ่ม `$earlyGateAllPassed` Guard ก่อน `exit 0` และตรวจ `EARLY_GATE_CLEANUP_FAILED` ใน `finally` (ไม่กลบ Error หลักหาก `try` ล้มเหลวและไม่วาง `exit 0` ใน `finally`/`catch`)
2. **P0-03..P0-06 — Harness Negative Isolation, `7k-01..7k-12` PS 5.1 Self-Test Matrix & Repository CI Audit (`.github/workflows/ci.yml`, `scripts/Test_Windows_Upgrade_CI.ps1`):**
   - แยก `$global:LASTEXITCODE = 0` เฉพาะหลัง `Assert-Condition` ผ่านครบใน `7h-9`, `7h-10`, `7i-17` และ `7i-17b` ของ `scripts/Test_Windows_Upgrade_CI.ps1` พร้อมป้องกัน Completion Boundary ด้วย `$upgradeSuiteAllPassed` (`WIN_CI_SUITE_INCOMPLETE`, `WIN_CI_UNEXPECTED_LASTEXITCODE`)
   - เพิ่มการทดสอบตนเองบน Fresh `powershell.exe -NoProfile` ทั้งใน Early Gate (10 สถานการณ์) และ Section **`7k` (`7k-01..7k-12`)** ใน `scripts/Test_Windows_Upgrade_CI.ps1` ครอบคลุม Positive `0`, Unexpected Non-Zero Fatal, Unisolated vs Isolated GitHub Actions `variable:\LASTEXITCODE` Trace (`TRACE_UNISOLATED=0:4:4` -> exit `4` vs `TRACE_ISOLATED=0:4:4:0` -> exit `0`), Wrong Error Code, Missing Message, Unexpected Success, Failed Positive Assertion, Cleanup Failure หลัง Pass vs หลัง Fail, และการดึง Early Gate จริงจาก `.github/workflows/ci.yml` (`7k-10` ผ่าน exit `0`, `7k-11` เวอร์ชันพัง fail non-zero)
   - ตรวจ Audit ขั้น CI ที่เหลือใน `.github/workflows/ci.yml`: เพิ่มการตรวจ `$LASTEXITCODE -ne 0` หลัง `$x86DotnetExe --list-runtimes` (`DOTNET_X86_LIST_RUNTIMES_FAILED`) และ `git status --porcelain` (`GIT_STATUS_FAILED`), เพิ่ม Pre/Child/Post Isolation + Cleanup Guard ใน Module 04/05 (`EXTRACTED_NEG_CLEANUP_FAILED`, `MODULE0405_UNEXPECTED_LASTEXITCODE`, Explicit `exit 0`) โดยคง `hf19ReadinessTail` ไว้ตามเดิม
3. **P0-07..P0-10 — Regression Coverage, Modified Files & Honest Verification Scope (`backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - เพิ่ม **Group R (`HF24310-01..05`)** ใน `backend/tests/scanner-time-management-hf24.test.ts` (รวม Global Guard ห้าม `exit 0` ใน `finally`/`catch` บนทุก `.ps1`) และ **Subtest 15** ใน `tests/ci/repository-ci-compliance.test.ts` (พร้อมอัปเดตชื่อ Early Gate ใน Subtest 13)
   - **ไฟล์ที่แก้ไข:** `.github/workflows/ci.yml`, `scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`):** `npm test` ผ่าน **254/254** (`0` failed, `0` skipped, `47/47` suites), `scanner-time-management-hf24.test.ts` ผ่าน **19/19** (`Group A..R`), `npm run test:ci` ผ่าน **16/16** (`Subtest 1..15`), สคริปต์ `.ps1` ทั้งหมดเป็น 7-bit ASCII ครบและไม่มี `exit 0` ใน `finally`/`catch`, `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), และไม่มีโฟลเดอร์ `State/` ใน Repository (`NO_STATE_DIR`)
   - **รายการที่ยังรอการยืนยันบน Runner จริง (`windows-latest`):** เนื่องจากการตรวจรับนี้รันใน Linux Workspace จึงยังไม่มีเอนจิน Windows PowerShell 5.1 (`NO_POWERSHELL_ON_LINUX`); การรันจริงของ Early Gate (`1..14` + Self-Tests), Extracted Gate (`#15` / Module 04), Section `7k-01..7k-12` และ `Test_Windows_Upgrade_CI.ps1` (`7/7`) ยังต้องรอผลจาก GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1)

---

## [v2.1.26 — HOTFIX #24.3.9 FINAL — MANDATORY DEPENDENCY FAIL-CLOSED & CLEAN TOOLKIT INTEGRITY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.8 FINAL (แก้ไขความล้มเหลวของ `Windows Upgrade Harness Test 7/7` ที่จุด `7i-17` ใน GitHub Actions Run #88 — Base Commit `d13aba4778bb9018840ac9b011ff0a77af874243` โดยไม่ถอยหลังการแก้ไข HOTFIX #24.3.3–24.3.8 และ 338-file SHA-256 Rollback ที่ผ่านแล้ว) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 & P0-02 — Confirmed Root Cause (`scripts/BootstrapRuntime.ps1`, `scripts/Test_Windows_Upgrade_CI.ps1`):**
   - ใน Run #88 การทดสอบ `7i-17` คัดลอก `CleanToolkit` ไปยัง `CleanToolkit_MissingProbeFn`, เปลี่ยนชื่อ `function Test-SamAttServiceIdentityLockProbe` เป็น `function Removed_SamAtt_Probe_ForTest`, แล้วรัน `probe_hf2437_dryrun_contract.ps1` ซึ่งเรียก `Initialize-SamAttScannerStateDirectory ... -DryRun`
   - **Before:** ทั้ง `Initialize-SamAttScannerStateDirectory` และ `probe_hf2437_dryrun_contract.ps1` ไม่ได้เรียก `Assert-SamAttMandatoryFunctionsLoaded` ก่อนเส้นทาง `-DryRun` (ตัว `Initialize-SamAttScannerStateDirectory` รีเทิร์นออกมาในบล็อก `if ($DryRun)` ก่อนบรรทัดที่เรียก `Test-SamAttServiceIdentityLockProbe`) ส่งผลให้ Probe คืน `ExitCode = 0` แม้ฟังก์ชันบังคับจะหายไปและทำให้ `7i-17` ล้มเหลว
   - **After:** นำ `Assert-SamAttMandatoryFunctionsLoaded` เดิมกลับมาใช้ใน `Initialize-SamAttScannerStateDirectory` (ตรวจสอบว่าตัว Guard เองถูกโหลดก่อน แล้วตรวจครบทั้ง 8 ฟังก์ชันรวมถึง `Test-SamAttServiceIdentityLockProbe` และ `Assert-SamAttStateDirectoryResultContract` ด้วย `-FailureCode "MANDATORY_DEPENDENCY_MISSING"`) **ก่อน**การตรวจโฟลเดอร์/ACL และ**ก่อน** `if ($DryRun)` โดยไม่รัน Write Probe จริงระหว่าง `-DryRun` รวมทั้งบังคับตรวจแบบเดียวกันใน `probe_hf2437_dryrun_contract.ps1` ก่อนเรียก `Initialize-SamAttScannerStateDirectory`
2. **P0-03..P0-06 — Fail-Closed Entry Points Audit & Strengthened `7i-17` (`Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `scripts/Stage_Build_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`, `Update_Sam_Att.ps1`, `Update.ps1`):**
   - ขยายและย้ายการตรวจ `BootstrapRuntime` + `Assert-SamAttMandatoryFunctionsLoaded` ให้ทำงาน**ก่อน** `-DryRun`, การหยุดบริการ, การสลับไฟล์, การเขียน `State/` / ACL หรือการรับ Lock ในสคริปต์ Lifecycle ทุกตัว พร้อมปิดช่องรายการฟังก์ชันที่เคยตกหล่น (เช่น `Test-SamAttServiceIdentityLockProbe`, `Assert-SamAttStateDirectoryResultContract`, `Assert-SamAttSnapshotParity`, `Assert-SamAttScannerOperationsQuiescent`)
   - ยกระดับ **`7i-17` และ `7i-17b`** ใน `scripts/Test_Windows_Upgrade_CI.ps1` ให้ตรวจครบ 12 เงื่อนไข: ยืนยัน `Test-SamAttServiceIdentityLockProbe` เดิมมี 1 definition, ตรวจความต่าง Source/SHA-256 หลังแก้ไข, Parse ด้วย PowerShell AST (`Parser::ParseFile` 0 errors + ยืนยัน Definition หายจริงและ `Removed_SamAtt_Probe_ForTest` ปรากฏ), พิมพ์ Diagnostics (Redact ความลับ), บังคับ Non-Zero Exit, ต้องพบ `MANDATORY_DEPENDENCY_MISSING` และชื่อ `Test-SamAttServiceIdentityLockProbe`, ต้องไม่พบ `HF2437_FRESH_PS51_OK_COUNT`, ต้องไม่สร้างโฟลเดอร์ `State/`, และทดสอบทั้งผ่าน Probe (`7i-17`) และเรียก `Initialize-SamAttScannerStateDirectory -DryRun` โดยตรง (`7i-17b`)
3. **P0-07..P0-11 — Early & Extracted Windows PS 5.1 CI Gates, Regression Suite & Honest Verification Scope (`.github/workflows/ci.yml`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - ขยาย **Early Gate** ใน `.github/workflows/ci.yml` (รันหลัง Checkout ทันทีก่อน `npm ci`) ให้ตรวจครบ **14 รายการ** บน Fresh `powershell.exe -NoProfile` (ใช้ `Invoke-SamAttNativeCommand` เพื่อจับ Exit Code/Stderr ใน PS 5.1 อย่างปลอดภัย) ครอบคลุม Toolkit สมบูรณ์, การถอด/เปลี่ยนชื่อทีละฟังก์ชันทั้ง 7 ตัว (`Assert-SamAttMandatoryFunctionsLoaded`, `Initialize-SamAttScannerStateDirectory`, `Assert-SamAttStateDirectoryResultContract`, `Test-SamAttServiceIdentityLockProbe`, `Assert-SamAttCoHostedIsolation`, `Resolve-SamAttPrincipalSecurityIdentifier`, `Test-SamAttDirectoryAccessRulesCompliant`), การตรวจชื่อฟังก์ชันที่ขาด, Single `[PSCustomObject]`, Zero `State/` created, Preserved existing `State\scanner_locks` + ACL, Child isolation (Parent ที่โหลดไฟล์เต็มแล้วไม่รั่วให้ Child ที่ใช้ไฟล์ถูกตัด), Negative Marker Suppression, Simulated CleanToolkit copy, และการตรวจ **#15** บน `$cleanExtractDir` **หลัง**การ Pack Release Bundle
   - เพิ่ม **Group Q (`HF2439-01..05`)** ใน `backend/tests/scanner-time-management-hf24.test.ts` และ **Subtest 14** ใน `tests/ci/repository-ci-compliance.test.ts` (พร้อมปรับ Subtest 13 ให้สอดคล้องกับชื่อ Early Gate ใหม่)
   - **ไฟล์ที่แก้ไข:** `scripts/BootstrapRuntime.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `scripts/Stage_Build_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`, `Update_Sam_Att.ps1`, `Update.ps1`, `scripts/Test_Windows_Upgrade_CI.ps1`, `.github/workflows/ci.yml`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`, npm `10.9.9`):** `npm test` ผ่าน **253/253** (`0` failed, `0` skipped), `scanner-time-management-hf24.test.ts` ผ่าน **18/18** (`Group A..Q`), `npm run test:ci` ผ่าน **15/15** (`Subtest 1..14`), `npm run typecheck` (`tsc --noEmit`) ผ่าน, สคริปต์ `.ps1` ทั้งหมดเป็น 7-bit ASCII ครบ, `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), และไม่มีโฟลเดอร์ `State/` ใน Repository
   - **รายการที่ยังรอการยืนยันบน Runner จริง (`windows-latest`):** เนื่องจากการตรวจรับนี้รันใน Linux Workspace จึงยังไม่มีเอนจิน Windows PowerShell 5.1; การรันจริงของ Early Gate (`1..14`), Extracted Release Negative/Positive Gate (`#15`), `Test_Windows_Upgrade_CI.ps1` (`7i-17` / `7i-17b` / ครบ 7/7), Entry Points `-DryRun`, `.NET 10 win-x86`, และการสร้าง Release Bundle ยังต้องรอผลจาก GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1)

---

## [v2.1.25 — HOTFIX #24.3.8 FINAL — WINDOWS POWERSHELL 5.1 SCALAR / ARRAY NORMALIZATION & CONTRACT VALIDATOR COMPATIBILITY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.7 FINAL (แก้ไขความล้มเหลวของ `Windows Production Upgrade Harness Test 7/7` ใน GitHub Actions Run #87 — Base Commit `6f329aa8e2a785daa75a041d2fffd0b17e3149b8` บน Windows PowerShell `5.1.26100.33822`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 & P0-02 — Confirmed Root Cause (`scripts/BootstrapRuntime.ps1`):**
   - ใน Run #87 การเรียก `Initialize-SamAttScannerStateDirectory -DryRun` คืนอ็อบเจกต์ `[PSCustomObject]` เดี่ยวอย่างถูกต้อง (`7i-01` ผ่าน), แต่ `Assert-SamAttStateDirectoryResultContract` ล้มเหลวที่ `scripts/BootstrapRuntime.ps1` ด้วยข้อความ:
     `HF2437_CONTRACT_FAILED: [7i-01 Clean DryRun] Expected single [PSCustomObject] (ObjectCount=1), got ObjectCount=`
     พร้อมรายละเอียด `Elements: [0]=System.Management.Automation.PSCustomObject`
   - **สาเหตุที่แท้จริง (PowerShell 5.1 `if (...) { @($Result) }` Statement Output Enumeration):**
     - **Before:** `$items = if ($null -eq $Result) { @() } else { @($Result) }` — ใน Windows PowerShell 5.1 เมื่อสาขา `else` คืนอาร์เรย์ 1 ตัว `@($Result)` ออกมาจาก statement `if (...)` ตัว PowerShell pipeline unrolling จะคลายอาร์เรย์กลับเป็น Scalar `[PSCustomObject]` เดี่ยว ทำให้ `$items.Count` บน `[PSCustomObject]` ใน PS 5.1 คืน `$null` (`ObjectCount=` ว่างเปล่า) และเงื่อนไข `$items.Count -ne 1` กลายเป็น `$true`
     - **After:** ใช้การแปลงเป็นอาร์เรย์แบบชัดเจน `[object[]]$items = @(); if ($null -ne $Result) { $items = @($Result) }; [int]$objectCount = $items.Length` และใช้ `[object[]]$expectedProps = @()` พร้อมแทน `$items.Count` ด้วย `$objectCount` ในทั้งเงื่อนไขตรวจสอบและข้อความวินิจฉัย (`got ObjectCount=$objectCount` และ `ObjectCount=$objectCount]` จึงเป็นตัวเลขเสมอ)
2. **P0-03 & P0-05 — Repository-Wide Normalization Audit & Early Windows PS 5.1 CI Gate (`.github/workflows/ci.yml`, `scripts/UpdateWorker.ps1`, `scripts/BootstrapRuntime.ps1`):**
   - ตรวจสอบและแก้ไขจุดที่มีความเสี่ยงเดียวกัน: `.github/workflows/ci.yml` Module 04 (`$dryItems` และ `$resItems` ใน `probe_hf2437_ci_mod04_dryrun_*`), `scripts/UpdateWorker.ps1` (`[object[]]$orphanedFiles = @()`, `[object[]]$pendingFiles = @()` พร้อม `.Length`), และ `scripts/BootstrapRuntime.ps1` (`[string[]]$orderedCandidates`) โดยไม่แก้ทับ `.Count` ของ `.NET` `List`/`HashSet` หรืออาร์เรย์ที่ปลอดภัยอยู่แล้ว
   - เพิ่มขั้นตอน **Early Gate — Windows PowerShell 5.1 Scalar/Array Normalization & DryRun Contract Validator (`HF24.3.8`)** ใน `.github/workflows/ci.yml` ให้รันตั้งแต่ต้น Workflow (ก่อน `Upgrade Harness` และ `Package Authoritative CI Release Bundle`) บน PowerShell จริงเพื่อตรวจการรับ Scalar/1-Elem/Provisioned และปฏิเสธ `null`/`@()`/`MultiObj`/`string`/`bool`/`int`/`hashtable`/ผิดชนิด/ผิดสถานะ พร้อม Fresh `powershell.exe -NoProfile` `Initialize-SamAttScannerStateDirectory -DryRun`
3. **P0-04, P0-06..P0-10 — 20-Item Validator Unit Test Matrix, Modified Files & Honest Verification Scope (`scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - ปรับ `7i` ใน `scripts/Test_Windows_Upgrade_CI.ps1` ให้ใช้ `[object[]]` + `.Length` อย่างสม่ำเสมอ และเพิ่มชุดทดสอบ **`7j-01..7j-20`** (`$null`, `@()`, scalar `[PSCustomObject]`, 1-elem array, 2-elem array, `[string]`, `[bool]`, `[int]`, `[hashtable]`, missing prop, string `"false"`, invalid status, valid DryRun, valid Provisioned, contaminated helper pipeline, fresh PS 5.1 process, Repo vs CleanToolkit, 10x loop, และ regex `ObjectCount=(\d+)` ทุกข้อความผิดพลาด)
   - เพิ่ม **Group P (`HF2438-01..05`)** ใน `backend/tests/scanner-time-management-hf24.test.ts` (รวมถึง Global Audit สคริปต์ `.ps1` ทั้งหมดใน Workspace) และ **Subtest 13** ใน `tests/ci/repository-ci-compliance.test.ts`
   - **ไฟล์ที่แก้ไข:** `scripts/BootstrapRuntime.ps1`, `scripts/UpdateWorker.ps1`, `.github/workflows/ci.yml`, `scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`, npm `10.9.9`):** `npm test` ผ่าน **252/252** (`0` failed, `0` skipped), `scanner-time-management-hf24.test.ts` ผ่าน **17/17** (`Group A..P`), `npm run test:ci` ผ่าน **14/14** (`Subtest 1..13`), สคริปต์ `.ps1` ทั้งหมดเป็น 7-bit ASCII ครบ, `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), ไม่มีโฟลเดอร์ `State/` ค้างใน Repository, และ TypeScript/Vite Build + Lint + Typecheck ผ่านครบ
   - **รายการที่ยังรอการยืนยันบน Runner จริง (`windows-latest`):** เนื่องจากการตรวจรับนี้รันใน Linux Workspace จึงยังไม่มีเอนจิน Windows PowerShell 5.1; การรันจริงของ Early Gate (`HF24.3.8`), `Test_Windows_Upgrade_CI.ps1` (`7i-01..7i-20` + `7j-01..7j-20`), Module 04, `.NET 10 win-x86`, และการสร้าง Release Bundle ยังต้องรอผลจาก GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1)

---

## [v2.1.24 — HOTFIX #24.3.7 FINAL — POWERSHELL 5.1 DRYRUN RETURN CONTRACT & OUTPUT PIPELINE INTEGRITY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.6 FINAL (แก้ไขความล้มเหลวของ Module 04 / `HF243-R04` ใน GitHub Actions Run #86 — Base Commit `359dd5dd5f43ae5e71d47889988823540ad9feaa`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 & P0-02 — Confirmed Root Cause (`scripts/BootstrapRuntime.ps1`):**
   - ใน Run #86 แพ็กเกจ `sam-att-2.0.0-359dd5dd-win-x86.zip` (`sha256: b1e50c52053197350d90cbae7e96f380f200876456e1b28712390ba05badf89a`) ถูกสร้างและตรวจความสมบูรณ์ผ่านทั้งหมด แต่ล้มเหลวในขั้นตอน **Module 04 (`.github/workflows/ci.yml`)** ด้วยข้อความ:
     `DryRun violation: Initialize-SamAttScannerStateDirectory -DryRun must return AclVerified=false, WriteVerified=false, Status=PLANNED`
   - **สาเหตุที่แท้จริง (Pipeline Output Contamination):** ภายในฟังก์ชัน `Initialize-SamAttScannerStateDirectory` บรรทัด `1875`, `1876`, `1878` เรียกใช้ `Assert-SamAttCoHostedIsolation` 3 ครั้ง (`-CandidatePath $canonicalRoot`, `-CandidatePath $stateDir`, `-ServiceName $ServiceName`) โดยไม่ทิ้งค่าที่คืนกลับ (`[void]` / `$null =`) ซึ่ง `Assert-SamAttCoHostedIsolation` คืน `[PSCustomObject]@{ Ok=$true; CandidatePath=...; ServiceName=...; HttpsPort=...; Isolated=$true }` ลงใน PowerShell Success Pipeline
   - **พฤติกรรม Runtime ใน Windows PowerShell 5.1:**
     - **Before:** การเรียก `Initialize-SamAttScannerStateDirectory ... -DryRun` ปล่อยอ็อบเจกต์ออกมา **4 ตัว (`Object[4]`)** (`[0..2]` จาก `Assert-SamAttCoHostedIsolation` ที่ไม่มี property `AclVerified`/`WriteVerified`/`Status`, และ `[3]` คือผลลัพธ์ `DryRun` จริง); เมื่อ `ci.yml` ประเมิน `$dryStateRes.AclVerified -ne $false` ระบบ Member Enumeration ของ PowerShell คืน `@($null, $null, $null, $false)` แล้วตัวดำเนินการ `-ne` กรองคืน `@($null, $null, $null)` (`Count=3`) ซึ่งกลายเป็น `$true` ในเงื่อนไข `if (...)` และส่งผลกระทบไปยังเส้นทาง Non-DryRun (`$stateInitRes`) ด้วยเช่นกัน
     - **After:** ครอบการเรียก `Assert-SamAttCoHostedIsolation` และ `Assert-SamAttPathNoReparsePointHierarchy` ทุกจุดใน `Initialize-SamAttScannerStateDirectory` และ `Test-SamAttServiceIdentityLockProbe` ด้วย `[void](...)` ณ ต้นทาง (ไม่ใช้วิธีซ่อนอาการด้วย `[-1]` หรือ `Select-Object -Last 1`) พร้อมลบฟังก์ชันซ้ำซ้อนที่ถูกเงาทับของ `Test-SamAttServiceIdentityIsolation` ทำให้คืนค่าเพียง **`1` `[PSCustomObject]`** เสมอ
2. **P0-03..P0-05 — Single-Object Return Contract, Side-Effect-Free DryRun & CI Diagnostics (`scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`):**
   - เพิ่มฟังก์ชัน `Assert-SamAttStateDirectoryResultContract` ใน `scripts/BootstrapRuntime.ps1` และเชื่อมเข้ากับ `Test-SamAttPowerShellParameterContracts` (พร้อมตรวจ `-VerifyServiceIdentityProbe`) เพื่อบังคับตรวจ `ObjectCount -eq 1`, ชนิด `[PSCustomObject]`, ชนิด `[bool]` และค่าคงที่ทุกฟิลด์ (`Ok=$true`, `DryRun=$true`, `Status="PLANNED"`, `DirectoryStatus="PLANNED"`, `AclStatus="NOT_VERIFIED"`, `AdminProbeStatus="PLANNED"`, `ServiceWriteProbeStatus="NOT_VERIFIED"`, `AclApplied=$false`, `AclVerified=$false`, `WriteVerified=$false`, `AdminWriteProbeVerified=$false`, `ServiceIdentityTokenMatched=$false`, `ServiceIdentityWriteVerified=$false`) และพิมพ์ข้อมูลวินิจฉัยราย Property + เวอร์ชัน PS + `BootstrapRuntime.ps1` SHA-256 (ไม่เปิดเผยความลับ) เมื่อเกิดความผิดพลาด
   - ยกระดับ Module 04 ใน `.github/workflows/ci.yml` ให้ตรวจ Single-Object Contract, ตรวจว่าไม่สร้างโฟลเดอร์ `State/` ระหว่าง `-DryRun`, รัน `-DryRun` ซ้ำ **10 รอบ**บน Windows PowerShell 5.1 และรันทดสอบในโปรเซส `powershell.exe -NoProfile` ใหม่กับ Release Toolkit ที่แตกไฟล์ไว้ (`$cleanExtractDir`) พร้อมคงการตรวจ SID-Based ACL (`S-1-5-20`) และ Token Guard
3. **P0-06..P0-10 — Regression Coverage, Modified Files & Honest Verification Scope (`scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - เพิ่มชุดทดสอบ **`7i-01..7i-20`** (`20` สถานการณ์รวม AST Validation บน `probe_hf2437_dryrun_contract.ps1`, `-DryRun` บนโฟลเดอร์ว่าง/โฟลเดอร์เดิมพร้อม Lock+Ticket, 10x Repetition, Repo vs CleanToolkit, Provisioning ตามหลัง DryRun, Idempotency, `-SimulateAclVerificationFailure`, Co-Hosted Isolation, Application-Only Rollback, Custom WinSW Account และ Negative Multi-Object Contamination), เพิ่ม **Group O (`HF2437-01..05`)** รวมถึง Global Audit สคริปต์ `.ps1` ทั้งหมดใน `scanner-time-management-hf24.test.ts`, และเพิ่ม **Subtest 12** ใน `repository-ci-compliance.test.ts`
   - **ไฟล์ที่แก้ไข:** `scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`, `scripts/Test_Windows_Upgrade_CI.ps1`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`, `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`, npm `10.9.9`):** `npm test` ผ่าน **251/251** (`0` failed, `0` skipped), `scanner-time-management-hf24.test.ts` ผ่าน **16/16** (`Group A..O`), `npm run test:ci` ผ่าน **13/13** (`Subtest 1..12`), สคริปต์ `.ps1` ทั้ง 38 ไฟล์เป็น 7-bit ASCII ครบ, `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`), ไม่มีโฟลเดอร์ `State/` ค้างใน Repository, และ TypeScript/Vite Build + Lint ผ่านครบ
   - **รายการที่ยังรอการยืนยันบน Runner จริง (`windows-latest`):** เนื่องจากการตรวจรับนี้รันใน Linux Workspace จึงยังไม่มีเอนจิน Windows PowerShell 5.1; การรันจริง 10x DryRun + Module 04 (`HF243-R04`) ทั้งจาก Repo และ Extracted Release Toolkit, `Test_Windows_Upgrade_CI.ps1` (`7i-01..7i-20`), `.NET 10 win-x86`, และการอัปโหลด Artifact `sam-att-v2-win-x86-release-bundle` ยังต้องรอผลจาก GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1)

---

## [v2.1.23 — HOTFIX #24.3.6 FINAL — POWERSHELL 5.1 GENERATED PROBE PARAMETER BLOCK FIX (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.5 FINAL (แก้ไข GitHub Actions CI Run #85 — Commit `a025037689f4358e4d16f2195cecb217f66506c6`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 — Confirmed Root Cause (`scripts/Test_Windows_Upgrade_CI.ps1`):**
   - ความล้มเหลวของ `Windows Upgrade Test 7/7` ใน GitHub Actions Run #85 (`FRESH_PS51_ISOLATION_PROBE_FAILED` บน `probe_hf2433_isolation.ps1:2` — `param : The term 'param' is not recognized...`) เกิดจากการวางคำสั่ง `$ErrorActionPreference = "Stop"` ไว้**ก่อน** `param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)` ในสคริปต์ที่สร้างขึ้นแบบไดนามิก
   - ใน Windows PowerShell 5.1 เมื่อมีคำสั่งที่ประมวลผลได้อยู่ก่อน `param(...)` ตัว Parse AST จะตีความ `param(...)` เป็นการเรียกใช้คำสั่งแทนที่จะเป็น Script-Level `ParamBlock` ทำให้คืนค่า Parser Error = `0` แต่เกิด Runtime Exception เมื่อรันจริง:
   - **Before (`scripts/Test_Windows_Upgrade_CI.ps1`):**
     ```powershell
     $probeScriptBody = @(
         '$ErrorActionPreference = "Stop"'
         ('param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)')
         '. $BootstrapPath'
     ```
   - **After (`scripts/Test_Windows_Upgrade_CI.ps1`):**
     ```powershell
     $probeScriptBody = @(
         'param([string]$BootstrapPath, [string]$AllowedRoot, [string]$ForbiddenRoot)'
         '$ErrorActionPreference = "Stop"'
         '. $BootstrapPath'
     ```
   - คงคำสั่ง Assertions, 5 กรณีการทดสอบ Co-Hosted Isolation (`$ForbiddenRoot`, `ProcurementStandalone`, Port `4102`, Empty Target, `Initialize-SamAttScannerStateDirectory` ต้องถูกปฏิเสธด้วย `CO_HOSTED_ISOLATION_VIOLATION`), อาร์กิวเมนต์ และข้อความผลลัพธ์ `FRESH_PS51_ISOLATION_OK` ครบถ้วน 100% โดยไม่แก้ไขตรรกะการแยกขอบเขตของ `BootstrapRuntime.ps1`
2. **P0-02 — Generated & Static Script Audit + AST `ParamBlock` Validation (`scripts/BootstrapRuntime.ps1`, `scripts/Test_Windows_Upgrade_CI.ps1`, `.github/workflows/ci.yml`):**
   - ตรวจสอบสคริปต์ `.ps1` ทั้งหมดใน Repository (`38` ไฟล์: `35` สคริปต์ที่มี `param(...)` ระดับสคริปต์ + `3` ไลบรารีโมดูลฟังก์ชัน) และจุดสร้างสคริปต์ `.ps1` แบบไดนามิกทั้งหมด พบว่าไม่มีไฟล์อื่นที่วางคำสั่งก่อน `param(...)`
   - เพิ่มฟังก์ชัน `Test-SamAttScriptParamBlockAst` ใน `scripts/BootstrapRuntime.ps1` ตรวจสอบทั้ง **Zero Parser Errors** ผ่าน `[System.Management.Automation.Language.Parser]::ParseFile/ParseInput` และ **Valid Script-Level `$ast.ParamBlock`** พร้อมชื่อพารามิเตอร์ที่คาดหวัง และตรวจจับ `param` ที่ถูกตีความเป็น `CommandAst` รวมทั้งตรวจ UTF-8 (No BOM) และ 7-bit ASCII
   - เชื่อม `Test-SamAttScriptParamBlockAst` เข้ากับ `Test-SamAttPowerShellParameterContracts`, เพิ่มการตรวจสอบ AST + CRLF + Negative Probe (ยืนยันว่าตัว Parser อย่างเดียวไม่จับ `param()` ที่วางผิดตำแหน่ง แต่ `Test-SamAttScriptParamBlockAst` ปฏิเสธด้วย `GENERATED_PROBE_AST_INVALID`) ใน `scripts/Test_Windows_Upgrade_CI.ps1`, และเพิ่มการตรวจ `$null -eq $parsedAst.ParamBlock` (`POWERSHELL_PARAM_BLOCK_MISSING`) ใน `.github/workflows/ci.yml`
3. **Regression, Exact Files Modified & Remaining Verification Scope (`backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`, Compliance Docs):**
   - **ไฟล์ที่แก้ไข:** `scripts/Test_Windows_Upgrade_CI.ps1`, `scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`, `backend/tests/scanner-time-management-hf24.test.ts` (`Group N: HF2436-01..05`), `tests/ci/repository-ci-compliance.test.ts` (`Subtest 11`), `CHANGELOG.md`, `SAM_DEV_V1_3_COMPLIANCE.md`, `Docs/SAM_DEV_V1_3_COMPLIANCE.md`
   - **ผลการตรวจรับที่รันจริงใน Workspace (Linux Node.js `v22.23.5`, npm `10.9.9`):** `npm test` ผ่าน **250/250** (`0` failed, `0` skipped), `scanner-time-management-hf24.test.ts` ผ่าน **15/15**, `npm run test:ci` ผ่าน **12/12**, ไฟล์ `.ps1` ทั้ง 38 ไฟล์เป็น 7-bit ASCII ครบ, `ScannerSyncCli.exe` SHA-256 คงเดิม (`40b7d076...`), ไม่มีโฟลเดอร์ `State/` ค้าง, และ TypeScript/Vite Build + `tsc --noEmit` ผ่านครบ
   - **ข้อจำกัดและรายการที่ยังต้องรอผลบน Runner จริง:** สภาพแวดล้อม Workspace นี้เป็น Linux จึงไม่มีเอนจิน Windows PowerShell 5.1 (`powershell.exe` / `pwsh`); ดังนั้นการรันจริงของ `probe_hf2433_isolation.ps1` (`FRESH_PS51_ISOLATION_OK`), `Test_Windows_Upgrade_CI.ps1` ครบ 7/7, `Test-SamAttPowerShellParameterContracts` ด้วย PS 5.1 AST Parser, `.NET 10 win-x86`, และการอัปโหลด Artifact `sam-att-v2-win-x86-release-bundle` ยังต้องรอการยืนยันจาก GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1)

---

## [v2.1.22 — HOTFIX #24.3.5 FINAL — HTTP 503 FAIL-CLOSED & CI STABILITY HARDENING (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.4 FINAL (แก้ไข CI Run #84 — Commit `e0d332f950f1b4265caf121178abbc611cd47d0b`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 — Root Cause ของ `TypeError: fetch failed / Cause: Error: read ECONNRESET (errno: -4077)` บน `HF221-19..21`:**
   - ในชุดทดสอบ `backend/tests/security-integrity-hf221.test.ts` เดิม ใช้ `http.Server` ที่มีค่าเริ่มต้น `keepAliveTimeout = 5000ms` ของ Node.js ร่วมกับ `fetch()` (`undici` Global HTTP Keep-Alive Pool)
   - ระหว่างขั้นตอน `HF221-19..21` ทันทีหลังจบ `apiCall` (`downHol`) ชุดทดสอบสลับฐานข้อมูลไปยัง `brokenDbPath` และเรียก `runMigrations()` + `ensureBaselineSystemCatalog()` + `seedDemoSyntheticData()` ซึ่งรันคำสั่ง `node:sqlite` `DatabaseSync` แบบ Synchronous และเขียนไฟล์ WAL ลงดิสก์กว่า 100 คำสั่ง ภายใต้การรันพร้อมกัน 24 โปรเซสของ `npm test` บน Windows CI (`4 vCPU`, NTFS + Windows Defender) ทำให้ Event Loop ถูกบล็อกข้ามช่วง `5000ms` ของ `keepAliveTimeout`
   - เมื่อ `apiCall` ถัดไปทำงาน `undici` พยายามใช้ซ้ำซ็อกเก็ต Keep-Alive ที่หมดอายุพอดีกับที่ `http.Server` กำลังตัดการเชื่อมต่อ จึงเกิด Race Condition บน Windows Winsock (`WSAECONNRESET = -4077`: `read ECONNRESET`) — ไม่ใช่การสุ่มซ้ำหรือกลืน Error
2. **P0-02 — HTTP 503 Fail-Closed Response & Error Boundary Hardening (`adapter.ts`, `auth.ts`, `lock.ts`, `periods/routes.ts`, `app.ts`):**
   - **`backend/src/database/adapter.ts`**: เพิ่ม `PRAGMA busy_timeout = 5000;`, เพิ่ม `isSqliteConnectionUnavailableError` เพื่อแมป `SQLITE_CANTOPEN/CORRUPT/BUSY/IOERR/NOTADB` เป็น `DatabaseUnavailableError` (HTTP 503) โดยยังคงแยก Error `no such table:` และ `SQLITE_CONSTRAINT_*` ให้ Caller (`loadHospitalHolidaysForRange`, `runLockQuery`, Constraint Handlers) จัดการรหัส 503/Conflict เฉพาะทางได้อย่างถูกต้อง และครอบ `try/catch -> DatabaseUnavailableError` ใน MySQL Schema Inspection (`getTableColumnsMetadata`, `listTableIndexNames`, `listExistingTableNames`)
   - **`backend/src/middleware/auth.ts`**: ครอบ `requireRoles` และ `enforceOwnPersonMapping` ด้วย `try/catch -> next(err)` เพื่อป้องกัน Unhandled Rejection ใน Express 4
   - **`backend/src/modules/periods/lock.ts` & `routes.ts`**: ป้องกันไม่ให้ `runLockQuery` กลืน `DatabaseUnavailableError` และเปลี่ยน `computePeriodReadiness` ให้ใช้ `isPeriodClosed(periodYm)` แทน `dbQuery` เปล่า เพื่อให้ `/readiness` และ `/close` Fail-Closed ด้วย `PeriodLockUnavailableError` (HTTP 503) เมื่อไม่มีตาราง `attendance_periods`
   - **`backend/src/app.ts`**: เพิ่มการตรวจ `if (res.headersSent)` ใน `handleReadinessAndHealth` และ Global Error Middleware (ส่งต่อ `next(err)` เมื่อส่ง Header แล้วเพื่อป้องกัน `ERR_HTTP_HEADERS_SENT` Reset), รองรับ `413 PAYLOAD_TOO_LARGE` / `400 INVALID_JSON_BODY`, และส่ง Payload 503 แบบ Clean JSON (`error`, `message`, `requestId`) โดยไม่รั่วไหล Stack/SQL/Credential และไม่มี Demo Fallback
3. **P0-03 — Production Keep-Alive Timeouts, Graceful Shutdown & Deterministic Test Server Harness (`server.ts`, `backend/tests/helpers/httpTestServer.ts`, `security-integrity-hf221.test.ts`):**
   - **`backend/src/server.ts`**: ส่งออก `DEFAULT_HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000`, `DEFAULT_HTTP_HEADERS_TIMEOUT_MS = 70_000`, `DEFAULT_HTTP_REQUEST_TIMEOUT_MS = 120_000` และ `configureHttpServerTimeouts(srv)` (คง Keep-Alive เปิดใช้งานตามปกติใน Production โดยตั้ง `headersTimeout > keepAliveTimeout`) พร้อมปรับปรุง `gracefulShutdownServers` ให้ปิด Idle Connections ด้วย `25ms` Sweep และรอ Drain คำขอที่กำลังประมวลผลจนครบ `drainTimeoutMs` ก่อนใช้ `closeAllConnections`
   - **`backend/tests/helpers/httpTestServer.ts`**: เพิ่ม Helper `startIsolatedTestServer(app)` (`127.0.0.1:0`, ติดตาม Active Requests, ปิด Server และซ็อกเก็ตแบบ Deterministic), `request()` (ใช้ `Connection: close` สำหรับ Default Fetch ข้าม Synchronous SQLite Gap, อ่าน Response Body ให้จบทุกครั้ง, และโยน Error ชัดเจนพร้อม Cause Diagnostics เมื่อเกิด Transport/Reset Error โดยห้าม Retry หรือ Mask `ECONNRESET`), และ `requestViaIsolatedHttpAgent()` สำหรับทดสอบ Persistent Keep-Alive
   - **`backend/tests/security-integrity-hf221.test.ts`**: ย้ายมาใช้ `startIsolatedTestServer` + Cleanup Temp SQLite (`-wal`/`-shm`) ครบทุกไฟล์ และเพิ่ม **Group G (`HF2435-01..04`)** (รวมเป็น 15 Subtests ในไฟล์เดียว)
4. **P0-04..P0-09 — Regression, CI Workflow & Compliance (`ci.yml`, `tests/ci/repository-ci-compliance.test.ts`, Compliance Docs):**
   - เพิ่มการรันซ้ำ 5 รอบของ `backend/tests/security-integrity-hf221.test.ts` ใน `.github/workflows/ci.yml` (`windows-latest`, Node.js `v26.13.1`) และเพิ่ม Subtest 10 ใน `tests/ci/repository-ci-compliance.test.ts`
   - รักษาความสามารถ HOTFIX #24.3.4 (SID-Based ACL, Application-Only Rollback, Co-Hosted Isolation), `ScannerSyncCli.exe` (`40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`) และ 7-bit ASCII ในไฟล์ `.ps1` ทั้งหมดครบถ้วน
   - **ผลการตรวจสอบใน Workspace จริง (Linux Node.js `v22.23.5`, npm `10.9.9`):** `security-integrity-hf221.test.ts` ผ่าน **20/20 รอบต่อเนื่อง** (`15/15` subtests ทุกรอบ), `npm test` ผ่าน **3/3 รอบต่อเนื่อง** (`249/249` tests, `0` failed, `0` skipped), `npm run test:ci` ผ่าน **11/11** (`Subtest 1..10`), ไฟล์ `.ps1` ผ่าน 7-bit ASCII ครบ, ไม่มีโฟลเดอร์ `State/` ค้างใน Repository, และ TypeScript/Vite Build + Lint ผ่านครบ
   - **ขอบเขตที่ยังรอการยืนยันบน Runner จริง:** การรัน GitHub Actions `windows-latest` (`Node.js v26.13.1`, Windows PowerShell 5.1, `.NET 10 win-x86`, Windows Upgrade Harness 7/7 และ Release Bundle Artifact `sam-att-v2-win-x86-release-bundle`)

---

## [v2.1.21 — HOTFIX #24.3.4 FINAL — SCANNER LOCK ACL & ROLLBACK COMPATIBILITY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.3 FINAL (`v2.1.20`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0 — SID-Based Scanner Lock ACL Provisioning & Verification (`scripts/BootstrapRuntime.ps1`, `Install_Sam_Att.ps1`):**
   - แก้ไขสาเหตุความล้มเหลวของ `Windows Upgrade Test 7/7` ในขั้นตอน Application-Only Rollback (`STATE_DIR_ACL_VERIFICATION_FAILED` บน `State\scanner_locks`: `System=True, Admins=True, Service=False` สำหรับ `NT AUTHORITY\NetworkService` ที่ `scripts/BootstrapRuntime.ps1`) ซึ่งเกิดจากการเปรียบเทียบชื่อบัญชีแบบข้อความ (`$idRef -match "(?i)NetworkService$"`) ในขณะที่ Windows แปล SID `S-1-5-20` เป็น `NT AUTHORITY\NETWORK SERVICE` (มีช่องว่าง)
   - สร้าง `Resolve-SamAttPrincipalSecurityIdentifier` และ `Test-SamAttDirectoryAccessRulesCompliant` ใน `scripts/BootstrapRuntime.ps1` เพื่อแปลงและตรวจสอบบัญชีด้วย Windows `[System.Security.Principal.SecurityIdentifier]` (`S-1-5-18` LocalSystem, `S-1-5-32-544` Built-in Administrators, `S-1-5-20` NetworkService, `S-1-5-19` LocalService, ชื่อบัญชีแบบ Localization และ Domain/Local Account ผ่าน LSA `[NTAccount].Translate`)
   - ตรวจสอบ Effective Permissions จากทั้ง Explicit และ Inherited ACL Rules ด้วย `[FileSystemRights]` Bitmask, ยืนยันการสืบทอดสิทธิ์สู่ไฟล์ย่อย (`ContainerInherit | ObjectInherit`), ปฏิเสธทั้ง Explicit และ Inherited `Deny` ที่ขัดแย้ง, ปฏิเสธสิทธิ์เขียนกว้าง (`S-1-1-0`, `S-1-5-32-545`, `S-1-5-11`, `S-1-5-7`), รักษา ACL เดิมที่ถูกต้องไว้แบบ Idempotent และใช้ `[System.IO.Directory]::GetAccessControl(..., Access)` + `SetAccessControl` เพื่อป้องกันข้อผิดพลาดจากการตั้ง Owner
   - ปรับปรุง `Resolve-SamAttWindowsServiceAccount` ให้รองรับการอ่านบัญชีบริการจาก WinSW XML (`<SamAttRoot>\Service\<ServiceName>.xml`) นอกเหนือจาก `Win32_Service.StartName` และปรับปรุง `Test-SamAttServiceIdentityIsolation`, `Test-SamAttServiceIdentityLockProbe` และ `Install_Sam_Att.ps1` ให้เปรียบเทียบและตั้งสิทธิ์ด้วย `*<SID>` ทั้งหมด
2. **Pre-Stop & Application-Only Rollback Safety (`Rollback_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`):**
   - ตรวจสอบความพร้อมของฟังก์ชัน `Resolve-SamAttPrincipalSecurityIdentifier` และ `Test-SamAttDirectoryAccessRulesCompliant` ผ่าน `Assert-SamAttMandatoryFunctionsLoaded` และยืนยัน/ซ่อมแซม ACL ของ `State\scanner_locks` แบบ Fail-Closed **ก่อน**หยุดบริการ `SamAttV2Standalone` และ**ก่อน**แก้ไขไฟล์ใน `App/`
   - ยืนยันว่า Application-Only Rollback คงข้อมูล `Config`, `Certs`, ฐานข้อมูลจริง และ Persistent `State\scanner_locks` โดยไม่กู้ Stale Locks จาก Snapshot และไม่ลบไฟล์ล็อกที่กำลังใช้งานอยู่
3. **Regression Coverage (`scripts/Test_Windows_Upgrade_CI.ps1`, `.github/workflows/ci.yml`, `backend/tests/scanner-time-management-hf24.test.ts`, `tests/ci/repository-ci-compliance.test.ts`):**
   - เพิ่มชุดทดสอบ `7h-1..7h-10` ใน `scripts/Test_Windows_Upgrade_CI.ps1`, อัปเดตการตรวจ `ServiceSid = S-1-5-20` ใน `.github/workflows/ci.yml`, และเพิ่ม `Group M (HF2434-01..08)` พร้อม CI Compliance Test `9`
   - **หมายเหตุสถานะการตรวจรับ:** การทดสอบ TypeScript/Integration, CI Compliance, Static PS1 Dependency Closure, Typecheck/Build/Lint และ 7-bit ASCII ผ่านครบใน Workspace แล้ว; ส่วน Windows PowerShell 5.1 Upgrade Harness (`windows-latest` CI) และการตรวจรับบนเครื่อง Production (`10.2.0.23`) ยังรอผลรันบน Windows Runner จริง

---

## [v2.1.20 — HOTFIX #24.3.3 FINAL — POWERSHELL DEPENDENCY RESOLUTION & CLEAN TOOLKIT ROLLBACK SAFETY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.2 FINAL (`b77b705f8659d0a0c2116ae4a93eed5489cb7b0b`, แก้ไข CI Run #82 — `47963721012`, Job `147132284608`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0 — Missing `Assert-SamAttCoHostedIsolation` Implementation (`scripts/BootstrapRuntime.ps1`):**
   - แก้ไขสาเหตุความล้มเหลวของ `Windows Upgrade Test 7/7` ใน GitHub Actions Run #82 (`CommandNotFoundException: The term 'Assert-SamAttCoHostedIsolation' is not recognized` ที่ `BootstrapRuntime.ps1` จาก `CleanToolkit\Rollback_Sam_Att.ps1:252`)
   - สร้างฟังก์ชัน `Assert-SamAttCoHostedIsolation` ใน `scripts/BootstrapRuntime.ps1` พร้อมนโยบาย Fail-Closed เต็มรูปแบบ (ห้ามส่งพารามิเตอร์ว่างทั้งหมด, ปฏิเสธ Path ที่มี Segment ของ `Procurement`, `ProcurementStandalone`, `CentralApiGateway`, `inetpub`, `W3SVC`, โฟลเดอร์ Windows/System32 หรือซ้อนทับกับ Service Directory ของ `ProcurementStandalone`, ปฏิเสธชื่อบริการร่วม และปฏิเสธพอร์ต `4102`, `80`, `443`, `3306` ด้วย `CO_HOSTED_ISOLATION_VIOLATION`) และอัปเดต `Test-SamAttPowerShellParameterContracts`
2. **Pre-Stop & Pre-Replace Mandatory Dependency Closure (`Rollback_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`, `scripts/Stage_Build_Sam_Att.ps1`, `Update_Sam_Att.ps1`):**
   - เพิ่ม `Assert-SamAttMandatoryFunctionsLoaded` ใน `scripts/BootstrapRuntime.ps1` และเรียกตรวจสอบฟังก์ชันบังคับทั้งหมดทันทีหลัง Dot-Source ก่อนหยุดบริการ `SamAttV2Standalone` และก่อนแก้ไขไฟล์แอปพลิเคชันจริง (Fail-Closed ด้วย `MANDATORY_DEPENDENCY_MISSING`)
   - ป้องกัน CleanToolkit / Worker ตกไปใช้สคริปต์เก่าจาก `$AppDir\scripts\` เมื่อมีโฟลเดอร์ `scripts\` ของตัวเอง (`$toolkitHasScriptsDir`) และเพิ่มการคัดลอก `scripts\ReleaseIdentity.ps1` ใน `scripts\Register_UpdateWorker.ps1` เพื่อให้ Worker ทำงานแบบ Standalone ได้ครบ 100%
3. **Standalone Fresh PowerShell 5.1 & CI Regression Hardening (`scripts/Test_Windows_Upgrade_CI.ps1`, `.github/workflows/ci.yml`, `scanner-time-management-hf24.test.ts`, `repository-ci-compliance.test.ts`):**
   - เพิ่มการทดสอบ CleanToolkit Rollback และ Negative Probe ของ `Assert-SamAttCoHostedIsolation` ในโปรเซส `powershell.exe -NoProfile` ใหม่ (นอก Repository) พร้อม Missing Dependency Fail-Closed Tests (`BOOTSTRAP_HELPER_MISSING`, `MANDATORY_DEPENDENCY_MISSING`, `LIFECYCLE_LOCK_ENGINE_MISSING`) และการตรวจสอบ Static Dependency Closure ของสคริปต์ `.ps1` ทั้งหมด (`Group L: HF2433-01..07`)
   - **หมายเหตุสถานะการตรวจรับ:** การตรวจ Dependency Closure, Unit/Integration Tests, Typecheck/Build/Lint และ 7-bit ASCII Check ดำเนินการสำเร็จใน Workspace แล้ว; ส่วนการรันจริงบน Windows Runner CI (`windows-latest` / Windows PowerShell 5.1) และการตรวจรับบนเครื่อง Production (`10.2.0.23`) ยังคงต้องรอผลรัน CI Pipeline และ Windows Acceptance

---

## [v2.1.19 — HOTFIX #24.3.2 FINAL — SCANNER LOCK REGRESSION & ACCEPTANCE GATE CORRECTION (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-07

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3.1 FINAL (`d2dbb7805c52e2a672c339f7a5c6a28a4098b5ce`, แก้ไข CI Run #81 — `47832675256`) เพื่อปิดข้อบกพร่องครบทั้ง 4 ประเด็น (`P0-01`, `P0-02`, `P1-03`, `P1-04`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **P0-01 — Scanner Sync HTTP 409 Regression (`timeService.ts`, `exeRunner.ts`, `routes.ts`, `scanner-time-management-hf24.test.ts`):**
   - แก้ไขสาเหตุของความล้มเหลวใน GitHub Actions Run #81 (`Phase 3 Gate`, `Test 29`, `SCAN-07`, `SCAN-08`, `SCAN-09/17` คืนค่า `409 SYNC_ALREADY_RUNNING`) ซึ่งเกิดจากการที่โปรเซสทดสอบที่รันขนานกัน (`sam-att.test.ts`, `scanner-sync.test.ts`, `historical-sync-mapping.test.ts`) ใช้โฟลเดอร์ล็อกร่วมกันที่ `<repoRoot>/State/scanner_locks` และ `scanner-time-management-hf24.test.ts` สั่งลบ `<repoRoot>/State` ระหว่างที่ชุดทดสอบอื่นกำลังอ่านไฟล์ล็อก
   - แยกโฟลเดอร์ล็อกเริ่มต้นต่อโปรเซสทดสอบอัตโนมัติใน `os.tmpdir()` (`sam_att_scanner_locks_test_pid_${process.pid}`) เมื่อรันภายใต้ Test Runner โดยยังคงใช้ Shared Lock ภายในชุดทดสอบ Concurrency เดียวกัน (`SCAN-05`) และชุดทดสอบ Cross-Process ที่กำหนด `setScannerCrossProcessLockDirForTests`
   - ป้องกันไม่ให้ Mock Process Runner (`setScannerExeProcessRunnerForTests`) ถูกเข้าใจผิดว่าเป็นโปรเซสลูกของระบบปฏิบัติการจริง โดยไม่ส่ง `onChildSpawned` และ `onUnconfirmedTermination` ให้กับ Mock Runner และจัดการกรณี `ENOENT` เมื่อไฟล์ล็อกถูกลบพอดีระหว่างตรวจสอบให้คืนค่า `null` แทนการโยน `SCANNER_LOCK_CORRUPTED_FAIL_CLOSED`
2. **P0-02 — Database Rollback Guard Wiring (`Rollback_Sam_Att.ps1`, `scripts/ReleaseIdentity.ps1`, `isolatedStaging.ts`, `adapter.ts`):**
   - เพิ่ม `Get-SamAttAppliedDatabaseMigrations` ใน `scripts/ReleaseIdentity.ps1` เพื่อดึงรายการ Applied Migrations จริงจากฐานข้อมูลผ่าน Read-Only Preflight (`cli-preflight.js --json`) และเชื่อมเข้ากับ `Rollback_Sam_Att.ps1` ก่อนหยุดบริการ `SamAttV2Standalone` และก่อนสลับไฟล์แอปพลิเคชันแบบ Fail-Closed (`ROLLBACK_DATABASE_COMPATIBILITY_NOT_VERIFIED`)
   - ยกเลิกการ Hardcode `SqliteSandboxVerificationStatus = "VERIFIED"` / `sqliteSandboxVerificationStatus: 'VERIFIED'` ให้รายงาน `"NOT_VERIFIED"` เป็นค่าเริ่มต้นจนกว่าจะมีหลักฐานการทดสอบ SQLite Sandbox จริงพร้อม `AppliedSchemaVersions` และปฏิเสธการส่งเพียง Boolean Flag (`-MariaDbCompatibilityVerified` / `mariadbCompatibilityVerified: true`) โดยไม่มีหลักฐานการตรวจสอบ Runtime จริง
3. **P1-03 — Actual Service Identity Evidence (`scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`):**
   - แก้ไข `Test-SamAttServiceIdentityLockProbe` ไม่ให้การส่งพารามิเตอร์ `-ExecutedUnderServiceIdentity` เพียงอย่างเดียวสามารถตั้งค่า `ServiceIdentityWriteVerified = $true` หรือ `ServiceWriteProbeStatus = "VERIFIED"` ได้
   - ตรวจสอบ Windows Token และ SID จริงของโปรเซสปัจจุบัน (`[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value` เปรียบเทียบกับ `S-1-5-20` สำหรับ `NT AUTHORITY\NetworkService` หรือ SID ของบัญชีบริการที่ตั้งค่าไว้) และแยกสถานะรายงานชัดเจนเป็น `AdminProbeStatus`, `ServiceWriteProbeStatus` (`NOT_VERIFIED` เมื่อไม่ได้รันภายใต้ Token ของ Service จริง) และ `CrossAppIsolationStatus`
4. **P1-04 — Authentic Legacy Rollback Evidence (`scripts/ReleaseIdentity.ps1`, `isolatedStaging.ts`, `.github/workflows/ci.yml`, Compliance Docs):**
   - เพิ่มฟังก์ชันจัดประเภทหลักฐานการทดสอบ Rollback (`Get-SamAttLegacyRollbackVerificationEvidence` / `classifyLegacyRollbackVerificationEvidence`) แยก 3 ระดับอย่างชัดเจน: `SYNTHETIC_FIXTURE`, `HISTORICAL_CHECKOUT_STATIC_VERIFICATION` และ `ACTUAL_HISTORICAL_UPGRADE_ROLLBACK_TEST`
   - รายงาน `ActualHistoricalRollbackStatus = "NOT_VERIFIED"` อย่างตรงไปตรงมาเมื่อยังไม่ได้รันครบวงจรจาก Historical Release จริง (Build → Activate Service → Health Check → Live Rollback)

---

## [v2.1.19 — HOTFIX #24.3.1 FINAL — CI CONTRACT CORRECTION & ACCEPTANCE EVIDENCE HARDENING (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-06

ฐาน Release ต่อเนื่องจาก HOTFIX #24.3 FINAL (`41d339787d45329d0a8c9b0e1f8a7fa0f3960a49`, แก้ไข CI Run #80 — `47636674502`, Job `146041358494`) เพื่อปิดข้อบกพร่องครบทั้ง 5 ประเด็น (`HF243-R01 .. HF243-R05`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Module 01 (HF243-R01 — P0) — PowerShell Parameter Contract Correction (`scripts/Generate_ScannerTimeCli_Manifest.ps1`, `scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`):**
   - แก้ไขสาเหตุของความล้มเหลวใน GitHub Actions Run #80 (`ParameterBindingException: A parameter cannot be found that matches parameter name 'BaseCommitSha'`) โดยเอาอาร์กิวเมนต์ `-BaseCommitSha` ออกจากจุดเรียกใน `.github/workflows/ci.yml` และรองรับพารามิเตอร์ทางเลือก `[string]$BaseCommitSha = ""` ที่ตรวจสอบรูปแบบ SHA-1 40 ตัวอักษรฐานสิบหก (`^[0-9a-f]{40}$` แบบ Fail-Closed ด้วย `INVALID_BASE_COMMIT_SHA`) โดยไม่ทับค่า `sourceCommitSha`
   - เพิ่มพารามิเตอร์ `[string]$LogFilePath = ""` ในทั้ง `Initialize-SamAttScannerStateDirectory` และ `Assert-SamAttScannerOperationsQuiescent` ให้ตรงกับสัญญาการเรียกใช้จาก `Install_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1` และ `scripts/UpdateWorker.ps1`
   - ยกเลิกการใช้ Wildcard ร่วมกับ `-LiteralPath` ทั้งหมด เปลี่ยนเป็นการวนลูปคัดลอกไฟล์ระบุชื่อชัดเจน 5 ไฟล์ (`ScannerTimeCli.exe`, `.dll`, `.deps.json`, `.runtimeconfig.json`, `.manifest.json`), รีเซ็ต `$global:LASTEXITCODE = 0` หลังการเรียกคำสั่งภายนอกทางเลือก และเพิ่ม `Test-SamAttPowerShellParameterContracts` ตรวจสอบ AST + Parameter Contract ของสคริปต์ `.ps1` ทั้งหมดใน CI
2. **Module 02 (HF243-R02 — P1) — Canonical Artifact & JSON Byte Correspondence (`scripts/Generate_ScannerTimeCli_Manifest.ps1`, `.github/workflows/ci.yml`, `timeService.ts`):**
   - แยกโฟลเดอร์ `RawPublishDir` (`$tempPubDir`) ออกจาก `CanonicalArtifactDir` (`$tempCanonicalDir`) อย่างชัดเจน: คัดลอก `.exe` และ `.dll` แบบไบต์ต่อไบต์โดยไม่ผ่านการแปลงข้อความ (ตรวจ PE COFF Machine Header `0x014c`), แปลงเฉพาะไฟล์ `.deps.json` และ `.runtimeconfig.json` ให้เป็น UTF-8 (No BOM) + LF เพียงครั้งเดียวใน `CanonicalArtifactDir`, คำนวณ SHA-256 และสร้าง `ScannerTimeCli.manifest.json` จากไฟล์ Canonical แล้วคัดลอกเข้าสู่ `ScannerReader\` แบบไบต์ต่อไบต์ 100%
   - ปรับปรุง `prepareCanonicalScannerTimeCliArtifacts` และ `verifyCiBuildCorrespondenceWithDeploymentArtifacts` ให้เปรียบเทียบความตรงกันแบบ Byte-Exact 100% ระหว่าง `CanonicalArtifactDir` กับ `ScannerReader\`
3. **Module 03 (HF243-R03 — P0) — Database Rollback Compatibility Evidence (`scripts/ReleaseIdentity.ps1`, `isolatedStaging.ts`):**
   - ยกเลิกการสมมติค่าคงที่ `7` ใน `Test-SamAttRollbackDatabaseCompatibility` และ `verifyRollbackDatabaseCompatibility` โดยเปลี่ยนเป็นการสแกนและเรียงลำดับไฟล์ SQL Migration จริงบนดิสก์ (`001..007`) พร้อมกำหนดระดับ Schema ขั้นต่ำของแต่ละ Target Release (`006` สำหรับ `v2.1.12-hf20` และ `007` สำหรับ `v2.1.15-hf23`, `v2.1.19-hf24.3`, `v2.1.19-hf24.3.1`)
   - เพิ่มตัวตรวจสอบ DDL ของ `007_smart_shift_and_holiday_management.sql` (`Inspect-SamAttMigration007BackwardCompatibility` / `analyzeMigration007BackwardCompatibility`) ยืนยันค่า Normalized SHA-256 (`9fce37034f56e92ee739d8e71f06f230cf5f12366a6384cb936516f3d51652ac`), ตารางใหม่ 6 ตารางที่เป็น Additive ล้วน, คอลัมน์ใหม่ 10 คอลัมน์บน `hospital_holidays` ที่เป็น Nullable หรือมี `DEFAULT` ครบทุกคอลัมน์ และไม่มีคำสั่งทำลายโครงสร้างเดิม พร้อมแยกรายงานสถานะ `staticDdlAnalysisStatus`, `sqliteSandboxVerificationStatus` (`VERIFIED`) และ `mariadbVerificationStatus` (`NOT_VERIFIED`) ตามข้อเท็จจริง
4. **Module 04 (HF243-R04 — P1) — State Directory ACL & Service Identity Verification (`scripts/BootstrapRuntime.ps1`, `.github/workflows/ci.yml`):**
   - แก้ไข `Initialize-SamAttScannerStateDirectory` ในโหมด `-DryRun` ให้คืนค่าตามจริง (`AclVerified = $false`, `WriteVerified = $false`, `AdminWriteProbeVerified = $false`, `ServiceIdentityWriteVerified = $false`, `Status = "PLANNED"`, `AclStatus = "NOT_VERIFIED"`, `ServiceWriteProbeStatus = "NOT_VERIFIED"`)
   - เพิ่ม `Test-SamAttServiceIdentityLockProbe` ทดสอบการสร้าง/อ่าน/อัปเดต/ลบไฟล์ล็อก และการสร้าง/ใช้แล้วลบไฟล์ตั๋ว `SyncTime` จริงใน `State\scanner_locks` และเพิ่ม `Test-SamAttServiceIdentityIsolation` แยกสถานะเมื่อใช้บัญชีร่วม `NT AUTHORITY\NetworkService` (`SharedIdentityRisk = $true`, `CrossAppIsolationStatus = "NOT_VERIFIED"`) โดยไม่แตะต้อง `ProcurementStandalone`
5. **Module 05 (HF243-R05 — P1) — Authentic Legacy Rollback Acceptance Evidence (`scripts/ReleaseIdentity.ps1`, `isolatedStaging.ts`, `.github/workflows/ci.yml`, `scanner-time-management-hf24.test.ts`):**
   - เพิ่ม Commit SHA จริงของ `HOTFIX #23` (`8b7eebea6017c72a85c2b6d4c9a9d8e20159502d`) และ `HOTFIX #20` (`7297ce867133bef666ff338a50318c9b7d1efa3b`) ลงในรายการ Known Pre-HF24 Legacy Releases พร้อมตรวจสอบโค้ดจริงใน Snapshot (`backend/src/config/env.ts`, `backend/src/modules/scanners/routes.ts`, `package.json`) และบล็อกการปลอมแปลง Legacy Commit SHA บน Snapshot รุ่นใหม่ด้วย `CONFLICTING_CAPABILITY_EVIDENCE`
   - เปิด `fetch-depth: 0` ใน `.github/workflows/ci.yml` เพื่อดึงประวัติ Git จริงมาสร้าง `git worktree` ทดสอบ Rollback ย้อนกลับไปยัง Commit จริงของ `HOTFIX #20` และ `HOTFIX #23` (Level 2/3 Authentic Historical Release) ควบคู่กับชุดทดสอบ `Group J (HF2431-01 .. HF2431-40)` (รวม 172 กรณีทดสอบใน `scanner-time-management-hf24.test.ts`)

---

## [v2.1.19 — HOTFIX #24.3 FINAL — CI-BUILT RELEASE ARTIFACT & BACKWARD-COMPATIBLE DEPLOYMENT SAFETY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-06

ฐาน Release ต่อเนื่องจาก HOTFIX #24.2 FINAL (`bc229631826f8e86afdfe1be06f834f367b8c95a`, แก้ไข CI Run #79 — `47628795606`) เพื่อปิดช่องโหว่ครบทั้ง 5 ประเด็น (`HF242-R01 .. HF242-R05`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Module 01 (HF242-R01 — P0) — Authoritative CI Build Model & Immutable Release Artifact (`scripts/Generate_ScannerTimeCli_Manifest.ps1`, `.github/workflows/ci.yml`, `timeService.ts`, `ScannerTimeCli.manifest.json`):**
   - แก้ไขสาเหตุของความล้มเหลวใน GitHub Actions Run #79 (`SCANNER_TIME_CI_BUILD_MISMATCH: CI clean build SHA-256 mismatch for ScannerTimeCli.exe and ScannerTimeCli.dll`) ซึ่งเกิดจากความแตกต่างระหว่างผลลัพธ์ของ Linux cross-compile AppHost template patching กับ native Windows `.NET 10.0.404` SDK build
   - กำหนดให้ **GitHub Actions Windows CI เป็น Authoritative Build Environment** สำหรับชุดไบนารี `ScannerTimeCli` โดยคอมไพล์ `ScannerTimeCli` ในโฟลเดอร์ชั่วคราว (`TEMP\sam_att_hf243_ci_publish`), สร้าง `ScannerTimeCli.manifest.json` และ `build-provenance.json` จากไบนารีที่คอมไพล์จริงและ `GITHUB_SHA` จริงผ่าน `scripts\Generate_ScannerTimeCli_Manifest.ps1`, และใช้ชุดไบนารีเดียวกันตลอดทุกขั้นตอน (Smoke Tests, `npm test`, `npm run test:ci`, Isolated Staging, Release Bundle `.zip` + `.sha256` + `build-provenance.json`, Upgrade/Rollback Regression และ `actions/upload-artifact@v4`)
2. **Module 02 (HF242-R02 — P0) — Mandatory Fail-Closed Child Process Ownership & Spawn-to-Registration Handshake (`timeService.ts`, `exeRunner.ts`, `routes.ts`, `ScannerTimeCli/Program.cs`):**
   - ยกเลิกการกลืนข้อผิดพลาด (`try { registerScannerLockChildProcess(...) } catch {}`) ทั้งใน `executeScannerTimeCliProcess` (`ScannerTimeCli.exe`) และ `runScannerExe` (`ScannerSyncCli.exe`)
   - หากการบันทึก `childPid` ลงไฟล์ล็อกล้มเหลว ระบบจะสั่งหยุดโปรเซสลูกทันที (`SIGTERM` -> `SIGKILL`), ยืนยันการสิ้นสุดของโปรเซส, กักกันล็อกเป็นสถานะ `BLOCKED_UNCONFIRMED_CHILD` (`markScannerDeviceLockBlockedUnconfirmed`) หากไม่สามารถยืนยันการจบของโปรเซสลูกได้ และปฏิเสธแบบ Fail-Closed (`SCANNER_CHILD_OWNERSHIP_REGISTRATION_FAILED` / `SCANNER_CHILD_OWNERSHIP_REGISTRATION_UNCONFIRMED_TERMINATION`)
   - เพิ่ม **Spawn-to-Registration Handshake** ใน `ScannerTimeCli/Program.cs` (`SAM_ATT_REQUIRE_PARENT_CHILD_REGISTRATION=1`): โปรเซสลูกจะรอให้ Backend บันทึก `ChildPid == Environment.ProcessId` ลงในไฟล์ล็อกก่อนเรียก `FK_ConnectNet` หากไม่พบการลงทะเบียนภายในเวลาที่กำหนดจะยกเลิกทันทีด้วย `SCANNER_CHILD_OWNERSHIP_NOT_REGISTERED` (exit code `12`)
   - ล็อกฟังก์ชัน Test Hook ทั้งหมด (`assertTestHookAllowedInIsolatedTestOnly`) ให้โยน `SCANNER_TEST_HOOK_FORBIDDEN_IN_PRODUCTION` ทันทีเมื่อไม่ได้อยู่ในโหมด Isolated Test
3. **Module 03 (HF242-R03 — P0) — Existing Installation State Directory Provisioning & Lifecycle Quiescence Gate (`scripts/BootstrapRuntime.ps1`, `Install_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `scripts/UpdateWorker.ps1`):**
   - เพิ่มฟังก์ชันกลาง `Initialize-SamAttScannerStateDirectory` สร้างและตรวจสอบ `<InstanceRoot>\State` และ `<InstanceRoot>\State\scanner-locks`, ตรวจห้าม ReparsePoint/Junction/Symlink ทุกระดับ (`Assert-SamAttPathNoReparsePointHierarchy`), ตั้งค่า Least-Privilege NTFS ACL ตามบัญชีที่รันบริการ `SamAttV2Standalone` จริง (`Resolve-SamAttWindowsServiceAccount`) และทดสอบการสร้าง/เปลี่ยนชื่อ/ลบไฟล์จริงก่อนเริ่มบริการ
   - เพิ่ม `Assert-SamAttScannerOperationsQuiescent` บล็อกการ Deploy/Update/Rollback ด้วย `SCANNER_OPERATION_IN_PROGRESS_DURING_LIFECYCLE` หากยังมีโปรเซสหรือล็อกของเครื่องสแกนกำลังทำงานอยู่
4. **Module 04 (HF242-R04 — P0) — Backward-Compatible Rollback Classification & Anti-Downgrade Tamper Guard (`scripts/ReleaseIdentity.ps1`, `scripts/BootstrapRuntime.ps1`, `Rollback_Sam_Att.ps1`, `isolatedStaging.ts`, `releasePolicy.ts`):**
   - แยกประเภท Snapshot สำหรับ Rollback ออกเป็น `LEGACY_PRE_SCANNER_TIME` (`v2.0.0-hf20..hf23` ก่อนมีฟีเจอร์เวลาเครื่องสแกน), `SCANNER_TIME_CAPABLE` (`v2.1.16+` / `HF24+`) และ `UNKNOWN_OR_UNTRUSTED` (`Resolve-SamAttReleaseCapabilityClassification` / `classifyReleaseScannerTimeCapability`)
   - ป้องกันช่องโหว่ Manifest Deletion Downgrade Attack: ห้ามจัดประเภทเป็น Legacy เพียงเพราะไฟล์ `ScannerTimeCli.manifest.json` หายไปเด็ดขาด หาก Snapshot เป็นรุ่น `v2.1.16+` หรือมีไฟล์ `ScannerTimeCli.*` / `timeService.ts` หลงเหลืออยู่แต่ไม่มี Manifest ระบบจะบังคับจัดเป็น `SCANNER_TIME_CAPABLE` และ Fail-Closed ทันทีด้วย `ROLLBACK_SCANNER_ARTIFACT_TAMPERED`
   - เพิ่มการตรวจสอบความเข้ากันได้ของชุดไฟล์ Database Migrations `001..007` (`Test-SamAttRollbackDatabaseCompatibility` / `verifyRollbackDatabaseCompatibility`) ก่อนทำ Rollback
5. **Module 05 (HF242-R05 — P1) — SyncTime Ticket HMAC Key Lock-File Binding, Service Identity Boundary & 40 New Automated Tests (`HF243-01 .. HF243-40`):**
   - ผูก `ticketHmacKeySha256` เข้ากับไฟล์ Device Lock ที่ถือครองโดยโปรเซสแม่ Backend (`parentOwnerPid`) และบังคับให้ `ScannerTimeCli.exe` ตรวจสอบทั้ง `ticket.IssuerPid == activeLockHandle.ParentOwnerPid`, `ticket.IssuerPid != Environment.ProcessId` และ `SHA256(SAM_ATT_SYNCTIME_HMAC_KEY) == activeLockHandle.TicketHmacKeySha256` (`SYNCTIME_TICKET_KEY_BINDING_MISMATCH`) เพื่อป้องกันการปลอมแปลงตั๋วและคีย์ HMAC โดยโปรเซสอื่นบนเครื่องเดียวกัน
   - เพิ่มการตรวจสอบขอบเขตบัญชี Windows Service (`evaluateScannerServiceIdentityBoundary` / `Test-SamAttServiceIdentityIsolation`) และเพิ่มชุดทดสอบ `Group I (HF243-01 .. HF243-40)` ใน `backend/tests/scanner-time-management-hf24.test.ts` (รวม 132 กรณีทดสอบในไฟล์เดียว)

---

## [v2.1.18 — HOTFIX #24.2 FINAL — ARTIFACT INTEGRITY, WINDOWS x86 RUNTIME & EXECUTION SAFETY (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-05

ฐาน Release ต่อเนื่องจาก HOTFIX #24.1 FINAL (`aa301b784bf400768d84089b57c841699a5e614a`, แก้ไข CI Run #78 — `47504447620`) เพื่อปิดช่องโหว่ครบทั้ง 5 ประเด็น (`HF241-R01 .. HF241-R05`) ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Module 01 (HF241-R01 — P0) — Byte-Exact Artifact Integrity & Git Line Ending Control (`.gitattributes`, `ScannerTimeCli.csproj`, `ScannerTimeCli.manifest.json`, `timeService.ts`):**
   - แก้ไขสาเหตุของความล้มเหลวใน GitHub Actions Run #78 (`SCANNER_TIME_ARTIFACT_TAMPERED: Size mismatch for ScannerTimeCli.deps.json (expected 469, got 492)`) ซึ่งเกิดจาก Windows Git Checkout (`core.autocrlf=true`) แปลงอักขระขึ้นบรรทัดใหม่ 23 จุดจาก `LF (\n)` เป็น `CRLF (\r\n)`
   - เพิ่มไฟล์ `.gitattributes` บังคับ `-text` (Byte-Exact Preservation) บนไฟล์ใน `ScannerReader/` และ `ScannerTimeCli/` และเพิ่ม MSBuild Target `CanonicalizePublishedRuntimeJsonLineEndings` ใน `ScannerTimeCli.csproj` ให้ไฟล์ `.deps.json` (`469 bytes`, `sha256: 55b61216a88ebfc93ccbfd699a223a6fde49cebbb7d905329ce55edfe644b034`) และ `.runtimeconfig.json` (`330 bytes`, `sha256: 9950d4583cfc9a106857c0d5b8a75b53e8774852b57b80bc3823a74d44a4d87f`) เป็น UTF-8 (No BOM) + LF เสมอ
   - บังคับตรวจสอบ Raw Byte Size + Raw Byte SHA-256 + ตรวจห้าม BOM/CRLF บนไฟล์ Runtime ทั้ง 4 ไฟล์โดยไม่อนุญาตให้ทำ In-Memory Line Ending Normalization เพื่อข้ามการตรวจจับการแก้ไขไฟล์
2. **Module 02 (HF241-R02 — P0) — Trusted Canonical Lock Directory & Atomic Single-Use CLI Authorization (`timeService.ts`, `Program.cs`, `Install_Sam_Att.ps1`, `BootstrapRuntime.ps1`):**
   - บังคับใช้ **Trusted Canonical Lock Directory** เดียวกันทั้งฝั่ง Backend และ C# `ScannerTimeCli.exe` ที่ `<InstanceRoot>\State\scanner_locks` (เช่น `D:\WebApps\Sam_Att\State\scanner_locks`) พร้อมตั้งค่า Least-Privilege NTFS ACL ใน `Install_Sam_Att.ps1` และแยกโฟลเดอร์ `State` ออกจาก Robocopy Mirror
   - ปฏิเสธการเปลี่ยนโฟลเดอร์ล็อกผ่าน `--lock-dir` (`UNAUTHORIZED_LOCK_DIR_OVERRIDE`) หรือ `SAM_ATT_SCANNER_LOCK_DIR` (`UNAUTHORIZED_ENV_LOCK_DIR_OVERRIDE`) รวมถึงปฏิเสธ Path Traversal (`..`) และ Symbolic Link / Junction / ReparsePoint (`LOCK_DIR_PATH_TRAVERSAL_OR_REPARSE_FORBIDDEN`)
   - ยกระดับตั๋วอนุญาต `SyncTime` (`synctime-ticket-<machineNo>-<requestId>.json`) ให้เป็น **Atomic Single-Use Claim** (`File.Move(..., overwrite: false)` + `FileOptions.DeleteOnClose`), ลงนามด้วย `HMAC-SHA256` (`SAM_ATT_SYNCTIME_HMAC_KEY`) + One-Time Token (`SAM_ATT_SYNCTIME_AUTH_TOKEN`), ผูกกับ `lockId` + `lockOwnershipTokenSha256`, ตรวจสอบ `issuerPid` + `issuerStartTimeEpochMs` ของโปรเซส Backend ที่ยังมีชีวิต และผูกขอบเขตการยืนยันปรับเวลาย้อนหลัง (`allowBackwardAdjustment`, `confirmedBackwardOffsetSeconds`, `maxBackwardDriftDeltaSeconds`)
3. **Module 03 (HF241-R03 — P0) — Atomic Cross-Process Device Locking & Child Process Ownership (`timeService.ts`, `Program.cs`, `exeRunner.ts`, `routes.ts`):**
   - เปลี่ยนจากการตรวจ `File.Exists` + `fs.writeFileSync` แบบเดิมเป็น **Atomic Cross-Process Lock Protocol** ผ่าน Coordinator Gate (`scanner-coordinator-gate.lock` เปิดด้วย `'wx'` / `FileMode.CreateNew`) และสร้างไฟล์ล็อกแบบ Exclusive (`'wx'` / `FileMode.CreateNew`) ทั้งระดับ `scanner-device-ALL.lock`, `scanner-device-<machineNo>.lock` และระดับ Physical IP (`scanner-device-ip-<ipKey>.lock`)
   - รองรับการจองล็อกแบบ Atomic เมื่อเรียก `ScannerTimeCli.exe --mode GetTime` โดยตรง, การส่งมอบความเป็นเจ้าของล็อกจาก Backend ไปยังโปรเซสลูกผ่าน `SAM_ATT_LOCK_OWNERSHIP_TOKEN` พร้อมบันทึก `childPid` + `childStartTimeEpochMs` + `childLinuxStartTicks` (รวมถึงการบันทึก `child.pid` ของ `ScannerSyncCli.exe` ใน `exeRunner.ts` โดยไม่แก้ไขไบนารี `ScannerSyncCli.exe` เดิม), การกู้คืน Stale Lock เฉพาะเมื่อทั้งโปรเซสแม่และโปรเซสลูกสิ้นสุดแล้วจริง (ป้องกันการขโมยล็อกขณะโปรเซสลูกยังทำงานอยู่ และตรวจจับ PID Reuse ด้วยเวลาเริ่มโปรเซส) และการปฏิเสธแบบ Fail-Closed เมื่อไฟล์ล็อกเสียหาย (`SCANNER_LOCK_CORRUPTED_FAIL_CLOSED` / `SCANNER_DEVICE_LOCK_CORRUPTED`)
4. **Module 04 (HF241-R04 — P1) — Genuine Windows 32-bit `.NET 10 x86` Runtime Verification (`timeService.ts`, `Program.cs`, `.github/workflows/ci.yml`):**
   - บังคับตรวจสอบและติดตั้ง 32-bit `.NET 10 x86` Runtime ที่ `C:\Program Files (x86)\dotnet\dotnet.exe` (PE `0x014c`, `Microsoft.NETCore.App 10.x`) บน Windows โดยห้าม Fallback ไปใช้ 64-bit `C:\Program Files\dotnet\dotnet.exe` เด็ดขาด
   - รัน `ScannerReader\ScannerTimeCli.exe --version` จริงบน Windows CI และตรวจสอบ `processArchitecture === "x86"`, `pointerSizeBits === 32`, `sdkDependenciesVerified === true` และ `nativeSdkLoadVerified === true` (ทดสอบ `NativeLibrary.TryLoad` บน `FK623Attend.dll` จริงเมื่อรันแบบ 32-bit บน Windows)
5. **Module 05 (HF241-R05 — P1) — Build Provenance, Strict Manifest Validation & 34 New Automated Tests (`HF242-01 .. HF242-34`):**
   - บันทึก `baseCommitSha: "aa301b784bf400768d84089b57c841699a5e614a"`, `dotnetSdkVersion: "10.0.404"`, `sourceTreeDigestSha256`, `sourceProgramCsSha256`, `sourceCsprojSha256` ใน `ScannerTimeCli.manifest.json`, ตรวจจับ Duplicate JSON Keys (`assertNoDuplicateJsonObjectKeys`) และตรวจสอบความตรงกันแบบ Byte-Exact 100% ระหว่างผลลัพธ์ `dotnet publish` ใน CI กับไฟล์ใน `ScannerReader/` (`verifyCiBuildCorrespondenceWithDeploymentArtifacts`)
   - เพิ่มชุดทดสอบ `Group H (HF242-01 .. HF242-34)` ใน `backend/tests/scanner-time-management-hf24.test.ts` (รวม 92 กรณีทดสอบในไฟล์เดียว: `HF24-01..42` + `HF241-01..16` + `HF242-01..34`)

---

## [v2.1.17 — HOTFIX #24.1 FINAL — SCANNER TIME SECURITY, CONCURRENCY, RUNTIME & ARTIFACT INTEGRITY HARDENING (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-05

ฐาน Release ต่อเนื่องจาก HOTFIX #24 FINAL (`21eefb38195e17f88b965cf9c18de22151b5cdd9`, แก้ไข CI Run #77 — `47498889146` ที่ `HF24-24`) เพื่อยกระดับความปลอดภัยระดับ Production ครบทั้ง 8 โมดูลตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Module 01 — HF24-24 CI Failure & Process Lifecycle Hardening (`timeService.ts`, `scanner-time-management-hf24.test.ts`):**
   - แก้ไขการตรวจสอบ Source Code ใน `HF24-24` ให้รองรับทั้ง `CRLF` และ `LF` บน Windows Server PowerShell 5.1 / GitHub Actions (`windows-latest`) และเปลี่ยนเป็น Behavioral Test ที่ทดสอบการถือครอง Device Lock จริงระหว่างที่โปรเซสลูกเกิด Timeout และกำลังรอ Event `'close'`
   - แยก **Spawn Failure** (`!child.pid` — reject ทันที) ออกจาก **Runtime Process Error** (`child.pid > 0` — รอจนกว่า Event `'close'` จะยืนยันว่าโปรเซสจบจริงก่อนจึง reject และปลดล็อก)
   - เพิ่ม Force Kill Escalation (`SIGTERM` -> `SIGKILL`) และการค้างสถานะ Lock เป็น `BLOCKED` (`409 SCANNER_DEVICE_BLOCKED_UNCONFIRMED_PROCESS`) หากไม่สามารถยืนยันการสิ้นสุดของโปรเซสลูกได้ เพื่อป้องกันไม่ให้ `ScannerSyncCli.exe` เข้าเชื่อมต่อซ้อนกับโปรเซสที่ยังค้าง
2. **Module 02 & 05 — Complete `.NET 10 win-x86` Scanner Time Runtime & Binary Provenance (`ScannerReader/ScannerTimeCli.*`, `Preflight_Sam_Att.ps1`, `BootstrapRuntime.ps1`):**
   - คอมไพล์และบรรจุไฟล์ Runtime ของ `ScannerTimeCli` ครบชุดจาก `.NET 10.0 SDK` (`net10.0`, `win-x86`, `x86`, PE Machine Type `0x014c`, Deterministic Build): `ScannerTimeCli.exe`, `ScannerTimeCli.dll`, `ScannerTimeCli.deps.json`, `ScannerTimeCli.runtimeconfig.json` และ `ScannerTimeCli.manifest.json` โดยไม่แตะต้อง `ScannerReader/ScannerSyncCli.exe` (`SHA-256: 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`)
   - เพิ่มโหมด Runtime Smoke Test (`--version`, `--help`, `--smoke-test`) ที่รันไบนารีจริงโดยไม่ต้องเชื่อมต่อเครื่องสแกนจริง และบังคับตรวจสอบความครบถ้วน + SHA-256 + Source Provenance แบบ Fail-Closed (`SCANNER_TIME_RUNTIME_INCOMPLETE`, `SCANNER_TIME_ARTIFACT_TAMPERED`, `SCANNER_TIME_PROVENANCE_MISMATCH`)
3. **Module 03 — Server Time Trust Hardening (`timeService.ts`, `env.ts`):**
   - บังคับตรวจสอบ `w32time` running, Time Source ที่เชื่อถือได้, `Stratum` ต้องเป็นตัวเลข `1..15` เท่านั้น (หาก `null`, `0` หรือ `>= 16` จะ Fail-Closed ทันที), `Leap Indicator` ต้องไม่ใช่ `3 (not synchronized)`, `Last Successful Sync Time` ต้องแปลงค่าได้จริงและมีอายุไม่เกินเกณฑ์ (`SCANNER_SERVER_TIME_MAX_SYNC_AGE_SEC`, ค่าเริ่มต้น 4 ชั่วโมง) และผลตรวจสอบต้องไม่หมดอายุ (`SCANNER_SERVER_TIME_TRUST_TTL_MS`, ค่าเริ่มต้น 30 วินาที) ก่อนอนุญาตให้สั่ง `SetTime`
4. **Module 04 — Backward Time Adjustment Race Protection & Read-Only Impact Assessment (`timeService.ts`, `Program.cs`):**
   - อ่านเวลาจริงจากเครื่องสแกนซ้ำอีกครั้งภายใน Device Lock ก่อนสั่ง `SyncTime` (`Pre-Sync Live Time Re-Read`) หากค่าความต่างเปลี่ยนไปเกินขอบเขตที่ผู้ดูแลระบบกดยืนยันไว้จะยกเลิกด้วย `409 BACKWARD_CONFIRMATION_SCOPE_MISMATCH` ทันที และส่งพารามิเตอร์ `--allow-backward` + `--confirmed-offset-sec` ให้ `ScannerTimeCli.exe` ตรวจสอบซ้ำภายในก่อนเรียก `FK_SetDeviceTime`
   - เพิ่มการประเมินผลกระทบแบบ Read-Only (`assessBackwardAdjustmentImpactReadOnly`) ต่อ `raw_scans`, `attendance` และงวดเดือนที่ปิดรอบแล้ว (`monthly_closings`) พร้อมบันทึกรายละเอียดครบถ้วนลง `audit_logs`
5. **Module 06 — Direct CLI Execution Security & Cross-Process Device Lock (`Program.cs`, `timeService.ts`):**
   - ป้องกันการรัน `ScannerTimeCli.exe --mode SyncTime` โดยตรงผ่าน Command Line เพื่อข้ามการตรวจสิทธิ์และ Server Time Trust ของ Backend ด้วย Single-Use Backend Authorization Ticket (`.locks/synctime-ticket-*.json` + Environment Token อายุสั้น 30 วินาที ไม่มี Secret บน CLI Argument; หากเรียกตรงจะถูกปฏิเสธด้วย `DIRECT_CLI_SYNCTIME_FORBIDDEN` exit code `11`)
   - เพิ่ม Cross-Process File Lock (`.locks/scanner-device-*.lock`) เพื่อป้องกันการรัน `GetTime` ชนกับ `ScannerSyncCli.exe` ที่กำลังดึงข้อมูลสแกน
6. **Module 07 & 08 — Automated Test Suite (`HF241-01 .. HF241-16`), CI & Documentation:**
   - เพิ่มชุดทดสอบ `Group G (HF241-01 .. HF241-16)` ใน `backend/tests/scanner-time-management-hf24.test.ts` (รวม 58 กรณีทดสอบในไฟล์เดียว: `HF24-01..42` + `HF241-01..16`) และอัปเดต `.github/workflows/ci.yml` + เอกสารภาษาไทย

---

## [v2.1.16 — HOTFIX #24 FINAL — SCANNER TIME MANAGEMENT — ALL-IN-ONE EDITION (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-04

ฐาน Release ต่อเนื่องจาก HOTFIX #23 FINAL เพื่อเพิ่มระบบตรวจสอบและปรับตั้งเวลาเครื่องสแกนลายนิ้วมือให้ตรงกับเวลา Server ของโรงพยาบาล (`Read Time → Compare Time → Set Time → Verify Time`) โดยใช้โปรแกรมแยกเฉพาะ **`ScannerTimeCli.exe`** ตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION**:

1. **Modules 01–03 — `ScannerTimeCli.exe` (`.NET 10 win-x86`, 32-bit Native SDK Integration) (`ScannerTimeCli/ScannerTimeCli.csproj`, `ScannerTimeCli/Program.cs`, `ScannerReader/ScannerTimeCli.*`):**
   - สร้างโปรแกรม Console C# `.NET 10` (`net10.0`, `win-x86`, PE Machine Type `0x014c`) แยกจาก `ScannerSyncCli.exe` เดิมอย่างชัดเจน โดยไม่แก้ไขไฟล์ `ScannerReader/ScannerSyncCli.exe` เดิม (`SHA-256: 40b7d07642d907328b3c02e054599f7a13a6b58a85df9e2b8fb3ea48a0181db2`)
   - เชื่อมต่อผ่าน `FK623Attend.dll` (`FK_ConnectNet`, `FK_GetDeviceTime`, `FK_GetDeviceTime_1`, `FK_SetDeviceTime`, `FK_SetDeviceTime_1`, `FK_EnableDevice`, `FK_GetLastError`, `FK_DisConnect`) พร้อมเรียก `FK_DisConnect` ใน `finally` เสมอ
   - รองรับโหมด `GetTime` (อ่านเวลาและเปรียบเทียบความต่าง `offsetSeconds = Scanner Time - Server Time`) และ `SyncTime` (อ่านเวลาก่อนปรับ -> ดึงเวลา Server ล่าสุด `Asia/Bangkok` -> ตั้งเวลาเครื่องสแกน -> อ่านค่ากลับมายืนยันภายในเกณฑ์ `±5 วินาที` หากเกินหรืออ่านกลับไม่ได้จะคืน `VERIFICATION_FAILED` exit code `6`) และปฏิเสธการส่งรหัสผ่านทาง CLI (`CLI_PASSWORD_ARGUMENT_FORBIDDEN`)
2. **Module 04 — Read-Only Server Time Trust Inspection (`backend/src/modules/scanners/timeService.ts`):**
   - ตรวจสอบสถานะ `Windows Time Service` (`w32time`), `w32tm /query /status`, Time Source และเขตเวลา `Asia/Bangkok` แบบ Read-Only
   - บล็อกการปรับเวลาเครื่องสแกน (`409 SERVER_TIME_UNTRUSTED`) หากเวลา Server ไม่ผ่านเกณฑ์ความน่าเชื่อถือ แต่ยังอนุญาตให้กดตรวจสอบเวลา (`GetTime`) แบบ Read-Only พร้อมแสดงคำเตือน
3. **Modules 05–08 — Backend Integration, Shared Device Lock, RBAC, Audit & Data Protection (`timeService.ts`, `scanners/routes.ts`):**
   - ใช้ Device-Level Concurrency Lock ร่วมกันระหว่าง `ScannerSyncCli.exe` (ดึงข้อมูลสแกน) และ `ScannerTimeCli.exe` (`GetTime`/`SyncTime`) พร้อมรอโปรเซสลูกจบจริงเมื่อเกิด Timeout ก่อนปลดล็อก
   - ดึง IP/Port จากตาราง `scanner_devices` บน Server เท่านั้น และปฏิเสธการส่ง IP/Port/Executable Path จากฝั่ง Client (`400 CLIENT_PARAMETER_OVERRIDE_FORBIDDEN`)
   - บังคับสิทธิ์ `ADMIN` เท่านั้นสำหรับ `SyncTime` (หาก `RESPONSIBLE_STAFF` หรือ `GENERAL_USER` พยายามเรียกจะคืน `403` และบันทึก `SCANNER_TIME_SYNC_DENIED` ลง `audit_logs`)
   - แจ้งเตือนและบังคับยืนยัน (`acknowledgeBackwardAdjustment: true`) เมื่อการปรับเวลาจะย้อนเวลาเครื่องสแกนกลับ (`offsetSeconds > 0`) และคุ้มครองข้อมูล `raw_scans` 100% (ไม่มีการแก้ไข/ลบข้อมูลเดิม และไม่มีการเพิ่มตารางหรือ Migration ใหม่)
4. **B3 & B5 — Scanner Time Management UI & 42 Automated Tests (`ScannerTimeManagementPanel.tsx`, `RawScansView.tsx`, `scanner-time-management-hf24.test.ts`):**
   - เพิ่มแท็บ **ตรวจสอบและปรับเวลาเครื่องสแกน** ภายใต้เมนูเดิม **เครื่องสแกนและซิงก์อัตโนมัติ** (ไม่เพิ่มเมนูใหม่ใน Sidebar) พร้อมแถบสถานะเวลา Server, การ์ดสรุป 5 การ์ด, ตารางเครื่องสแกน Responsive, หน้าต่างยืนยันพร้อมคำเตือนย้อนเวลา และตารางประวัติจาก `audit_logs`
   - เพิ่มชุดทดสอบ `backend/tests/scanner-time-management-hf24.test.ts` ครอบคลุมครบทั้ง 42 กรณีทดสอบ (`HF24-01 .. HF24-42`)

---

## [v2.1.15 — HOTFIX #23 FINAL — SECURE WEB UPDATE & ROLLBACK (SAM-DEV V1.3 FINAL EDITION)] — 2026-12-04

ฐาน Release ต่อเนื่องจาก HOTFIX #22.1 FINAL (`3d02a1494dab99f65d7191e0f68577ce92f0dedf`, CI Run #75) เพื่อพัฒนาระบบ Update Center ให้รองรับ **Secure Web Update & Secure Web Rollback** ครบวงจรตามมาตรฐาน **SAM-DEV V1.3 FINAL EDITION** โดยไม่กระทบ Business Rules เดิม:

1. **Module 01 — Secure Update Center & Authoritative Installation Identity (`release.ts`, `githubUpdateCenter.ts`, `github-update.ts`, `settings/routes.ts`, `DeploymentUpdateCenter.tsx`):**
   - บังคับใช้ `release-manifest.json` เป็นแหล่งอ้างอิงหลัก (Authoritative Single Source of Truth) ในสภาพแวดล้อม Production โดยไม่ใช้ `.git/HEAD` ที่ล้าสมัยทับซ้อน (`staleGitHeadIgnored: true`) และบล็อกการอัปเดต/Rollback ทันทีด้วย `INVALID_INSTALLATION_IDENTITY` (`409`) หาก `release-manifest.json` สูญหายหรือเสียหาย
   - แยกแสดง 4 แนวคิดเวอร์ชันอย่างชัดเจน (`1. Installed Release`, `2. Approved Release`, `3. GitHub Latest (Informational Only)`, `4. Last Known Good Release`) พร้อมสถานะ `SamAttUpdateWorker` Heartbeat และความพร้อมของระบบ (Readiness Gate)
2. **Module 02 — Approved Release & Artifact Security (`releasePolicy.ts`, `isolatedStaging.ts`):**
   - บังคับ 40-char Commit SHA และ 64-char `artifactSha256` (`autoUpdate: false` เสมอ), ป้องกันการแก้ไขไฟล์นโยบายผ่าน Web API (`assertApprovedReleasePolicyReadOnlyForWeb()` -> `403 POLICY_MUTATION_FORBIDDEN`)
   - ตรวจสอบ Archive Safety ก่อนแตกไฟล์ (`verifyArchiveEntriesSafety`: ป้องกัน Path Traversal `../`/`..\`, Symlink/Junction, Zip Bomb/Resource Exhaustion) และตรวจห้ามไฟล์ความลับติดมากับ Artifact (`assertNoForbiddenUnexpectedFilesInSource`: `.env`, `.key`, `.pem`, `.pfx`, `.p12`, `id_rsa`) รวมถึงตรวจ SHA-256 ซ้ำก่อน Activation (`STAGED_FILE_TAMPERED`)
3. **Module 03 & 04 — Independent Background Update Worker & Secure Request Queue (`scripts/UpdateWorker.ps1`, `releasePolicy.ts`):**
   - เพิ่ม Worker Heartbeat (`state/worker_heartbeat.json`), การกู้คืนคำขอที่ค้างใน `processing/*.json` เมื่อ Worker เริ่มทำงาน (`WORKER_INTERRUPTED_RECOVERY_REQUIRED` -> ย้ายไป `rejected/` และบันทึกสถานะ `RECOVERY_REQUIRED`), และการตรวจสอบอายุคำขอ (`expiresAt` -> `REQUEST_EXPIRED`)
   - จำกัดขนาด Payload คำขอสูงสุด `16 KB` (`REQUEST_PAYLOAD_TOO_LARGE`), จำกัดคิวรอสูงสุด `5` รายการ (`429 QUEUE_FULL`), ป้องกัน Shell Metacharacter Injection (`SHELL_INJECTION_REJECTED`), Path Traversal และ Replay Attack (`requestId` + `nonce` + `requestHash`)
4. **Module 05, 06 & 07 — Pre-Activation Backup Integrity, Automatic Application Rollback & Manual Web Rollback (`isolatedStaging.ts`, `jobStore.ts`, `settings/routes.ts`):**
   - สร้างและตรวจสอบ `backup-manifest.json` + `.sha256` sidecar ของทุกไฟล์ก่อนหยุดบริการ (`verifyBackupSnapshotIntegrity`), สงวนค่า `last_known_good.json` เดิมไว้หากอัปเดตไม่สำเร็จ, และแยกผลลัพธ์ `UPDATE_FAILED_ROLLBACK_SUCCESS` ออกจาก `RECOVERY_REQUIRED` พร้อมป้องกัน Infinite Update-Rollback Loop (`UPDATE_ROLLBACK_LOOP_BLOCKED`)
   - ตรวจสอบความสมบูรณ์ของ Snapshot, การอนุมัติ Rollback (`rollbackAllowed: true`) และความเข้ากันได้ของ Schema ฐานข้อมูล (`ROLLBACK_DB_INCOMPATIBLE`) ก่อนอนุญาตให้สั่ง Manual Rollback ผ่านหน้าเว็บ
5. **Module 08..13 & Regression Suite (`workPolicyService.ts`, `backend/tests/secure-web-update-hf23.test.ts`):**
   - แสดงความคืบหน้า 9 ขั้นตอนภาษาไทยมาตรฐาน (`CANONICAL_9_STAGES_THAI`) พร้อมการรอเชื่อมต่อใหม่ระหว่าง `SamAttV2Standalone` รีสตาร์ทพอร์ต `4101`
   - ปิดช่องโหว่ Optimistic Concurrency บน `PUT /shifts/work-policies/:id` และ `POST /shifts/work-policies/:id/deactivate` (`OPTIMISTIC_CONCURRENCY_TOKEN_REQUIRED` + Atomic SQL Compare-and-Swap บน `updated_at`)
   - เพิ่มชุดทดสอบ `backend/tests/secure-web-update-hf23.test.ts` ครอบคลุมครบทั้ง 54 กรณีทดสอบ (`HF23-01 .. HF23-54`)

---

## [v2.1.14 — HOTFIX #22.1 FINAL — SECURITY & DATA INTEGRITY HARDENING] — 2026-12-04

ฐาน Release ต่อเนื่องจาก HOTFIX #22 FINAL (`2101f00109e8d9d61726157993904158f243894d`, CI Run #74) เพื่อยกระดับความปลอดภัยและความถูกต้องของข้อมูล 7 ประเด็น (**HF22-R01 .. HF22-R07**) โดยไม่เปลี่ยน Sidebar, Design System หรือ Business Rules เดิม:

1. **HF22-R01 — SSRF & DNS Rebinding Protection (`backend/src/modules/holidays/syncService.ts`):**
   - บังคับ HTTPS พอร์ต `443` เท่านั้น, Allowlist ระดับโดเมน/Subdomain Boundary (`soc.go.th`, `thaigov.go.th`, `ratchakitcha.soc.go.th`, `data.go.th`) พร้อม Unicode/Punycode Canonicalization, ปฏิเสธ IP Literal / Userinfo / Non-443 Port / Private & Reserved IPv4+IPv6+IPv4-mapped+Zone-ID
   - Pin IP ที่ผ่านการตรวจสอบใน `https.Agent({ keepAlive: false })` + custom `lookup` + `servername` (SNI) + `rejectUnauthorized: true`, ตรวจสอบ `socket.remoteAddress` ซ้ำหลังเชื่อมต่อ, ปิด Proxy (`agent` ตรง) และ Max 3 Redirect Hops แบบ Manual (`TOO_MANY_REDIRECTS`) โดย Revalidate ทุก Hop และไม่มี Auto-Retry
2. **HF22-R02 — Streaming Size Limit, Decompression Guard & Strict MIME (`backend/src/modules/holidays/syncService.ts`):**
   - จำกัดขนาดไฟล์สูงสุด `2 MB` ทั้งระดับ `Content-Length`, Wire Bytes และ Decompressed Bytes (`zlib` gunzip/inflate/brotliDecompress) พร้อมทำลาย Socket/Request/Stream ทันทีเมื่อเกินขนาด
   - Timeout สูงสุด `8 วินาที` เคลียร์ Timer ใน `finally` เสมอ, Allowlist เฉพาะ MIME `application/json`, `text/csv`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (แยก HTML เป็น `HONEST_UPSTREAM_LIMITATION` และ XML/ชนิดอื่นเป็น `UNSUPPORTED_CONTENT_TYPE`), และจำกัดขนาดตารางในหน่วยความจำระหว่าง Parse
3. **HF22-R03 — Fail-Closed Holiday & Period Lock Loading (`adapter.ts`, `holidays/service.ts`, `periods/lock.ts`, `app.ts`):**
   - เมื่อตาราง `hospital_holidays` มีคอลัมน์ `approval_status` (Schema 007+) บังคับ `approval_status = 'APPROVED'` เท่านั้น (ไม่ตีความ `NULL`, `PENDING`, `REJECTED` เป็น `APPROVED` และยังคงความเข้ากันได้กับ Schema 006)
   - ยกเลิก Fallback ที่คืน `[]` หรือถือว่างวดเปิดเมื่อ Query ล้มเหลว/ตารางหาย; โยน `HolidayDataUnavailableError`, `PeriodLockUnavailableError` และ `DatabaseUnavailableError` เป็น HTTP `503`
4. **HF22-R04 — Migration 007 & Production Startup Safety:**
   - คงไฟล์ Migration `database/migrations/001..007` แบบ Immutable (ไม่แก้ไขไฟล์ Migration ที่ Release แล้ว), ยืนยัน Read-Only Startup บน MySQL/Production (`startupReadOnlyOnMysql: true`) และความเข้ากันได้ Schema `006`/`007`
5. **HF22-R05 — Government Holiday Source Verification (`syncService.ts`, `adapter.ts`, `HospitalHolidaysTab.tsx`):**
   - ปฏิเสธ URL หน้าแรกของหน่วยงานรัฐ (เช่น `https://data.go.th`, `https://soc.go.th`, `https://www.thaigov.go.th`, `https://ratchakitcha.soc.go.th`) ด้วย `INVALID_HOMEPAGE_ENDPOINT`, ถอดค่าเริ่มต้น `'https://data.go.th'` ออกจาก Runtime, คงค่าเริ่มต้นเป็น `NULL` (`SOURCE_NOT_CONFIGURED`) และปิด Auto-Sync (`autoSyncSupported: false`) พร้อมแนะนำการใช้ CSV/XLSX + HR Approval
6. **HF22-R06 — Historical Shift, Policy & Attendance Integrity (`workPolicyService.ts`, `smartScheduling.ts`, `shifts/routes.ts`, `processor.ts`, `syncService.ts`):**
   - ป้องกันการสร้าง/แก้ไข/ปิดใช้งาน/Revert นโยบายเวลาทำงานหรือ Legacy Transition ทับงวดที่ปิดรอบแล้ว (`409 PERIOD_CLOSED`, ยกเว้นเฉพาะการกำหนด `effectiveTo >= lastClosedMonthEnd` โดยไม่แก้กติกาย้อนหลัง)
   - บังคับ `previewDigest` (`409 STALE_PREVIEW`) และ Optimistic Concurrency (`expectedUpdatedAt` / `CONCURRENT_MODIFICATION`), ครอบ Atomic `dbTransaction` บน Holiday Batch Approve/Reject และตรวจงวดปิดซ้ำก่อนอนุมัติ
   - ห้ามยกเลิก/เขียนทับกะงาน (`DELETE`, `daily-cell-sync`, `daily-cell-action`, `bulk`, `copy-month`, `rotating-pattern`) ที่มี `attendance.review_status = 'VERIFIED_APPROVED'` หรือ `is_locked_period = 1` (`409 VERIFIED_ATTENDANCE_PROTECTED`)
   - ปกป้องแถว `attendance` ที่ `is_locked_period = 1` ใน `processor.ts` (ตั้งค่า `late_scan_review_required = 1` เมื่อพบการเปลี่ยนแปลงสำคัญ โดยไม่แก้ข้อมูลเดิม และคงพฤติกรรม `ATT-13 NEEDS_RE_REVIEW` บนงวดเปิด + `raw_scans` Append-Only)
7. **HF22-R07 — Documentation & Regression Suite (`HF221-01..HF221-37`):**
   - อัปเดต Runbook, Matrix และเพิ่มชุดทดสอบ `backend/tests/security-integrity-hf221.test.ts` (22 ไฟล์ทดสอบใน `npm test` + `npm run test:ci`)

---

## [v2.1.12 — HOTFIX #21 — HR WORK CENTER COUNT & FILTER CONSISTENCY] — 2026-12-03

### 1. Root Cause Analysis (UAT Issue: Tab Badges vs Table Totals Mismatch)
- **`backend/src/modules/hr/workCenter.ts`:**
  - คำสั่ง SQL `rangeQueueRows` ใช้ `LIMIT 300` ทำให้ข้อมูลเกิน 300 รายการในเดือนถูกตัดทิ้งตั้งแต่ระดับฐานข้อมูล
  - ระบบคำนวณ `bucketCounts` (`URGENT`, `TODAY`, `PENDING`, `COMPLETED`) จากผล `300` รายการ (เช่น `165 + 100 + 35 + 0 = 300`) แต่ตัด `queueItems` ที่ส่งให้ Frontend ด้วย `.slice(0, 200)` (`108` เร่งด่วน + `92` วันนี้ = `200`) ส่งผลให้รายการ `PENDING` (`รอ HR ตรวจ`) ทั้งหมด `35` รายการซึ่งอยู่หลังลำดับที่ 200 ถูกตัดทิ้ง จนตารางแสดง `0` รายการแม้แท็บแสดง `35`
  - ใช้ `INNER JOIN personnel` ซึ่งอาจทำให้รายการลงเวลาตกหล่นหากไม่มีแถวบุคลากรคู่กัน
- **`frontend/src/pages/HrWorkCenterView.tsx`:**
  - แท็บ `ทั้งหมด` ใช้ `queueItems.length` (`200`) แทนจำนวนทั้งหมดจริงก่อนแบ่งหน้า และทำการกรอง/แบ่งหน้าซ้ำจากชุดข้อมูลที่ถูกตัดตอนมาแล้ว

### 2. Single Source of Truth Fix (Backend & Frontend)
- **`backend/src/modules/hr/workCenter.ts`:**
  - ยกเลิก `LIMIT 300` และ `queueItems.slice(0, 200)` ทั้งหมด และเปลี่ยนเป็น `LEFT JOIN personnel` พร้อม `COALESCE` เพื่อไม่ให้ข้อมูลลงเวลาหาย
  - แยกฟังก์ชัน Single Source of Truth: `classifyWorkCenterQueueItem`, `computeWorkCenterBucketCounts`, `matchesWorkCenterSearch` และ `filterAndPaginateWorkCenterQueue` ใช้กฎจำแนกเดิมเดียวกันทั้งการนับ Badge และตาราง
  - รองรับ Query Params `tab`, `search`, `page`, `pageSize` (`10`, `50`, `100`, `ALL`) โดยคำนวณ `bucketCounts`, `filteredBucketCounts` และ `totalItems` **ก่อน** การตัดหน้า (`Pagination`) เสมอ
- **`frontend/src/pages/HrWorkCenterView.tsx` & `frontend/src/pages/HrAttendanceView.tsx`:**
  - ผูกแท็บทั้ง 5 (`เร่งด่วน`, `วันนี้`, `รอ HR ตรวจ`, `เสร็จสิ้นแล้ว`, `ทั้งหมด`) และ `TablePaginationBar` เข้ากับ `bucketCounts` และ `totalItems` จาก Backend โดยตรง รองรับขนาดหน้า `10`, `50`, `100` และ `ทั้งหมด` พร้อมแสดงจำนวนผลลัพธ์เมื่อค้นหาอย่างชัดเจน และรีเฟรชอัตโนมัติผ่าน Event `sam-att:attendance-updated` เมื่อ HR ดำเนินการสำเร็จ

---

## [v2.1.11 — HOTFIX #20 — CI-ONLY TEST CONTRACT & PRODUCTION STAGING ISOLATION] — 2026-12-03

### 1. Confirmed Failure Root Cause (CI Run `47079593236`)
- ขั้นตอน `Win CI Upgrade Test 9/9` (`Stage 4b Automated Tests` บน Staging App ที่คัดลอกโดยไม่มีโฟลเดอร์ `tests/` ตาม HOTFIX #18) ล้มเหลวด้วย `Missing CI-only harness tests/ci/Test_Reconcile_Recovery_CI.ps1` ที่ `backend/tests/sam-dev-v13-adaptation.test.ts:696` (ผ่าน 196 / ล้มเหลว 2 จาก 198)
- จากการ Audit ไฟล์ทดสอบ `backend/tests/*.test.ts` ทั้งหมด 19 ไฟล์ พบการพึ่งพาไฟล์เฉพาะ Repository ได้แก่ `tests/ci/Test_Reconcile_Recovery_CI.ps1` (ใน `sam-dev-v13-adaptation.test.ts`) และ `.github/workflows/ci.yml` (ใน `sam-dev-v13-adaptation.test.ts`, `p0-update-worker-remediation.test.ts` และ `phase2-production-readiness.test.ts`)

### 2. Explicit Test Suite Separation (`package.json`, `tests/ci/`, `backend/tests/`)
- **Staged Application Runtime Suite (`npm test` -> `backend/tests/*.test.ts`):**
  - คงการตรวจสอบการทำงานของแอปพลิเคชัน, ความปลอดภัย Production (7-bit ASCII, ACLs, Lifecycle Lock, Approved Release Guard, ReleaseIdentity, Atomic Reconcile, Sandbox DB Isolation) และเพิ่ม **Subtest 10** ใน `backend/tests/sam-dev-v13-adaptation.test.ts` ตรวจสอบว่าไฟล์ `backend/tests/*.test.ts` ไม่พึ่งพา `.github/workflows/` หรือ `tests/ci/` และจำลองการ Stage เพื่อยืนยันว่าไฟล์ CI Harness ไม่ถูกคัดลอกเข้าสู่ Production Artifacts (โดยไม่ใช้เงื่อนไข `if (existsSync)` ข้าม Test แบบเงียบ)
- **Repository CI Compliance Suite (`npm run test:ci` -> `tests/ci/repository-ci-compliance.test.ts`):**
  - แยกการตรวจสอบเฉพาะระดับ Repository (`tests/ci/Test_Reconcile_Recovery_CI.ps1`, `.github/workflows/ci.yml`, HOTFIX #12–20 Workflow & Recovery Harness Assertions, PowerShell 5.1 Compatibility Audit รวม `tests/ci/*.ps1`) มาไว้ใต้ `tests/ci/` และเรียก `npm run test:ci` ใน `.github/workflows/ci.yml` อย่างชัดเจน

### 3. Production Staging Exclusion & Guardrail (`BootstrapRuntime.ps1`, `Stage_Build_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `isolatedStaging.ts`)
- เพิ่ม `.github` ร่วมกับ `@(".git", ".github", "Config", "Certs", "Logs", "logs", "Tools", "tests")` ใน `Invoke-SamAttRobocopyMirror` และ `DEFAULT_EXCLUDED_STAGE_TOP_DIRS` (`isolatedStaging.ts` + `cli-stage.ts`)
- เพิ่ม `Assert-SamAttNoForbiddenRepoArtifacts` ตรวจสอบ Fail-Closed หลังคัดลอกใน `Stage_Build_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Install_Sam_Att.ps1` และใน `scripts/Test_Windows_Upgrade_CI.ps1` Tests 4/6/7/9c เพื่อรับประกันว่า Clean Toolkit, Staged App และ Active App ปราศจาก `tests/`, `.github/`, `.git/` และ `Tools/` 100%

---

## [v2.1.10 — HOTFIX #19 — CI FINAL EXIT CODE PROPAGATION] — 2026-12-03

### 1. Confirmed Root Cause (Base Commit `049f4ac3dcb21931b1ad03cfe44a16f53e1f779a`)
- ขั้นตอน `Validate Windows PowerShell 5.1 AST Parsing, Atomic Lifecycle Lock Concurrency, Stale Recovery, Fail-Closed Corrupt Guard, DryRun, HealthCheck & Backup/Rollback Integrity` ใน `.github/workflows/ci.yml` รันการทดสอบ Negative Case สุดท้าย (`$rMissingPs = & $invokeCmdBat (Join-Path $isolatedEmptyTools "Check_Sam_Att.bat") '-DryRun'`) ซึ่งตั้งใจให้ `cmd.exe` คืนค่า `$LASTEXITCODE = 1`
- คำสั่งถัดมาจนจบ Step มีเฉพาะ PowerShell Cmdlets (`if`/`throw`/`Write-Host`/`Remove-Item`) ซึ่งไม่รีเซ็ต `$LASTEXITCODE` ใน Windows PowerShell 5.1 ทำให้ Epilogue ของ GitHub Actions (`shell: powershell`) ปิดท้ายด้วย `exit $LASTEXITCODE` ส่งผลให้รายงาน `Error: Process completed with exit code 1.` ทั้งที่ผลตรวจสอบ `[PASS]` ครบทุกข้อ

### 2. Targeted CI Exit-Code Fix & Multi-Step Audit
- **`.github/workflows/ci.yml`:** เพิ่ม `exit 0` เฉพาะตอนท้ายสุดของ Step Readiness **หลัง** คำสั่งตรวจสอบความถูกต้องทั้งหมดและการล้างโฟลเดอร์ชั่วคราว (`Remove-Item -Path $testRoot ...` และ `Write-Host "[PASS] All Windows Server PowerShell 5.1 Readiness & HOTFIX #12 Checks Succeeded."`) เพื่อคงการแพร่กระจายข้อผิดพลาดเมื่อเกิด `throw` จริงและไม่ใช้ `continue-on-error`
- **Audit CI Steps อื่นๆ ทั้งหมด:**
  - Step `Verify Exact Production Node.js Runtime (v26.13.1)`: จบหลัง `node -v` / `npm -v` (`$LASTEXITCODE = 0`) และตรวจเงื่อนไขเวอร์ชัน
  - Step `Run automated test suite on Windows Runner`: จบหลัง `npm test` พร้อมตรวจ `if ($LASTEXITCODE -ne 0) { throw ... }`
  - `tests/ci/Test_Reconcile_Recovery_CI.ps1` และ `scripts/Test_Windows_Upgrade_CI.ps1` (และ Step `Run Real Windows Production Upgrade Pipeline Regression Harness`): ต่างมี `exit 0` ปิดท้ายก่อน `finally` และตรวจ `if ($LASTEXITCODE -ne 0) { throw ... }` ครบถ้วน
- **`backend/tests/sam-dev-v13-adaptation.test.ts`:** เพิ่ม Regression Guard ตรวจว่า `.github/workflows/ci.yml` ไม่ใช้ `continue-on-error` และวาง `exit 0` ไว้ท้าย Readiness Step หลัง Cleanup/Assertion จริง

---

## [v2.1.9 — HOTFIX #18 — POWERSHELL COLLECTION SAFETY & TEST ISOLATION] — 2026-12-03

### 1. Root Cause Investigation (CI Run `47075085779`)
- **สาเหตุที่ CI ล้มเหลว (`PropertyNotFoundStrict,Backup_Sam_Att.ps1: The property 'Count' cannot be found on this object`):**
  - เมื่อ `Set-StrictMode -Version Latest` เปิดทำงานอยู่ระหว่างสร้าง Snapshot แรกใน Fixture `HF17TxTest` (มีผลลัพธ์ 1 รายการ) คำสั่ง `$allSnapshots = Get-ChildItem -Path $BackupRootDir -Directory -Filter "app_snapshot_*" | Sort-Object CreationTime -Descending` ใน `Backup_Sam_Att.ps1` คืนค่าเป็น Scalar `DirectoryInfo` แทน `DirectoryInfo[]` ทำให้การเข้าถึง `$allSnapshots.Count` โยน `PropertyNotFoundStrict` ทันที
- **ผลลัพธ์การ Audit สคริปต์ PowerShell ทั้งหมดภายใต้ `Set-StrictMode -Version Latest`:**
  - `Backup_Sam_Att.ps1`: ห่อ `$allSnapshots = @(...)` และ `$toRemove = @($allSnapshots | Select-Object -Skip $RetentionCount)`
  - `Install_Sam_Att.ps1`: ห่อ `$remoteAddresses = @(($FirewallRemoteAddress -split ",") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" })` เพื่อป้องกัน Scalar `[string]` เมื่อส่ง CIDR เดียว
  - `scripts/Stage_Build_Sam_Att.ps1` และ `scripts/UpdateWorker.ps1`: ตรวจสอบ `$null -ne $preflightObj.PSObject.Properties["pendingMigrations"]` ก่อนเข้าถึงและห่อ `@($preflightObj.pendingMigrations).Count` รวมถึง `$entries = @($entries | Select-Object -Last 500)`

### 2. Fault-Injection Isolation & CI-Only Harness Separation
- **ถอด Fault-Injection CLI Flag / Env Var และ Path Hardcode (`D:\...`) ออกจาก Production Scripts:**
  - ลบพารามิเตอร์ `-TestFaultInjectionPhase`, `-Simulate*`, ฟังก์ชัน `Test-SamAttFaultInjectionGate` และตัวแปร `SAM_ATT_CI_FAULT_INJECTION` ออกจาก `Reconcile_BackupMetadata_Sam_Att.ps1` และ `PowerShell/Reconcile_BackupMetadata_Sam_Att.ps1`
  - แยกตรรกะ Fault Injection ทั้งหมดไปไว้ใน CI Harness เฉพาะกิจ `tests/ci/Test_Reconcile_Recovery_CI.ps1` และเพิ่ม `"tests"` เข้าใน Root-Scoped Exclusion ของ `Invoke-SamAttRobocopyMirror` (`scripts/BootstrapRuntime.ps1`) เพื่อไม่ให้คัดลอกไฟล์ CI Test Harness ไปยังระบบ Production (โดยคง `backend/tests/` ไว้ตามเดิม)
- **ยกระดับ Isolation Guard แบบ Drive-Agnostic (`Assert-SamAttIsolatedCiHookTarget`):**
  - ฟังก์ชันภายใน `Write-SamAttAtomicUtf8File` และ `Invoke-SamAttBackupReconciliation` ยอมรับ `[scriptblock]$CiCheckpointHook` (ไม่เปิดเป็น CLI Parameter) โดยบังคับผ่าน `Assert-SamAttIsolatedCiHookTarget` ซึ่งตรวจ:
    1. Path ต้องเป็น Absolute ใน OS Temp Canonical Root (`[System.IO.Path]::GetTempPath()`) ภายใต้ไดเรกทอรี `sam_att_ci_*` เท่านั้น (ปฏิเสธ Relative/UNC/Workspace Path)
    2. ต้องพบไฟล์ Regular File Marker `.sam_att_ci_isolated_fixture.marker` ที่มีเนื้อหาตรงตามสัญญา `SAM_ATT_CI_ISOLATED_TEST_FIXTURE_ONLY`
    3. ป้องกัน Reparse Point / NTFS Junction / Symlink ตลอดทั้งห่วงโซ่ Path
    4. ปฏิเสธ Path ของระบบ Production แบบไม่ผูกติดตัวอักษรไดรฟ์ (`C:\`, `D:\`, `E:\`, Custom Env `SAM_ATT_*`, Service Binary ImagePath, หรือ Artifact เช่น `Service\SamAttV2Standalone.xml`)

### 3. Comprehensive Regression Tests (`tests/ci/Test_Reconcile_Recovery_CI.ps1` & `.github/workflows/ci.yml`)
- ทดสอบ Zero/Single/Multiple Collections และการตัด Snapshot เก่าตาม `-RetentionCount` ภายใต้ `Set-StrictMode -Version Latest`
- ทดสอบ Negative Cases ของ Isolation Gate รวมถึง `mklink /J` (NTFS Junction), Multi-Drive Production Rejection และยืนยันการยกเว้น `tests\` ใน `Invoke-SamAttRobocopyMirror`
- คงชุดทดสอบ ACL Preservation (`5a`–`5e`) และ Transactional Recovery Scenarios **A–H** บน Isolated CI Fixture ครบถ้วน

---

## [v2.1.8 — HOTFIX #17 — FINAL STABILIZATION & END-TO-END RECOVERY AUDIT] — 2026-12-03

### 1. Root Cause Investigation (CI Run `47073094284`)
- **สาเหตุที่ชุดทดสอบ `(5f)` ใน CI ล้มเหลว (`Reconcile -Apply must throw RECONCILIATION_WRITE_FAILED`):**
  - ชุดทดสอบเดิมเปิด `backup-manifest.json.sha256` ด้วย `FileShare.None` **ก่อน** เรียก `Reconcile_BackupMetadata_Sam_Att.ps1 -Apply` ส่งผลให้ Phase 1 (Pre-Validation Read ที่ `Read-SamAttSha256SidecarValue` ใน `scripts/ReleaseIdentity.ps1`) เกิด `System.IO.IOException` (`MethodInvocationException`) ก่อนจะเข้าสู่ขั้น `Acquire-AtomicLifecycleLock` และการเขียนไฟล์ จึงไม่เคยไปถึงขั้น Atomic Replacement และไม่ควรโยน `RECONCILIATION_WRITE_FAILED`
- **จุดเสี่ยงเชิงธุรกรรมและ Windows PowerShell 5.1 ที่พบจากการ Audit เพิ่มเติม:**
  1. กรณี `last_known_good.json.sha256` ไม่เคยมีอยู่ก่อนหน้า (Legacy LKG) แล้วยกเลิกระหว่างทาง ยังขาด Ledger ระดับไฟล์สำหรับลบไฟล์ที่เพิ่งสร้างใหม่และข้ามไฟล์ที่ยังไม่ถูกแตะ (`Untouched`/`Skipped`)
  2. การตรวจสอบความถูกต้องหลังเขียน (`PostWriteVerification`) และการบันทึก Audit Log (`backup_reconciliation_audit.log`) ยังไม่ได้ทำ Transactional Rollback ครบวงจร
  3. ฟังก์ชัน `$invokeCmdBat` ใน `.github/workflows/ci.yml` Section `# 6` เรียก `cmd.exe /d /c ... 2>&1` ภายใต้ `$ErrorActionPreference = "Stop"` ซึ่งใน Windows PowerShell 5.1 จะโยน `NativeCommandError` ทันทีเมื่อคำสั่งทดสอบ Negative Case เขียน stderr

### 2. Transactional Recovery Hardening (`Reconcile_BackupMetadata_Sam_Att.ps1`)
- **Per-File Transaction Ledger & Verified Rollback:**
  - ติดตามสถานะรายไฟล์ (`Role`, `Target`, `Orig`, `ExistedOriginally`, `Security`, `CreationTimeUtc`, `Sha256`, `Attempted`) ข้ามไฟล์ที่ยังไม่ได้เขียนจริง และไม่เขียนทับไฟล์ที่เนื้อหา/เวลา/NTFS ACL ยังตรงกับต้นฉบับ
  - ลบ `last_known_good.json.sha256` หรือ `last_known_good.json` ที่สร้างขึ้นใหม่โดยอัตโนมัติเมื่อ Rollback หากไม่เคยมีอยู่เดิม พร้อมตรวจสอบความสอดคล้องของ `backup-manifest.json` + `.sha256` + LKG หลังกู้คืน
  - แยกสถานะ `RecoveryStatus=VERIFIED_ROLLBACK` กับ `RECONCILIATION_ROLLBACK_FAILED` (`RECOVERY_FAILED_ARTIFACTS_RETAINED`) โดยคงไดเรกทอรี `reconciliation_originals_*` ไว้เมื่อกู้คืนไม่สำเร็จ และปล่อย `lifecycle.lock` เสมอในบล็อก `finally`
  - ครอบ Post-Write Verification และ Audit Log Write ไว้ใต้ Transactional Rollback (`RECONCILIATION_POST_VERIFY_FAILED`, `RECONCILIATION_AUDIT_LOG_FAILED`)
- **Production-Gated Deterministic Test Hooks (`Test-SamAttFaultInjectionGate`):**
  - รองรับพารามิเตอร์ `-TestFaultInjectionPhase` (`OriginalPreservation`, `AtomicReplaceBeforeMutation`, `AfterManifestBeforeSha256`, `DuringLastKnownGood`, `PostWriteVerification`, `AuditLogWrite`, `UnrecoverableRecovery`, `PreValidationRead`) เฉพาะเมื่อ `SAM_ATT_CI_FAULT_INJECTION=1` และไม่ใช่ Path Production (`D:\WebApps\Sam_Att`, `D:\Backups\Sam_Att`, `D:\Deployments\Sam_Att`) มิฉะนั้นโยน `FAULT_INJECTION_FORBIDDEN_IN_PRODUCTION` ทันที

### 3. CI Verification & PS 5.1 Runtime Audit (`.github/workflows/ci.yml` & `backend/tests/sam-dev-v13-adaptation.test.ts`)
- แยกชุดทดสอบ `(5f)` บน Fixture อิสระ `HF17TxTest` ออกเป็น **Scenarios A–H** (Pre-Validation Read Lock + Diagnostics, Production Fault-Injection Gate, Original Preservation Failure, Atomic Pre-Mutation Failure, After-Manifest-Before-SHA256, Legacy & Canonical LKG Replacement, Post-Write Verify & Audit Log Rollback, Unrecoverable Artifact Retention และ Lifecycle Lock Contention)
- แก้ไข `$invokeCmdBat` ใน `.github/workflows/ci.yml` ให้สลับ `$ErrorActionPreference = "Continue"` เฉพาะรอบเรียก `cmd.exe /d /c ... 2>&1` บน Windows PowerShell 5.1 เพื่อไม่ให้ชน Negative Exit Code ของการทดสอบ 6 `.bat` Launchers
- เพิ่ม Static Guard ใน `backend/tests/sam-dev-v13-adaptation.test.ts` ตรวจความครบถ้วนของ Transaction Recovery, Scenarios A–H และการห้ามหลุด Test Fault-Injection Hooks เข้าไปใน Backend Web Endpoints

---

## [v2.1.7 — HOTFIX #16 — WINDOWS POWERSHELL 5.1 NTFS API COMPATIBILITY] — 2026-12-03

### 1. Root Cause Investigation
- **สาเหตุที่ CI ล้มเหลว (`PropertyNotFoundStrict` ที่ `Reconcile_BackupMetadata_Sam_Att.ps1` บรรทัดที่ 124 ใน `Get-SamAttFileSecuritySnapshot`):**
  - คลาสพื้นฐาน `System.Security.AccessControl.ObjectSecurity` (`FileSecurity`) ของ .NET Framework ใช้ชื่อ Property ว่า `AreAccessRulesProtected` (พหูพจน์มี `s`) แต่โค้ดเรียก `$sec.AreAccessRuleProtected` ภายใต้ `Set-StrictMode -Version Latest` จึงเกิด `PropertyNotFoundStrict` ทันที

### 2. Targeted Fix & Complete HOTFIX #15 .NET / PS 5.1 API Audit
- **แก้ไข `Reconcile_BackupMetadata_Sam_Att.ps1` (บรรทัดที่ 124):**
  - เปลี่ยนเป็น `AreAccessRuleProtected = [bool]$sec.AreAccessRulesProtected` โดยคง Contract Property `AreAccessRuleProtected` ของอ็อบเจกต์ Snapshot เดิมไว้ทั้งหมดโดยไม่แก้แบบ Blanket Replacement
- **Audit API ของ .NET Framework / Windows PowerShell 5.1 ทั้งชุดของ HOTFIX #15:**
  - ตรวจสอบ `FileSecurity` (`GetOwner`, `GetGroup`, `GetSecurityDescriptorSddlForm`, `GetAccessRules`, `SetOwner`, `SetGroup`, `SetSecurityDescriptorSddlForm`, `SetAccessRuleProtection`, `AddAccessRule`, `AreAccessRulesProtected`), `[System.IO.File]::GetAccessControl`/`SetAccessControl`/`Replace`/`Copy`/`Delete`/`ReadAllText`, `[System.Security.Principal.SecurityIdentifier]`, `[System.Security.AccessControl.FileSystemAccessRule]` (3-arg และ 5-arg) และ `[System.IO.FileStream]` (`CreateNew`/`Truncate` + `Flush($true)`) ไม่พบชื่อ Property/Method หรือ Overload ที่ไม่เข้ากันเพิ่มเติม
- **ยกระดับการทดสอบและการป้องกันซ้ำ:**
  - เปิด `Set-StrictMode -Version Latest` ครอบชุดทดสอบ Security Snapshot, Atomic Replacement, Recovery และ Reconciliation Rollback ใน `.github/workflows/ci.yml` พร้อมเพิ่มการตรวจยืนยัน `OwnerSid` และ `GroupSid`
  - เพิ่ม Targeted Guard ใน `.github/workflows/ci.yml` และ `backend/tests/sam-dev-v13-adaptation.test.ts` ห้ามเรียก `.AreAccessRuleProtected` บน .NET `FileSecurity`/`ObjectSecurity` อีกในอนาคต

---

## [v2.1.6 — HOTFIX #15 — ATOMIC REPLACEMENT & NTFS ACL PRESERVATION] — 2026-12-03

### 1. Root Cause Investigation
- **สาเหตุที่ `Write-SamAttAtomicUtf8File` ไม่รักษา Protected Explicit NTFS ACL Rules บน Windows PowerShell 5.1:**
  1. `Get-Acl` คืนค่า `FileSecurity` ที่ไม่ได้ตั้ง Flag `AccessRulesModified = $true` ดังนั้นการส่งอ็อบเจกต์เดิมตรงๆ ให้ `Set-Acl` หลัง `[System.IO.File]::Replace(..., $true)` อาจไม่เขียน DACL กลับลงดิสก์ (หรือติดสิทธิ์ `Owner`) และ `catch {}` แบบเงียบใน `Write-SamAttAtomicUtf8File` รวมถึง `$capturePreservePair`/`$restorePreservedPairs` ซ่อน Error ทั้งหมดไว้
  2. `[System.IO.File]::Replace($tmpPath, $DestinationPath, $atomicBackupPath, $true)` ใช้ `ignoreMetadataErrors=$true` และสร้าง `$tmpPath` ด้วย Inherited ACL ก่อนเขียนข้อมูล ทำให้มีโอกาสหลุดสิทธิ์เดิม
  3. ชุดทดสอบใน `.github/workflows/ci.yml` อ้างอิงชื่อบัญชีภาษาอังกฤษ (`"NT AUTHORITY\Authenticated Users"`) แทน SID มาตรฐาน (`S-1-5-11`, `S-1-5-32-546`)

### 2. Security & Atomic Recovery Hardening (`Reconcile_BackupMetadata_Sam_Att.ps1`)
- **SID-Based NTFS Security Snapshot (`Get-SamAttFileSecuritySnapshot`, `Set-SamAttFileSecuritySnapshot`, `Assert-SamAttFileSecuritySnapshotEqual`):**
  - จับค่าและตรวจสอบ Owner SID, Group SID, `AreAccessRuleProtected`, SDDL ของ DACL และกฎ `Allow`/`Deny` ทั้งแบบ Explicit และ Inherited ด้วย `SecurityIdentifier` (ไม่ผูกกับภาษาเครื่อง)
  - กำหนดสิทธิ์จากไฟล์ต้นฉบับให้ไฟล์ชั่วคราว (`.tmp_*`) **ก่อน** เขียนเนื้อหา (Pre-Content Hardening via `FileMode.Truncate` + `Flush($true)`)
  - เปลี่ยน `[System.IO.File]::Replace(..., $atomicBackupPath, $false)` (`ignoreMetadataErrors=$false`) พร้อมลบ `catch {}` แบบเงียบทั้งหมด
- **Post-Replace Verification & Verified Recovery + Artifact Retention:**
  - ตรวจสอบเนื้อหา, `CreationTimeUtc`, Owner SID, `AreAccessRuleProtected` และกฎ ACL ทั้งหมดหลัง Replace — หากคืนค่า ACL หรือการตรวจสอบล้มเหลว จะไม่รายงาน Success เด็ดขาด
  - เมื่อเกิดข้อผิดพลาดหลังสร้าง `.atomicbak_*` ระบบจะกู้คืนไฟล์ต้นฉบับพร้อมตรวจสอบ SHA-256 + `CreationTimeUtc` + SID-based ACL และ **เก็บไฟล์ `.atomicbak_*` ไว้บนดิสก์หากไม่สามารถยืนยันการกู้คืนได้**
  - ปรับปรุง `$capturePreservePair` และ `$restorePreservedPairs` ใน Transaction Rollback ของ `Reconcile_BackupMetadata_Sam_Att.ps1` ให้รักษาและตรวจสอบทั้ง SHA-256 และ NTFS ACL โดยไม่กลืน Error

### 3. Windows PowerShell 5.1 & Static CI Coverage
- ขยายชุดทดสอบใน `.github/workflows/ci.yml` ด้วย SID (`S-1-5-11`, `S-1-5-32-546`) ครอบคลุม Protected DACL (`Allow` + `Deny`), Pure Inherited & Inherited+Explicit ACL, Exclusive Lock, Post-Replace Fault Recovery, Injected ACL Restoration Failure (`-SimulateAclRestorationFailure`), Retention ของ `.atomicbak_*` เมื่อ Recovery ล้มเหลว (`-SimulateRecoveryFailure`) และ End-to-End Reconciliation Rollback พร้อม Protected ACL

---

## [v2.1.5 — HOTFIX #14 — WINDOWS POWERSHELL 5.1 ENCODING COMPATIBILITY] — 2026-12-03

### 1. Root Cause Investigation
- **สาเหตุที่ CI ล้มเหลว (`MethodCountCouldNotFindBest: Cannot find an overload for "new" and the argument count: "1".` ที่ `.github/workflows/ci.yml` บรรทัดที่ 828):**
  - ชุดทดสอบใน `.github/workflows/ci.yml` เรียก `[System.Text.Encoding]::new($false)` ใน `WriteAllText($extraFile, "extra", ...)` ซึ่ง `[System.Text.Encoding]` เป็น Abstract Class ใน .NET Framework 4.x / Windows PowerShell 5.1 และไม่มี Constructor ที่รับ Boolean (`encoderShouldEmitUTF8Identifier`)

### 2. Targeted Fixes & Full PS 5.1 / .NET Constructor Audit
- **แก้ไข `.github/workflows/ci.yml` (จุดที่ผิดพลาดและการทำงานข้าม Timezone):**
  - เปลี่ยน `[System.Text.Encoding]::new($false)` เป็น `[System.Text.UTF8Encoding]::new($false)` เพื่อสร้าง UTF-8 โดยไม่มี BOM อย่างถูกต้องบน Windows PowerShell 5.1
  - ปรับ `$fixedCreationUtc` ในชุดทดสอบ Atomic Replacement เป็น `[DateTime]::new(2025, 3, 15, 8, 30, 0, [DateTimeKind]::Utc)` เพื่อป้องกันผลกระทบจาก Local Timezone ของ Windows Runner
- **Audit สคริปต์ `.ps1` และ `.yml` ทั้งระบบ:**
  - ตรวจสอบการเรียก `.NET` Constructor (`::new(...)`), `[System.Text.Encoding]`, `[Enum]`, `[System.IO.File]::Replace`, `[DateTime]`, `Get-Acl`/`Set-Acl` และ `New-Object` ทั่วทั้งสคริปต์ Production (`*.ps1`, `PowerShell/*.ps1`, `scripts/*.ps1`, `deployment/*.ps1`) และ `.github/workflows/ci.yml` ไม่พบจุดผิดพลาดอื่นเพิ่มเติม
- **เพิ่ม Static Regression Guard ใน `backend/tests/sam-dev-v13-adaptation.test.ts`:**
  - ตรวจสอบทุกไฟล์ `.ps1` และ `.github/workflows/ci.yml` เพื่อป้องกันไม่ให้มีการใช้ `[System.Text.Encoding]::new(...)` ซ้ำในอนาคต
  - คงการตรวจสอบความปลอดภัย, Negative Assertions และชุดทดสอบ Backup/Rollback จาก HOTFIX #12 และ #13 ไว้ครบถ้วน

---

## [v2.1.4 — HOTFIX #13 — ROLLBACK INTEGRITY CI REGRESSION] — 2026-12-03

### 1. Root Cause Investigation
- **สาเหตุที่ CI ล้มเหลว (`Rollback_Sam_Att.ps1 must fail with SNAPSHOT_FILE_HASH_MISMATCH`):** `scripts/ReleaseIdentity.ps1` (`Test-SamAttSnapshotDirectorySafety`) ตรวจสอบขนาดไฟล์ (`sizeBytes` -> `SNAPSHOT_FILE_SIZE_MISMATCH`) **ก่อน** ตรวจสอบค่า Hash (`sha256` -> `SNAPSHOT_FILE_HASH_MISMATCH`) ตามลำดับ Fail-Closed ที่ถูกต้อง
- ชุดทดสอบเดิมใน `.github/workflows/ci.yml` แก้ไฟล์ `AppSnapshot\server.ts` ด้วย `Set-Content -Value "// tampered content"` ซึ่งทำให้ความยาวไบต์ของไฟล์เปลี่ยนไปด้วย ระบบจึงโยน `SNAPSHOT_FILE_SIZE_MISMATCH` ก่อนถึงขั้นตรวจ SHA-256 และบล็อก `catch` ใน CI ยอมรับเฉพาะ `SNAPSHOT_FILE_HASH_MISMATCH`

### 2. Narrow CI Test Fix (Zero Changes to Production Integrity Verification)
- **ไม่มีการแก้ไขหรือลดทอน Logic ตรวจสอบความปลอดภัยของสคริปต์ Production (`scripts/ReleaseIdentity.ps1`, `Rollback_Sam_Att.ps1`):** คงการตรวจทั้งขนาดไฟล์และ SHA-256 แบบ Fail-Closed ไว้ครบถ้วน
- **แยกการทดสอบไฟล์ปลอมแปลงออกเป็น 2 กรณีอิสระใน `.github/workflows/ci.yml`:**
  1. **กรณีขนาดไฟล์ไม่ตรง (`(A1)`):** ใช้ `[System.IO.File]::ReadAllBytes` / `WriteAllBytes` เพิ่มความยาวไฟล์ 1 ไบต์ และตรวจรับเฉพาะ `SNAPSHOT_FILE_SIZE_MISMATCH`
  2. **กรณี SHA-256 ไม่ตรงโดยคงขนาดไฟล์เท่าเดิม (`(A2)`):** แก้ 1 ไบต์ (`-bxor 0x01`) โดยรักษาความยาวไบต์เท่าเดิมทุกประการ และตรวจรับเฉพาะ `SNAPSHOT_FILE_HASH_MISMATCH`
- **รักษาสภาพและการคืนค่า:** คืนค่าไบต์ต้นฉบับใน `finally` หลังแต่ละกรณี, ตรวจสอบการ Abort ก่อน Lock / หยุด Service / กู้คืนไฟล์ (`pre_stop_canary.txt`, `Config\.env`, `lifecycle.lock`) และยืนยันว่า `Rollback_Sam_Att.ps1 -DryRun` ผ่านบน Snapshot ปกติหลังคืนค่าแล้ว

---

## [v2.1.3 — HOTFIX #12 — BACKUP RELEASE IDENTITY & LAST KNOWN GOOD COMPATIBILITY] — 2026-12-03

### 1. Root Cause Analysis (Production Bugs A & B)
- **BUG A (Incorrect Backup Commit Metadata):** `Backup_Sam_Att.ps1` เดิมอ่านค่า `.git HEAD` ก่อน `release-manifest.json` ทำให้เครื่อง Production ที่มี `.git HEAD` ค้างอยู่รุ่นเก่า (`1beb26d623e6db3bb78c51be22b4eed179eb7b0c`) บันทึก Commit ผิดลงใน `backup-manifest.json` และ `last_known_good.json` ทั้งที่ไฟล์ `AppSnapshot\release-manifest.json` และไฟล์ทั้ง 271 ไฟล์ใน Snapshot เป็นเวอร์ชันจริงที่ถูกต้อง (`47d25d09755d508c5165796bdcc4493d18414dd5`)
- **BUG B (Last Known Good Schema Mismatch under StrictMode):** `Backup_Sam_Att.ps1` เดิมเขียนเฉพาะคีย์ `commitHash` แต่ `Check_Sam_Att.ps1` (ที่เปิด `Set-StrictMode -Version Latest`) อ่าน `$lkgObj.commitSha` ทำให้เกิด Error `UNREADABLE` และยังคืนค่า readiness PASS แม้การตรวจ Backup/Identity ล้มเหลว

### 2. Authoritative Release Identity & Canonical Metadata Fixes
- **โมดูลกลาง `scripts/ReleaseIdentity.ps1` (Read-Only, StrictMode-Safe, 7-bit ASCII):**
  - จัดลำดับความน่าเชื่อถือให้ `release-manifest.json` เป็น Authoritative Source สำหรับ Production (`PRODUCTION_ARTIFACT`) โดยไม่ยอมให้ `.git HEAD` ที่ล้าสมัยมาทับค่า และ Fail-Closed ทันที (`INVALID_RELEASE_MANIFEST` / `RELEASE_IDENTITY_UNESTABLISHED`) หาก Identity เสียหายหรือไม่ชัดเจน โดยยังคงรองรับ Dev Git Worktree (`DEV_CLEAN_GIT_WORKTREE` / `DEV_DIRTY_GIT_WORKTREE`) เมื่อไม่มี `release-manifest.json`
  - กำหนด Canonical Schema v2 (`schemaVersion = 2`, `commitSha` + `commitHash` ตรงกัน และ `last_known_good.json.sha256`) พร้อมรองรับไฟล์ Legacy `commitHash`-only / `commitSha`-only และปฏิเสธทันทีเมื่อ `commitHash != commitSha` (`CONFLICTING_COMMIT_METADATA`)
- **ปรับปรุง `Backup_Sam_Att.ps1`, `Check_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `Install_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Update_Sam_Att.ps1`:**
  - `Check_Sam_Att.ps1` ตรวจสอบ Backup, Checksum (`backup-manifest.json.sha256` & `last_known_good.json.sha256`), Embedded Manifest และ `approved-releases.json` (`rollbackAllowed = true`) และไม่อนุญาตให้รายงาน `[PASS]` หากเกิดความล้มเหลววิกฤต
  - `Rollback_Sam_Att.ps1` ปฏิเสธ `SNAPSHOT_IDENTITY_MISMATCH`, `CONFLICTING_COMMIT_METADATA`, `LKG_SNAPSHOT_COMMIT_MISMATCH` และ `SNAPSHOT_EMBEDDED_MANIFEST_MISSING` ในขั้นตอน Pre-Stop ก่อนหยุดบริการ `SamAttV2Standalone`

### 3. Safe Administrator-Only Backup Metadata Reconciliation (`Reconcile_BackupMetadata_Sam_Att.ps1`)
- เพิ่มยูทิลิตี้ `Reconcile_BackupMetadata_Sam_Att.ps1` และ `PowerShell\Reconcile_BackupMetadata_Sam_Att.ps1` ที่ทำงานแบบ **DryRun เป็นค่าเริ่มต้น**
- ก่อนปรับเทียบ Metadata ต้องผ่านการตรวจ: Checksum ของ Manifest เดิม, SHA-256 + ขนาดของทุกไฟล์ใน `AppSnapshot`, ไม่มีไฟล์แปลกปลอม (`VerifyExactFileSet`), `AppSnapshot\release-manifest.json`, `approved-releases.json` (`rollbackAllowed = true`) และหลักฐานการ Deploy อิสระ (`INDEPENDENT_EVIDENCE_REQUIRED` / `INDEPENDENT_EVIDENCE_CONFLICT`)
- โหมด `-Apply` บังคับสิทธิ์ OS Administrator และ Token ยืนยัน `-ConfirmReconciliation "RECONCILE_BACKUP_METADATA"` สำรอง Metadata เดิมไว้นอก `AppSnapshot` (`reconciliation_originals_*`), อัปเดตแบบ Atomic พร้อม `.sha256`, บันทึก Audit Log ลงใน `backup_reconciliation_audit.log` และไม่แตะต้อง Payload ใน `AppSnapshot`, Windows Service หรือฐานข้อมูล MySQL

### 4. Final Completion Hardening (FIX A & FIX B)
- **FIX A (BAT Launcher Compatibility & External `Tools/` Execution):**
  - แก้ไขอักขระพิเศษ `&` ใน `BAT/Check_Sam_Att.bat` และ `Check_Sam_Att.bat` (`System Readiness ^& Health Check`) และตรวจสอบ `echo` ทุกบรรทัดในไฟล์ `.bat` ทั้ง 12 ไฟล์ให้ปลอดภัยสำหรับ `cmd.exe` พร้อมรองรับการค้นหาสคริปต์เมื่อรันจากโฟลเดอร์ `Tools/` ภายนอก (`..\App\PowerShell\`, `SAM_ATT_APP_DIR`, `SAM_ATT_ROOT`)
  - เพิ่มการทดสอบรันจริงผ่าน `cmd.exe /d /c` บน Windows Runner ใน `.github/workflows/ci.yml` ครอบคลุมทั้ง 6 BAT Launchers, การส่งต่อพารามิเตอร์, การส่งคืน Exit Code และการทำงานจากโฟลเดอร์ `Tools/` ภายนอก
- **FIX B (PowerShell 5.1 Atomic File Replacement & Post-Lock Revalidation):**
  - แก้ไข `Write-SamAttAtomicUtf8File` ใน `Reconcile_BackupMetadata_Sam_Att.ps1` จาก `[System.IO.File]::Replace(..., $null)` (ซึ่งอาจ Error บน Windows PowerShell 5.1 / .NET 4.x) มาใช้ Backup Path เฉพาะตัวแบบ Unique (`.atomicbak_*`) รักษา NTFS ACL และ `CreationTimeUtc` เดิม พร้อมกู้คืนอัตโนมัติเมื่อเกิดความล้มเหลวและลบไฟล์ชั่วคราวทั้งหมดใน `finally`
  - เพิ่มการตรวจซ้ำ Post-Lock Revalidation (`Invoke-SamAttReconciliationVerification`) หลังถือ `lifecycle.lock` และก่อนแก้ไข Metadata ใดๆ พร้อมชุดทดสอบ Atomic Replacement, Recovery, Cleanup และ Lock Contention บน Windows PowerShell 5.1

---

## [v2.1.2 — HOTFIX #11 — CI APPROVED RELEASE TEST FIXTURE] — 2026-12-02

### 1. Root Cause Analysis (`UNAPPROVED_TARGET_COMMIT` at `Update_Sam_Att.ps1:145`)
- **สาเหตุที่แท้จริง:** ใน GitHub Actions Run `47048607610` (Commit `99076d7f497398cd454420e54fbabe45efdf8735`) ขั้นตอนทดสอบ DryRun ใน `.github/workflows/ci.yml` เรียก `Update_Sam_Att.ps1` และ `Check_Sam_Att.ps1` ด้วย `-TargetCommit 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b -ReleaseId "rel-v2.0.0-phase-b"` โดย **ไม่ได้สร้าง Temporary Test Fixture และไม่ได้ส่ง `-ApprovedReleasesPath`** ทำให้สคริปต์โหลดไฟล์ Production `approved-releases.json` ใน Repo Root (ซึ่งกำหนด `"approvedReleases": []` ไว้อย่างถูกต้อง) และระบบ Approved Release Security Guard ได้ปฏิเสธ Commit จำลองดังกล่าวด้วย `UNAPPROVED_TARGET_COMMIT` ตามนโยบายความปลอดภัย

### 2. CI Approved Release Test Fixture & Security Guard Hardening
- **Temporary Approved Release Fixture (`.github/workflows/ci.yml`):**
  - สร้างไฟล์ Policy ชั่วคราวในโฟลเดอร์แยก (`CiApprovedPolicyFixture\approved-releases.json`) ด้วย Schema มาตรฐาน (`schemaVersion = 1`, `autoUpdate = false`, `allowedRepository`, `allowedBranch`, `approvedReleases`) พร้อมกำหนด Test Commit (`1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b`) และ Test Release ID (`rel-ci-fixture-v2.1.1`) แยกจาก Production Policy 100%
  - ส่ง `-ApprovedReleasesPath $testPolicyPath` ไปยัง `Update_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `scripts\Stage_Build_Sam_Att.ps1`, `Check_Sam_Att.ps1`, `PowerShell\*.ps1` Wrappers และการเรียกผ่าน `powershell.exe -NoProfile -ExecutionPolicy Bypass -File`
  - ตรวจ SHA-256 Hash ของ Production Policy + Test Fixture และ Directory Baseline ก่อนและหลัง DryRun เพื่อยืนยันว่าไม่มี Side Effects และลบเฉพาะโฟลเดอร์ Test Fixture ชั่วคราวหลังทดสอบเสร็จ
  - เพิ่มการทดสอบ Negative Guards ครบทุกกรณี: Unapproved Commit (`UNAPPROVED_TARGET_COMMIT`), Production Policy Isolation (ไม่ส่ง `-ApprovedReleasesPath` ต้องถูกปฏิเสธ), Commit/Release Mismatch (`TARGET_COMMIT_RELEASE_MISMATCH`), Floating Reference `main`/`latest` (`FLOATING_REF_FORBIDDEN`), Invalid Policy (Malformed JSON, Invalid Schema `INVALID_POLICY_SCHEMA`, `autoUpdate = true` -> `AUTO_UPDATE_POLICY_FORBIDDEN`, Missing Explicit Policy Path -> `POLICY_MISSING`)
- **Schema & Policy Guard Hardening (`Update_Sam_Att.ps1` & `Check_Sam_Att.ps1`):**
  - เพิ่มการตรวจสอบ JSON Parsing (`INVALID_APPROVED_POLICY_JSON`), โครงสร้าง Schema (`INVALID_POLICY_SCHEMA` / `APPROVED_POLICY_SCHEMA_INVALID`) และตรวจสอบไฟล์ Policy เมื่อระบุ `-ApprovedReleasesPath`, `-TargetCommit` หรือ `-ApprovedReleaseId` โดยไม่ลดทอนหรือเพิ่ม Security Bypass ใดๆ
- **Regression Test (`backend/tests/sam-dev-v13-adaptation.test.ts` Test 8):**
  - เพิ่ม Test Guard ยืนยันว่า `approved-releases.json` ระดับ Root ปราศจาก Test/Dummy Commits และ `.github/workflows/ci.yml` ใช้ Test Fixture แยก พร้อมตรวจ Baseline และ Negative Cases ครบถ้วน

---

## [v2.1.1 — HOTFIX #10 — SAM-DEV V1.3 UPDATE PARAMETER CONTRACT] — 2026-12-02

### 1. Root Cause Analysis (`NamedParameterNotFound,Update_Sam_Att.ps1`)
- **สาเหตุที่ 1 (Direct CI Failure ใน `Update_Sam_Att.ps1` -> `Update.ps1`):** `Update_Sam_Att.ps1` เดิมประกาศพารามิเตอร์ `-SkipServiceRestart`, `-SkipHealthCheck`, `-SkipTests`, `-AllowDirtyWorkingTree`, `-ReleaseId` และ `-ArtifactArchivePath` แล้วใส่คีย์เหล่านี้ลงใน Hashtable `$forwardArgs` เพื่อส่งต่อแบบ Splatting (`& $updateEngineScript @forwardArgs`) ไปยัง `Update.ps1` โดยตรง ใน Windows PowerShell 5.1 การ Splatting Hashtable จะผูกชื่อคีย์ทุกตัวเข้ากับ `param(...)` ของสคริปต์ปลายทางเสมอแม้ค่าจะเป็น `$false` หรือ `""` และเนื่องจาก `Update.ps1` และ `Deploy_Sam_Att.ps1` ไม่รองรับพารามิเตอร์ `SkipServiceRestart`, `SkipHealthCheck`, `SkipTests` (เพราะการรีสตาร์ท Service, การตรวจ HealthCheck หลังอัปเดต และการรัน Staging Tests เป็น Mandatory Production Safety Gates ที่ห้ามข้าม) จึงเกิดข้อผิดพลาด `A parameter cannot be found that matches parameter name 'SkipServiceRestart' (NamedParameterNotFound,Update_Sam_Att.ps1)`
- **สาเหตุที่ 2 (Windows PowerShell 5.1 Wrapper Forwarding ใน `PowerShell/*.ps1`):** สคริปต์ Wrapper ในโฟลเดอร์ `PowerShell/*.ps1` เดิมไม่มีบล็อก `param(...)` และส่งต่อพารามิเตอร์ด้วย Array Splatting (`@args`) ซึ่งเมื่อถูกเรียกผ่าน `powershell.exe -File` จากไฟล์ `BAT/*.bat` จะทำให้ PowerShell 5.1 จับคู่พารามิเตอร์ตามลำดับตำแหน่ง (Positional Binding) แทนการจับคู่ตามชื่อพารามิเตอร์ (Named Binding)

### 2. Parameter Contract & Forwarding Fix (Windows PowerShell 5.1)
- **ปรับปรุง `Update_Sam_Att.ps1`, `Update.ps1`, `Deploy_Sam_Att.ps1` และ `scripts/Stage_Build_Sam_Att.ps1`:**
  - ลบพารามิเตอร์ Skip ที่ไม่ปลอดภัย (`SkipServiceRestart`, `SkipHealthCheck`, `SkipTests`, `AllowDirtyWorkingTree`) ออกจากเส้นทางการอัปเดตและรีสตาร์ท (`Update_Sam_Att.ps1`, `Restart_Sam_Att.ps1`, `Check_Sam_Att.ps1`) เพื่อบังคับใช้ Production Safety Gates ครบทุกขั้นตอนโดยไม่เพิ่ม Dummy/No-op Parameters
  - ปรับชื่อพารามิเตอร์ให้ตรงกันตลอดเส้นทาง (`ApprovedReleaseId` พร้อม `[Alias("ReleaseId")]` และ `SourceArchivePath` พร้อม `[Alias("ArtifactArchivePath")]`)
  - ปรับการสร้าง `$forwardArgs` ใน `Update_Sam_Att.ps1` ให้ส่งต่อเฉพาะพารามิเตอร์ที่ `Update.ps1` รองรับจริงเท่านั้น และส่งเฉพาะค่าที่มีการระบุจริง (`-not [string]::IsNullOrWhiteSpace(...)` หรือ `[switch]` ที่เป็น `$true`)
- **ปรับปรุง `PowerShell/*.ps1` ทั้ง 10 ไฟล์:**
  - ประกาศ `[CmdletBinding(SupportsShouldProcess = $true)] param(...)` ให้ตรงกับสคริปต์หลักแบบ 1:1 และส่งต่อพารามิเตอร์ด้วย Dictionary Splatting (`& $canonicalScript @PSBoundParameters`) รองรับการเรียกผ่าน `BAT/*.bat` (`powershell.exe -File`) บน Windows PowerShell 5.1 อย่างสมบูรณ์
- **เพิ่ม Regression Tests & CI Checks (`backend/tests/sam-dev-v13-adaptation.test.ts` & `.github/workflows/ci.yml`):**
  - เพิ่มการตรวจสอบ Parameter Contract แบบอัตโนมัติ (AST/Regex Parameter & Forwarding Key Verification) ระหว่าง `PowerShell/*.ps1`, `Update_Sam_Att.ps1`, `Update.ps1`, `Deploy_Sam_Att.ps1`, `Stage_Build_Sam_Att.ps1`, `Rollback_Sam_Att.ps1` และ `HealthCheck_Sam_Att.ps1`
  - เพิ่มการทดสอบรันจริงบน Windows PowerShell 5.1 ใน `.github/workflows/ci.yml` ทั้งการเรียก Canonical Script, `PowerShell\Update_Sam_Att.ps1` และการเรียกผ่าน `powershell.exe -File` พร้อมยืนยันว่า `-DryRun` ไม่มีผลกระทบใดๆ ต่อไฟล์, Lock, Service, Firewall หรือฐานข้อมูล

---

## [v2.1.0 — SAM-DEV V1.3 FINAL EDITION] — 2026-12-02 (Easy Deployment Kit & File Organization Adaptation)

### 1. Easy Deployment Kit (6 BAT Launchers & Verified PowerShell Scripts)
- **BAT Launchers มาตรฐาน 6 ไฟล์ (`BAT/` และ Root):** จัดทำ `Install_Sam_Att.bat`, `Update_Sam_Att.bat`, `Rollback_Sam_Att.bat`, `Backup_Sam_Att.bat`, `Check_Sam_Att.bat` และ `Restart_Sam_Att.bat` (100% 7-bit ASCII) โดยตรวจสอบสิทธิ์ Administrator, เรียกใช้สคริปต์ PowerShell ที่ผ่านการตรวจสอบแล้ว, บันทึก Log และคืนค่า Exit Code ตามผลการทำงานจริง
- **Reuse Existing Deployment Engine (Zero Duplicate Logic):** จัดทำสคริปต์ใน `PowerShell/` (`Install_Sam_Att.ps1`, `Update_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Check_Sam_Att.ps1`, `Restart_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`, `Uninstall_Sam_Att.ps1`) ที่เชื่อมต่อเข้ากับ Engine หลักของระบบโดยตรงโดยไม่มีการเขียน Business Logic ซ้ำซ้อน

### 2. Controlled Update, Rollback, Check & Restart (SAM-DEV V1.3 Compliance)
- **Exact Approved Git Commit Only (`Update_Sam_Att.ps1`):** รองรับการอัปเดตด้วยหมายเลข Commit 40 หลักที่ได้รับอนุมัติใน `approved-releases.json` เท่านั้น แสดง `Current Commit` และ `Target Commit` อย่างชัดเจน ปฏิเสธ `main`/`master`/`latest`/`HEAD` ทันทีด้วย `FLOATING_REF_FORBIDDEN` และตรวจสอบความสะอาดของ Git Working Tree ก่อนอัปเดต
- **Shared Atomic Operation Lock (`scripts/LifecycleLock.ps1`):** เพิ่มการคุ้มครองด้วย `Acquire-AtomicLifecycleLock` ใน `Restart_Sam_Att.ps1` ร่วมกับ `Update`, `Rollback`, `Backup`, `Install` และ `Uninstall` เพื่อป้องกันการทำงานซ้อนกัน 100%
- **Read-Only System Check (`Check_Sam_Att.ps1`):** เพิ่มสคริปต์ตรวจสอบความพร้อมแบบอ่านอย่างเดียว 100% ครอบคลุม Current Commit, Approved Releases, Git Working Tree, Lifecycle Lock, Last Known Good Backup, `Preflight_Sam_Att.ps1` และ `HealthCheck_Sam_Att.ps1`

### 3. File & Folder Organization, Bilingual UTF-8 `README.txt` & External `Tools/` ACL
- **จัดระเบียบโฟลเดอร์ `BAT/`, `PowerShell/`, `Docs/`:** เพิ่มไฟล์ `README.txt` (UTF-8 ภาษาไทยและอังกฤษ) ในทั้ง 3 โฟลเดอร์ อธิบายครบทั้ง 6 หัวข้อ (ชื่อไฟล์, หน้าที่, วิธีใช้งาน, สิทธิ์ที่ต้องใช้, ผลกระทบ, ข้อควรระวัง) พร้อมคงไฟล์ระดับ Root และ `scripts/` ไว้เพื่อความเข้ากันได้ย้อนหลัง 100%
- **External Approved Tools Directory (`D:\WebApps\Sam_Att\Tools` & `D:\Deployments\Sam_Att\Tools`):** ปรับ `Install_Sam_Att.ps1` ให้สร้างโฟลเดอร์ `Tools/` ภายนอก `App` และจำกัดสิทธิ์แก้ไข (Modify/Full) เฉพาะ `BUILTIN\Administrators` และ `NT AUTHORITY\SYSTEM` เท่านั้น พร้อมแยกโฟลเดอร์ `Tools` ออกจาก Root-Scoped Robocopy ใน `scripts/BootstrapRuntime.ps1`

---

## [v2.1.0 — SAM-DEV V1.2] — 2026-12-02 (UAT Improvement & Production Workflow Optimization)

### 1. Searchable ComboBox & UX/UI Simplification (Phases 1 & 3)
- **Searchable ComboBox มาตรฐานกลาง (`SearchableComboBox.tsx`):** รองรับการพิมพ์ค้นหาบางส่วนทั้งภาษาไทยและภาษาอังกฤษ (ชื่อ, นามสกุล, รหัสบุคลากร `person_id`, รหัสสแกน `fingle_id`, กลุ่มงาน/แผนก, ประเภทบุคลากร, แม่แบบกะการทำงาน, เครื่องสแกน, สถานะการลงเวลา, ประเภทรายงาน และเหตุผลการรับรอง HR) พร้อม Keyboard Navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`), ปุ่มล้างค่า และข้อความ `"ไม่พบข้อมูลที่ค้นหา"`
- **เมนูหลัก 6 หมวดหมู่ (`Sidebar.tsx`):** จัดระเบียบเมนูเป็น 6 กลุ่มหลักที่เข้าใจง่าย (`ภาพรวม`, `บุคลากร`, `ตารางเวร`, `ตรวจสอบเวลาทำงาน`, `รายงาน`, `ตั้งค่าระบบ`) โดยคงสิทธิ์ RBAC และความสามารถเดิมครบทั้ง 19 หน้าจอ
- **ลดความซับซ้อนหน้าตรวจสอบเวลาทำงาน (`HrAttendanceView.tsx`) & แดชบอร์ด (`DashboardView.tsx`):**
  - แยกตัวกรองหลักและปุ่ม `"ตัวกรองขั้นสูง"`, เพิ่มแท็บ `"กำลังปฏิบัติงาน"` คู่กับ `"ต้องตรวจสอบ"`, `"ตรวจสอบแล้ว"` และ `"ทั้งหมด"`
  - ตารางหลักแสดงเฉพาะคอลัมน์สำคัญสำหรับ HR และย้ายข้อมูลเทคนิค (`เวร #id`, `เวอร์ชัน #record_version`, `#check_in_raw_scan_id`, `#check_out_raw_scan_id`, ประวัติการจับคู่ และตารางเปรียบเทียบนาทีสายจริง vs นาทีผ่อนผัน vs นาทีสายสุทธิ) เข้าสู่ลิ้นชักรายละเอียด (Slide-Over Detail Drawer)
  - เปลี่ยนชื่อปุ่ม Reprocess เป็น `"คำนวณเวลาใหม่"`

### 2. Net Late Minutes & Deductible Grace Period (Phase 2)
- **สูตรคำนวณนาทีสายสุทธิ (`matchingEngine.ts` & `processor.ts`):** หักลบเวลาผ่อนผัน (`graceMinutes`) ของกะหรือประเภทบุคลากรออกจากนาทีสายจริง (`actualLateMinutes = MAX(0, checkInMin - evaluatedStartMin)`, `netLateMinutes = MAX(0, actualLateMinutes - graceMinutes)`) เช่น เข้างาน `08:00` ผ่อนผัน `15` นาที สแกน `08:21` คิดสายสุทธิ `6` นาที (สแกน `08:15` = `0` นาที, สแกน `08:16` = `1` นาที)
- **Single Source of Truth:** ใช้ค่า `attendance.late_minutes` เดียวกันทุกจุดทั้งหน้าแดชบอร์ด, ตรวจสอบเวลาทำงาน, รายงานการมาสาย, ส่งออก Excel/CSV และส่งข้อมูล HOSOffice พร้อมแสดง `lateBreakdown` (`actualLateMinutes`, `graceMinutes`, `netLateMinutes`) ในลิ้นชักรายละเอียด (`GET /attendance/:id/scans`)

### 3. Automatic Scanner Sync (60-Minute Default Interval) & Scoped Auto-Processing (Phases 4, 5 & 6)
- **ซิงก์เครื่องสแกนอัตโนมัติตามรอบเวลา (`scheduler.ts` & `scanners/routes.ts`):** ค่าเริ่มต้นดึงข้อมูลอัตโนมัติทุก **60 นาที** (ปรับตั้งค่าได้ 30, 60, 120, 240 นาที หรือเปิด/ปิดผ่าน `PUT /scanners/scheduler/config` เก็บใน `attendance_settings`) พร้อมป้องกันการทำงานชนกัน (`scannerSyncMutexLocked`), แยกความล้มเหลวรายเครื่อง และประมวลผลเวลาเข้า-ออกงานเฉพาะบุคลากรและช่วงวันที่ที่ได้รับผลกระทบโดยไม่ทับรายการที่ HR รับรองแล้ว (`VERIFIED_APPROVED`)
- **คงการซิงก์บุคลากรจาก HOSOffice เป็นแบบ Manual เท่านั้น** ตามมาตรฐานความปลอดภัยของข้อมูลต้นทาง

### 4. Initial Go-Live Mode, Raw Scans Search & HOSOffice Lookup Hardening (Phases 7, 8 & 9)
- **โหมดขึ้นระบบครั้งแรก (`Initial Go-Live Mode`):** เพิ่ม Endpoint สำหรับผู้ดูแลระบบ (`GET /personnel/go-live/status`, `POST /personnel/go-live/preview`, `POST /personnel/go-live/execute`, `POST /personnel/go-live/complete`) และหน้าต่างจัดการใน `PersonnelView.tsx` เพื่ออนุมัติปรับวันที่มีผลย้อนหลัง (เช่น กรณีจริง `enroll_number = '57'`, `person_id = '3'`, `effective_from = '2026-12-01'` ให้ครอบคลุมสแกนเดือน พ.ย. `2026-11-01`) โดยตรวจสอบรหัสสแกนชนซ้ำ เก็บค่า `original_effective_from` บันทึก Audit Log และล็อกปิดโหมดเมื่อขึ้นระบบเสร็จสิ้น
- **ค้นหาข้อมูลสแกนต้นฉบับครบทุกสถานะ (`GET /raw-scans`):** ค้นหาด้วยรหัสสแกน (`enroll_number`), รหัสบุคลากร (`person_id`) หรือชื่อ-สกุล (`full_name`) ได้ทั้งรายการที่ `MATCHED` และ `UNMATCHED` พร้อมแสดงสาเหตุภาษาไทยที่ชัดเจน (`BEFORE_EFFECTIVE_FROM`, `AFTER_EFFECTIVE_TO`, `DUPLICATE_MAPPING_CONFLICT`, `NO_FINGERPRINT_MAPPING`)
- **ปรับปรุงการจับคู่ตารางอ้างอิง HOSOffice (`hr_position`, `hr_department`, `hr_department_sub`):** รองรับรหัสทั้งแบบตัดศูนย์นำหน้า, เติมศูนย์ 2 หลัก และ 3 หลัก พร้อมบันทึกคำเตือนเมื่อตารางอ้างอิงว่างหรืออ่านไม่ได้

---

## [v2.0.0 — SAM-DEV V1.2] — 2026-11-29 (Windows Production Fix & SAM-DEV V1.2 Compliance)

### Production Installer & Operational Fixes (Phase A)
- **Fix A1 (`npm v11` & Pre-TLS `tsx` Ordering):** ลบ `--scripts-prepend-node-path=true` ที่ไม่รองรับใน `npm 11.x` ออกทั้งหมด ใช้ `Invoke-NativeCliSafe` และย้าย Step `npm ci` (ตรวจ `node_modules\tsx`) มาก่อน Step สร้างใบรับรอง TLS
- **Fix A2 (Strict TLS 1.2/1.3 & Diagnostics):** บังคับใช้ `Tls12`/`Tls13` ใน `HealthCheck_Sam_Att.ps1` พร้อมจำแนก Nested Exception (`TLS_UNTRUSTED_ROOT`, `TLS_IP_SAN_MISMATCH`, `TLS_CERT_EXPIRED`, `TLS_REVOCATION_OFFLINE`, `TLS_HANDSHAKE_FAILED`)
- **Fix A3 (Least-Privilege `NetworkService` ACLs):** ตั้งค่า WinSW Service Default เป็น `NT AUTHORITY\NetworkService` พร้อมแยก NTFS ACL ระดับ `Read` (`App/`, `Config/`, `Certs/`, `Service/`) และ `Modify` (`Logs/`, `requests/`, `state/`)
- **Fix A4 & A5 (35-Table Preflight, MariaDB 006 Idempotency & Safe Reconcile):** ขยายการตรวจ Preflight เป็น 35 ตารางหลัก (+ `users.must_change_password`), ปรับ `006_part_b_governance.sql` เป็น `ADD COLUMN IF NOT EXISTS`, เพิ่มตรวจ Schema Drift และคำสั่ง `npm run db:reconcile -- --confirm` (Read-Only Verify + INSERT `schema_migrations` เท่านั้น)
- **Fix A6 (7-bit ASCII Scripts Gate):** บังคับ 100% 7-bit ASCII ในไฟล์ `.ps1`/`.bat` ทุกไฟล์พร้อม CI Gate
- **Fix A7 (`release-manifest.json` & SSOT `2.0.0`):** รวมศูนย์เวอร์ชันเป็น `2.0.0` จาก `package.json` และสร้าง `release-manifest.json` เป็น Fallback เมื่อไม่มี `.git` บนเครื่องผลิต
- **Fix A8 (`favicon.ico` HTTP 200):** เพิ่ม `public/favicon.ico` และ Explicit Route `/favicon.ico` และ `/Sam_Att/favicon.ico`

### Bounded Self-Update Architecture & Security Hardening (Phase B & C)
- **Approved Release Allowlist (`approved-releases.json`):** บังคับ `autoUpdate: false` และตรวจสอบ Repository/Branch/40-hex Commit/Min Schema Version ผ่าน `backend/src/modules/deployment/releasePolicy.ts`
- **Bounded Queue & Privileged `UpdateWorker.ps1`:** Web API (`NT AUTHORITY\NetworkService`) เขียนได้เฉพาะคำขอแบบมีขอบเขตใน `D:\Deployments\Sam_Att\requests\pending\` พร้อม SHA-256 Hash และ Replay Ledger เพื่อให้ Scheduled Task `SamAttUpdateWorker` (`NT AUTHORITY\SYSTEM`) ดำเนินการอัปเดต/Rollback แทน
- **Admin Re-Auth, Impact Acknowledgement & CSRF Protection:** เพิ่มการยืนยัน `confirmPassword`, `impactAcknowledged`, และ Same-Origin Check ใน `DeploymentUpdateCenter.tsx`, `GitHubUpdateCenter.tsx` และ `settings/routes.ts`
- **Operator CLI Wrapper (`Update.ps1`) & Registration (`scripts/Register_UpdateWorker.ps1`)**

---

## [v2.0.0-phase2] — 2026-11-28 (Phase 2: Windows Server 2025 Production Readiness)

### Security & Database Safety
- **100% Read-Only MySQL Startup:** ปิดการรัน `INSERT IGNORE` และ `UPDATE` อัตโนมัติใน `ensureBaselineSystemCatalog()` เมื่อเริ่มต้นระบบในโหมด Production MySQL (`startupReadOnlyOnMysql: true`)
- **Read-Only Database Preflight CLI (`npm run db:preflight`):** เพิ่มระบบตรวจสอบความพร้อมของฐานข้อมูล `samchuk_attendance_v2` บน `10.1.0.201:3306` ด้วยคำสั่ง `SELECT` เท่านั้น (ตรวจสอบ 16 ตารางหลัก, คอลัมน์สำคัญ, Charset `utf8mb4`, Timezone `+07:00` และ `schema_migrations`)
- **Cryptographic TLS Verification:** เพิ่ม `validateTlsCertificatePair()` ตรวจสอบรูปแบบ PEM, วันหมดอายุ และความตรงกันของคู่กุญแจ X.509 Certificate กับ Private Key (`x509.checkPrivateKey`) พร้อมรองรับ SAN `IP:10.2.0.23`

### Architecture & Operational Standards
- **Drive D Standard Directory Layout:** กำหนดมาตรฐานโฟลเดอร์ `D:\WebApps\Sam_Att\{App,Config,Logs,Service,Certs}`, `D:\Backups\Sam_Att` และ `D:\Deployments\Sam_Att`
- **Externalized Production Config:** รองรับการโหลดไฟล์ `D:\WebApps\Sam_Att\Config\.env` แยกออกจาก Git Working Tree เพื่อไม่ให้ถูกเขียนทับระหว่างการ Deploy
- **Scanner Standby Mode by Default in Production:** กำหนดค่าเริ่มต้น `SCANNER_AUTO_SCHEDULER_ENABLED=false` เมื่อ `NODE_ENV=production` เพื่อป้องกันการดึงข้อมูลเครื่องสแกนซ้ำซ้อนกับเซิร์ฟเวอร์เดิม (`10.2.0.13`) ก่อนขั้นตอน Cutover
- **Health Probes & Graceful Shutdown:** เพิ่ม `/api/Sam_Att/health/live`, `/api/Sam_Att/health/ready`, ระบบ Structured JSON Logging พร้อม Size Rotation (10 MB) & Secret Redaction และ Graceful Shutdown สำหรับ Windows Service `SamAttV2Standalone`

### Windows Server 2025 Automation Scripts (PowerShell 5.1)
- เพิ่มสคริปต์ `Install_Sam_Att.bat`, `Install_Sam_Att.ps1`, `Preflight_Sam_Att.ps1`, `Deploy_Sam_Att.ps1`, `Backup_Sam_Att.ps1`, `Rollback_Sam_Att.ps1`, `HealthCheck_Sam_Att.ps1` และ `Uninstall_Sam_Att.ps1`

---

## [v2.0.0-phase0] — 2026-11-26 (Phase 0: GitHub Update Center & Infinite Loop Fix)
- แก้ไขปัญหา Infinite API Request Loop ในหน้า GitHub Update Center
- เพิ่มระบบ Single-Flight Coalescing, GitHub Check Cache TTL 30 นาที และ Rate Limit Cooldown Guard
- รองรับ One-Click Application Update และ Rollback โดยไม่กระทบฐานข้อมูล Production
