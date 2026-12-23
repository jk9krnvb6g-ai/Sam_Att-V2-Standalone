/**
 * ============================================================================
 * พอร์ทัลเฉพาะสำหรับผู้รับผิดชอบส่งตารางเวรหน่วยงาน (/shift-submit)
 * ไฟล์: frontend/src/components/portal/DepartmentShiftPortalPage.tsx
 * ============================================================================
 * ข้อกำหนด V1.3 Addendum:
 * - ใช้ Backend, Database, Authentication และ Component (DepartmentShiftSubmitWorkspace) เดิมร่วมกัน
 * - ไม่มีเมนู Navigation หลักของระบบ (Sidebar / Row 2 Nav Groups)
 * - ใน Production Mode ตรวจสอบ Authentication, Permission และ Department Ownership จาก Backend
 * - ในโหมด Preview (Non-Production) แสดงแถบสถานะโหมดทดลองชัดเจนและไม่กระทบ Production DB
 */
import React from 'react';
import {
  CalendarDays,
  LogOut,
  Building2,
  FlaskConical,
  Sun,
  Moon,
  ArrowLeft,
  Database,
} from 'lucide-react';
import type { AuthUser } from '../../services/api.ts';
import type { PreviewRoleKey } from '../../services/previewSandbox.ts';
import { DepartmentShiftSubmitWorkspace } from '../shifts/DepartmentShiftSubmitWorkspace.tsx';
import { ErrorState, FontSizeControl, StatusBadge } from '../common/SharedComponents.tsx';

export function DepartmentShiftPortalPage({
  user,
  hospitalName,
  hospitalProvince,
  theme,
  onToggleTheme,
  isPreviewMode,
  activePreviewRoleKey = 'DEPT_SUBMITTER',
  onSwitchPreviewRole,
  onOpenMockCenter,
  onExitPreview,
  onRequestLogout,
  onSwitchToMainApp,
}: {
  user: AuthUser;
  hospitalName: string;
  hospitalProvince: string;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  isPreviewMode: boolean;
  activePreviewRoleKey?: PreviewRoleKey;
  onSwitchPreviewRole?: (roleKey: PreviewRoleKey) => void;
  onOpenMockCenter?: () => void;
  onExitPreview?: () => void;
  onRequestLogout: () => void;
  onSwitchToMainApp?: () => void;
}) {
  const canSubmitDeptShift = Boolean(
    user.canSubmitDepartmentShift && user.departmentSubmitEligibility?.allowed
  );
  const deptName =
    user.departmentSubmitEligibility?.departmentName ||
    user.personProfile?.department_name ||
    'หน่วยงานในสังกัด';

  return (
    <div
      className="min-h-screen bg-[var(--iw-bg)] flex flex-col overflow-x-hidden"
      data-testid="department-shift-portal-page"
    >
      {isPreviewMode && (
        <div
          role="status"
          data-testid="preview-mode-banner"
          className="bg-[var(--iw-primary-soft)] border-b border-[var(--iw-primary)]/25 px-4 py-2 text-[12.5px] font-medium text-[var(--iw-primary-deep)] flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
            <span>
              <strong>โหมดทดลองหน้าส่งตารางเวรหน่วยงาน (Preview Sandbox)</strong> · ใช้ข้อมูลจำลองเชื่อมโยงกับ HR Workspace ไม่เชื่อมต่อฐานข้อมูลจริง
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onSwitchPreviewRole && (
              <select
                aria-label="สลับบทบาททดลองใช้งาน"
                data-testid="preview-role-switcher"
                value={activePreviewRoleKey}
                onChange={(e) => onSwitchPreviewRole(e.target.value as PreviewRoleKey)}
                className="ent-input h-8 !py-0 px-2.5 text-[12px] font-semibold bg-[var(--iw-surface)]"
              >
                <option value="DEPT_SUBMITTER">บทบาท: ผู้ส่งเวรหน่วยงาน (OPD01)</option>
                <option value="RESPONSIBLE_STAFF">บทบาท: เจ้าหน้าที่ HR</option>
                <option value="ADMIN">บทบาท: ADMIN</option>
                <option value="GENERAL_USER">บทบาท: ผู้ใช้ทั่วไป (ไม่มีสิทธิ์ส่งเวร)</option>
              </select>
            )}
            {onOpenMockCenter && (
              <button
                type="button"
                onClick={onOpenMockCenter}
                data-testid="open-dev-mock-center-btn"
                className="ent-btn-secondary h-8 px-3 text-[12px]"
              >
                <Database className="w-3.5 h-3.5 text-[var(--iw-primary)]" aria-hidden="true" />
                <span>Dev Mock Data Center</span>
              </button>
            )}
            {onExitPreview && (
              <button
                type="button"
                onClick={onExitPreview}
                data-testid="exit-preview-btn"
                className="ent-btn-secondary h-8 px-3 text-[12px]"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                <span>กลับหน้าเข้าสู่ระบบ</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Clean Single-Purpose Portal Header (No Main System Navigation) */}
      <header className="sticky top-0 z-30 bg-[var(--iw-surface)] border-b border-[var(--iw-border)] px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 shadow-[var(--iw-shadow-xs)]">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl iw-purple-gradient-header text-white flex items-center justify-center shrink-0 shadow-[var(--iw-shadow-sm)]">
            <CalendarDays className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[14.5px] sm:text-[15.5px] font-bold text-[var(--iw-text)] truncate">
                ส่งข้อมูลตารางเวรหน่วยงาน
              </span>
              <StatusBadge tone="brand" label="Portal หน่วยงาน" compact />
            </div>
            <div className="text-[12px] text-[var(--iw-text-muted)] truncate">
              {hospitalName} · {hospitalProvince}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[var(--iw-surface-2)] border border-[var(--iw-border)] text-[12.5px]">
            <Building2 className="w-3.5 h-3.5 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
            <span className="font-semibold text-[var(--iw-text)] truncate max-w-[200px]">
              {deptName}
            </span>
            <span className="text-[var(--iw-border-strong)]" aria-hidden="true">·</span>
            <span className="text-[var(--iw-text-secondary)] truncate max-w-[160px]">
              {user.displayName}
            </span>
          </div>

          <FontSizeControl variant="surface" />

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'เปลี่ยนเป็นโหมดสว่าง' : 'เปลี่ยนเป็นโหมดมืด'}
            title={theme === 'dark' ? 'โหมดสว่าง' : 'โหมดมืด'}
            className="w-9 h-9 rounded-lg border border-[var(--iw-border)] bg-[var(--iw-surface)] text-[var(--iw-text-secondary)] hover:text-[var(--iw-primary)] hover:border-[var(--iw-primary)]/40 inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          {!isPreviewMode && (
            <button
              type="button"
              onClick={onRequestLogout}
              data-testid="portal-logout-btn"
              className="ent-btn-secondary h-9 px-3 text-[13px]"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">ออกจากระบบ</span>
            </button>
          )}
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-6 min-w-0">
        {!canSubmitDeptShift ? (
          <div className="space-y-4">
            <ErrorState
              title="บัญชีของท่านไม่มีสิทธิ์ส่งข้อมูลตารางเวรหน่วยงาน"
              message="พอร์ทัลส่งตารางเวรหน่วยงาน (/shift-submit) จำกัดสิทธิ์เฉพาะผู้ใช้งานระดับทั่วไป (GENERAL_USER) ที่ได้รับอนุญาตเป็นผู้ส่งตารางเวรและสังกัดหน่วยงานชัดเจนตามข้อมูลจากเซิร์ฟเวอร์"
              onRetry={!isPreviewMode && onSwitchToMainApp ? onSwitchToMainApp : undefined}
            />
            {!isPreviewMode && onSwitchToMainApp && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={onSwitchToMainApp}
                  className="ent-btn-primary"
                >
                  กลับเข้าสู่หน้าหลักของระบบ
                </button>
              </div>
            )}
          </div>
        ) : (
          <DepartmentShiftSubmitWorkspace user={user} />
        )}
      </main>
    </div>
  );
}
