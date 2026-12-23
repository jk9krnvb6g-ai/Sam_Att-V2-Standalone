/**
 * ============================================================================
 * ศูนย์ปฏิบัติงาน HR ครบวงจร 7 แท็บ (Unified HR Workspace — V1.3)
 * ไฟล์: frontend/src/pages/HrWorkspaceView.tsx
 * ============================================================================
 * รวมขั้นตอนปฏิบัติงานหลักของ HR และ ADMIN ไว้ใน Workspace เดียว:
 * 01 — บุคลากร
 * 02 — ตารางเวร
 * 03 — ข้อมูลลงเวลา (ดึงสแกนแบบ Operational / RAW Scans / รายการลงเวลา / ตรวจความครบถ้วน)
 * 04 — ตรวจสอบและรับรอง
 * 05 — HOSOffice (ส่งกลับข้อมูล + ประวัติการส่ง; ไม่มี Settings / DB Credentials)
 * 06 — ปิดรอบรายเดือน
 * 07 — รายงาน (11 ประเภท + ส่งออก Excel/CSV)
 *
 * กฎความปลอดภัย:
 * - ใช้คอมโพเนนต์เดิมทั้งหมด 100% (ไม่มี Logic ซ้ำซ้อน)
 * - ไม่ใช้ Auto-scroll / scrollIntoView
 * - แท็บ 03 เครื่องสแกนเป็นโหมด operational เท่านั้น (ไม่แสดง IP/Port/Schedule/TimeSync ให้ HR ตั้งค่า)
 */
import React, { useEffect, useState } from 'react';
import {
  Users,
  CalendarDays,
  Clock,
  ClipboardCheck,
  UploadCloud,
  Lock,
  FileBarChart2,
  Radio,
  Database,
  ShieldCheck,
} from 'lucide-react';
import type { AuthUser } from '../services/api.ts';
import type { NavViewKey } from '../components/layout/Sidebar.tsx';
import {
  PageHeader,
  ErrorState,
  type NavViewFilter,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import { PersonnelView } from './PersonnelView.tsx';
import { ShiftsView } from './ShiftsView.tsx';
import { RawScansView } from './RawScansView.tsx';
import { HrAttendanceView } from './HrAttendanceView.tsx';
import { CompletenessView } from './CompletenessView.tsx';
import { HrWorkCenterView } from './HrWorkCenterView.tsx';
import { MonthlyClosingView } from './MonthlyClosingView.tsx';
import { ReportsView } from './ReportsView.tsx';

export type HrWorkspaceTabKey =
  | '01_personnel'
  | '02_shifts'
  | '03_attendance'
  | '04_review'
  | '05_hosoffice'
  | '06_closing'
  | '07_reports';

export type HrAttendanceSubTab = 'SCANS' | 'RAW_SCANS' | 'ATTENDANCE' | 'COMPLETENESS';

export interface HrWorkspaceTabMeta {
  key: HrWorkspaceTabKey;
  number: string;
  label: string;
  description: string;
  helpGuideKey: NavViewKey;
  icon: React.ComponentType<{ className?: string }>;
}

export const HR_WORKSPACE_TABS: HrWorkspaceTabMeta[] = [
  {
    key: '01_personnel',
    number: '01',
    label: '01 — บุคลากร',
    description: 'ทะเบียนบุคลากรและรหัสสแกน FINGLE_ID',
    helpGuideKey: 'personnel',
    icon: Users,
  },
  {
    key: '02_shifts',
    number: '02',
    label: '02 — ตารางเวร',
    description: 'รับ/ตรวจตารางเวรหน่วยงานและจัดการกะ',
    helpGuideKey: 'shifts',
    icon: CalendarDays,
  },
  {
    key: '03_attendance',
    number: '03',
    label: '03 — ข้อมูลลงเวลา',
    description: 'ดึงสแกน (Operational) · RAW · ลงเวลา · ตรวจความครบถ้วน',
    helpGuideKey: 'hrAttendance',
    icon: Clock,
  },
  {
    key: '04_review',
    number: '04',
    label: '04 — ตรวจสอบและรับรอง',
    description: 'ศูนย์ปฏิบัติการ HR รายวันและรับรองเวลา',
    helpGuideKey: 'hrWorkCenter',
    icon: ClipboardCheck,
  },
  {
    key: '05_hosoffice',
    number: '05',
    label: '05 — HOSOffice',
    description: 'จำลอง Dry-Run และส่งข้อมูลกลับ HOSOffice',
    helpGuideKey: 'hosofficePush',
    icon: UploadCloud,
  },
  {
    key: '06_closing',
    number: '06',
    label: '06 — ปิดรอบรายเดือน',
    description: 'ตรวจสอบความพร้อมและปิดรอบบัญชีเวลา',
    helpGuideKey: 'monthlyClosing',
    icon: Lock,
  },
  {
    key: '07_reports',
    number: '07',
    label: '07 — รายงาน',
    description: 'รายงานมาตรฐานโรงพยาบาล 11 ประเภท (.xlsx / CSV)',
    helpGuideKey: 'reports',
    icon: FileBarChart2,
  },
];

export function resolveHrTabFromFilterOrView(
  view: NavViewKey,
  filterTab?: string
): HrWorkspaceTabKey {
  if (
    filterTab === '01_personnel' ||
    filterTab === '02_shifts' ||
    filterTab === '03_attendance' ||
    filterTab === '04_review' ||
    filterTab === '05_hosoffice' ||
    filterTab === '06_closing' ||
    filterTab === '07_reports'
  ) {
    return filterTab;
  }
  switch (view) {
    case 'personnel':
      return '01_personnel';
    case 'shifts':
      return '02_shifts';
    case 'scanners':
    case 'rawScans':
    case 'hrAttendance':
    case 'completeness':
      return '03_attendance';
    case 'hrWorkCenter':
      return '01_personnel';
    case 'attendanceReview':
      return '04_review';
    case 'hosofficePush':
      return '05_hosoffice';
    case 'monthlyClosing':
      return '06_closing';
    case 'reports':
      return '07_reports';
    default:
      return '01_personnel';
  }
}

export function resolveAttendanceSubTabFromView(
  view: NavViewKey,
  filterTab?: string
): HrAttendanceSubTab {
  if (filterTab === 'scanners' || view === 'scanners') return 'SCANS';
  if (filterTab === 'rawScans' || view === 'rawScans') return 'RAW_SCANS';
  if (filterTab === 'completeness' || view === 'completeness') return 'COMPLETENESS';
  if (filterTab === 'attendance' || view === 'hrAttendance') return 'ATTENDANCE';
  return 'ATTENDANCE';
}

export function HrWorkspaceView({
  user,
  initialTab = '01_personnel',
  initialAttendanceSubTab = 'ATTENDANCE',
  filter,
  onNavigate,
}: {
  user: AuthUser;
  initialTab?: HrWorkspaceTabKey;
  initialAttendanceSubTab?: HrAttendanceSubTab;
  filter?: NavViewFilter;
  onNavigate: (view: NavViewKey, filter?: NavViewFilter) => void;
}) {
  const isAuthorized = user.role === 'ADMIN' || user.role === 'RESPONSIBLE_STAFF';
  const [activeTab, setActiveTab] = useState<HrWorkspaceTabKey>(initialTab);
  const [attendanceSubTab, setAttendanceSubTab] =
    useState<HrAttendanceSubTab>(initialAttendanceSubTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab, filter?.nonce]);

  useEffect(() => {
    setAttendanceSubTab(initialAttendanceSubTab);
  }, [initialAttendanceSubTab, filter?.nonce]);

  if (!isAuthorized) {
    return (
      <ErrorState
        title="ไม่มีสิทธิ์เข้าถึงศูนย์ปฏิบัติงาน HR"
        message="เมนูงาน HR จำกัดสิทธิ์เฉพาะเจ้าหน้าที่งานบุคคล (HR) และผู้ดูแลระบบเท่านั้น"
        onRetry={() => onNavigate('dashboard')}
      />
    );
  }

  const activeMeta = HR_WORKSPACE_TABS.find((t) => t.key === activeTab) || HR_WORKSPACE_TABS[0];

  function handleInternalNavigate(targetView: NavViewKey, nextFilter?: NavViewFilter) {
    const mappedTab = resolveHrTabFromFilterOrView(targetView, nextFilter?.tab);
    if (
      targetView === 'personnel' ||
      targetView === 'hrAttendance' ||
      targetView === 'completeness' ||
      targetView === 'rawScans' ||
      targetView === 'hrWorkCenter' ||
      targetView === 'attendanceReview' ||
      targetView === 'hosofficePush' ||
      targetView === 'monthlyClosing' ||
      targetView === 'reports' ||
      (targetView === 'scanners' && user.role !== 'ADMIN')
    ) {
      setActiveTab(mappedTab);
      if (mappedTab === '03_attendance') {
        setAttendanceSubTab(resolveAttendanceSubTabFromView(targetView, nextFilter?.tab));
      }
      return;
    }
    onNavigate(targetView, nextFilter);
  }

  return (
    <div className="space-y-5" data-testid="hr-workspace-root">
      <PageHeader
        category="ศูนย์ปฏิบัติงาน HR ครบวงจร · งาน HR"
        title="ศูนย์ปฏิบัติงาน HR ครบวงจร (7 ขั้นตอน)"
        subtitle={activeMeta.description}
        actions={
          <PageHelpAction
            guideKey={activeMeta.helpGuideKey}
            userRole={user.role}
            onNavigate={onNavigate}
          />
        }
      />

      {/* Unified 7-Tab Navigation Bar */}
      <nav
        data-testid="hr-workspace-tabs"
        role="tablist"
        aria-label="ขั้นตอนศูนย์ปฏิบัติงาน HR ครบวงจร 7 แท็บ"
        className="his-surface p-2 overflow-x-auto"
      >
        <div className="flex items-stretch gap-1.5 min-w-max">
          {HR_WORKSPACE_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-testid={`hr-tab-${tab.key}`}
                aria-selected={selected}
                onClick={() => setActiveTab(tab.key)}
                className={`px-3.5 py-2.5 rounded-xl text-[13px] font-semibold inline-flex items-center gap-2 transition-all whitespace-nowrap cursor-pointer border ${
                  selected
                    ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)] shadow-[var(--iw-shadow-sm)]'
                    : 'bg-transparent text-[var(--iw-text-secondary)] border-transparent hover:bg-[var(--iw-primary-soft)] hover:text-[var(--iw-primary-deep)]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Active Tab Content */}
      <div data-testid={`hr-tab-panel-${activeTab}`} className="min-w-0">
        {activeTab === '01_personnel' && (
          <PersonnelView embedded userRole={user.role} onNavigate={handleInternalNavigate} />
        )}

        {activeTab === '02_shifts' && (
          <ShiftsView
            embedded
            initialTab="SUBMISSIONS_HR"
            user={user}
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === '03_attendance' && (
          <div className="space-y-5">
            <div className="his-surface px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="มุมมองย่อยข้อมูลลงเวลาและเครื่องสแกน"
                className="flex flex-wrap items-center gap-2"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={attendanceSubTab === 'ATTENDANCE'}
                  onClick={() => setAttendanceSubTab('ATTENDANCE')}
                  data-testid="hr-tab03-sub-attendance"
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                    attendanceSubTab === 'ATTENDANCE'
                      ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>รายการลงเวลาทั้งระบบ</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={attendanceSubTab === 'SCANS'}
                  onClick={() => setAttendanceSubTab('SCANS')}
                  data-testid="hr-tab03-sub-scanners"
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                    attendanceSubTab === 'SCANS'
                      ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>ดึงข้อมูลจากเครื่องสแกน (Operational)</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={attendanceSubTab === 'RAW_SCANS'}
                  onClick={() => setAttendanceSubTab('RAW_SCANS')}
                  data-testid="hr-tab03-sub-raw"
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                    attendanceSubTab === 'RAW_SCANS'
                      ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]'
                  }`}
                >
                  <Database className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>ข้อมูลสแกนต้นฉบับ (RAW Scans)</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={attendanceSubTab === 'COMPLETENESS'}
                  onClick={() => setAttendanceSubTab('COMPLETENESS')}
                  data-testid="hr-tab03-sub-completeness"
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors border ${
                    attendanceSubTab === 'COMPLETENESS'
                      ? 'bg-[var(--iw-primary)] text-white border-[var(--iw-primary)]'
                      : 'bg-[var(--iw-surface-2)] text-[var(--iw-text)] border-[var(--iw-border)] hover:border-[var(--iw-primary)]'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>ตรวจความครบถ้วน</span>
                </button>
              </div>
              <span className="text-[12px] text-[var(--iw-text-muted)]">
                ดึงสแกน & ตรวจสอบข้อมูลเท่านั้น (ตั้งค่า IP/พอร์ตเครื่องสแกนจำกัดเฉพาะ ADMIN)
              </span>
            </div>

            {attendanceSubTab === 'SCANS' && (
              <RawScansView
                embedded
                accessScope="operational"
                mode="scanners"
                user={user}
                onNavigate={handleInternalNavigate}
              />
            )}
            {attendanceSubTab === 'RAW_SCANS' && (
              <RawScansView
                embedded
                accessScope="operational"
                mode="rawScans"
                user={user}
                onNavigate={handleInternalNavigate}
              />
            )}
            {attendanceSubTab === 'ATTENDANCE' && (
              <HrAttendanceView
                embedded
                mode="management"
                userRole={user.role}
                onNavigate={handleInternalNavigate}
                initialFilter={filter}
              />
            )}
            {attendanceSubTab === 'COMPLETENESS' && (
              <CompletenessView
                embedded
                userRole={user.role}
                onNavigate={handleInternalNavigate}
              />
            )}
          </div>
        )}

        {activeTab === '04_review' && (
          <HrWorkCenterView
            embedded
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === '05_hosoffice' && (
          <ReportsView
            embedded
            hideModeSwitcher
            mode="hosofficePush"
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === '06_closing' && (
          <MonthlyClosingView
            embedded
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === '07_reports' && (
          <ReportsView
            embedded
            hideModeSwitcher
            mode="reports"
            userRole={user.role}
            onNavigate={handleInternalNavigate}
            initialFilter={filter}
          />
        )}
      </div>
    </div>
  );
}
