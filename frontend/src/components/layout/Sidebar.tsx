/**
 * ============================================================================
 * Intelligent Workspace Navigation Sidebar — Master Hotfix #02
 * ไฟล์: frontend/src/components/layout/Sidebar.tsx
 * ============================================================================
 * - คง `SIDEBAR_GROUPS` (6 กลุ่ม / 19 เมนู) ไว้ครบถ้วนเพื่อความเข้ากันได้กับสัญญาเดิม
 * - เพิ่ม `WORKSPACE_SIDEBAR_GROUPS` โครงสร้าง 10 กลุ่มหลักตาม Master Hotfix #02 Phase 2.2
 *   ครอบคลุมครบทั้ง 20 หน้าจอ พร้อมปุ่มย่อ/ขยายกลุ่ม, ค้นหาเมนู, นำทางด้วยคีย์บอร์ด
 *   และตัวเลขแจ้งเตือนจริง
 * - ความกว้าง 240px (Expanded) / 72px (Collapsed) พร้อมบันทึกสถานะใน localStorage
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Clock,
  FileBarChart2,
  UserCheck,
  Users,
  CalendarDays,
  BarChart3,
  Radio,
  Fingerprint,
  Send,
  UserCog,
  FileClock,
  Rocket,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  HeartHandshake,
  Workflow,
  BookOpen,
  Briefcase,
  Layers,
  Lock,
  Activity,
  Cpu,
  ChevronDown,
  ChevronRight,
  Search,
  ChartNoAxesCombined,
  ScanLine,
  Settings,
  Wrench,
  HelpCircle,
} from 'lucide-react';
import { type AuthUser, type UserRole } from '../../services/api.ts';
import { FontSizeControl } from '../common/SharedComponents.tsx';

export type NavViewKey =
  | 'dashboard'
  | 'hrWorkCenter'
  | 'myAttendance'
  | 'hrAttendance'
  | 'attendanceReview'
  | 'completeness'
  | 'personnel'
  | 'shifts'
  | 'monthlyClosing'
  | 'reports'
  | 'scanners'
  | 'rawScans'
  | 'hosofficePush'
  | 'adminUsers'
  | 'systemLogs'
  | 'systemHealth'
  | 'deployment'
  | 'workflowGuide'
  | 'userManual'
  | 'automation';

export interface SidebarNavItem {
  key: NavViewKey;
  label: string;
  subLabel: string;
  roles: UserRole[];
  icon: React.ComponentType<{ className?: string }>;
}

export interface SidebarNavGroup {
  id: string;
  title: string;
  items: SidebarNavItem[];
}

/**
 * Legacy 6-group / 19-item export preserved for backward contract tests.
 */
export const SIDEBAR_GROUPS: SidebarNavGroup[] = [
  {
    id: 'group_overview',
    title: 'ภาพรวม',
    items: [
      {
        key: 'dashboard',
        label: 'แดชบอร์ดภาพรวม',
        subLabel: 'สรุปผลการลงเวลาและรายการที่ต้องดูแล',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: LayoutDashboard,
      },
      {
        key: 'hrWorkCenter',
        label: 'ศูนย์ปฏิบัติงาน HR',
        subLabel: 'คิวงานรายวันและรายการเร่งด่วน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Briefcase,
      },
      {
        key: 'myAttendance',
        label: 'เวลาปฏิบัติงานของฉัน',
        subLabel: 'ประวัติการลงเวลา ตารางเวร และสแกนส่วนตัว',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Clock,
      },
    ],
  },
  {
    id: 'group_personnel',
    title: 'บุคลากร',
    items: [
      {
        key: 'personnel',
        label: 'ทะเบียนบุคลากรและรหัสสแกน',
        subLabel: 'รายชื่อจาก HOSOffice และการจับคู่รหัสสแกน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Users,
      },
    ],
  },
  {
    id: 'group_shifts',
    title: 'ตารางเวร',
    items: [
      {
        key: 'shifts',
        label: 'ตารางเวร กะ และวันหยุด',
        subLabel: 'ตารางเวร แม่แบบกะ และปฏิทินวันหยุดโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: CalendarDays,
      },
    ],
  },
  {
    id: 'group_attendance_review',
    title: 'ตรวจสอบเวลาทำงาน',
    items: [
      {
        key: 'attendanceReview',
        label: 'ตรวจสอบเวลาและหมายเหตุ',
        subLabel: 'รับรองผล HR (เดี่ยว/กลุ่ม) และคำนวณเวลาใหม่',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: UserCheck,
      },
      {
        key: 'hrAttendance',
        label: 'รายการลงเวลาทั้งหมด',
        subLabel: 'ข้อมูลเวลาเข้า–ออกงานทั้งโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: FileBarChart2,
      },
      {
        key: 'rawScans',
        label: 'ข้อมูลสแกนต้นฉบับ',
        subLabel: 'ประวัติสแกนลายนิ้วมือต้นฉบับ (Immutable)',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ScanLine,
      },
      {
        key: 'completeness',
        label: 'ตรวจความครบถ้วนย้อนหลัง',
        subLabel: 'หาเวรที่ขาดบันทึกและเติมข้อมูลอย่างปลอดภัย',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Layers,
      },
      {
        key: 'monthlyClosing',
        label: 'ปิดรอบประจำเดือน',
        subLabel: 'ตรวจความพร้อมและล็อกงวดเวลาปฏิบัติงาน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Lock,
      },
    ],
  },
  {
    id: 'group_reports',
    title: 'รายงาน',
    items: [
      {
        key: 'reports',
        label: 'ศูนย์รายงานและส่งออก',
        subLabel: '11 รายงานมาตรฐาน ส่งออก Excel (.xlsx) และ CSV',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ChartNoAxesCombined,
      },
      {
        key: 'hosofficePush',
        label: 'ส่งข้อมูล HOSOffice',
        subLabel: 'ตรวจสอบและส่งข้อมูลสรุปกลับ HOSOffice',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Send,
      },
      {
        key: 'workflowGuide',
        label: 'ผังขั้นตอนการทำงาน',
        subLabel: 'ภาพรวมลำดับงานและผังขั้นตอนทั้งระบบ',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Workflow,
      },
      {
        key: 'userManual',
        label: 'คู่มือการใช้งาน',
        subLabel: 'คู่มือแบบทีละขั้นตอนและคำถามที่พบบ่อย',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: BookOpen,
      },
    ],
  },
  {
    id: 'group_settings',
    title: 'ตั้งค่าระบบ',
    items: [
      {
        key: 'scanners',
        label: 'เครื่องสแกนและซิงก์อัตโนมัติ',
        subLabel: 'ดึงข้อมูลจากเครื่องสแกนและตั้งค่ารอบอัตโนมัติ 60 นาที',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Radio,
      },
      {
        key: 'adminUsers',
        label: 'ผู้ใช้และสิทธิ์',
        subLabel: 'จัดการบัญชี สร้างหลายคน และผูกชื่อบุคลากร',
        roles: ['ADMIN'],
        icon: UserCog,
      },
      {
        key: 'systemLogs',
        label: 'ประวัติการใช้งาน',
        subLabel: 'บันทึกการใช้งานและความปลอดภัยระบบ',
        roles: ['ADMIN'],
        icon: FileClock,
      },
      {
        key: 'systemHealth',
        label: 'ศูนย์ตรวจสอบสถานะระบบ',
        subLabel: 'สถานะเซิร์ฟเวอร์ ฐานข้อมูล และเครื่องสแกน',
        roles: ['ADMIN'],
        icon: Activity,
      },
      {
        key: 'deployment',
        label: 'อัปเดตระบบ',
        subLabel: 'ตรวจสอบสถานะและอัปเดตระบบ Sam_Att',
        roles: ['ADMIN'],
        icon: Rocket,
      },
    ],
  },
];

/**
 * Master Hotfix #02 Phase 2.2 — 10-Group Intelligent Workspace Navigation Architecture
 * Covers all 20 application views with clear functional grouping & role boundaries.
 */
export const WORKSPACE_SIDEBAR_GROUPS: SidebarNavGroup[] = [
  {
    id: 'ws_overview',
    title: 'ภาพรวม',
    items: [
      {
        key: 'dashboard',
        label: 'แดชบอร์ดภาพรวม',
        subLabel: 'Executive Workspace สรุปการลงเวลาและสถานะระบบ',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: LayoutDashboard,
      },
      {
        key: 'myAttendance',
        label: 'เวลาปฏิบัติงานของฉัน',
        subLabel: 'ประวัติการลงเวลา ตารางเวร และสแกนส่วนตัว',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Clock,
      },
    ],
  },
  {
    id: 'ws_action_center',
    title: 'งานที่ต้องดำเนินการ',
    items: [
      {
        key: 'hrWorkCenter',
        label: 'ศูนย์ปฏิบัติงาน HR',
        subLabel: 'คิวงานรายวัน รายการเร่งด่วน และงานค้างรับรอง',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Briefcase,
      },
      {
        key: 'attendanceReview',
        label: 'ตรวจสอบเวลาและหมายเหตุ',
        subLabel: 'รับรองผล HR (เดี่ยว/กลุ่ม) และคำนวณเวลาใหม่',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: UserCheck,
      },
    ],
  },
  {
    id: 'ws_personnel',
    title: 'บุคลากร',
    items: [
      {
        key: 'personnel',
        label: 'ทะเบียนบุคลากรและรหัสสแกน',
        subLabel: 'รายชื่อจาก HOSOffice และการจับคู่รหัสเครื่องสแกน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Users,
      },
    ],
  },
  {
    id: 'ws_shifts_holidays',
    title: 'ตารางเวรและวันหยุด',
    items: [
      {
        key: 'shifts',
        label: 'ตารางเวร กะ และวันหยุด',
        subLabel: 'ตารางเวร แม่แบบกะ และปฏิทินวันหยุดโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: CalendarDays,
      },
    ],
  },
  {
    id: 'ws_attendance',
    title: 'เวลาปฏิบัติงาน',
    items: [
      {
        key: 'hrAttendance',
        label: 'รายการลงเวลาทั้งหมด',
        subLabel: 'ข้อมูลเวลาเข้า–ออกงานทั้งโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: FileBarChart2,
      },
      {
        key: 'rawScans',
        label: 'ข้อมูลสแกนต้นฉบับ',
        subLabel: 'ประวัติสแกนลายนิ้วมือต้นฉบับ (Immutable)',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ScanLine,
      },
      {
        key: 'completeness',
        label: 'ตรวจความครบถ้วนย้อนหลัง',
        subLabel: 'หาเวรที่ขาดบันทึกและเติมข้อมูลอย่างปลอดภัย',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Layers,
      },
      {
        key: 'monthlyClosing',
        label: 'ปิดรอบประจำเดือน',
        subLabel: 'ตรวจความพร้อมและล็อกงวดเวลาปฏิบัติงาน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Lock,
      },
    ],
  },
  {
    id: 'ws_reports',
    title: 'รายงาน',
    items: [
      {
        key: 'reports',
        label: 'ศูนย์รายงานและส่งออก',
        subLabel: '11 รายงานมาตรฐาน ส่งออก Excel (.xlsx) และ CSV',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ChartNoAxesCombined,
      },
      {
        key: 'hosofficePush',
        label: 'ศูนย์เชื่อมโยง HOSOffice',
        subLabel: 'ตรวจสอบและจำลองข้อมูลสรุปส่งกลับ HOSOffice',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Send,
      },
    ],
  },
  {
    id: 'ws_scanners',
    title: 'เครื่องสแกน',
    items: [
      {
        key: 'scanners',
        label: 'ศูนย์ควบคุมเครื่องสแกน',
        subLabel: 'สถานะเครื่อง ดึงสแกน และจัดการเวลาเครื่องสแกน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Radio,
      },
    ],
  },
  {
    id: 'ws_automation',
    title: 'ระบบอัตโนมัติ',
    items: [
      {
        key: 'automation',
        label: 'ศูนย์ควบคุมระบบอัตโนมัติ',
        subLabel: 'Workflow Monitor คิวงาน กฎความปลอดภัย และประวัติรัน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Cpu,
      },
    ],
  },
  {
    id: 'ws_system_admin',
    title: 'บริหารจัดการระบบ',
    items: [
      {
        key: 'systemHealth',
        label: 'ศูนย์ตรวจสอบสถานะระบบ',
        subLabel: 'System Topology สุขภาพเซิร์ฟเวอร์ และฐานข้อมูล',
        roles: ['ADMIN'],
        icon: Activity,
      },
      {
        key: 'deployment',
        label: 'สำรองข้อมูล กู้คืน และอัปเดต',
        subLabel: 'Deployment Pipeline การสำรองข้อมูล และตรวจสอบอัปเดต',
        roles: ['ADMIN'],
        icon: Rocket,
      },
      {
        key: 'adminUsers',
        label: 'ผู้ใช้และสิทธิ์',
        subLabel: 'จัดการบัญชี สร้างหลายคน และผูกชื่อบุคลากร',
        roles: ['ADMIN'],
        icon: UserCog,
      },
      {
        key: 'systemLogs',
        label: 'ประวัติการใช้งาน (Audit)',
        subLabel: 'บันทึกการใช้งานและความปลอดภัยระบบ',
        roles: ['ADMIN'],
        icon: FileClock,
      },
    ],
  },
  {
    id: 'ws_help',
    title: 'คู่มือและช่วยเหลือ',
    items: [
      {
        key: 'workflowGuide',
        label: 'ผังขั้นตอนการทำงาน',
        subLabel: 'ภาพรวมลำดับงานและผังขั้นตอนทั้งระบบ',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Workflow,
      },
      {
        key: 'userManual',
        label: 'คู่มือการใช้งาน',
        subLabel: 'คู่มือแบบทีละขั้นตอนและคำถามที่พบบ่อย',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: BookOpen,
      },
    ],
  },
];

/**
 * MASTER HOTFIX #11.3.1 (REQ-08) — Consolidated 6-Group Operational Sidebar
 * Streamlines 10 fragmented groups into 6 clear clinical/HR functional domains and
 * consolidates workflowGuide inside userManual center while preserving all 20 routes.
 */
export const CONSOLIDATED_SIDEBAR_GROUPS: SidebarNavGroup[] = [
  {
    id: 'cg_overview',
    title: 'ภาพรวม',
    items: [
      {
        key: 'dashboard',
        label: 'แดชบอร์ดภาพรวม',
        subLabel: 'สรุปผลการลงเวลา สถิติสำคัญ และสถานะระบบ',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: LayoutDashboard,
      },
      {
        key: 'myAttendance',
        label: 'เวลาปฏิบัติงานของฉัน',
        subLabel: 'ประวัติการลงเวลา ตารางเวร และสแกนส่วนตัว',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Clock,
      },
    ],
  },
  {
    id: 'cg_daily_hr',
    title: 'งานประจำวัน HR',
    items: [
      {
        key: 'hrWorkCenter',
        label: 'ศูนย์ปฏิบัติงาน HR',
        subLabel: 'คิวงานรายวัน รายการเร่งด่วน และงานค้างรับรอง',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Briefcase,
      },
      {
        key: 'attendanceReview',
        label: 'ตรวจสอบเวลาและหมายเหตุ',
        subLabel: 'รับรองผล HR (เดี่ยว/กลุ่ม) และคำนวณเวลาใหม่',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: UserCheck,
      },
    ],
  },
  {
    id: 'cg_schedule_attendance',
    title: 'บุคลากรและเวลาปฏิบัติงาน',
    items: [
      {
        key: 'personnel',
        label: 'ทะเบียนบุคลากรและรหัสสแกน',
        subLabel: 'รายชื่อจาก HOSOffice และการจับคู่รหัสเครื่องสแกน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Users,
      },
      {
        key: 'shifts',
        label: 'ตารางเวร กะ และวันหยุด',
        subLabel: 'ตารางเวร แม่แบบกะ และปฏิทินวันหยุดโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: CalendarDays,
      },
      {
        key: 'hrAttendance',
        label: 'รายการลงเวลาทั้งหมด',
        subLabel: 'ข้อมูลเวลาเข้า–ออกงานทั้งโรงพยาบาล',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: FileBarChart2,
      },
      {
        key: 'rawScans',
        label: 'ข้อมูลสแกนต้นฉบับ',
        subLabel: 'ประวัติสแกนลายนิ้วมือต้นฉบับ (Immutable)',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ScanLine,
      },
    ],
  },
  {
    id: 'cg_closing_reports',
    title: 'ปิดงวดและรายงาน',
    items: [
      {
        key: 'completeness',
        label: 'ตรวจความครบถ้วนย้อนหลัง',
        subLabel: 'หาเวรที่ขาดบันทึกและเติมข้อมูลอย่างปลอดภัย',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Layers,
      },
      {
        key: 'monthlyClosing',
        label: 'ปิดรอบประจำเดือน',
        subLabel: 'ตรวจความพร้อมและล็อกงวดเวลาปฏิบัติงาน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Lock,
      },
      {
        key: 'reports',
        label: 'ศูนย์รายงานและส่งออก',
        subLabel: '11 รายงานมาตรฐาน ส่งออก Excel (.xlsx) และ CSV',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ChartNoAxesCombined,
      },
      {
        key: 'hosofficePush',
        label: 'ส่งข้อมูล HOSOffice',
        subLabel: 'ตรวจสอบและจำลองข้อมูลสรุปส่งกลับ HOSOffice',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Send,
      },
    ],
  },
  {
    id: 'cg_devices_auto',
    title: 'เครื่องสแกนและอัตโนมัติ',
    items: [
      {
        key: 'scanners',
        label: 'ศูนย์ควบคุมเครื่องสแกน',
        subLabel: 'สถานะเครื่อง ดึงสแกน และจัดการเวลาเครื่องสแกน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Radio,
      },
      {
        key: 'automation',
        label: 'ศูนย์ระบบอัตโนมัติ',
        subLabel: 'Workflow Monitor คิวงาน กฎความปลอดภัย และประวัติรัน',
        roles: ['RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Cpu,
      },
    ],
  },
  {
    id: 'cg_admin_help',
    title: 'ระบบและช่วยเหลือ',
    items: [
      {
        key: 'adminUsers',
        label: 'ผู้ใช้และสิทธิ์',
        subLabel: 'จัดการบัญชี สร้างหลายคน และผูกชื่อบุคลากร',
        roles: ['ADMIN'],
        icon: UserCog,
      },
      {
        key: 'systemLogs',
        label: 'ประวัติการใช้งาน (Audit)',
        subLabel: 'บันทึกการใช้งานและความปลอดภัยระบบ',
        roles: ['ADMIN'],
        icon: FileClock,
      },
      {
        key: 'systemHealth',
        label: 'ศูนย์ตรวจสอบสถานะระบบ',
        subLabel: 'System Topology สุขภาพเซิร์ฟเวอร์ และฐานข้อมูล',
        roles: ['ADMIN'],
        icon: Activity,
      },
      {
        key: 'deployment',
        label: 'สำรองข้อมูลและอัปเดต',
        subLabel: 'Deployment Pipeline การสำรองข้อมูล และตรวจสอบอัปเดต',
        roles: ['ADMIN'],
        icon: Rocket,
      },
      {
        key: 'userManual',
        label: 'คู่มือและผังการทำงาน',
        subLabel: 'คู่มือแบบทีละขั้นตอน ผังขั้นตอนการทำงาน และคำถามที่พบบ่อย',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: BookOpen,
      },
    ],
  },
];

export interface TopNavItem {
  id: string;
  key: NavViewKey;
  label: string;
  subLabel: string;
  roles: UserRole[];
  icon: React.ComponentType<{ className?: string }>;
  filterTab?: string;
  matchViews?: NavViewKey[];
}

export interface TopNavGroup {
  id: string;
  orderLabel: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  items: TopNavItem[];
}

/**
 * MASTER HOTFIX #11.3.1 — APPROVED UI/UX DESIGN ADDENDUM (§3)
 * 7-Group Top Navigation + 1-Level Dropdown Menu Architecture (Role-Based)
 * - Removes Help/Manual from primary Top Nav (moved to Header Help Icon -> Center Modal)
 * - Uses One Business Domain — One Primary Workspace mapping while preserving all 20 routes
 */
export const TOP_NAV_GROUPS: TopNavGroup[] = [
  {
    id: 'top_home',
    orderLabel: '01',
    title: 'หน้าหลัก',
    icon: LayoutDashboard,
    items: [
      {
        id: 'nav-dashboard',
        key: 'dashboard',
        label: 'แดชบอร์ดภาพรวม',
        subLabel: 'สรุปผลการลงเวลา สถิติสำคัญ และรายการต้องดูแล',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: LayoutDashboard,
      },
      {
        id: 'nav-system-overview',
        key: 'systemHealth',
        label: 'ภาพรวมระบบ',
        subLabel: 'System Topology และสถานะโครงสร้างบริการหลัก',
        roles: ['ADMIN'],
        icon: Activity,
        filterTab: 'topology',
      },
    ],
  },
  {
    id: 'top_attendance',
    orderLabel: '02',
    title: 'ลงเวลา',
    icon: Clock,
    items: [
      {
        id: 'nav-attendance-workspace',
        key: 'hrAttendance',
        label: 'การลงเวลาปฏิบัติงาน',
        subLabel: 'รายการลงเวลา ความครบถ้วน และรายการผิดปกติ',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: FileBarChart2,
        matchViews: ['hrAttendance', 'completeness'],
      },
      {
        id: 'nav-my-attendance',
        key: 'myAttendance',
        label: 'การลงเวลาของฉัน',
        subLabel: 'ประวัติการลงเวลา ตารางเวร และข้อมูลสแกนส่วนตัว',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: Clock,
      },
    ],
  },
  {
    id: 'top_personnel',
    orderLabel: '03',
    title: 'บุคลากร',
    icon: Users,
    items: [
      {
        id: 'nav-personnel-workspace',
        key: 'personnel',
        label: 'จัดการบุคลากรแบบรวมศูนย์',
        subLabel: 'ทะเบียนบุคลากร HOSOffice การเชื่อมโยงรหัสสแกน และสถานะ Mapping',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Users,
      },
    ],
  },
  {
    id: 'top_shifts',
    orderLabel: '04',
    title: 'ตารางเวร',
    icon: CalendarDays,
    items: [
      {
        id: 'nav-shifts-workspace',
        key: 'shifts',
        label: 'จัดการตารางเวรและวันหยุด',
        subLabel: 'ตารางเวร รูปแบบกะ กะเริ่มต้นตามประเภทบุคลากร และปฏิทินวันหยุด',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: CalendarDays,
      },
    ],
  },
  {
    id: 'top_hr',
    orderLabel: '05',
    title: 'งาน HR',
    icon: Briefcase,
    items: [
      {
        id: 'nav-hr-workcenter',
        key: 'hrWorkCenter',
        label: 'ศูนย์ปฏิบัติงาน HR',
        subLabel: 'คิวงานรายวัน ตรวจสอบ รับรองข้อมูล และปิดรอบลงเวลา',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Briefcase,
      },
      {
        id: 'nav-hr-review',
        key: 'attendanceReview',
        label: 'ตรวจสอบและรับรองข้อมูล',
        subLabel: 'ตรวจหลักฐาน บันทึกหมายเหตุ และรับรองผล HR (เดี่ยว/กลุ่ม)',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: UserCheck,
      },
      {
        id: 'nav-hr-closing',
        key: 'monthlyClosing',
        label: 'ปิดรอบลงเวลาประจำเดือน',
        subLabel: 'ตรวจความพร้อมและล็อกงวดเวลาปฏิบัติงานประจำเดือน',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Lock,
      },
    ],
  },
  {
    id: 'top_reports',
    orderLabel: '06',
    title: 'รายงาน',
    icon: ChartNoAxesCombined,
    items: [
      {
        id: 'nav-reports-center',
        key: 'reports',
        label: 'ศูนย์รายงานและสถิติ',
        subLabel: '11 รายงานมาตรฐาน กรองรายวัน/เดือน/ปีงบฯ และส่งออก Excel/CSV',
        roles: ['GENERAL_USER', 'RESPONSIBLE_STAFF', 'ADMIN'],
        icon: ChartNoAxesCombined,
        matchViews: ['reports'],
      },
      {
        id: 'nav-hosoffice-push',
        key: 'hosofficePush',
        label: 'ส่งข้อมูลกลับ HOSOffice',
        subLabel: 'ตรวจสอบและส่งข้อมูลสรุปเวลาปฏิบัติงานกลับ HOSOffice',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Send,
      },
    ],
  },
  {
    id: 'top_system',
    orderLabel: '07',
    title: 'จัดการระบบ',
    icon: Settings,
    items: [
      {
        id: 'nav-scanners-workspace',
        key: 'scanners',
        label: 'ศูนย์จัดการเครื่องสแกน',
        subLabel: 'เครื่องสแกน ดึงข้อมูล RAW Scan ประวัติการซิงก์ และตั้งเวลา',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Radio,
        matchViews: ['scanners', 'rawScans'],
      },
      {
        id: 'nav-automation-center',
        key: 'automation',
        label: 'ศูนย์ระบบอัตโนมัติ',
        subLabel: 'Workflow Monitor คิวงาน กฎความปลอดภัย และประวัติรัน',
        roles: ['ADMIN', 'RESPONSIBLE_STAFF'],
        icon: Cpu,
      },
      {
        id: 'nav-admin-users',
        key: 'adminUsers',
        label: 'ผู้ใช้งานและสิทธิ์',
        subLabel: 'จัดการบัญชีผู้ใช้ 3 ระดับและผูกชื่อบุคลากร',
        roles: ['ADMIN'],
        icon: UserCog,
      },
      {
        id: 'nav-system-settings',
        key: 'systemHealth',
        label: 'ตั้งค่าระบบ',
        subLabel: 'กำหนดค่าวันเริ่มใช้งานจริง (Effective Date) และคอนโซลตั้งค่ากลาง',
        roles: ['ADMIN'],
        icon: Settings,
        filterTab: 'configuration',
      },
      {
        id: 'nav-system-maintenance',
        key: 'deployment',
        label: 'บำรุงรักษาระบบ',
        subLabel: 'สำรองข้อมูล กู้คืนข้อมูล ตรวจสอบสุขภาพ และข้อมูลเวอร์ชัน',
        roles: ['ADMIN'],
        icon: Wrench,
      },
      {
        id: 'nav-system-logs',
        key: 'systemLogs',
        label: 'ประวัติการใช้งาน (Audit)',
        subLabel: 'บันทึกกิจกรรมและความปลอดภัยระบบทั้งหมด',
        roles: ['ADMIN'],
        icon: FileClock,
      },
    ],
  },
];

export function getVisibleTopNavGroups(role: UserRole): TopNavGroup[] {
  return TOP_NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter((item) => item.roles.includes(role)),
  })).filter((g) => g.items.length > 0);
}

export function resolveActiveTopNavGroupId(
  view: NavViewKey,
  activeFilterTab?: string
): string | null {
  if (view === 'systemHealth' && activeFilterTab === 'configuration') {
    return 'top_system';
  }
  for (const group of TOP_NAV_GROUPS) {
    for (const item of group.items) {
      if (item.filterTab && item.filterTab !== activeFilterTab && view === 'systemHealth') {
        if (item.filterTab === 'topology' && !activeFilterTab) {
          return group.id;
        }
        continue;
      }
      if (item.key === view || item.matchViews?.includes(view)) {
        return group.id;
      }
    }
  }
  return null;
}

export const ALLOWED_NAV_VIEWS: readonly NavViewKey[] = SIDEBAR_GROUPS.flatMap((g) =>
  g.items.map((item) => item.key)
);

/**
 * ตรวจสอบสิทธิ์และปิดกั้นเส้นทางที่ถูกนำออกแล้ว (เช่น 'settings' หรือ 'connection-status')
 * หากไม่ถูกต้องหรือไม่ตรงสิทธิ์ จะคืนค่าหน้าจอเริ่มต้นที่ปลอดภัยตามบทบาทผู้ใช้
 */
export function resolveSafeNavView(requestedView: unknown, role: UserRole): NavViewKey {
  const defaultView: NavViewKey = role === 'GENERAL_USER' ? 'myAttendance' : 'dashboard';
  if (typeof requestedView !== 'string') {
    return defaultView;
  }
  const normalized = requestedView.trim();
  for (const group of WORKSPACE_SIDEBAR_GROUPS) {
    for (const item of group.items) {
      if (item.key === normalized && item.roles.includes(role)) {
        return item.key;
      }
    }
  }
  return defaultView;
}

export function getNavBreadcrumb(view: NavViewKey): {
  groupTitle: string;
  itemLabel: string;
  subLabel: string;
} {
  for (const group of WORKSPACE_SIDEBAR_GROUPS) {
    for (const item of group.items) {
      if (item.key === view) {
        return {
          groupTitle: group.title,
          itemLabel: item.label,
          subLabel: item.subLabel,
        };
      }
    }
  }
  return {
    groupTitle: 'ภาพรวม',
    itemLabel: 'แดชบอร์ดภาพรวม',
    subLabel: '',
  };
}

export interface SidebarUpdateBadge {
  hasUpdate: boolean;
  label?: string;
  githubReachable?: boolean;
}

const SIDEBAR_GROUPS_STORAGE_KEY = 'sam_att_sidebar_collapsed_groups';

function loadCollapsedGroups(): Record<string, boolean> {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(SIDEBAR_GROUPS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

export function Sidebar({
  user,
  activeView,
  onSelectView,
  mobileOpen,
  onCloseMobile,
  collapsed = false,
  onToggleCollapse,
  updateBadge,
  notificationCounts,
}: {
  user: AuthUser;
  activeView: NavViewKey;
  onSelectView: (view: NavViewKey) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  updateBadge?: SidebarUpdateBadge | null;
  notificationCounts?: Partial<Record<NavViewKey, number>>;
}) {
  const [menuQuery, setMenuQuery] = useState('');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(loadCollapsedGroups);
  const itemRefs = useRef<Map<NavViewKey, HTMLButtonElement>>(new Map());

  const visibleGroups = useMemo(() => {
    const q = menuQuery.trim().toLowerCase();
    return CONSOLIDATED_SIDEBAR_GROUPS.map((group) => {
      const items = group.items.filter((item) => {
        if (!item.roles.includes(user.role)) return false;
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          item.subLabel.toLowerCase().includes(q) ||
          group.title.toLowerCase().includes(q)
        );
      });
      return { ...group, items };
    }).filter((g) => g.items.length > 0);
  }, [menuQuery, user.role]);

  const flatVisibleKeys = useMemo(
    () => visibleGroups.flatMap((g) => g.items.map((item) => item.key)),
    [visibleGroups]
  );

  // Ensure the group containing the activeView is always expanded when navigating
  useEffect(() => {
    const effectiveKey: NavViewKey = activeView === 'workflowGuide' ? 'userManual' : activeView;
    const ownerGroup = CONSOLIDATED_SIDEBAR_GROUPS.find((g) =>
      g.items.some((item) => item.key === effectiveKey)
    );
    if (ownerGroup && collapsedGroups[ownerGroup.id]) {
      setCollapsedGroups((prev) => {
        const next = { ...prev, [ownerGroup.id]: false };
        try {
          window.localStorage.setItem(SIDEBAR_GROUPS_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // ignore storage errors
        }
        return next;
      });
    }
  }, [activeView, collapsedGroups]);

  function toggleGroup(groupId: string) {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [groupId]: !prev[groupId] };
      try {
        window.localStorage.setItem(SIDEBAR_GROUPS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  function handleSelect(key: NavViewKey) {
    onSelectView(key);
    onCloseMobile();
  }

  function handleNavKeyDown(e: React.KeyboardEvent, currentKey: NavViewKey) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const idx = flatVisibleKeys.indexOf(currentKey);
    if (idx === -1 || flatVisibleKeys.length === 0) return;
    const nextIdx =
      e.key === 'ArrowDown'
        ? (idx + 1) % flatVisibleKeys.length
        : (idx - 1 + flatVisibleKeys.length) % flatVisibleKeys.length;
    const targetKey = flatVisibleKeys[nextIdx];
    itemRefs.current.get(targetKey)?.focus();
  }

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-xs lg:hidden"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="เมนูนำทางหลัก"
        data-testid="iw-sidebar"
        className={`fixed lg:sticky lg:top-0 lg:h-screen top-0 bottom-0 left-0 z-50 bg-[var(--iw-surface)] border-r border-[var(--iw-border)] flex flex-col shrink-0 transition-[width,transform] duration-200 ease-out ${
          collapsed ? 'w-[268px] lg:w-[72px]' : 'w-[268px]'
        } ${mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}
      >
        {/* Top Brand Area — 64px aligned with Topbar */}
        <div
          className={`h-[64px] border-b border-[var(--iw-border)] flex items-center shrink-0 ${
            collapsed ? 'px-3 lg:justify-center justify-between' : 'px-4 justify-between'
          }`}
        >
          <a
            href="/Sam_Att/"
            className="flex items-center gap-2.5 min-w-0 group"
            title="Sam_Att V2 — Intelligent Workspace โรงพยาบาลสามชุก"
          >
            <div className="w-8 h-8 rounded-lg bg-[var(--iw-primary)] text-white flex items-center justify-center group-hover:bg-[var(--iw-primary-hover)] transition-colors shrink-0">
              <HeartHandshake className="w-4.5 h-4.5" />
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <div className="text-[14px] font-bold tracking-tight text-[var(--iw-text)] leading-tight truncate">
                  โรงพยาบาลสามชุก
                </div>
                <div className="text-[11px] font-medium text-[var(--iw-text-secondary)] leading-tight truncate">
                  Sam_Att V2 · Workspace
                </div>
              </div>
            )}
          </a>

          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden p-1.5 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-text)] hover:bg-[var(--iw-primary-soft)] cursor-pointer"
            aria-label="ปิดเมนูนำทาง"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Inline Menu Filter (Expanded only) */}
        {!collapsed && (
          <div className="px-3 pt-3 pb-1 shrink-0">
            <div className="relative flex items-center">
              <Search
                className="w-3.5 h-3.5 text-[var(--iw-text-muted)] absolute left-2.5 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                value={menuQuery}
                onChange={(e) => setMenuQuery(e.target.value)}
                placeholder="กรองเมนู..."
                aria-label="กรองรายการเมนูด้านข้าง"
                className="w-full h-8 pl-8 pr-7 rounded-lg text-[12.5px] bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[var(--iw-text)] placeholder:text-[var(--iw-text-muted)] focus:outline-none focus:border-[var(--iw-primary)]"
              />
              {menuQuery && (
                <button
                  type="button"
                  onClick={() => setMenuQuery('')}
                  aria-label="ล้างคำค้นหาเมนู"
                  className="absolute right-1.5 p-1 rounded text-[var(--iw-text-muted)] hover:text-[var(--iw-text)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* 10-Group Navigation List */}
        <nav
          className={`flex-1 overflow-y-auto py-3 ${
            collapsed ? 'px-2 space-y-2.5' : 'px-2.5 space-y-2.5'
          }`}
        >
          {visibleGroups.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12.5px] text-[var(--iw-text-secondary)]">
              ไม่พบเมนูที่ตรงกับคำค้นหา
            </div>
          ) : (
            visibleGroups.map((group, groupIndex) => {
              const isGroupCollapsed = !menuQuery.trim() && !collapsed && Boolean(collapsedGroups[group.id]);
              const isMultiItem = group.items.length > 1;
              const groupBadgeCount = group.items.reduce(
                (acc, item) => acc + (notificationCounts?.[item.key] ?? 0),
                0
              );

              return (
                <div
                  key={group.id}
                  data-testid={`sidebar-group-${group.id}`}
                  className={
                    collapsed && groupIndex > 0
                      ? 'pt-2.5 border-t border-[var(--iw-border)] space-y-0.5'
                      : 'space-y-0.5'
                  }
                >
                  {!collapsed && (
                    <button
                      type="button"
                      onClick={() => (isMultiItem ? toggleGroup(group.id) : undefined)}
                      disabled={!isMultiItem}
                      aria-expanded={isMultiItem ? !isGroupCollapsed : undefined}
                      className={`w-full px-2.5 py-1 flex items-center justify-between gap-1 text-[11.5px] font-semibold text-[var(--iw-text-secondary)] rounded-md ${
                        isMultiItem
                          ? 'hover:text-[var(--iw-text)] hover:bg-[var(--iw-surface-subtle)] cursor-pointer'
                          : 'cursor-default'
                      }`}
                    >
                      <span className="truncate">{group.title}</span>
                      <span className="flex items-center gap-1 shrink-0">
                        {isGroupCollapsed && groupBadgeCount > 0 && (
                          <span className="px-1.5 py-0.25 rounded bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-mono text-[10.5px] font-bold">
                            {groupBadgeCount}
                          </span>
                        )}
                        {isMultiItem &&
                          (isGroupCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5 text-[var(--iw-text-muted)]" />
                          ))}
                      </span>
                    </button>
                  )}

                  {!isGroupCollapsed && (
                    <div className="space-y-0.5">
                      {group.items.map((item) => {
                        const Icon = item.icon;
                        const isActive =
                          activeView === item.key ||
                          (activeView === 'workflowGuide' && item.key === 'userManual');
                        const badgeNum = notificationCounts?.[item.key] ?? 0;

                        return (
                          <button
                            key={item.key}
                            ref={(el) => {
                              if (el) itemRefs.current.set(item.key, el);
                              else itemRefs.current.delete(item.key);
                            }}
                            type="button"
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() => handleSelect(item.key)}
                            onKeyDown={(e) => handleNavKeyDown(e, item.key)}
                            title={`${item.label} — ${item.subLabel}`}
                            className={`relative w-full flex items-center rounded-lg transition-colors cursor-pointer ${
                              collapsed
                                ? 'justify-center px-2 py-2.5'
                                : 'gap-2.5 px-2.5 py-2 text-left'
                            } ${
                              isActive
                                ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-semibold'
                                : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] font-medium'
                            }`}
                          >
                            {isActive && (
                              <span
                                aria-hidden="true"
                                className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-[var(--iw-primary)]"
                              />
                            )}
                            <Icon
                              className={`w-[18px] h-[18px] shrink-0 ${
                                isActive
                                  ? 'text-[var(--iw-primary)]'
                                  : 'text-[var(--iw-text-secondary)]'
                              }`}
                            />
                            {!collapsed && (
                              <span className="text-[13.5px] leading-snug whitespace-nowrap truncate flex-1">
                                {item.label}
                              </span>
                            )}

                            {/* Real notification count badge (never fake) */}
                            {badgeNum > 0 &&
                              (collapsed ? (
                                <span
                                  aria-label={`${badgeNum} รายการ`}
                                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--iw-danger)]"
                                />
                              ) : (
                                <span className="px-1.5 py-0.5 rounded-md text-[11px] font-mono font-bold bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] shrink-0 tabular-nums">
                                  {badgeNum > 99 ? '99+' : badgeNum}
                                </span>
                              ))}

                            {/* Admin Update Available Badge */}
                            {user.role === 'ADMIN' &&
                              item.key === 'deployment' &&
                              updateBadge?.hasUpdate &&
                              (collapsed ? (
                                <span
                                  aria-label="มีเวอร์ชันใหม่พร้อมอัปเดต"
                                  title={updateBadge.label || 'มีเวอร์ชันใหม่พร้อมอัปเดต'}
                                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[var(--iw-primary)]"
                                />
                              ) : (
                                <span
                                  aria-label="มีเวอร์ชันใหม่พร้อมอัปเดต"
                                  title={updateBadge.label || 'มีเวอร์ชันใหม่พร้อมอัปเดต'}
                                  className="px-1.5 py-0.5 rounded text-[10.5px] font-bold bg-[var(--iw-primary)] text-white shrink-0"
                                >
                                  ใหม่
                                </span>
                              ))}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </nav>

        {/* Minimal Flat Sidebar Footer — Identity + Collapse Toggle */}
        <div
          className={`border-t border-[var(--iw-border)] px-3 py-3 flex items-center shrink-0 bg-[var(--iw-surface)] ${
            collapsed ? 'justify-center' : 'justify-between gap-2'
          }`}
        >
          {!collapsed && (
            <div className="min-w-0 pl-0.5">
              <div className="text-[13px] font-semibold text-[var(--iw-text)] truncate" title={user.displayName}>
                {user.displayName}
              </div>
              <div className="text-[11.5px] text-[var(--iw-text-secondary)] flex items-center gap-1.5 truncate">
                <span>
                  {user.role === 'GENERAL_USER' && 'บุคลากรทั่วไป'}
                  {user.role === 'RESPONSIBLE_STAFF' && 'งานบุคคล (HR)'}
                  {user.role === 'ADMIN' && 'ผู้ดูแลระบบ'}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {user.approvedPersonId || 'ยังไม่ผูก'}
                </span>
              </div>
            </div>
          )}

          {onToggleCollapse && (
            <button
              type="button"
              onClick={onToggleCollapse}
              data-testid="sidebar-collapse-btn"
              title={collapsed ? 'ขยายแถบเมนูด้านข้าง' : 'ย่อแถบเมนูด้านข้าง'}
              aria-label={collapsed ? 'ขยายแถบเมนูด้านข้าง' : 'ย่อแถบเมนูด้านข้าง'}
              className="hidden lg:inline-flex p-2 rounded-lg text-[var(--iw-text-secondary)] hover:text-[var(--iw-primary-deep)] hover:bg-[var(--iw-primary-soft)] transition-colors shrink-0 cursor-pointer"
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          )}
        </div>
      </aside>
    </>
  );
}

/**
 * Mobile / Tablet Hamburger Navigation Drawer (< lg only)
 * ใช้ชุดเมนู Top Navigation 7 กลุ่มตามสิทธิ์จริง พร้อมปุ่มเปิดคู่มือระบบ (System Help Modal)
 */
export function MobileNavDrawer({
  user,
  hospitalName = 'โรงพยาบาลสามชุก',
  activeView,
  activeFilterTab,
  onSelectView,
  mobileOpen,
  onCloseMobile,
  onOpenSystemHelp,
  updateBadge,
  notificationCounts,
}: {
  user: AuthUser;
  hospitalName?: string;
  activeView: NavViewKey;
  activeFilterTab?: string;
  onSelectView: (view: NavViewKey, filter?: { tab?: string }) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenSystemHelp?: () => void;
  updateBadge?: SidebarUpdateBadge | null;
  notificationCounts?: Partial<Record<NavViewKey, number>>;
}) {
  const [menuQuery, setMenuQuery] = useState('');
  const visibleGroups = useMemo(() => {
    const q = menuQuery.trim().toLowerCase();
    return getVisibleTopNavGroups(user.role)
      .map((group) => ({
        ...group,
        items: group.items.filter((item) => {
          if (!q) return true;
          return (
            item.label.toLowerCase().includes(q) ||
            item.subLabel.toLowerCase().includes(q) ||
            group.title.toLowerCase().includes(q)
          );
        }),
      }))
      .filter((g) => g.items.length > 0);
  }, [menuQuery, user.role]);

  useEffect(() => {
    if (!mobileOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCloseMobile();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileOpen, onCloseMobile]);

  if (!mobileOpen) return null;

  return (
    <div className="fixed inset-0 z-50 lg:hidden" data-testid="mobile-nav-drawer">
      <div
        className="fixed inset-0 bg-slate-950/55 backdrop-blur-xs"
        onClick={onCloseMobile}
        aria-hidden="true"
      />
      <aside
        aria-label="เมนูนำทางมือถือ"
        className="fixed top-0 bottom-0 left-0 w-[min(300px,86vw)] bg-[var(--iw-surface)] border-r border-[var(--iw-border)] flex flex-col shadow-2xl iw-drawer-enter"
      >
        <div className="h-[56px] px-4 iw-purple-gradient-header text-white border-b border-[var(--iw-border)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-white/18 border border-white/25 text-white flex items-center justify-center shrink-0">
              <HeartHandshake className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-[14px] font-bold text-white truncate">
                SAM_ATT V2
              </div>
              <div className="text-[11px] text-white/80 truncate">
                {hospitalName}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            className="p-2 rounded-lg text-white/85 hover:text-white hover:bg-white/15 cursor-pointer"
            aria-label="ปิดเมนูนำทาง"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-3 pt-3 pb-2 shrink-0">
          <div className="relative flex items-center">
            <Search
              className="w-3.5 h-3.5 text-[var(--iw-text-muted)] absolute left-3 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="text"
              value={menuQuery}
              onChange={(e) => setMenuQuery(e.target.value)}
              placeholder="ค้นหาเมนู..."
              aria-label="ค้นหาเมนูบนมือถือ"
              className="w-full h-9 pl-8 pr-8 rounded-lg text-[13px] bg-[var(--iw-surface-subtle)] border border-[var(--iw-border)] text-[var(--iw-text)] placeholder:text-[var(--iw-text-muted)] focus:outline-none focus:border-[var(--iw-primary)]"
            />
            {menuQuery && (
              <button
                type="button"
                onClick={() => setMenuQuery('')}
                aria-label="ล้างคำค้นหา"
                className="absolute right-2 p-1 text-[var(--iw-text-muted)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-4">
          {visibleGroups.map((group) => (
            <div key={group.id} className="space-y-1">
              <div className="px-2 text-[11.5px] font-bold text-[var(--iw-text-muted)]">
                {group.orderLabel} · {group.title}
              </div>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    (item.key === activeView &&
                      (!item.filterTab || item.filterTab === activeFilterTab)) ||
                    Boolean(item.matchViews?.includes(activeView));
                  const badgeNum = notificationCounts?.[item.key] ?? 0;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        onSelectView(
                          item.key,
                          item.filterTab ? { tab: item.filterTab } : undefined
                        );
                        onCloseMobile();
                      }}
                      className={`w-full px-3 py-2.5 rounded-lg flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[var(--iw-primary-soft)] text-[var(--iw-primary-deep)] font-semibold'
                          : 'text-[var(--iw-text)] hover:bg-[var(--iw-surface-hover)] font-medium'
                      }`}
                    >
                      <Icon
                        className={`w-4.5 h-4.5 shrink-0 ${
                          isActive ? 'text-[var(--iw-primary)]' : 'text-[var(--iw-text-secondary)]'
                        }`}
                      />
                      <span className="text-[13.5px] truncate flex-1">{item.label}</span>
                      {badgeNum > 0 && (
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-bold bg-[var(--iw-danger-soft)] text-[var(--iw-danger-fg)] tabular-nums">
                          {badgeNum > 99 ? '99+' : badgeNum}
                        </span>
                      )}
                      {user.role === 'ADMIN' &&
                        item.key === 'deployment' &&
                        updateBadge?.hasUpdate && (
                          <span className="px-1.5 py-0.5 rounded text-[10.5px] font-bold bg-[var(--iw-primary)] text-white">
                            ใหม่
                          </span>
                        )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-[var(--iw-border)] shrink-0 space-y-2.5 bg-[var(--iw-surface-subtle)]">
          <div className="space-y-1.5">
            <div className="text-[11.5px] font-semibold text-[var(--iw-text-secondary)]">
              ขนาดตัวอักษรทั้งระบบ
            </div>
            <FontSizeControl variant="surface" />
          </div>
          {onOpenSystemHelp && (
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenSystemHelp();
              }}
              className="ent-btn-secondary w-full justify-center"
            >
              <HelpCircle className="w-4 h-4 text-[var(--iw-primary)]" />
              <span>คู่มือและความช่วยเหลือระบบ</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
