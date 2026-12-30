-- ============================================================================
-- Sam_Att V2 Standalone — Department Shift Submissions & RBAC Workflow (008)
-- Database: samchuk_attendance_v2
-- Timezone Policy: Asia/Bangkok (+07:00)
-- Safety Rule: Additive idempotent DDL only. NEVER DROP, TRUNCATE, or DELETE data.
-- ============================================================================

SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 1. Granular Department Shift Submission Capability Flag on users (Approach 7A / V1.2)
ALTER TABLE users ADD COLUMN can_submit_department_shift TINYINT(1) NOT NULL DEFAULT 0;

-- 2. Canonical Department Master Registry (synced from HOSOffice HR_DEPARTMENT_ID)
CREATE TABLE IF NOT EXISTS departments (
  department_code VARCHAR(64) NOT NULL PRIMARY KEY,
  department_name VARCHAR(150) NOT NULL,
  source VARCHAR(32) NOT NULL DEFAULT 'HOSOFFICE_SYNC',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_departments_active_name (is_active, department_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Department Shift Submission Batches (Drafts, Active Submissions, Revisions, Confirmations)
CREATE TABLE IF NOT EXISTS shift_submission_batches (
  id INT AUTO_INCREMENT PRIMARY KEY,
  period_ym VARCHAR(7) NOT NULL,
  department_code VARCHAR(64) NOT NULL,
  department_name VARCHAR(150) NOT NULL,
  revision_no INT NOT NULL DEFAULT 1,
  active_submission_slot VARCHAR(32) NULL,
  idempotency_key VARCHAR(128) NULL,
  submitted_by_user_id INT NULL,
  submitted_by_person_id VARCHAR(64) NULL,
  submitted_by_username VARCHAR(64) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  file_sha256 VARCHAR(64) NOT NULL,
  file_size_bytes INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL,
  processing_status VARCHAR(32) NOT NULL,
  conflict_policy VARCHAR(32) NOT NULL DEFAULT 'REPLACE_DATE',
  total_rows INT NOT NULL DEFAULT 0,
  valid_rows INT NOT NULL DEFAULT 0,
  invalid_rows INT NOT NULL DEFAULT 0,
  new_shifts_count INT NOT NULL DEFAULT 0,
  replaced_shifts_count INT NOT NULL DEFAULT 0,
  unchanged_count INT NOT NULL DEFAULT 0,
  protected_count INT NOT NULL DEFAULT 0,
  issue_summary_json TEXT NULL,
  processed_at DATETIME NULL,
  submitted_at DATETIME NULL,
  confirmed_at DATETIME NULL,
  confirmed_by VARCHAR(64) NULL,
  hr_batch_run_id INT NULL,
  superseded_by_id INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ssb_dept_rev (period_ym, department_code, revision_no),
  UNIQUE KEY uq_ssb_active_slot (period_ym, department_code, active_submission_slot),
  UNIQUE KEY uq_ssb_idempotency (idempotency_key),
  INDEX idx_ssb_period_status (period_ym, status, processing_status),
  INDEX idx_ssb_dept_period (department_code, period_ym, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. Department Shift Submission Items (Per-Row Validation & Conflict Preview Ledger)
CREATE TABLE IF NOT EXISTS shift_submission_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  batch_id INT NOT NULL,
  `row_number` INT NOT NULL,
  person_id VARCHAR(64) NOT NULL,
  full_name VARCHAR(200) NULL,
  department_code VARCHAR(64) NULL,
  work_date VARCHAR(64) NOT NULL,
  shift_code VARCHAR(32) NOT NULL,
  shift_id INT NULL,
  shift_name VARCHAR(120) NULL,
  start_time VARCHAR(5) NULL,
  end_time VARCHAR(5) NULL,
  note VARCHAR(255) NULL,
  is_clear_day_off TINYINT(1) NOT NULL DEFAULT 0,
  valid TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL,
  error_code VARCHAR(64) NULL,
  error_message VARCHAR(500) NULL,
  conflict_action VARCHAR(32) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_ssi_batch_valid (batch_id, valid, `row_number`),
  INDEX idx_ssi_person_date (person_id, work_date),
  CONSTRAINT fk_ssi_batch FOREIGN KEY (batch_id) REFERENCES shift_submission_batches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. HR Batch Processing & Confirmation Audit Runs (Snapshot-Locked Verification)
CREATE TABLE IF NOT EXISTS hr_shift_batch_runs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  period_ym VARCHAR(7) NOT NULL,
  action_type VARCHAR(32) NOT NULL,
  idempotency_key VARCHAR(128) NULL,
  conflict_policy VARCHAR(32) NOT NULL DEFAULT 'REPLACE_DATE',
  status VARCHAR(32) NOT NULL,
  manifest_json TEXT NULL,
  summary_json TEXT NULL,
  departments_total INT NOT NULL DEFAULT 0,
  departments_ready INT NOT NULL DEFAULT 0,
  departments_not_submitted INT NOT NULL DEFAULT 0,
  departments_issue INT NOT NULL DEFAULT 0,
  departments_confirmed INT NOT NULL DEFAULT 0,
  new_shifts_count INT NOT NULL DEFAULT 0,
  replaced_shifts_count INT NOT NULL DEFAULT 0,
  unchanged_count INT NOT NULL DEFAULT 0,
  protected_count INT NOT NULL DEFAULT 0,
  issue_count INT NOT NULL DEFAULT 0,
  triggered_by VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  confirmed_at DATETIME NULL,
  UNIQUE KEY uq_hsbr_idempotency (idempotency_key),
  INDEX idx_hsbr_period_created (period_ym, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
