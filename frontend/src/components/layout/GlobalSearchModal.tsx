import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search,
  X,
  ArrowRight,
  Cpu,
  ShieldCheck,
  Bell,
  Sun,
  Moon,
  HelpCircle,
} from 'lucide-react';
import { getVisibleTopNavGroups, type NavViewKey } from './Sidebar.tsx';
import type { NavViewFilter } from '../common/SharedComponents.tsx';
import type { UserRole } from '../../services/api.ts';

interface SearchEntry {
  id: string;
  label: string;
  subLabel: string;
  category: string;
  keywords: string[];
  action: () => void;
}

export function GlobalSearchModal({
  open,
  onClose,
  userRole,
  canSubmitDepartmentShift = false,
  onNavigate,
  onOpenSystemHelp,
  onToggleTheme,
  isDark,
}: {
  open: boolean;
  onClose: () => void;
  userRole: UserRole;
  canSubmitDepartmentShift?: boolean;
  onNavigate: (view: NavViewKey, filter?: NavViewFilter) => void;
  onOpenSystemHelp?: () => void;
  onToggleTheme?: () => void;
  isDark?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const entries = useMemo<SearchEntry[]>(() => {
    const list: SearchEntry[] = [];
    const visibleGroups = getVisibleTopNavGroups(userRole, { canSubmitDepartmentShift });
    for (const group of visibleGroups) {
      for (const item of group.items) {
        list.push({
          id: item.id,
          label: item.label,
          subLabel: item.subLabel,
          category: group.title,
          keywords: [item.key, item.label, item.subLabel, group.title, item.filterTab || ''].filter(Boolean),
          action: () => {
            onNavigate(item.key, item.filterTab ? { tab: item.filterTab } : undefined);
            onClose();
          },
        });
      }
    }

    if (userRole === 'ADMIN' || userRole === 'RESPONSIBLE_STAFF') {
      const hrTabs: Array<{ tab: string; label: string; subLabel: string; keywords: string[] }> = [
        { tab: '01_personnel', label: '01 — บุคลากร (HR)', subLabel: 'ทะเบียนบุคลากร HOSOffice และรหัสสแกนนิ้ว', keywords: ['personnel', 'บุคลากร', 'fingle'] },
        { tab: '02_shifts', label: '02 — ตารางเวร (HR)', subLabel: 'รับส่งข้อมูลตารางเวรหน่วยงาน แม่แบบกะ และวันหยุด', keywords: ['shifts', 'ตารางเวร', 'วันหยุด'] },
        { tab: '03_attendance', label: '03 — ข้อมูลลงเวลา (HR)', subLabel: 'ดึงสแกน ข้อมูลสแกน RAW และตรวจความครบถ้วน', keywords: ['attendance', 'raw', 'สแกน', 'ลงเวลา'] },
        { tab: '04_review', label: '04 — ตรวจสอบและรับรอง (HR)', subLabel: 'คิวงานรายวันและรับรองเวลาปฏิบัติงาน', keywords: ['review', 'รับรอง', 'ตรวจสอบ'] },
        { tab: '05_hosoffice', label: '05 — HOSOffice (HR)', subLabel: 'จำลอง Dry-Run และส่งข้อมูลกลับ HOSOffice', keywords: ['hosoffice', 'push', 'ส่งข้อมูล'] },
        { tab: '06_closing', label: '06 — ปิดรอบรายเดือน (HR)', subLabel: 'ตรวจสอบความพร้อมและปิดรอบบัญชีเวลา', keywords: ['closing', 'ปิดรอบ', 'ล็อกงวด'] },
        { tab: '07_reports', label: '07 — รายงาน (HR)', subLabel: 'รายงานมาตรฐาน 11 ประเภท ส่งออก Excel/CSV/PDF', keywords: ['reports', 'รายงาน', 'มาสาย', 'excel', 'pdf'] },
      ];
      for (const h of hrTabs) {
        list.push({
          id: `hr-tab-${h.tab}`,
          label: h.label,
          subLabel: h.subLabel,
          category: 'งาน HR (Workspace)',
          keywords: ['hr', 'งาน hr', ...h.keywords],
          action: () => {
            onNavigate('hrWorkCenter', { tab: h.tab });
            onClose();
          },
        });
      }
    }

    if (userRole === 'ADMIN') {
      const systemTabs: Array<{
        view: NavViewKey;
        tab: string;
        label: string;
        subLabel: string;
        keywords: string[];
      }> = [
        {
          view: 'scanners',
          tab: 'scanners',
          label: 'เครื่องสแกน (IP / Schedule / เวลา)',
          subLabel: 'เพิ่ม/แก้ไขเครื่องสแกน IP/Port ตั้งค่ารอบซิงก์อัตโนมัติ และตั้งเวลาเครื่อง',
          keywords: ['scanner', 'scanners', 'ip', 'port', 'schedule', 'time', 'เครื่องสแกน', 'ตั้งเวลา'],
        },
        {
          view: 'systemHealth',
          tab: 'settings',
          label: 'HOSOffice และระบบกลาง',
          subLabel: 'ตรวจสอบสุขภาพระบบ 2D Topology การเชื่อมต่อ HOSOffice และนโยบายระบบ',
          keywords: ['hosoffice', 'settings', 'systemHealth', 'topology', 'effective date', 'ระบบกลาง', 'ตั้งค่า'],
        },
        {
          view: 'adminUsers',
          tab: 'users',
          label: 'ผู้ใช้งานและสิทธิ์',
          subLabel: 'จัดการบัญชีผู้ใช้งานทั้ง 3 ระดับและสิทธิ์ส่งตารางเวรหน่วยงาน',
          keywords: ['users', 'adminUsers', 'rbac', 'role', 'ผู้ใช้งาน', 'สิทธิ์'],
        },
        {
          view: 'automation',
          tab: 'automation',
          label: 'ระบบอัตโนมัติ (Automation)',
          subLabel: 'Intelligent Operations Command Center & Guardrails',
          keywords: ['automation', 'workflow', 'jobs', 'guardrails', 'ระบบอัตโนมัติ'],
        },
        {
          view: 'systemLogs',
          tab: 'auditLogs',
          label: 'บันทึกตรวจสอบ (Audit Logs)',
          subLabel: 'บันทึกตรวจสอบเหตุการณ์ความปลอดภัยและการใช้งานระบบทั้งหมดแบบ Read-Only',
          keywords: ['audit', 'logs', 'systemLogs', 'security', 'บันทึกตรวจสอบ'],
        },
        {
          view: 'deployment',
          tab: 'deployment',
          label: 'สำรอง กู้คืน และอัปเดต',
          subLabel: 'ศูนย์อัปเดตระบบ สำรองข้อมูล กู้คืนข้อมูล และตรวจสอบเวอร์ชัน',
          keywords: ['backup', 'restore', 'deployment', 'update', 'สำรอง', 'กู้คืน', 'อัปเดต'],
        },
      ];
      for (const s of systemTabs) {
        list.push({
          id: `system-tab-${s.tab}`,
          label: s.label,
          subLabel: s.subLabel,
          category: 'จัดการระบบ (ADMIN)',
          keywords: ['จัดการระบบ', 'admin', 'system', ...s.keywords],
          action: () => {
            onNavigate(s.view, { tab: s.tab });
            onClose();
          },
        });
      }
    }

    if (onOpenSystemHelp) {
      list.push({
        id: 'action-system-help',
        label: 'เปิดคู่มือและความช่วยเหลือระบบ (Help Center)',
        subLabel: 'อ่านคู่มือทีละขั้นตอน ผังการทำงาน และคำถามที่พบบ่อยตามสิทธิ์',
        category: 'ช่วยเหลือระบบ',
        keywords: ['help', 'manual', 'faq', 'คู่มือ', 'ช่วยเหลือ', 'คำถาม'],
        action: () => {
          onClose();
          onOpenSystemHelp();
        },
      });
    }

    if (onToggleTheme) {
      list.push({
        id: 'action-theme',
        label: isDark ? 'สลับเป็นโหมดสว่าง (Light Mode)' : 'สลับเป็นโหมดมืด (Dark Mode)',
        subLabel: 'ปรับโทนสีหน้าจอให้เหมาะกับสภาพแสงในการทำงาน',
        category: 'การตั้งค่าหน้าจอ',
        keywords: ['theme', 'dark', 'light', 'โหมดมืด', 'โหมดสว่าง', 'ธีม'],
        action: () => {
          onToggleTheme();
          onClose();
        },
      });
    }

    return list;
  }, [userRole, canSubmitDepartmentShift, onNavigate, onOpenSystemHelp, onClose, onToggleTheme, isDark]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    const tokens = q.split(/\s+/).filter(Boolean);
    return entries.filter((entry) => {
      const hay = `${entry.label} ${entry.subLabel} ${entry.category} ${entry.keywords.join(' ')}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [entries, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIndex(0);
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => (filtered.length > 0 ? (prev + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          filtered.length > 0 ? (prev - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[selectedIndex]) {
        e.preventDefault();
        filtered[selectedIndex].action();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, filtered, selectedIndex, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[65] bg-slate-950/50 backdrop-blur-[1px] flex items-start justify-center pt-[10vh] px-4 iw-fade-in"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="ค้นหาเมนูและคำสั่งด่วน"
    >
      <div
        className="w-full max-w-xl bg-[var(--surface-card)] border border-[var(--border-subtle)] rounded-xl shadow-2xl overflow-hidden iw-slide-up"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-2.5">
          <Search className="w-4.5 h-4.5 text-[var(--brand-primary)] shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="พิมพ์ชื่อเมนู โมดูล หรือคำสั่งที่ต้องการค้นหา..."
            aria-label="ค้นหาเมนูและคำสั่ง"
            className="flex-1 bg-transparent text-[14.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างค้นหา"
            className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--lavender-soft)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[58vh] overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-[13.5px] text-[var(--text-secondary)]">
              ไม่พบเมนูหรือคำสั่งที่ตรงกับ &ldquo;{query}&rdquo;
            </div>
          ) : (
            filtered.map((item, idx) => {
              const active = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={item.action}
                  className={`w-full px-3 py-2.5 rounded-lg text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--lavender-soft)] text-[var(--brand-dark)]'
                      : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {item.id === 'nav-automation' && (
                        <Cpu className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                      )}
                      {item.id === 'action-system-help' && (
                        <HelpCircle className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                      )}
                      {item.id === 'action-theme' &&
                        (isDark ? (
                          <Sun className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                        ) : (
                          <Moon className="w-3.5 h-3.5 text-[var(--brand-primary)] shrink-0" />
                        ))}
                      <span className="text-[14px] font-semibold truncate">{item.label}</span>
                    </div>
                    <div className="text-[12px] text-[var(--text-secondary)] truncate">
                      {item.category} · {item.subLabel}
                    </div>
                  </div>
                  <ArrowRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 bg-[var(--bg-canvas)] border-t border-[var(--border-subtle)] flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--brand-primary)]" />
            แสดงเฉพาะเมนูตามสิทธิ์ของคุณ
          </span>
          <span className="font-mono hidden sm:inline">↑↓ เลือก · Enter เปิด · Esc ปิด</span>
        </div>
      </div>
    </div>
  );
}

export { Bell };
