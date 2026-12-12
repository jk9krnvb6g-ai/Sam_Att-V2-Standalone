/**
 * ============================================================================
 * Intelligent Notification Center — Deterministic Rule-Based Service (Phase 7)
 * File: backend/src/modules/notifications/service.ts
 * ============================================================================
 * Master Hotfix #03 — Phase 7:
 * - Covers all 8 deterministic operational event categories (ZERO external AI,
 *   ZERO outbound PII broadcast):
 *   1. Scanner Offline / Sync Failure
 *   2. Scanner Clock Drift (Read-Only inspection)
 *   3. Automation Job Failure / Unconfirmed Termination
 *   4. Scheduler Stopped / Paused / Emergency Stop
 *   5. Missing Attendance / Pending HR Review
 *   6. Unmatched Raw Scans / Personnel Mapping Issues
 *   7. Backup Overdue / Missing Snapshots
 *   8. Database / Schema Unavailable
 * - Strict role filtering (ADMIN, RESPONSIBLE_STAFF, GENERAL_USER Own-Only)
 * - Stable dedupeKey + cooldown deduplication + per-user Read & Acknowledge state
 */
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isAutomatedTestRuntime } from '../../config/env.ts';
import { dbQuery, inspectMigrationsDetailedReadOnly } from '../../database/adapter.ts';
import { nowBkkString } from '../../utils/crypto.ts';
import { getAutomationSummary } from '../automation/engine.ts';
import { inspectBackupAndRecoveryStatus } from '../deployment/backupStatus.ts';
import { listAvailableAppSnapshots, resolveSnapshotRootDir } from '../deployment/jobStore.ts';
import { loadApprovedReleasePolicy } from '../deployment/releasePolicy.ts';
import { getScannerTimeManagementOverview } from '../scanners/timeService.ts';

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
  source: string;
  severity: NotificationSeverity;
  title: string;
  message: string;
  actionLabel?: string;
  targetView?: string;
  count?: number;
  cooldownMinutes: number;
  createdAt: string;
  isRead: boolean;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
}

interface PersistedAckEntry {
  acknowledgedAt: string;
  acknowledgedBy: string;
  cooldownUntilMs: number;
}

interface PersistedNotificationState {
  readByUser: Record<string, string[]>;
  acknowledgedByKey: Record<string, PersistedAckEntry>;
}

let readStatePathOverride: string | null = null;
let cachedState: PersistedNotificationState | null = null;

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

function loadNotificationState(): PersistedNotificationState {
  if (cachedState) return cachedState;
  const p = resolveReadStatePath();
  try {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        // Support migrating legacy flat map `{ [username]: string[] }`
        if ('readByUser' in parsed && typeof parsed.readByUser === 'object') {
          cachedState = {
            readByUser: (parsed.readByUser as Record<string, string[]>) || {},
            acknowledgedByKey:
              (parsed.acknowledgedByKey as Record<string, PersistedAckEntry>) || {},
          };
          return cachedState;
        }
        cachedState = {
          readByUser: parsed as Record<string, string[]>,
          acknowledgedByKey: {},
        };
        return cachedState;
      }
    }
  } catch {
    // ignore corrupt state
  }
  cachedState = { readByUser: {}, acknowledgedByKey: {} };
  return cachedState;
}

function saveNotificationState(state: PersistedNotificationState): void {
  cachedState = state;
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
  const state = loadNotificationState();
  const set = new Set<string>(state.readByUser[userKey] || []);
  set.add(id);
  state.readByUser[userKey] = Array.from(set).slice(-200);
  saveNotificationState(state);
}

export function markAllNotificationsReadForUser(username: string, ids: string[]): void {
  const userKey = String(username || '').trim();
  if (!userKey) return;
  const state = loadNotificationState();
  const set = new Set<string>(state.readByUser[userKey] || []);
  for (const id of ids) {
    if (id) set.add(id);
  }
  state.readByUser[userKey] = Array.from(set).slice(-200);
  saveNotificationState(state);
}

export function acknowledgeNotificationForUser(
  username: string,
  notificationId: string,
  cooldownMinutes = 60
): { acknowledgedAt: string; acknowledgedBy: string } {
  const userKey = String(username || '').trim();
  const id = String(notificationId || '').trim();
  const acknowledgedAt = nowBkkString();
  if (!userKey || !id) {
    return { acknowledgedAt, acknowledgedBy: userKey || 'system' };
  }
  const state = loadNotificationState();
  const readSet = new Set<string>(state.readByUser[userKey] || []);
  readSet.add(id);
  state.readByUser[userKey] = Array.from(readSet).slice(-200);

  const key = `${userKey}::${id}`;
  state.acknowledgedByKey[key] = {
    acknowledgedAt,
    acknowledgedBy: userKey,
    cooldownUntilMs: Date.now() + Math.max(5, cooldownMinutes) * 60_000,
  };
  saveNotificationState(state);
  return { acknowledgedAt, acknowledgedBy: userKey };
}

export async function generateNotificationsForUser(params: {
  username: string;
  role: 'ADMIN' | 'RESPONSIBLE_STAFF' | 'GENERAL_USER';
  approvedPersonId: string | null;
}): Promise<{
  items: NotificationItem[];
  unreadCount: number;
  unacknowledgedCount: number;
  groupedCounts: Record<string, number>;
  checkedAt: string;
}> {
  const checkedAt = nowBkkString();
  const state = loadNotificationState();
  const readSet = new Set<string>(state.readByUser[params.username] || []);
  const deduped = new Map<
    string,
    Omit<NotificationItem, 'isRead' | 'acknowledged' | 'acknowledgedAt' | 'acknowledgedBy'>
  >();

  const addItem = (
    item: Omit<NotificationItem, 'isRead' | 'acknowledged' | 'acknowledgedAt' | 'acknowledgedBy'>
  ) => {
    // Deduplication by stable dedupeKey prevents duplicate notification storms
    if (!deduped.has(item.dedupeKey)) {
      deduped.set(item.dedupeKey, item);
    }
  };

  if (params.role === 'GENERAL_USER') {
    // Strict Own-Only scope for GENERAL_USER (Zero system/other-user data)
    if (!params.approvedPersonId) {
      addItem({
        id: 'personal-unlinked-profile',
        dedupeKey: 'personal:unlinked',
        category: 'PERSONAL',
        categoryLabelThai: 'บัญชีส่วนตัว',
        source: 'Personnel Profile Guard',
        severity: 'WARNING',
        title: 'บัญชียังไม่ผูกกับทะเบียนบุคลากร',
        message: 'กรุณาติดต่อฝ่ายบุคคลหรือผู้ดูแลระบบเพื่อผูกบัญชีกับรหัสบุคลากรของคุณ',
        actionLabel: 'ดูเวลาของฉัน',
        targetView: 'myAttendance',
        cooldownMinutes: 120,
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
            source: 'Personal Attendance Monitor',
            severity: 'INFO',
            title: `มีรายการลงเวลาที่รอตรวจสอบ ${ownCount} รายการ`,
            message: 'ตรวจสอบเวลาเข้า–ออกงานและหมายเหตุ HR ในหน้าประวัติการลงเวลาส่วนตัว',
            actionLabel: 'ตรวจสอบเวลาของฉัน',
            targetView: 'myAttendance',
            count: ownCount,
            cooldownMinutes: 60,
            createdAt: checkedAt,
          });
        }
      } catch {
        // fail gracefully
      }
    }
  } else {
    // ADMIN & RESPONSIBLE_STAFF — All 8 Operational Event Categories
    let dbAvailable = true;
    try {
      const [
        lastSyncRows,
        offlineScannerRows,
        pendingHrRows,
        mappingRows,
        personnelIssueRows,
        pendingHolidayBatches,
      ] = await Promise.all([
        dbQuery<{ id: number; status: string; started_at: string; error_code: string | null }>(
          'SELECT id, status, started_at, error_code FROM sync_runs ORDER BY id DESC LIMIT 1'
        ),
        dbQuery<{ machine_no: number; device_name: string }>(
          "SELECT machine_no, device_name FROM scanner_devices WHERE is_enabled = 1 AND last_sync_status IN ('FAILED', 'ERROR')"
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

      // Event 1a: Scanner Offline devices
      if (offlineScannerRows.length > 0) {
        addItem({
          id: `scanner-offline-${offlineScannerRows.length}`,
          dedupeKey: 'scanner:offline-devices',
          category: 'SCANNER',
          categoryLabelThai: 'เครื่องสแกนลายนิ้วมือ',
          source: 'Scanner Connectivity Monitor',
          severity: 'CRITICAL',
          title: `พบเครื่องสแกนขาดการเชื่อมต่อ ${offlineScannerRows.length} เครื่อง`,
          message: `เครื่องหมายเลข ${offlineScannerRows.map((d) => `#${d.machine_no}`).join(', ')} มีสถานะซิงก์ขัดข้อง กรุณาตรวจสอบเครือข่าย`,
          actionLabel: 'เปิดหน้าเครื่องสแกน',
          targetView: 'scanners',
          count: offlineScannerRows.length,
          cooldownMinutes: 30,
          createdAt: checkedAt,
        });
      }

      // Event 1b: Latest scanner sync failed
      if (lastSyncRows[0] && String(lastSyncRows[0].status).toUpperCase() === 'FAILED') {
        addItem({
          id: `scanner-sync-failed-${lastSyncRows[0].id}`,
          dedupeKey: 'scanner:latest-sync-failed',
          category: 'SCANNER',
          categoryLabelThai: 'เครื่องสแกนลายนิ้วมือ',
          source: 'Scanner Sync Pipeline',
          severity: 'CRITICAL',
          title: 'การซิงก์เครื่องสแกนรอบล่าสุดไม่สำเร็จ',
          message: `รอบซิงก์ #${lastSyncRows[0].id} ล้มเหลว (${lastSyncRows[0].error_code || 'FAILED'}) กรุณาตรวจสอบการเชื่อมต่อเครื่องสแกน`,
          actionLabel: 'เปิดหน้าเครื่องสแกน',
          targetView: 'scanners',
          cooldownMinutes: 30,
          createdAt: lastSyncRows[0].started_at || checkedAt,
        });
      }

      // Event 5: Missing Attendance / Pending HR review queue
      const pendingHrCount = Number(pendingHrRows[0]?.cnt || 0);
      if (pendingHrCount > 0) {
        addItem({
          id: `hr-pending-review-${pendingHrCount}`,
          dedupeKey: 'hr:pending-reviews',
          category: 'HR_REVIEW',
          categoryLabelThai: 'งานตรวจสอบ HR',
          source: 'HR Exception Queue',
          severity: pendingHrCount >= 20 ? 'WARNING' : 'INFO',
          title: `มีรายการลงเวลาผิดปกติรอ HR ตรวจสอบ ${pendingHrCount} รายการ`,
          message: 'ตรวจสอบหมายเหตุ การลาครึ่งวัน และรับรองผลการลงเวลาให้ครบก่อนปิดงวดเดือน',
          actionLabel: 'ไปที่คิวตรวจ HR',
          targetView: 'attendanceReview',
          count: pendingHrCount,
          cooldownMinutes: 60,
          createdAt: checkedAt,
        });
      }

      // Event 6a: Unmatched / Conflict raw scans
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
          source: 'Data Integrity Inspector',
          severity: conflictScans > 0 ? 'CRITICAL' : 'WARNING',
          title: `พบข้อมูลสแกนยังไม่จับคู่ ${unmatchedScans} / ขัดแย้ง ${conflictScans} รายการ`,
          message: 'ตรวจสอบรหัสสแกนนิ้วในทะเบียนบุคลากรและศูนย์ตรวจความครบถ้วนย้อนหลัง',
          actionLabel: 'ตรวจความครบถ้วน',
          targetView: 'completeness',
          count: unmatchedScans + conflictScans,
          cooldownMinutes: 60,
          createdAt: checkedAt,
        });
      }

      // Event 6b: Missing / Duplicate personnel fingerprint mappings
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
          source: 'Personnel Mapping Guard',
          severity: dupFp > 0 ? 'CRITICAL' : 'WARNING',
          title: `พบบุคลากรที่ยังไม่ผูกรหัสสแกน ${missingFp} / รหัสซ้ำ ${dupFp} คน`,
          message: 'ตรวจสอบรหัส FINGLE_ID ในทะเบียนบุคลากรเพื่อป้องกันการสแกนไม่จับคู่',
          actionLabel: 'เปิดทะเบียนบุคลากร',
          targetView: 'personnel',
          count: missingFp + dupFp,
          cooldownMinutes: 120,
          createdAt: checkedAt,
        });
      }

      // Pending holiday import batches waiting human approval
      const pendingHolidayCount = Number(pendingHolidayBatches[0]?.cnt || 0);
      if (pendingHolidayCount > 0) {
        addItem({
          id: `holiday-pending-batch-${pendingHolidayCount}`,
          dedupeKey: 'holiday:pending-approval',
          category: 'HOLIDAY',
          categoryLabelThai: 'ปฏิทินวันหยุด',
          source: 'Holiday Sync Staging',
          severity: 'INFO',
          title: `มีชุดนำเข้าวันหยุดรอ HR อนุมัติ ${pendingHolidayCount} ชุด`,
          message: 'ตรวจสอบความแตกต่างของรายการวันหยุดและกดอนุมัติก่อนมีผลในตารางเวร',
          actionLabel: 'เปิดปฏิทินวันหยุด',
          targetView: 'shifts',
          count: pendingHolidayCount,
          cooldownMinutes: 120,
          createdAt: checkedAt,
        });
      }
    } catch {
      dbAvailable = false;
      // Event 8: Database Unavailable
      addItem({
        id: 'system-database-unavailable',
        dedupeKey: 'system:database-unavailable',
        category: 'SYSTEM',
        categoryLabelThai: 'สุขภาพฐานข้อมูล',
        source: 'Database Health Monitor',
        severity: 'CRITICAL',
        title: 'ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้',
        message: 'ตรวจสอบบริการฐานข้อมูลและการเชื่อมต่อในศูนย์ตรวจสอบสุขภาพระบบ',
        actionLabel: 'ตรวจสุขภาพระบบ',
        targetView: 'systemHealth',
        cooldownMinutes: 15,
        createdAt: checkedAt,
      });
    }

    // Event 2: Scanner Clock Drift (Read-Only check from cached snapshots)
    if (dbAvailable) {
      try {
        const timeOverview = await getScannerTimeManagementOverview();
        if (timeOverview.summary.driftedCount > 0) {
          addItem({
            id: `scanner-clock-drift-${timeOverview.summary.driftedCount}`,
            dedupeKey: 'scanner:clock-drift',
            category: 'SCANNER',
            categoryLabelThai: 'เวลาเครื่องสแกนลายนิ้วมือ',
            source: 'Scanner Clock Drift Monitor (Read-Only)',
            severity: 'WARNING',
            title: `พบเครื่องสแกนเวลาคลาดเคลื่อน ${timeOverview.summary.driftedCount} เครื่อง`,
            message: `เกินค่าเผื่อ ±${timeOverview.toleranceSeconds} วินาที — กรุณาตรวจสอบและปรับเวลาด้วยตนเองในหน้าเครื่องสแกน`,
            actionLabel: 'ตรวจเวลาเครื่องสแกน',
            targetView: 'scanners',
            count: timeOverview.summary.driftedCount,
            cooldownMinutes: 60,
            createdAt: checkedAt,
          });
        }
      } catch {
        // non-fatal
      }
    }

    // Event 3: Automation Job Failure & Unconfirmed Termination
    const autoSummary = getAutomationSummary();
    if (autoSummary.terminationUnconfirmedCount > 0) {
      addItem({
        id: `automation-unconfirmed-${autoSummary.terminationUnconfirmedCount}`,
        dedupeKey: 'automation:termination-unconfirmed',
        category: 'AUTOMATION',
        categoryLabelThai: 'ศูนย์ระบบอัตโนมัติ',
        source: 'Automation Engine Lock Guard',
        severity: 'CRITICAL',
        title: `พบงานอัตโนมัติค้างยืนยันการยุติงาน ${autoSummary.terminationUnconfirmedCount} รายการ`,
        message: 'ระบบคงสิทธิ์ล็อกไว้แบบ Fail-Closed กรุณาให้ ADMIN ตรวจสอบและยืนยันการปลดล็อก',
        actionLabel: 'เปิดศูนย์อัตโนมัติ',
        targetView: 'automation',
        count: autoSummary.terminationUnconfirmedCount,
        cooldownMinutes: 15,
        createdAt: checkedAt,
      });
    }

    if (autoSummary.failedCount > 0) {
      addItem({
        id: `automation-failed-${autoSummary.failedCount}`,
        dedupeKey: 'automation:failed-jobs',
        category: 'AUTOMATION',
        categoryLabelThai: 'ศูนย์ระบบอัตโนมัติ',
        source: 'Automation Job Engine',
        severity: 'WARNING',
        title: `พบงานอัตโนมัติล้มเหลว ${autoSummary.failedCount} รายการ`,
        message: 'ตรวจสอบบันทึกข้อผิดพลาดและสั่งรันซ้ำอย่างปลอดภัยในศูนย์ระบบอัตโนมัติ',
        actionLabel: 'เปิดศูนย์อัตโนมัติ',
        targetView: 'automation',
        count: autoSummary.failedCount,
        cooldownMinutes: 30,
        createdAt: checkedAt,
      });
    }

    // Event 4: Scheduler Stopped / Paused / Emergency Stop
    if (autoSummary.controlState.emergencyStopActive) {
      addItem({
        id: 'automation-emergency-stop-active',
        dedupeKey: 'automation:scheduler-emergency-stop',
        category: 'AUTOMATION',
        categoryLabelThai: 'การควบคุมระบบอัตโนมัติ',
        source: 'Automation Safety Controller',
        severity: 'CRITICAL',
        title: 'ระบบอัตโนมัติอยู่ในโหมด Emergency Stop',
        message:
          autoSummary.controlState.emergencyStopReason ||
          'ระงับการสั่งรันงานใหม่ทั้งหมดจนกว่าผู้ดูแลระบบจะกด Resume',
        actionLabel: 'เปิดศูนย์ควบคุม',
        targetView: 'automation',
        cooldownMinutes: 15,
        createdAt: autoSummary.controlState.emergencyStoppedAt || checkedAt,
      });
    } else if (autoSummary.controlState.schedulerPaused) {
      addItem({
        id: 'automation-scheduler-paused',
        dedupeKey: 'automation:scheduler-paused',
        category: 'AUTOMATION',
        categoryLabelThai: 'การควบคุมระบบอัตโนมัติ',
        source: 'Automation Scheduler',
        severity: 'WARNING',
        title: 'Scheduler ระบบอัตโนมัติถูกหยุดชั่วคราว (Paused)',
        message:
          autoSummary.controlState.pauseReason ||
          'งานตามรอบเวลาถูกระงับชั่วคราว สามารถกด Resume ได้ในศูนย์ควบคุมอัตโนมัติ',
        actionLabel: 'เปิดศูนย์ควบคุม',
        targetView: 'automation',
        cooldownMinutes: 60,
        createdAt: autoSummary.controlState.pausedAt || checkedAt,
      });
    }

    // ADMIN-only infrastructure notifications (Events 7 & 8)
    if (params.role === 'ADMIN') {
      if (dbAvailable) {
        try {
          const dbInspection = await inspectMigrationsDetailedReadOnly();
          if (dbInspection.checksumMismatches.length > 0 || dbInspection.hasPendingMigrations) {
            addItem({
              id: `system-schema-${dbInspection.checksumMismatches.length}-${dbInspection.pendingFiles.length}`,
              dedupeKey: 'system:schema-status',
              category: 'SYSTEM',
              categoryLabelThai: 'สุขภาพฐานข้อมูล',
              source: 'Migration Integrity Inspector',
              severity: dbInspection.checksumMismatches.length > 0 ? 'CRITICAL' : 'WARNING',
              title:
                dbInspection.checksumMismatches.length > 0
                  ? 'พบไฟล์ Migration Checksum ไม่ตรงกัน'
                  : `มี Database Migration รอดำเนินการ ${dbInspection.pendingFiles.length} ฉบับ`,
              message:
                'ตรวจสอบรายละเอียดในศูนย์ตรวจสอบสุขภาพระบบ (ห้ามรัน Migration โดยไม่ได้รับอนุมัติ)',
              actionLabel: 'ตรวจสุขภาพระบบ',
              targetView: 'systemHealth',
              cooldownMinutes: 60,
              createdAt: checkedAt,
            });
          }
        } catch {
          // ignore
        }
      }

      // Event 7: Backup Overdue / Missing Application Snapshots
      try {
        const backupReport = await inspectBackupAndRecoveryStatus();
        if (
          backupReport.databaseBackups.isOutdated ||
          backupReport.databaseBackups.checksumMismatchCount > 0
        ) {
          addItem({
            id: `backup-db-overdue-${backupReport.databaseBackups.checksumMismatchCount}`,
            dedupeKey: 'backup:database-overdue',
            category: 'BACKUP',
            categoryLabelThai: 'การสำรองและกู้คืน',
            source: 'Backup Integrity Monitor',
            severity:
              backupReport.databaseBackups.checksumMismatchCount > 0 ? 'CRITICAL' : 'WARNING',
            title:
              backupReport.databaseBackups.checksumMismatchCount > 0
                ? 'พบไฟล์สำรองฐานข้อมูล Checksum ไม่ตรงกัน'
                : 'ไฟล์สำรองฐานข้อมูลเกินกำหนดเวลาที่แนะนำ (Backup Overdue)',
            message:
              backupReport.databaseBackups.honestLimitationThai ||
              'กรุณาตรวจสอบการสำรองฐานข้อมูลผ่าน scripts/Backup.ps1 บนเซิร์ฟเวอร์',
            actionLabel: 'ตรวจศูนย์สำรองข้อมูล',
            targetView: 'systemHealth',
            cooldownMinutes: 120,
            createdAt: checkedAt,
          });
        }
      } catch {
        // fallback to snapshot check below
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
            source: 'Release Snapshot Inspector',
            severity: 'INFO',
            title: 'ยังไม่พบ Application Snapshot ในเครื่องปัจจุบัน',
            message:
              'ระบบยังไม่มีจุดย้อนกลับอัตโนมัติ แนะนำให้ตรวจสอบความพร้อมสำรองข้อมูลก่อนอัปเดตเวอร์ชัน',
            actionLabel: 'ตรวจศูนย์สุขภาพและสำรองข้อมูล',
            targetView: 'systemHealth',
            cooldownMinutes: 240,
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
    .map((item) => {
      const ackKey = `${params.username}::${item.id}`;
      const ack = state.acknowledgedByKey[ackKey];
      const isAckActive = Boolean(ack);
      return {
        ...item,
        isRead: readSet.has(item.id) || isAckActive,
        acknowledged: isAckActive,
        acknowledgedAt: ack?.acknowledgedAt ?? null,
        acknowledgedBy: ack?.acknowledgedBy ?? null,
      };
    });

  const groupedCounts: Record<string, number> = {};
  for (const item of items) {
    groupedCounts[item.category] = (groupedCounts[item.category] || 0) + 1;
  }

  return {
    items,
    unreadCount: items.filter((i) => !i.isRead).length,
    unacknowledgedCount: items.filter((i) => !i.acknowledged).length,
    groupedCounts,
    checkedAt,
  };
}

export function resetNotificationStateForTests(customPath?: string | null): void {
  readStatePathOverride = customPath ?? null;
  cachedState = { readByUser: {}, acknowledgedByKey: {} };
  if (customPath && fs.existsSync(customPath)) {
    try {
      fs.unlinkSync(customPath);
    } catch {
      // ignore
    }
  }
}
