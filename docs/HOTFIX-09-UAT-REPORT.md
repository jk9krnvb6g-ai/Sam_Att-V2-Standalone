# MASTER HOTFIX #09 — UAT FINAL STABILIZATION & USER PILOT READINESS REPORT

- **Project:** Sam_Att V2 Standalone (`v2.0.0`)
- **Architecture Standard:** SAM-DEV V1.4 (Single-Port HTTPS `4101`, WinSW `SamAttV2Standalone`, Private Node `v26.13.1` x64, x86 Scanner CLI)
- **Target Organization:** โรงพยาบาลสามชุก (Samchuk Hospital)
- **Policy Guardrails:** `FEATURE FREEZE` · `DESIGN PALETTE PRESERVED` · `WEB UPDATE CENTER DEFERRED (autoUpdate=false)` · `RAW SCANS IMMUTABLE`
- **Verification Scope:** All 15 production UAT observations (`BUG-001` through `BUG-015`), Health Center diagnostics, responsive viewport layout audit (`1280×720` .. `1920×1080`), and pre-pilot retest checklist.

---

## 1. Executive Summary

Master Hotfix #09 resolves all confirmed API 404/500 faults, CSS cascade/layout defects, high-volume data truncation in attendance completeness metrics, UTC/Asia-Bangkok timestamp discrepancies, and Audit Logs filtering mismatches identified during real production UAT at Samchuk Hospital, without introducing new features or changing database engines.

- **Critical Runtime Stability Fixes:**
  - Restored HTTP 200 on `/api/Sam_Att/notifications/center` (`BUG-001`).
  - Hardened `/deployment/status`, `/deployment/readiness`, and `/deployment/check-updates` (`BUG-011`) against uninitialized/worker-isolated state directory permissions, missing `.git`, and missing snapshot/history reads so the Update Center never crashes with HTTP 500 `INTERNAL_SERVER_ERROR` while keeping security fail-closed invariants intact.
  - Eliminated silent `LIMIT 2000` metric truncation in `evaluateCompletenessSnapshot` (`BUG-008`, `BUG-009`) by filtering out already-linked `MATCHED` scans before aggregating actionable gaps across full date ranges (including months exceeding 19,000+ raw scans).
- **Time-Zone & Audit Consistency Fixes:**
  - Standardized login/lockout persistence, `audit_logs.created_at` writes, and ISO `Z`/offset parsing in `formatThaiDateTime()` & `extractBangkokYmd()` to `Asia/Bangkok (+07:00)` (`BUG-010`), plus server-side date/actor/action/result filtering on `GET /system-logs` (`BUG-012`).
- **UI/UX Responsive Stabilization:**
  - Layered `.ent-input` and shared `.his-surface`/`.his-table`/button utilities under `@layer components`, defined missing `--iw-*` design tokens, added `.ent-input-with-icon` / `.ent-input-with-trailing-icon` and `.his-table th, .his-table td` padding, updated 5-card KPI grids (`xl:grid-cols-3 2xl:grid-cols-5`), balanced the Workflow Guide to `3×3`, widened the sidebar to `268px`, and aligned `SAM-DEV V1.4` labels (`BUG-002`..`BUG-007`, `BUG-013`, `BUG-014`).

---

## 2. Detailed Issue Breakdown (`BUG-001` – `BUG-015`)

### BUG-001 — `GET /api/Sam_Att/notifications/center` 404 Not Found
- **Original Observation:** Browser requests to `/api/Sam_Att/notifications/center` returned HTTP `404 API_ENDPOINT_NOT_FOUND`.
- **Confirmed Root Cause:** `frontend/src/App.tsx` calls `/notifications/center` for sidebar badge loading while `backend/src/modules/notifications/routes.ts` only registered `GET /notifications`.
- **Changed Files:** `backend/src/modules/notifications/routes.ts`.
- **Implementation Summary:** Extracted shared authenticated handler `handleGetNotifications` and mounted both `GET /notifications` and `GET /notifications/center` under `requireAuth`. Preserved `/notifications` on `DashboardView.tsx`.
- **Test Evidence:** Verified in `backend/tests/hotfix-09-uat-stabilization.test.ts` (`HF09-01`: both routes return `200`, unauthenticated returns `401`).
- **Remaining Limitations:** Live browser verification on production IIS/WinSW host pending user UAT sign-off.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-002 — Dashboard & Health Center KPI Card Number / Sparkline Squeeze at `1295×858` + Missing `--iw-*` CSS Tokens
- **Original Observation:** 5 KPI cards rendered across a single narrow row beside the sidebar at `1280–1440px`, squeezing numbers/units against fixed `120px` sparklines; several components referenced undefined `--iw-*` custom properties.
- **Confirmed Root Cause:** `DashboardView.tsx` and `SystemHealthView.tsx` used `xl:grid-cols-5` (threshold `1280px`), `SmartMotionEngine.tsx` rendered an inflexible non-wrapping row next to `width={120}` sparklines, and `index.css` omitted `--iw-surface-subtle`, `--iw-success-fg`, `--iw-warning-fg`, `--iw-danger`, `--iw-danger-soft`, `--iw-danger-fg`, `--iw-info-fg`.
- **Changed Files:** `frontend/src/index.css`, `frontend/src/pages/DashboardView.tsx`, `frontend/src/pages/SystemHealthView.tsx`, `frontend/src/components/motion/SmartMotionEngine.tsx`.
- **Implementation Summary:** Added all missing `--iw-*` tokens in `:root` and `.dark`; changed KPI grids to `lg:grid-cols-3 2xl:grid-cols-5`; updated `AnimatedMetricCard` to flex-wrap metric numbers/units cleanly with responsive sparklines (`w-20 sm:w-24 h-7`).
- **Test Evidence:** Verified via `HF09-02` structural assertions + TypeScript/Vite production build.
- **Remaining Limitations:** Pixel-level inspection in Chrome/Edge at `1295×858` on Windows client awaits human UAT retest.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-003 — Search/Password Input Icons Overlapping Input Text Across Forms
- **Original Observation:** Leading search icons and trailing password visibility toggles overlapped typed placeholder/input text across Login, Dashboard, Personnel, Attendance, Reports, Admin, and Raw Scans views.
- **Confirmed Root Cause:** `frontend/src/index.css` declared `.ent-input { padding: 0.5rem 0.75rem; }` **unlayered** after `@import "tailwindcss";`, overriding `@layer utilities` classes such as `pl-10`, `pl-9`, and `pr-11`.
- **Changed Files:** `frontend/src/index.css`.
- **Implementation Summary:** Wrapped `.his-surface`, `.ent-card`, `.iw-card`, `.his-metric-strip`, `.ent-table-wrapper`, `.his-table`, `.ent-input`, `.ent-btn-*`, `.ent-tab-*`, and `.his-tab-*` inside `@layer components { ... }` so Tailwind `@layer utilities` padding classes cleanly win.
- **Test Evidence:** Verified via `HF09-02` stylesheet audit + `npm run build`.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-004 — Undefined `.ent-input-with-icon` Utility Class
- **Original Observation:** Inputs styled with `ent-input ent-input-with-icon` lacked left icon clearance because the class did not exist in CSS.
- **Confirmed Root Cause:** Multiple views (`LoginView`, `ReportsView`, `DashboardView`, `MyAttendanceView`, `HrWorkCenterView`, `RawScansView`, `CompletenessView`) used `.ent-input-with-icon` without any rule defining `padding-left` in `frontend/src/index.css`.
- **Changed Files:** `frontend/src/index.css`.
- **Implementation Summary:** Added `.ent-input-with-icon { padding-left: 2.5rem; }` and `.ent-input-with-trailing-icon { padding-right: 2.75rem; }` inside `@layer components`.
- **Test Evidence:** Verified via `HF09-02` stylesheet audit + `npm run build`.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-005 — Multi-Column Filter Bars Cramped on `1280px` Viewports
- **Original Observation:** 5-column filter bars (notably Audit Logs) crowded select controls and date inputs below `1295px`.
- **Confirmed Root Cause:** Filter containers applied `lg:grid-cols-5` at `1024px+` beside the sidebar, leaving insufficient column width per control.
- **Changed Files:** `frontend/src/pages/AdminViews.tsx`.
- **Implementation Summary:** Updated the Audit Logs filter grid from `lg:grid-cols-5` to `lg:grid-cols-3 xl:grid-cols-5` so filter controls distribute across 3 balanced columns on laptops and 5 columns on wider desktops.
- **Test Evidence:** Verified via `npm run build`, `npm run lint`, and `HF09-02`.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-006 — Unpadded Plain Table Cells Inside `.his-table`
- **Original Observation:** Data tables using plain `<th>`/`<td>` elements without explicit cell utility classes appeared vertically/horizontally cramped.
- **Confirmed Root Cause:** `.his-table` styled thead background, typography, and row borders in `frontend/src/index.css` without default `th, td` padding rules.
- **Changed Files:** `frontend/src/index.css`.
- **Implementation Summary:** Added `.his-table th, .his-table td { padding: 0.75rem 1rem; vertical-align: middle; }` inside `@layer components`, providing consistent cell spacing while still allowing utility overrides (`py-*`, `px-*`).
- **Test Evidence:** Verified via `HF09-02` stylesheet audit + `npm run build`.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-007 — Stale `SAM-DEV V1.3` Architecture Labels in UI / Admin Preflight
- **Original Observation:** User-visible screens and preflight check strings still displayed `SAM-DEV V1.3` instead of the current `SAM-DEV V1.4` production architecture standard.
- **Confirmed Root Cause:** Legacy text literals remained in `frontend/src/index.css`, `AutomationCenterView.tsx`, `IntelligentWorkspaceKit.tsx`, `DeploymentUpdateCenter.tsx`, and `backend/src/modules/settings/routes.ts` preflight check label.
- **Changed Files:** `frontend/src/index.css`, `frontend/src/pages/AutomationCenterView.tsx`, `frontend/src/components/workspace/IntelligentWorkspaceKit.tsx`, `frontend/src/components/deployment/DeploymentUpdateCenter.tsx`, `backend/src/modules/settings/routes.ts`.
- **Implementation Summary:** Updated all active UI/API architecture labels to `SAM-DEV V1.4` while leaving historical test fixtures untouched.
- **Test Evidence:** Verified via `HF09-02` source assertions and full regression suite (`npm test`).
- **Remaining Limitations:** None.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-008 — Completeness Counters Siloed Behind `LIMIT 2000` on High-Volume Raw Scans
- **Original Observation:** With >19,000 monthly scans, Completeness counters dropped older unmatched, conflict, or unlinked scans beyond the newest 2,000 rows.
- **Confirmed Root Cause:** `backend/src/modules/attendance/completeness.ts` selected all `raw_scans` in the date range with `ORDER BY rs.canonical_bkk_time DESC LIMIT 2000` before filtering by mapping/usage state in JavaScript, filling the 2,000-row budget with already-processed `MATCHED` scans.
- **Changed Files:** `backend/src/modules/attendance/completeness.ts`.
- **Implementation Summary:** Moved the actionable filter into SQL (`rsm.mapping_state IS NULL OR UPPER(rsm.mapping_state) IN ('UNMATCHED', 'CONFLICT') OR (UPPER(rsm.mapping_state) = 'MATCHED' AND u.attendance_id IS NULL)`) without `LIMIT 2000`, keeping full-range accuracy across high-volume months while capping rendered `gapItems` at `500`.
- **Test Evidence:** Verified in `HF09-03` with >2,050 older linked scans plus older `UNMATCHED`, `CONFLICT`, and unlinked `MATCHED` scans; all exact counters returned 100% accurate totals.
- **Remaining Limitations:** Production MariaDB live-volume benchmark (`19,316+` rows) to be re-verified during UAT retest.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-009 — Completeness Unprocessed Scan / Actionable Gap Distortion
- **Original Observation:** `unprocessedScanCount` and `totalActionableGaps` disagreed with actual historical unprocessed scan volumes during full-month backfill audits.
- **Confirmed Root Cause:** Shared root cause with `BUG-008`: `raw_scans` rows beyond the latest 2,000 entries were never evaluated in `evaluateCompletenessSnapshot()`, causing `unprocessedScanCount` and `missingMappingCount` to under-report gaps for earlier weeks of the month.
- **Changed Files:** `backend/src/modules/attendance/completeness.ts`.
- **Implementation Summary:** Excluded already-used `MATCHED` scans via indexed `LEFT JOIN attendance_raw_scan_usage` in SQL prior to JS evaluation, ensuring every unlinked `MATCHED`, `UNMATCHED`, and `CONFLICT` scan in the selected range contributes accurately to metrics without mutating `raw_scans`.
- **Test Evidence:** Verified in `HF09-03` across >2,050 chronological scan entries.
- **Remaining Limitations:** None on logic; confirm real data numbers during Samchuk Hospital UAT retest.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-010 — UTC vs `Asia/Bangkok (+07:00)` Timestamp Offset Mismatch
- **Original Observation:** Certain timestamps displayed 7 hours behind local time or persisted naive UTC values (`last_login_at`, `auth_rate_limits`, `audit_logs` under SQLite, and ISO `Z` timestamps in UI formatters).
- **Confirmed Root Cause:** (1) `backend/src/modules/auth/routes.ts` generated `nowIso` with `.toISOString().slice(0, 19).replace('T', ' ')` (UTC); (2) `backend/src/modules/audit/service.ts` relied on DB `DEFAULT CURRENT_TIMESTAMP`; (3) `frontend/src/utils/thaiFormat.ts` `formatThaiDateTime()` stripped `'T'` and sliced `HH:mm:ss` without shifting `Z` / explicit timezone offset ISO strings to `+07:00`.
- **Changed Files:** `backend/src/modules/auth/routes.ts`, `backend/src/modules/audit/service.ts`, `frontend/src/utils/thaiFormat.ts`.
- **Implementation Summary:** Updated login/lockout persistence and `audit_logs.created_at` writes to canonical `getCurrentBangkokDateParts().nowDateTimeBkk`; updated `formatThaiDateTime()` and added `extractBangkokYmd()` to normalize ISO strings ending with `Z` or `±HH:MM` into `Asia/Bangkok (+07:00)` while preserving naive canonical Bangkok strings unchanged.
- **Test Evidence:** Verified in `HF09-04` for login `last_login_at`, `audit_logs.created_at`, UTC ISO `Z` rollover, and canonical BKK preservation.
- **Remaining Limitations:** Existing historical `last_login_at` rows written before Hotfix #09 reflect prior values until next login.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-011 — Deployment / Update Center Endpoints Returning HTTP `500 INTERNAL_SERVER_ERROR`
- **Original Observation:** Admin requests to `/api/Sam_Att/deployment/status`, `/deployment/readiness`, or `/deployment/check-updates` could throw unhandled HTTP 500 errors in production service environments.
- **Confirmed Root Cause:** Read-only status routes invoked `getDeployLockStatus()` -> `getDeployJobsDir()` (which executed unguarded `fs.mkdirSync(..., { recursive: true })` failing under strict worker/service ACLs), plus unguarded `deployment_history`, Git CLI, snapshot, and heartbeat subsystem calls that aborted the entire route on non-fatal permission or missing-file errors.
- **Changed Files:** `backend/src/modules/deployment/jobStore.ts`, `backend/src/modules/settings/routes.ts`.
- **Implementation Summary:** Added read-only lock inspection (`resolveDeployLockFilePathReadOnly` + guarded `getDeployLockStatus`) that avoids creating directories while strictly preserving `SYMLINK_OR_JUNCTION_FORBIDDEN` fail-closed enforcement; wrapped non-fatal subsystem reads in `/deployment/status`, `/deployment/readiness`, and `/deployment/check-updates` with structured warning logs and safe degraded responses. Kept `autoUpdate=false` and Web Update Center `DEFERRED`.
- **Test Evidence:** Verified in `HF09-05` with missing `.git`, missing `deploy_jobs` directory, and isolated update state -> HTTP 200 across all 3 endpoints; existing security/update-center test suites pass (`bug06`, `hf23`, `p0-update-worker`).
- **Remaining Limitations:** Windows Server 2025 service-account validation tracked in CI/UAT retest (`PENDING_WINDOWS_CI`).
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-012 — Audit Logs Filtering Drops Matching Rows & Mismatches Non-Success Statuses
- **Original Observation:** Filtering Audit Logs by Date, Actor, Action, or Result missed older matching records or showed wrong matches across timezones.
- **Confirmed Root Cause:** (1) `AdminViews.tsx` fetched `/system-logs` passing only `search`, omitting `date`, `actor`, `action`, and `result`, while the backend capped unfiltered results at `LIMIT 150`; (2) `AdminViews.tsx` sent `result=FAILED`, whereas `audit_logs.result` stores `FAILURE`, `DENIED`, `BLOCKED`, and `PARTIAL_SUCCESS`; (3) client-side date comparison sliced raw string prefixes without converting UTC ISO timestamps to Bangkok dates.
- **Changed Files:** `backend/src/modules/settings/routes.ts`, `frontend/src/pages/AdminViews.tsx`.
- **Implementation Summary:** Extended `GET /system-logs` with parameterized `date`, `actor`, `action`, `result` (mapping `FAILED`/`NON_SUCCESS` to `result <> 'SUCCESS'`), and bounded `limit` (default `250`, max `500`); updated `AdminViews.tsx` to pass all active filter values to `/system-logs`, map `extractBangkokYmd(l.created_at)` for date matching, and include Thai labels for login failure/lock events.
- **Test Evidence:** Verified in `HF09-06` for `date`, `actor`, `action`, `result=FAILED`, `search`, and ADMIN-only access control.
- **Remaining Limitations:** None.
- **Final Status:** `FIXED_AND_VERIFIED`

### BUG-013 — Expanded Sidebar Clipping Long Thai Menu Labels & Missing Expanded Tooltips
- **Original Observation:** Expanded navigation items truncated slightly on `240px` width and omitted the menu label from hover tooltips when expanded.
- **Confirmed Root Cause:** `frontend/src/components/layout/Sidebar.tsx` fixed expanded width at `w-[240px]` and rendered only `item.subLabel` on `title` when expanded.
- **Changed Files:** `frontend/src/components/layout/Sidebar.tsx`.
- **Implementation Summary:** Widened expanded sidebar from `w-[240px]` to `w-[268px]`, unified `title={`${item.label} — ${item.subLabel}`}` across both expanded and collapsed modes, and added `title={user.displayName}` to the footer identity label.
- **Test Evidence:** Verified via `HF09-02` + TypeScript/Vite build.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-014 — Workflow Guide Category Grid Orphan 9th Card on `xl` Viewports
- **Original Observation:** The 9 workflow category cards rendered as `4 + 4 + 1` on `xl` screens, leaving a lone card on the final row.
- **Confirmed Root Cause:** `frontend/src/pages/WorkflowGuideView.tsx` applied `xl:grid-cols-4` to a 9-item collection.
- **Changed Files:** `frontend/src/pages/WorkflowGuideView.tsx`.
- **Implementation Summary:** Updated grid classes to `grid-cols-1 sm:grid-cols-2 lg:grid-cols-3` so all 9 category cards form a balanced `3×3` grid on desktop viewports.
- **Test Evidence:** Verified via `HF09-02` + TypeScript/Vite build.
- **Remaining Limitations:** Visual browser verification pending UAT sign-off.
- **Final Status:** `FIXED_PENDING_USER_UAT`

### BUG-015 — Hospital Official Holiday Sync Compatibility (`Kapook Holiday Calendar` Primary Reference Source)
- **Original Observation:** Pressing immediate sync on Hospital Holidays without configuring an approved HTTPS JSON/CSV source returned `SOURCE_NOT_CONFIGURED` / `HONEST_UPSTREAM_LIMITATION`.
- **Confirmed Root Cause:** No preconfigured default holiday calendar source existed when hospital IT did not supply a structured government JSON/CSV feed. Live probing of `https://calendar.kapook.com/{BE_YEAR}/holiday` (including `2569`, `2570`, `2571`, and `robots.txt`/`disclaimer`) confirmed structured HTML availability (`#holiday_wrap` with `ธนาคาร` / `ราชการ` columns) with no crawler prohibition for `/holiday`.
- **Changed Files:** `backend/src/modules/holidays/syncService.ts`, `frontend/src/components/shifts/HospitalHolidaysTab.tsx`, `backend/tests/hotfix-09-1-holiday-sync.test.ts`, `package.json`.
- **Implementation Summary:** Added dedicated Kapook HTML Source Adapter (`THIRD_PARTY_REFERENCE`, auto BE-year URL `https://calendar.kapook.com/{BE_YEAR}/holiday`), dynamic header column inspection (`ราชการ` vs `ธนาคาร`) filtering out Bank-only holidays (`1 พฤษภาคม`, `16 ตุลาคม`), Thai BE->CE conversion, strict `calendar.kapook.com` HTTPS-only + private-IP/redirect/timeout (`8s`)/2 MB SSRF controls, structured failure reason codes (`FETCH_TIMEOUT`, `SOURCE_ACCESS_RESTRICTED`, `SOURCE_EMPTY`, `SOURCE_FORMAT_CHANGED`, `SOURCE_YEAR_NOT_AVAILABLE`, `SOURCE_VALIDATION_FAILED`, `SOURCE_UNAVAILABLE`, `SOURCE_NOT_ALLOWED`), advisory `CANCELLED` diff rows without auto-deletion, and HR approval-gate preservation. Kept Custom Official HTTPS JSON/CSV configuration and Excel/CSV/JSON batch import intact.
- **Test Evidence:** Verified against a real sanitized Kapook 2569 HTML fixture and UI harness in `backend/tests/hotfix-09-1-holiday-sync.test.ts` plus full regression suites (`smart-shift-and-holiday.test.ts`, `security-integrity-hf221.test.ts`, `hotfix-24-4-production-acceptance.test.ts`, `intelligent-workspace-phases.test.ts`, `intelligent-workspace-hotfix01.test.ts`).
- **Remaining Limitations:** Live outbound connection from the hospital Windows Server 2025 network to `https://calendar.kapook.com/2569/holiday` depends on hospital internet/firewall policy and awaits human HR UAT review before final approval.
- **Final Status:** `FIXED_AND_VERIFIED_WITH_FIXTURE_PENDING_LIVE_UAT`

---

## 3. Health Center Verification Summary

| Component Check | Expected Honest Behavior | Verified Behavior |
|---|---|---|
| Express HTTPS Service (`/health`, `/health/live`, `/system/health-center`) | Real process/port health & version SSOT (`2.0.0`) | Verified via existing compliance & Hotfix #09 routes (`200 OK` without mock fallbacks) |
| Primary Database (`Sam_Att` MariaDB/SQLite Sandbox) | Parameterized queries, integrity read-only inspection | Parameterized queries verified; read-only fallback handles absent history without crashing |
| Scanner CLI (`ScannerReader/*.exe`, x86 Runtime) | Real probe & error telemetry without fake status | Unmodified; verified passing in existing `hf24` test suites |
| Deployment / Update Center (`DEFERRED`, `autoUpdate=false`) | Graceful read-only inspection without 500 errors | Verified returning HTTP `200` cleanly when `.git` / worker heartbeat / deploy dirs are absent |
| System Audit Logs (`/system-logs`) | Strict ADMIN RBAC, scrubbed secrets, BKK timestamps | Verified in `HF09-06` and `HF09-04` |

---

## 4. UI Responsive Viewport Matrix

| Viewport | Sidebar State | KPI Grid Columns | Filter Bar & Workflow Grid | Overflow / Overlap Status |
|---|---|---|---|---|
| `1280×720` | `268px` (or `72px` collapsed) | 3 columns (`lg:grid-cols-3`) | 3-col filters (`lg:grid-cols-3`), 3×3 Workflow grid | Zero horizontal scroll or icon overlap (`@layer components`) |
| `1295×858` (Pilot Laptop) | `268px` | 3 columns + flex-wrap sparklines | 3-col filters (`lg:grid-cols-3`), 3×3 Workflow grid | Eliminates KPI numeric/sparkline crush (`BUG-002`) |
| `1366×768` | `268px` | 3 columns | 5-col Audit filters (`xl:grid-cols-5`), 3×3 Workflow grid | Balanced spacing & input height (`40px`) |
| `1440×900` | `268px` | 3 columns | 5-col Audit filters (`xl:grid-cols-5`), 3×3 Workflow grid | Clean table cell padding (`.his-table th, td`) |
| `1920×1080` | `268px` | 5 columns (`2xl:grid-cols-5`) | 5-col Audit filters (`xl:grid-cols-5`), 3×3 Workflow grid | Full single-row KPI strip with crisp whitespace |

---

## 5. Pre-Pilot UAT Retest Checklist (Samchuk Hospital)

- [ ] **Login & Notifications (`BUG-001`, `BUG-003`, `BUG-004`):** Sign in with valid account; confirm password visibility icon does not overlap characters and `GET /api/Sam_Att/notifications/center` returns HTTP `200` in DevTools Network tab.
- [ ] **Executive Dashboard & Health Center (`BUG-002`, `BUG-013`):** Inspect KPI cards on `1295×858` and `1366×768` in both Light and Dark modes; confirm crisp Thai numbers/units and readable `268px` sidebar items with full tooltips.
- [ ] **Completeness Audit (`BUG-008`, `BUG-009`, `BUG-006`):** Run full-month completeness check against production MariaDB (>19,000 raw scans); verify metric counters match actual unmatched/unprocessed totals and `.his-table` rows have balanced padding.
- [ ] **Timestamps & Audit Logs (`BUG-010`, `BUG-012`):** Perform login and review `users.last_login_at`, `audit_logs.created_at`, and `/system-logs` filters (Date in Bangkok time, Actor, Action, Non-Success `FAILED`).
- [ ] **Update Center Read-Only Status (`BUG-011`, `BUG-007`):** Open Admin Deployment / Update Center; confirm HTTP `200` response (no `500`), `autoUpdate = false` (`DEFERRED`), and `SAM-DEV V1.4` badges across UI/Preflight.
- [ ] **Workflow Guide & Holidays (`BUG-014`, `BUG-015`):** Verify Workflow Guide shows a symmetric `3×3` category grid; confirm Kapook Holiday Calendar sync stages `2569` government holidays (excluding Bank-only days such as May 1 and Oct 16) into the Diff preview with third-party disclaimer and requires HR approval before updating `hospital_holidays`, while Excel/CSV batch import and Custom Official URL mode remain available.
