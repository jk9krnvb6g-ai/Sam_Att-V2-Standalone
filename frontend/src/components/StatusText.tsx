/**
 * ============================================================================
 * คอมโพเนนต์แสดงสถานะการลงเวลา ระดับสิทธิ์ และกล่องแจ้งเตือนข้อผิดพลาด
 * ไฟล์: frontend/src/components/StatusText.tsx
 * ============================================================================
 * หลักการออกแบบ (SAM Design System V1.0):
 * - ใช้สีตามความหมายร่วมกับไอคอนและข้อความภาษาไทยชัดเจน (ไม่ใช้สีเพียงอย่างเดียว)
 * - ใช้ Semantic CSS Tokens (--iw-success*, --iw-warning*, --iw-danger*, --iw-special*, --iw-info*, --iw-neutral*)
 * - รองรับทั้ง Light Mode และ Dark Mode ด้วยความคมชัดระดับ WCAG AA
 */
import React from 'react';
import {
  AlertTriangle,
  RotateCw,
  CheckCircle2,
  Clock,
  ClockAlert,
  AlertCircle,
  CalendarOff,
  CalendarCheck,
  Link2Off,
  ShieldCheck,
  UserCheck,
  User,
  PlayCircle,
  Briefcase,
  FileCheck2,
  Hourglass,
  HelpCircle,
} from 'lucide-react';

export interface AttendanceStatusMeta {
  thaiLabel: string;
  semantic: 'success' | 'warning' | 'danger' | 'special' | 'info' | 'neutral';
  icon: React.ComponentType<{ className?: string }>;
  badgeClass: string;
  iconColor: string;
}

const ATTENDANCE_STATUS_MAP: Record<string, AttendanceStatusMeta> = {
  NORMAL: {
    thaiLabel: 'ลงเวลาปกติ',
    semantic: 'success',
    icon: CheckCircle2,
    badgeClass:
      'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25',
    iconColor: 'text-[var(--iw-success-fg)]',
  },
  COMPLETE: {
    thaiLabel: 'ลงเวลาครบเข้า–ออก',
    semantic: 'success',
    icon: CheckCircle2,
    badgeClass:
      'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25',
    iconColor: 'text-[var(--iw-success-fg)]',
  },
  ON_TIME: {
    thaiLabel: 'ตรงเวลา',
    semantic: 'success',
    icon: CheckCircle2,
    badgeClass:
      'bg-[var(--iw-success-soft)] text-[var(--iw-success-fg)] border-[var(--iw-success)]/25',
    iconColor: 'text-[var(--iw-success-fg)]',
  },
  NOT_STARTED: {
    thaiLabel: 'ยังไม่ถึงเวลาเข้างาน',
    semantic: 'neutral',
    icon: Hourglass,
    badgeClass:
      'bg-[var(--iw-neutral-soft)] text-[var(--iw-neutral-fg)] border-[var(--iw-border)]',
    iconColor: 'text-[var(--iw-neutral)]',
  },
  AWAITING_CHECKIN: {
    thaiLabel: 'รอสแกนเข้างาน',
    semantic: 'info',
    icon: Clock,
    badgeClass: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)] border-[var(--iw-info)]/25',
    iconColor: 'text-[var(--iw-info-fg)]',
  },
  IN_PROGRESS: {
    thaiLabel: 'กำลังปฏิบัติงาน',
    semantic: 'info',
    icon: PlayCircle,
    badgeClass: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)] border-[var(--iw-info)]/25',
    iconColor: 'text-[var(--iw-info-fg)]',
  },
  LATE_IN_PROGRESS: {
    thaiLabel: 'เข้าสาย (กำลังปฏิบัติงาน)',
    semantic: 'warning',
    icon: ClockAlert,
    badgeClass:
      'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30',
    iconColor: 'text-[var(--iw-warning-fg)]',
  },
  LATE: {
    thaiLabel: 'มาสาย',
    semantic: 'warning',
    icon: ClockAlert,
    badgeClass:
      'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30',
    iconColor: 'text-[var(--iw-warning-fg)]',
  },
  EARLY_CHECKOUT: {
    thaiLabel: 'ออกก่อนเวลา',
    semantic: 'warning',
    icon: AlertTriangle,
    badgeClass:
      'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30',
    iconColor: 'text-[var(--iw-warning-fg)]',
  },
  NO_SCAN: {
    thaiLabel: 'ไม่พบข้อมูลสแกน',
    semantic: 'danger',
    icon: AlertCircle,
    badgeClass:
      'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/25',
    iconColor: 'text-[var(--iw-danger-fg)]',
  },
  MISSING_CHECKIN: {
    thaiLabel: 'ไม่สแกนเข้างาน',
    semantic: 'danger',
    icon: AlertTriangle,
    badgeClass:
      'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/25',
    iconColor: 'text-[var(--iw-danger-fg)]',
  },
  MISSING_CHECKOUT: {
    thaiLabel: 'ไม่สแกนออกงาน',
    semantic: 'warning',
    icon: AlertTriangle,
    badgeClass:
      'bg-[var(--iw-warning-soft)] text-[var(--iw-warning-fg)] border-[var(--iw-warning)]/30',
    iconColor: 'text-[var(--iw-warning-fg)]',
  },
  OFF_DAY: {
    thaiLabel: 'วันหยุด / นอกวันทำการ',
    semantic: 'special',
    icon: CalendarCheck,
    badgeClass:
      'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)] border-[var(--iw-special)]/25',
    iconColor: 'text-[var(--iw-special-fg)]',
  },
  HOLIDAY: {
    thaiLabel: 'วันหยุดราชการ',
    semantic: 'special',
    icon: CalendarCheck,
    badgeClass:
      'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)] border-[var(--iw-special)]/25',
    iconColor: 'text-[var(--iw-special-fg)]',
  },
  APPROVED_LEAVE: {
    thaiLabel: 'ลางานที่อนุมัติแล้ว',
    semantic: 'special',
    icon: FileCheck2,
    badgeClass:
      'bg-[var(--iw-special-soft)] text-[var(--iw-special-fg)] border-[var(--iw-special)]/25',
    iconColor: 'text-[var(--iw-special-fg)]',
  },
  OFFICIAL_DUTY: {
    thaiLabel: 'ไปราชการ',
    semantic: 'info',
    icon: Briefcase,
    badgeClass: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)] border-[var(--iw-info)]/25',
    iconColor: 'text-[var(--iw-info-fg)]',
  },
  NO_SHIFT: {
    thaiLabel: 'ไม่มีตารางเวร',
    semantic: 'neutral',
    icon: CalendarOff,
    badgeClass:
      'bg-[var(--iw-neutral-soft)] text-[var(--iw-neutral-fg)] border-[var(--iw-border)]',
    iconColor: 'text-[var(--iw-neutral)]',
  },
  NO_SCHEDULE: {
    thaiLabel: 'ไม่มีตารางเวร',
    semantic: 'neutral',
    icon: CalendarOff,
    badgeClass:
      'bg-[var(--iw-neutral-soft)] text-[var(--iw-neutral-fg)] border-[var(--iw-border)]',
    iconColor: 'text-[var(--iw-neutral)]',
  },
  PENDING_MAPPING: {
    thaiLabel: 'รอเชื่อมโยงรหัสสแกน',
    semantic: 'info',
    icon: Link2Off,
    badgeClass: 'bg-[var(--iw-info-soft)] text-[var(--iw-info-fg)] border-[var(--iw-info)]/25',
    iconColor: 'text-[var(--iw-info-fg)]',
  },
  NEEDS_RE_REVIEW: {
    thaiLabel: 'ต้องตรวจสอบซ้ำ',
    semantic: 'danger',
    icon: AlertTriangle,
    badgeClass:
      'bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] border-[var(--iw-danger)]/25',
    iconColor: 'text-[var(--iw-danger-fg)]',
  },
};

export function getAttendanceStatusMeta(status: string): AttendanceStatusMeta {
  const key = String(status || '').trim().toUpperCase();
  return (
    ATTENDANCE_STATUS_MAP[key] || {
      thaiLabel: status || 'ไม่ระบุสถานะ',
      semantic: 'neutral',
      icon: HelpCircle,
      badgeClass:
        'bg-[var(--iw-neutral-soft)] text-[var(--iw-text)] border-[var(--iw-border)]',
      iconColor: 'text-[var(--iw-neutral)]',
    }
  );
}

export function isKnownAttendanceStatus(status: string): boolean {
  return String(status || '').trim().toUpperCase() in ATTENDANCE_STATUS_MAP;
}

export function AttendanceStatusText({
  status,
  secondaryFlags,
  earlyCheckoutMinutes,
  compact = false,
}: {
  status: string;
  secondaryFlags?: string | null;
  earlyCheckoutMinutes?: number | null;
  compact?: boolean;
}) {
  const info = getAttendanceStatusMeta(status);
  const Icon = info.icon;
  const earlyMin = Number(earlyCheckoutMinutes || 0);
  const statusUpper = String(status || '').trim().toUpperCase();

  const conciseLabelMap: Record<string, string> = {
    NORMAL: 'ปกติ',
    NO_SCAN: 'ขาดสแกน',
    MISSING_CHECKIN: 'ไม่สแกนเข้า',
    MISSING_CHECKOUT: 'ไม่สแกนออก',
    IN_PROGRESS: 'กำลังปฏิบัติงาน',
    LATE_IN_PROGRESS: 'เข้าสาย (ทำงาน)',
    PENDING_MAPPING: 'รอเชื่อมสแกน',
    NEEDS_RE_REVIEW: 'ต้องตรวจซ้ำ',
  };
  const displayLabel = compact && conciseLabelMap[statusUpper] ? conciseLabelMap[statusUpper] : info.thaiLabel;

  const secondaryFlagThai =
    secondaryFlags === 'LATE_AND_MISSING_CHECKOUT'
      ? compact
        ? 'เข้าสาย + ไม่สแกนออก'
        : 'เข้างานสายร่วมกับไม่สแกนออก'
      : secondaryFlags === 'LATE_AND_EARLY_CHECKOUT'
      ? earlyMin > 0
        ? `สาย + ออกก่อน ${earlyMin} น.`
        : 'สาย + ออกก่อนเวลา'
      : secondaryFlags === 'EARLY_CHECKOUT'
      ? earlyMin > 0
        ? `ออกก่อน ${earlyMin} น.`
        : 'ออกก่อนเวลา'
      : secondaryFlags === 'EMPTY_FINGLE_ID'
      ? compact
        ? 'ไม่มีรหัสสแกน'
        : 'ยังไม่มีรหัสลายนิ้วมือในระบบ'
      : secondaryFlags === 'DUPLICATE_FINGLE_ID'
      ? compact
        ? 'รหัสสแกนซ้ำ'
        : 'พบรหัสลายนิ้วมือซ้ำซ้อน'
      : secondaryFlags;

  return (
    <div className="flex flex-col items-start gap-0.5">
      <span
        title={info.thaiLabel}
        className={`inline-flex items-center gap-1 rounded-md border font-semibold whitespace-nowrap ${
          compact ? 'px-2 py-0.5 text-[11.5px]' : 'px-2.5 py-0.5 text-[12.5px]'
        } ${info.badgeClass}`}
      >
        <Icon className={`w-3.5 h-3.5 shrink-0 ${info.iconColor}`} aria-hidden="true" />
        <span>{displayLabel}</span>
      </span>
      {secondaryFlagThai && (
        <span className="text-[11.5px] text-[var(--iw-warning-fg)] leading-snug">
          {secondaryFlagThai}
        </span>
      )}
    </div>
  );
}

export function ReviewStatusLabel({
  status,
  compact = false,
}: {
  status: string;
  compact?: boolean;
}) {
  const normalized = String(status || '').trim().toUpperCase();
  if (normalized === 'VERIFIED_APPROVED' || normalized === 'REVIEWED') {
    return (
      <span
        title="ตรวจสอบและรับรองผลแล้ว"
        className={`inline-flex items-center gap-1 rounded-md bg-[var(--iw-success-soft)] border border-[var(--iw-success)]/25 font-semibold text-[var(--iw-success-fg)] whitespace-nowrap ${
          compact ? 'px-2 py-0.5 text-[11.5px]' : 'px-2.5 py-0.5 text-[12.5px]'
        }`}
      >
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--iw-success-fg)]" aria-hidden="true" />
        <span>{compact ? 'ตรวจแล้ว' : 'ตรวจสอบแล้ว'}</span>
      </span>
    );
  }
  if (normalized === 'NEEDS_RE_REVIEW') {
    return (
      <span
        title="ต้องตรวจสอบซ้ำหลังคำนวณเวลาใหม่"
        className={`inline-flex items-center gap-1 rounded-md bg-[var(--iw-danger-soft)] border border-[var(--iw-danger)]/25 font-semibold text-[var(--iw-danger-fg)] whitespace-nowrap ${
          compact ? 'px-2 py-0.5 text-[11.5px]' : 'px-2.5 py-0.5 text-[12.5px]'
        }`}
      >
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-[var(--iw-danger-fg)]" aria-hidden="true" />
        <span>{compact ? 'ตรวจซ้ำ' : 'ต้องตรวจสอบซ้ำ'}</span>
      </span>
    );
  }
  return (
    <span
      title="รอการตรวจสอบโดย HR"
      className={`inline-flex items-center gap-1 rounded-md bg-[var(--iw-neutral-soft)] border border-[var(--iw-border)] font-medium text-[var(--iw-neutral-fg)] whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[11.5px]' : 'px-2.5 py-0.5 text-[12.5px]'
      }`}
    >
      <Clock className="w-3.5 h-3.5 shrink-0 text-[var(--iw-neutral)]" aria-hidden="true" />
      <span>{compact ? 'รอตรวจ' : 'รอตรวจสอบ'}</span>
    </span>
  );
}

export function RoleLabel({ role }: { role: string }) {
  if (role === 'ADMIN') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--iw-special-fg)] whitespace-nowrap">
        <ShieldCheck className="w-4 h-4 text-[var(--iw-special)] shrink-0" aria-hidden="true" />
        <span>ผู้ดูแลระบบ</span>
      </span>
    );
  }
  if (role === 'RESPONSIBLE_STAFF') {
    return (
      <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[var(--iw-primary-deep)] whitespace-nowrap">
        <UserCheck className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
        <span>เจ้าหน้าที่งานบุคคล (HR)</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--iw-text-secondary)] whitespace-nowrap">
      <User className="w-4 h-4 text-[var(--iw-text-muted)] shrink-0" aria-hidden="true" />
      <span>บุคลากรทั่วไป</span>
    </span>
  );
}

export function ErrorBanner({
  error,
  onRetry,
}: {
  error: { code?: string; message: string; requestId?: string; failClosed?: boolean } | null;
  onRetry?: () => void;
}) {
  if (!error) return null;

  return (
    <div
      role="alert"
      className="border border-[var(--iw-danger)]/30 bg-[var(--iw-danger-soft)] px-4 sm:px-5 py-3.5 rounded-xl text-[13.5px] text-[var(--iw-text)] flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
    >
      <div className="flex items-start gap-3 min-w-0">
        <AlertTriangle className="w-5 h-5 text-[var(--iw-danger-fg)] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-1 min-w-0">
          <div className="font-semibold flex flex-wrap items-center gap-2 text-[14px] text-[var(--iw-danger-fg)]">
            <span>ไม่สามารถดำเนินการได้</span>
            {error.code && (
              <span className="font-mono text-[12px] text-[var(--iw-text-secondary)] font-medium">
                · รหัส: {error.code}
              </span>
            )}
            {error.requestId && (
              <span className="font-mono text-[12px] text-[var(--iw-text-secondary)] font-medium">
                · Ref: {error.requestId}
              </span>
            )}
          </div>
          <p className="text-[var(--iw-text)] leading-relaxed">{error.message}</p>
        </div>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="h-9 px-3.5 text-[13px] font-semibold bg-[var(--iw-surface)] border border-[var(--iw-danger)]/30 text-[var(--iw-danger-fg)] rounded-lg hover:bg-[var(--iw-danger)]/10 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RotateCw className="w-3.5 h-3.5" />
          <span>ลองใหม่อีกครั้ง</span>
        </button>
      )}
    </div>
  );
}
