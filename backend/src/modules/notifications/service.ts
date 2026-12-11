/**
 * ============================================================================
 * Intelligent Notification Center — Deterministic Rule-Based Service (Phase 4.7)
 * File: backend/src/modules/notifications/service.ts
 * ============================================================================
 * - 100% deterministic operational rules (ZERO external AI APIs)
 * - Strict role filtering (ADMIN, RESPONSIBLE_STAFF, GENERAL_USER Own-Only)
 * - Stable dedupeKey grouping (prevents notification storms)
 * - Per-user read/unread state persisted atomically outside git repo in test mode
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isAutomatedTestRuntime } from '../../config/env.ts';
import { dbQuery, inspectMigrationsDetailedReadOnly } from '../../database/adapter.ts';
import { nowBkkString } from '../../utils/crypto.ts';
import { getAutomationSummary } from '../automation/engine.ts';
import { listAvailableAppSnapshots, resolveSnapshotRootDir } from '../deployment/jobStore.ts';
import { loadApprovedReleasePolicy } from '../deployment/releasePolicy.ts';

export type NotificationSeverity = 'CRITICAL' | 'WARNING' | 'INFO';

export interface NotificationItem {
  id: string;
  dedupeKey: string;
  category:
    | 'SCANNER'
    | 'AUTOMATION'
    | 'HR_REVIEW'
    | 'DATA_INTEGRITY'
    | 'HOLIDAY'
    | 'BACKUP'
    | 'SYSTEM'
    | 'PERSONAL';
  categoryLabelThai: string;
  severity: NotificationSeverity;
  title: string;
  message: string;
  actionLabel?: string;
  targetView?: string;
  count?: number;
  createdAt: string;
  isRead: boolean;
}

interface PersistedReadMap {
  [username: string]: string[];
}

let readStatePathOverride: string | null = null;
let cachedReadState: PersistedReadMap | null = null;

function resolveReadStatePath(): string {
  if (readStatePathOverride) return readStatePathOverride;
  if (process.env.SAM_ATT_NOTIFICATION_STATE_PATH) {
    return path.resolve(process.env.SAM_ATT_NOTIFICATION_STATE_PATH);
  }
  if (isAutomatedTestRuntime()) {
    return path.join(os.tmpdir(), `sam_att_notifications_read_${process.pid}.json`);
  }
  return path.resolve(process.cwd(), 'logs', 'notifications_read_state.json');
}

function loadReadState(): PersistedReadMap {
  if (cachedReadState) return cachedReadState;
  const p = resolveReadStatePath();
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        cachedReadState = parsed as PersistedReadMap;
        return cachedReadState;
      }
    }
  } catch {
    // ignore corrupt state
  }
  cachedReadState = {};
  return cachedReadState;
}

function saveReadState(state: PersistedReadMap): void {
  cachedReadState = state;
  try {
    const p = resolveReadStatePath();
    const dir = path.dirname(p);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${p}.${process.pid}.${crypto.randomBytes(2).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmp, p);
  } catch {
    // non-fatal
  }
}

export function markNotificationReadForUser(username: string, notificationId: string): void {
  const userKey = String(username || '').trim();
  const id = String(notificationId || '').trim();
  if (!userKey || !id) return;
  const state = loadReadState();
  const set = new Set<string>(state[userKey] || []);
  set.add(id);
  state[userKey] = Array.from(set).slice(-200);
  saveReadState(state);
}

export function markAllNotificationsReadForUser(username: string, ids: string[]): void {
  const userKey = String(username || '').trim();
  if (!userKey) return;
  const state = loadReadState();
  const set = new Set<string>(state[userKey] || []);
  for (const id of ids) {
    if (id) set.add(id);
  }
  state[userKey] = Array.from(set).slice(-200);
  saveReadState(state);
}

export async function generateNotificationsForUser(params: {
  username: string;
  role: 'ADMIN' | 'RESPONSIBLE_STAFF' | 'GENERAL_USER';
  approvedPersonId: string | null;
}): Promise<{
  items: NotificationItem[];
  unreadCount: number;
  groupedCounts: Record<string, number>;
  checkedAt: string;
}> {
  const checkedAt = nowBkkString();
  const readSet = new Set<string>(loadReadState()[params.username] || []);
  const deduped = new Map<string, Omit<NotificationItem, 'isRead'>>();

  const addItem = (item: Omit<NotificationItem, 'isRead'>) => {
    // Deduplication by stable dedupeKey prevents duplicate notification storms
    if (!deduped.has(item.dedupeKey)) {
      deduped.set(item.dedupeKey, item);
    }
  };

  if (params.role === 'GENERAL_USER') {
    // Strict Own-Only scope for GENERAL_USER
    if (!params.approvedPersonId) {
      addItem({
        id: 'personal-unlinked-profile',
        dedupeKey: 'personal:unlinked',
        category: 'PERSONAL',
        categoryLabelThai: 'บัญชีส่วนตัว',
        severity: 'WARNING',
        title: 'บัญชียังไม่ผูกกับทะเบียนบุคลากร',
        message: 'กรุณาติดต่อฝ่ายบุคคลหรือผู้ดูแลระบบเพื่อผูกบัญชีกับรหัสบุคลากรของคุณ',
        actionLabel: 'ดูเวลาของฉัน',
        targetView: 'myAttendance',
        createdAt: checkedAt,
      });
    } else {
      try {
        const ownAlerts = await dbQuery<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM attendance
           WHERE person_id = ?
             AND status IN ('NO_SCAN', 'MISSING_CHECKIN', 'MISSING_CHECKOUT', 'LATE')
             AND review_status IN ('PENDING', 'NEEDS_RE_REVIEW')`,
          [params.approvedPersonId]
        );
        const ownCount = Number(ownAlerts[0]?.cnt || 0);
        if (ownCount > 0) {
          addItem({
            id: `personal-att-alerts-${ownCount}`,
            dedupeKey: 'personal:attendance-exceptions',
            category: 'PERSONAL',
            categoryLabelThai: 'เวลาปฏิบัติงานของฉัน',
            severity: 'INFO',
            title: `มีรายการลงเวลาที่รอตรวจสอบ ${ownCount} รายการ`,
            message: 'ตรวจสอบเวลาเข้า–ออกงานและหมายเหตุ HR ในหน้าประวัติการลงเวลาส่วนตัว',
            actionLabel: 'ตรวจสอบเวลาของฉัน',
            targetView: 'myAttendance',
            count: ownCount,
            createdAt: checkedAt,
          });
        }
      } catch {
        // fail gracefully
      }
    }
  } else {
    // ADMIN & RESPONSIBLE_STAFF Operational Rules
    try {
      const [
        lastSyncRows,
        pendingHrRows,
        mappingRows,
        personnelIssueRows,
        pendingHolidayBatches,
      ] = await Promise.all([
        dbQuery<{ id: number; status: string; started_at: string; error_code: string | null }>(
          'SELECT id, status, started_at, error_code FROM sync_runs ORDER BY id DESC LIMIT 1'
        ),
        dbQuery<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM attendance WHERE review_status IN ('PENDING', 'NEEDS_RE_REVIEW') AND status <> 'NORMAL'"
        ),
        dbQuery<{ mapping_state: string; cnt: number }>(
          'SELECT mapping_state, COUNT(*) AS cnt FROM raw_scan_mappings GROUP BY mapping_state'
        ),
        dbQuery<{ mapping_status: string; cnt: number }>(
          "SELECT mapping_status, COUNT(*) AS cnt FROM personnel WHERE is_active = 1 AND mapping_status <> 'VALID' GROUP BY mapping_status"
        ),
        dbQuery<{ cnt: number }>(
          "SELECT COUNT(*) AS cnt FROM holiday_import_batches WHERE status = 'PENDING_APPROVAL'"
        ),
      ]);

      // Rule 1: Latest scanner sync failed
      if (lastSyncRows[0] && String(lastSyncRows[0].status).toUpperCase() === 'FAILED') {
        addItem({
          id: `scanner-sync-failed-${lastSyncRows[0].id}`,
          dedupeKey: 'scanner:latest-sync-failed',
          category: 'SCANNER',
          categoryLabelThai: 'เครื่องสแกนลายนิ้วมือ',
          severity: 'CRITICAL',
          title: 'การซิงก์เครื่องสแกนรอบล่าสุดไม่สำเร็จ',
          message: `รอบซิงก์ #${lastSyncRows[0].id} ล้มเหลว (${lastSyncRows[0].error_code || 'FAILED'}) กรุณาตรวจสอบการเชื่อมต่อเครื่องสแกน`,
          actionLabel: 'เปิดหน้าเครื่องสแกน',
          targetView: 'scanners',
          createdAt: lastSyncRows[0].started_at || checkedAt,
        });
      }

      // Rule 2: Pending HR review queue
      const pendingHrCount = Number(pendingHrRows[0]?.cnt || 0);
      if (pendingHrCount > 0) {
        addItem({
          id: `hr-pending-review-${pendingHrCount}`,
          dedupeKey: 'hr:pending-reviews',
          category: 'HR_REVIEW',
          categoryLabelThai: 'งานตรวจสอบ HR',
          severity: pendingHrCount >= 20 ? 'WARNING' : 'INFO',
          title: `มีรายการลงเวลาผิดปกติรอ HR ตรวจสอบ ${pendingHrCount} รายการ`,
          message: 'ตรวจสอบหมายเหตุ การลาครึ่งวัน และรับรองผลการลงเวลาให้ครบก่อนปิดงวดเดือน',
          actionLabel: 'ไปที่คิวตรวจ HR',
          targetView: 'attendanceReview',
          count: pendingHrCount,
          createdAt: checkedAt,
        });
      }

      // Rule 3: Unmatched / Conflict raw scans
      const unmatchedScans = Number(
        mappingRows.find((r) => r.mapping_state === 'UNMATCHED')?.cnt || 0
      );
      const conflictScans = Number(
        mappingRows.find((r) => r.mapping_state === 'CONFLICT')?.cnt || 0
      );
      if (unmatchedScans > 0 || conflictScans > 0) {
        addItem({
          id: `integrity-scans-${unmatchedScans}-${conflictScans}`,
          dedupeKey: 'integrity:raw-scan-backlog',
          category: 'DATA_INTEGRITY',
          categoryLabelThai: 'ความครบถ้วนของข้อมูล',
          severity: conflictScans > 0 ? 'CRITICAL' : 'WARNING',
          title: `พบข้อมูลสแกนยังไม่จับคู่ ${unmatchedScans} / ขัดแย้ง ${conflictScans} รายการ`,
          message: 'ตรวจสอบรหัสสแกนนิ้วในทะเบียนบุคลากรและศูนย์ตรวจความครบถ้วนย้อนหลัง',
          actionLabel: 'ตรวจความครบถ้วน',
          targetView: 'completeness',
          count: unmatchedScans + conflictScans,
          createdAt: checkedAt,
        });
      }

      // Rule 4: Missing / Duplicate personnel fingerprint mappings
      const missingFp = Number(
        personnelIssueRows.find((r) => r.mapping_status === 'MISSING_FINGLE_ID')?.cnt || 0
      );
      const dupFp = Number(
        personnelIssueRows.find((r) => r.mapping_status === 'DUPLICATE_FINGLE_ID')?.cnt || 0
      );
      if (missingFp > 0 || dupFp > 0) {
        addItem({
          id: `personnel-mapping-${missingFp}-${dupFp}`,
          dedupeKey: 'integrity:personnel-mapping-issues',
          category: 'DATA_INTEGRITY',
          categoryLabelThai: 'ทะเบียนบุคลากร',
          severity: dupFp > 0 ? 'CRITICAL' : 'WARNING',
          title: `พบบุคลากรที่ยังไม่ผูกรหัสสแกน ${missingFp} / รหัสซ้ำ ${dupFp} คน`,
          message: 'ตรวจสอบรหัส FINGLE_ID ในทะเบียนบุคลากรเพื่อป้องกันการสแกนไม่จับคู่',
          actionLabel: 'เปิดทะเบียนบุคลากร',
          targetView: 'personnel',
          count: missingFp + dupFp,
          createdAt: checkedAt,
        });
      }

      // Rule 5: Pending holiday import batches waiting human approval
      const pendingHolidayCount = Number(pendingHolidayBatches[0]?.cnt || 0);
      if (pendingHolidayCount > 0) {
        addItem({
          id: `holiday-pending-batch-${pendingHolidayCount}`,
          dedupeKey: 'holiday:pending-approval',
          category: 'HOLIDAY',
          categoryLabelThai: 'ปฏิทินวันหยุด',
          severity: 'INFO',
          title: `มีชุดนำเข้าวันหยุดรอ HR อนุมัติ ${pendingHolidayCount} ชุด`,
          message: 'ตรวจสอบความแตกต่างของรายการวันหยุดและกดอนุมัติก่อนมีผลในตารางเวร',
          actionLabel: 'เปิดปฏิทินวันหยุด',
          targetView: 'shifts',
          count: pendingHolidayCount,
          createdAt: checkedAt,
        });
      }
    } catch {
      // resilient operational rule evaluation
    }

    // Rule 6: Automation Engine failed jobs
    const autoSummary = getAutomationSummary();
    if (autoSummary.failedCount > 0) {
      addItem({
        id: `automation-failed-${autoSummary.failedCount}`,
        dedupeKey: 'automation:failed-jobs',
        category: 'AUTOMATION',
        categoryLabelThai: 'ศูนย์ระบบอัตโนมัติ',
        severity: 'WARNING',
        title: `พบงานอัตโนมัติล้มเหลว ${autoSummary.failedCount} รายการ`,
        message: 'ตรวจสอบบันทึกข้อผิดพลาดและสั่งรันซ้ำอย่างปลอดภัยในศูนย์ระบบอัตโนมัติ',
        actionLabel: 'เปิดศูนย์อัตโนมัติ',
        targetView: 'automation',
        count: autoSummary.failedCount,
        createdAt: checkedAt,
      });
    }

    // ADMIN-only infrastructure notifications
    if (params.role === 'ADMIN') {
      try {
        const dbInspection = await inspectMigrationsDetailedReadOnly();
        if (dbInspection.checksumMismatches.length > 0 || dbInspection.hasPendingMigrations) {
          addItem({
            id: `system-schema-${dbInspection.checksumMismatches.length}-${dbInspection.pendingFiles.length}`,
            dedupeKey: 'system:schema-status',
            category: 'SYSTEM',
            categoryLabelThai: 'สุขภาพฐานข้อมูล',
            severity: dbInspection.checksumMismatches.length > 0 ? 'CRITICAL' : 'WARNING',
            title:
              dbInspection.checksumMismatches.length > 0
                ? 'พบไฟล์ Migration Checksum ไม่ตรงกัน'
                : `มี Database Migration รอดำเนินการ ${dbInspection.pendingFiles.length} ฉบับ`,
            message: 'ตรวจสอบรายละเอียดในศูนย์ตรวจสอบสุขภาพระบบ (ห้ามรัน Migration โดยไม่ได้รับอนุมัติ)',
            actionLabel: 'ตรวจสุขภาพระบบ',
            targetView: 'systemHealth',
            createdAt: checkedAt,
          });
        }
      } catch {
        // ignore
      }

      try {
        const snapshotRoot = resolveSnapshotRootDir();
        const policyStatus = loadApprovedReleasePolicy();
        const snapshots = listAvailableAppSnapshots(snapshotRoot, { policyStatus });
        if (snapshots.length === 0) {
          addItem({
            id: 'backup-no-app-snapshots',
            dedupeKey: 'backup:no-snapshots',
            category: 'BACKUP',
            categoryLabelThai: 'การสำรองและกู้คืน',
            severity: 'INFO',
            title: 'ยังไม่พบ Application Snapshot ในเครื่องปัจจุบัน',
            message: 'ระบบยังไม่มีจุดย้อนกลับอัตโนมัติ แนะนำให้ตรวจสอบความพร้อมสำรองข้อมูลก่อนอัปเดตเวอร์ชัน',
            actionLabel: 'ตรวจศูนย์สุขภาพและสำรองข้อมูล',
            targetView: 'systemHealth',
            createdAt: checkedAt,
          });
        }
      } catch {
        // ignore
      }
    }
  }

  const severityOrder: Record<NotificationSeverity, number> = {
    CRITICAL: 0,
    WARNING: 1,
    INFO: 2,
  };

  const items: NotificationItem[] = Array.from(deduped.values())
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity])
    .map((item) => ({
      ...item,
      isRead: readSet.has(item.id),
    }));

  const groupedCounts: Record<string, number> = {};
  for (const item of items) {
    groupedCounts[item.category] = (groupedCounts[item.category] || 0) + 1;
  }

  return {
    items,
    unreadCount: items.filter((i) => !i.isRead).length,
    groupedCounts,
    checkedAt,
  };
}

export function resetNotificationStateForTests(customPath?: string | null): void {
  readStatePathOverride = customPath ?? null;
  cachedReadState = {};
  if (customPath && fs.existsSync(customPath)) {
    try {
      fs.unlinkSync(customPath);
    } catch {
      // ignore
    }
  }
}
