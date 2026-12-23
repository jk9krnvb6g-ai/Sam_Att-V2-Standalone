/**
 * ============================================================================
 * ศูนย์จัดการระบบและโครงสร้างพื้นฐาน (ADMIN ONLY — V1.3)
 * ไฟล์: frontend/src/pages/SystemManagementWorkspaceView.tsx
 * ============================================================================
 * รวมการตั้งค่าและความปลอดภัยระดับ ADMIN ไว้ใน Workspace เดียว:
 * 1. เครื่องสแกน (IP / พอร์ต / Schedule / ตั้งเวลาเครื่องสแกน)
 * 2. ตั้งค่า HOSOffice และสุขภาพระบบกลาง (2D Topology & Console)
 * 3. ผู้ใช้งานและสิทธิ์
 * 4. ระบบอัตโนมัติ (Automation Center)
 * 5. บันทึกตรวจสอบ (Audit Logs)
 * 6. สำรอง กู้คืน และอัปเดต
 */
import React, { useEffect, useState } from 'react';
import {
  Radio,
  Server,
  Users,
  Cpu,
  ShieldAlert,
  Archive,
} from 'lucide-react';
import type { AuthUser } from '../services/api.ts';
import type { NavViewKey, SidebarUpdateBadge } from '../components/layout/Sidebar.tsx';
import {
  PageHeader,
  ErrorState,
  type NavViewFilter,
} from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';
import { RawScansView } from './RawScansView.tsx';
import { SystemHealthView } from './SystemHealthView.tsx';
import { AdminViews } from './AdminViews.tsx';
import { AutomationCenterView } from './AutomationCenterView.tsx';

export type SystemManagementTabKey =
  | 'scanners'
  | 'settings'
  | 'users'
  | 'automation'
  | 'auditLogs'
  | 'deployment';

const SYSTEM_TABS: Array<{
  key: SystemManagementTabKey;
  label: string;
  description: string;
  guideKey: NavViewKey;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: 'scanners',
    label: 'เครื่องสแกน (IP / Schedule / เวลา)',
    description: 'ตั้งค่า IP/พอร์ต, เปิด-ปิดเครื่อง, รอบซิงก์อัตโนมัติ และตรวจ/ปรับเวลาเครื่องสแกน',
    guideKey: 'scanners',
    icon: Radio,
  },
  {
    key: 'settings',
    label: 'HOSOffice และระบบกลาง',
    description: 'ตรวจสอบสุขภาพระบบ 2D Topology, การเชื่อมต่อ HOSOffice และนโยบายระบบ',
    guideKey: 'systemHealth',
    icon: Server,
  },
  {
    key: 'users',
    label: 'ผู้ใช้งานและสิทธิ์',
    description: 'จัดการบัญชีผู้ใช้งานทั้ง 3 ระดับและสิทธิ์ส่งตารางเวรหน่วยงาน',
    guideKey: 'adminUsers',
    icon: Users,
  },
  {
    key: 'automation',
    label: 'ระบบอัตโนมัติ',
    description: 'Intelligent Operations Command Center & Guardrails',
    guideKey: 'automation',
    icon: Cpu,
  },
  {
    key: 'auditLogs',
    label: 'Audit Logs',
    description: 'บันทึกตรวจสอบเหตุการณ์ความปลอดภัยและการใช้งานระบบแบบ Read-Only',
    guideKey: 'systemLogs',
    icon: ShieldAlert,
  },
  {
    key: 'deployment',
    label: 'สำรอง กู้คืน และอัปเดต',
    description: 'ศูนย์อัปเดตระบบ สำรองข้อมูล MySQL และตรวจสอบเวอร์ชัน',
    guideKey: 'deployment',
    icon: Archive,
  },
];

export function resolveSystemTabFromView(view: NavViewKey): SystemManagementTabKey {
  switch (view) {
    case 'scanners':
      return 'scanners';
    case 'systemHealth':
      return 'settings';
    case 'adminUsers':
      return 'users';
    case 'automation':
      return 'automation';
    case 'systemLogs':
      return 'auditLogs';
    case 'deployment':
      return 'deployment';
    default:
      return 'scanners';
  }
}

export function resolveViewFromSystemTab(tab: SystemManagementTabKey): NavViewKey {
  switch (tab) {
    case 'scanners':
      return 'scanners';
    case 'settings':
      return 'systemHealth';
    case 'users':
      return 'adminUsers';
    case 'automation':
      return 'automation';
    case 'auditLogs':
      return 'systemLogs';
    case 'deployment':
      return 'deployment';
    default:
      return 'scanners';
  }
}

export function SystemManagementWorkspaceView({
  user,
  initialTab = 'scanners',
  initialSystemSection,
  onNavigate,
  onNotificationChange,
}: {
  user: AuthUser;
  initialTab?: SystemManagementTabKey;
  initialSystemSection?: 'topology' | 'console' | 'configuration';
  onNavigate: (view: NavViewKey, filter?: NavViewFilter) => void;
  onNotificationChange?: (badge?: SidebarUpdateBadge | null) => void;
}) {
  const [activeTab, setActiveTab] = useState<SystemManagementTabKey>(initialTab);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Defense-in-depth strict ADMIN guard
  if (user.role !== 'ADMIN') {
    return (
      <ErrorState
        title="ไม่มีสิทธิ์เข้าถึงเมนูจัดการระบบ"
        message="ศูนย์จัดการระบบและโครงสร้างพื้นฐานสงวนสิทธิ์เฉพาะผู้ดูแลระบบ (ADMIN) เท่านั้น"
        onRetry={() => onNavigate('dashboard')}
      />
    );
  }

  const activeMeta = SYSTEM_TABS.find((t) => t.key === activeTab) || SYSTEM_TABS[0];

  function handleInternalNavigate(targetView: NavViewKey, filter?: NavViewFilter) {
    if (
      targetView === 'scanners' ||
      targetView === 'systemHealth' ||
      targetView === 'adminUsers' ||
      targetView === 'automation' ||
      targetView === 'systemLogs' ||
      targetView === 'deployment'
    ) {
      const targetTab = resolveSystemTabFromView(targetView);
      setActiveTab(targetTab);
      onNavigate(targetView, filter ?? { tab: targetTab });
      return;
    }
    onNavigate(targetView, filter);
  }

  return (
    <div className="space-y-5" data-testid="system-management-workspace">
      <PageHeader
        category="จัดการระบบและโครงสร้างพื้นฐาน · เฉพาะ ADMIN"
        title="ศูนย์จัดการระบบ (System Management)"
        subtitle={activeMeta.description}
        actions={
          <PageHelpAction
            guideKey={activeMeta.guideKey}
            userRole={user.role}
            onNavigate={onNavigate}
          />
        }
      />

      <nav
        data-testid="system-management-tabs"
        role="tablist"
        aria-label="หมวดหมู่การจัดการระบบเฉพาะผู้ดูแลระบบ"
        className="his-surface p-2 overflow-x-auto"
      >
        <div className="flex items-stretch gap-1.5 min-w-max">
          {SYSTEM_TABS.map((tab) => {
            const Icon = tab.icon;
            const selected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-testid={`system-tab-${tab.key}`}
                aria-selected={selected}
                onClick={() => {
                  setActiveTab(tab.key);
                  onNavigate(resolveViewFromSystemTab(tab.key), { tab: tab.key });
                }}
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

      <div data-testid={`system-tab-panel-${activeTab}`} className="min-w-0">
        {activeTab === 'scanners' && (
          <RawScansView
            embedded
            accessScope="admin_config"
            mode="scanners"
            user={user}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === 'settings' && (
          <SystemHealthView
            embedded
            userRole={user.role}
            onNavigate={handleInternalNavigate}
            initialSection={initialSystemSection}
          />
        )}

        {activeTab === 'users' && (
          <AdminViews
            embedded
            mode="users"
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === 'automation' && (
          <AutomationCenterView
            embedded
            user={user}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === 'auditLogs' && (
          <AdminViews
            embedded
            mode="auditLogs"
            userRole={user.role}
            onNavigate={handleInternalNavigate}
          />
        )}

        {activeTab === 'deployment' && (
          <AdminViews
            embedded
            mode="deployment"
            userRole={user.role}
            onNavigate={handleInternalNavigate}
            onNotificationChange={onNotificationChange}
          />
        )}
      </div>
    </div>
  );
}
