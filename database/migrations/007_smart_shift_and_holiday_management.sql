-- ============================================================================
-- Sam_Att V2 Standalone — Smart Shift & Holiday Management Schema (007)
-- Database: samchuk_attendance_v2
-- Timezone Policy: Asia/Bangkok (+07:00)
-- Safety Rule: Additive idempotent DDL only. NEVER DROP, TRUNCATE, or DELETE data.
-- ============================================================================

SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. Work Schedule Policies (3-level hierarchy: PERSONNEL > DEPARTMENT > HOSPITAL)
CREATE TABLE IF NOT EXISTS work_schedule_policies (
  id INT AUTO_INCREMENT PRIMARY KEY,
  scope_level VARCHAR(24) NOT NULL,
  department_name VARCHAR(150) NULL,
  person_id VARCHAR(64) NULL,
  schedule_mode VARCHAR(32) NOT NULL,
  default_shift_id INT NULL,
  workdays VARCHAR(32) NULL,
  respect_hospital_holidays TINYINT(1) NOT NULL DEFAULT 1,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  is_confirmed TINYINT(1) NOT NULL DEFAULT 1,
  legacy_source_code VARCHAR(64) NULL,
  notes VARCHAR(500) NULL,
  created_by VARCHAR(64) NOT NULL DEFAULT 'system',
  updated_by VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wsp_scope_active (scope_level, department_name, person_id, is_active),
  INDEX idx_wsp_effective (effective_from, effective_to)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Work Schedule Policy Change History
CREATE TABLE IF NOT EXISTS work_schedule_policy_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  policy_id INT NOT NULL,
  scope_level VARCHAR(24) NOT NULL,
  department_name VARCHAR(150) NULL,
  person_id VARCHAR(64) NULL,
  previous_schedule_mode VARCHAR(32) NULL,
  new_schedule_mode VARCHAR(32) NOT NULL,
  default_shift_id INT NULL,
  workdays VARCHAR(32) NULL,
  respect_hospital_holidays TINYINT(1) NOT NULL DEFAULT 1,
  effective_from DATE NOT NULL,
  effective_to DATE NULL,
  action_type VARCHAR(48) NOT NULL,
  reason VARCHAR(500) NULL,
  affected_personnel_count INT NOT NULL DEFAULT 0,
  changed_by VARCHAR(64) NOT NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_wsph_policy (policy_id, changed_at),
  INDEX idx_wsph_scope (scope_level, department_name, person_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Holiday Import & Official Sync Preview Batches
CREATE TABLE IF NOT EXISTS holiday_import_batches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  source_type VARCHAR(32) NOT NULL,
  source_name VARCHAR(200) NOT NULL,
  source_url VARCHAR(500) NULL,
  announcement_ref VARCHAR(200) NULL,
  published_date DATE NULL,
  retrieved_date DATE NOT NULL,
  target_year_ce INT NULL,
  source_hash VARCHAR(64) NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PREVIEW',
  total_items INT NOT NULL DEFAULT 0,
  new_count INT NOT NULL DEFAULT 0,
  changed_count INT NOT NULL DEFAULT 0,
  cancelled_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0,
  conflict_count INT NOT NULL DEFAULT 0,
  invalid_count INT NOT NULL DEFAULT 0,
  pending_count INT NOT NULL DEFAULT 0,
  error_message VARCHAR(500) NULL,
  created_by VARCHAR(64) NOT NULL,
  approved_by VARCHAR(64) NULL,
  approved_at DATETIME NULL,
  rejection_reason VARCHAR(500) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_hib_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Holiday Import Diff Items (per-row preview and approval ledger)
CREATE TABLE IF NOT EXISTS holiday_import_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  batch_id INT NOT NULL,
  holiday_date DATE NOT NULL,
  holiday_name VARCHAR(255) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'NATIONAL',
  scope_type VARCHAR(32) NOT NULL DEFAULT 'ALL',
  department_name VARCHAR(150) NULL,
  person_id VARCHAR(64) NULL,
  override_policy VARCHAR(32) NOT NULL DEFAULT 'EXEMPT',
  announcement_ref VARCHAR(200) NULL,
  notes VARCHAR(500) NULL,
  diff_status VARCHAR(32) NOT NULL,
  existing_holiday_id INT NULL,
  has_shift_conflict TINYINT(1) NOT NULL DEFAULT 0,
  conflict_detail VARCHAR(500) NULL,
  approval_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  INDEX idx_hii_batch_diff (batch_id, diff_status, approval_status),
  INDEX idx_hii_date (holiday_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. Official Government Holiday Auto-Sync Settings (Disabled by default)
CREATE TABLE IF NOT EXISTS holiday_sync_settings (
  id INT PRIMARY KEY,
  is_enabled TINYINT(1) NOT NULL DEFAULT 0,
  frequency VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  official_source_url VARCHAR(500) NULL DEFAULT 'https://data.go.th',
  source_name VARCHAR(200) NOT NULL DEFAULT 'สำนักงานขับเคลื่อนการปฏิรูปประเทศ/ข้อมูลเปิดภาครัฐ',
  is_running TINYINT(1) NOT NULL DEFAULT 0,
  last_run_at DATETIME NULL,
  last_status VARCHAR(64) NULL,
  last_message VARCHAR(500) NULL,
  updated_by VARCHAR(64) NOT NULL DEFAULT 'system',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. Holiday Sync Execution Runs Ledger
CREATE TABLE IF NOT EXISTS holiday_sync_runs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  trigger_mode VARCHAR(24) NOT NULL DEFAULT 'MANUAL',
  source_url VARCHAR(500) NOT NULL,
  status VARCHAR(32) NOT NULL,
  reason_code VARCHAR(64) NULL,
  http_status INT NULL,
  message VARCHAR(500) NULL,
  items_found INT NOT NULL DEFAULT 0,
  batch_id INT NULL,
  triggered_by VARCHAR(64) NOT NULL DEFAULT 'system',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_hsr_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Holiday Provenance & Approval Metadata Columns on hospital_holidays
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS source_name VARCHAR(200) NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS source_url VARCHAR(500) NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS announcement_ref VARCHAR(200) NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS published_date DATE NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS retrieved_date DATE NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS import_batch_id INT NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS approval_status VARCHAR(32) NOT NULL DEFAULT 'APPROVED';
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS approved_by VARCHAR(64) NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS approved_at DATETIME NULL;
ALTER TABLE hospital_holidays ADD COLUMN IF NOT EXISTS source_hash VARCHAR(64) NULL;

-- 8. Default disabled sync settings seed
INSERT IGNORE INTO holiday_sync_settings (
  id, is_enabled, frequency, official_source_url, source_name, is_running, last_message, updated_by
) VALUES (
  1, 0, 'MANUAL', 'https://data.go.th', 'สำนักงานขับเคลื่อนการปฏิรูปประเทศ/ข้อมูลเปิดภาครัฐ', 0,
  'ซิงค์อัตโนมัติปิดอยู่เป็นค่าเริ่มต้น (นำเข้าแบบตรวจสอบก่อนอนุมัติ)', 'system'
);
