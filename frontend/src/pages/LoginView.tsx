import React, { useState } from 'react';
import {
  HeartHandshake,
  Lock,
  User,
  ArrowRight,
  Eye,
  EyeOff,
  CalendarDays,
  Fingerprint,
  FileBarChart2,
  ShieldCheck,
  Loader2,
} from 'lucide-react';
import { apiRequest, setStoredToken, type AuthUser, ApiClientError } from '../services/api.ts';
import { ErrorBanner } from '../components/StatusText.tsx';
import { RequiredMark } from '../components/common/SharedComponents.tsx';
import { PageHelpAction } from '../components/common/ContextualHelp.tsx';

export function LoginView({
  dataMode = 'REAL',
  onLoginSuccess,
}: {
  dataMode?: 'REAL' | 'DEMO';
  onLoginSuccess: (user: AuthUser, resolvedMode?: 'REAL' | 'DEMO') => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ code?: string; message: string } | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmedUser = username.trim();
    if (!trimmedUser || !password) {
      setError({ message: 'กรุณากรอกชื่อผู้ใช้งานและรหัสผ่านให้ครบถ้วน' });
      return;
    }
    setLoading(true);
    try {
      const res = await apiRequest<{
        token: string;
        csrfToken?: string;
        dataMode?: 'REAL' | 'DEMO';
        user: AuthUser;
      }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: trimmedUser, password }),
      });
      setStoredToken(res.csrfToken || 'cookie-session-active');
      const me = await apiRequest<{ user: AuthUser; dataMode?: 'REAL' | 'DEMO' }>('/auth/me');
      onLoginSuccess(me.user, me.dataMode || res.dataMode || dataMode);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError({ code: err.code, message: err.message });
      } else {
        setError({ message: 'ไม่สามารถเข้าสู่ระบบได้ กรุณาตรวจสอบการเชื่อมต่อเครือข่าย' });
      }
    } finally {
      setLoading(false);
    }
  }

  function fillQuickTestAccount(u: string, p: string) {
    setUsername(u);
    setPassword(p);
    setError(null);
  }

  return (
    <div className="min-h-screen bg-[var(--iw-bg)] flex items-center justify-center py-8 px-4 sm:px-6 lg:px-8 transition-colors">
      <div className="w-full max-w-[960px] his-surface overflow-hidden grid grid-cols-1 lg:grid-cols-12 shadow-[var(--iw-shadow-md)]">
        {/* Left Institutional Hospital Panel */}
        <div className="lg:col-span-5 bg-[var(--iw-primary-soft)]/70 dark:bg-[var(--iw-surface-subtle)] border-b lg:border-b-0 lg:border-r border-[var(--iw-border)] p-6 sm:p-8 flex flex-col justify-between gap-8">
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-[12px] bg-[var(--iw-primary)] text-white flex items-center justify-center shrink-0 shadow-[var(--iw-shadow-sm)]">
                <HeartHandshake className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-bold text-[var(--iw-primary-hover)] dark:text-[var(--iw-primary)]">
                  โรงพยาบาลสามชุก · จังหวัดสุพรรณบุรี
                </div>
                <div className="text-[12px] text-[var(--iw-text-secondary)]">
                  Sam_Att V2 · Intelligent Workspace
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <h1 className="text-[24px] sm:text-[26px] font-bold text-[var(--iw-text)] tracking-tight leading-snug">
                ระบบบริหารเวลาปฏิบัติงานบุคลากร
              </h1>
              <p className="text-[14px] text-[var(--iw-text-secondary)] leading-relaxed">
                ตารางเวร การดึงข้อมูลสแกน ตรวจสอบการลงเวลา ระบบอัตโนมัติ และส่งข้อมูล HOSOffice
              </p>
            </div>

            <div className="pt-2 border-t border-[var(--iw-border)] divide-y divide-[var(--iw-border)]">
              <div className="py-3 flex items-start gap-3">
                <CalendarDays className="w-4.5 h-4.5 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-[14px] font-semibold text-[var(--iw-text)]">ตารางเวรและกะทำงาน</div>
                  <div className="text-[12.5px] text-[var(--iw-text-secondary)]">รองรับเวรเช้า บ่าย ดึก และจัดตารางหลายคนพร้อมกัน</div>
                </div>
              </div>
              <div className="py-3 flex items-start gap-3">
                <Fingerprint className="w-4.5 h-4.5 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-[14px] font-semibold text-[var(--iw-text)]">ข้อมูลสแกนต้นฉบับที่ตรวจสอบได้</div>
                  <div className="text-[12.5px] text-[var(--iw-text-secondary)]">ดึงข้อมูลจากเครื่องสแกนและจับคู่กะอัตโนมัติ</div>
                </div>
              </div>
              <div className="py-3 flex items-start gap-3">
                <FileBarChart2 className="w-4.5 h-4.5 text-[var(--iw-primary)] shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="text-[14px] font-semibold text-[var(--iw-text)]">รายงานประจำงวดและ HOSOffice</div>
                  <div className="text-[12.5px] text-[var(--iw-text-secondary)]">สรุปสถิติการมาสายและตรวจสอบก่อนส่งข้อมูลกลับ</div>
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[12px] text-[var(--iw-primary-hover)] dark:text-[var(--iw-primary)] pt-3 border-t border-[var(--iw-border)]">
            <ShieldCheck className="w-4 h-4 text-[var(--iw-primary)] shrink-0" aria-hidden="true" />
            <span>ระบบควบคุมสิทธิ์ตามบทบาท (RBAC) สำหรับบุคลากรโรงพยาบาล</span>
          </div>
        </div>

        {/* Right Sign-In Workspace */}
        <div className="lg:col-span-7 bg-[var(--iw-surface)] p-6 sm:p-8 lg:p-10 flex flex-col justify-center space-y-6">
          <div className="flex items-start justify-between gap-3 pb-4 border-b border-[var(--iw-border)]">
            <div className="space-y-0.5">
              <h2 className="text-[22px] font-bold text-[var(--iw-text)]">ลงชื่อเข้าใช้งานระบบ</h2>
              <p className="text-[13.5px] text-[var(--iw-text-secondary)]">
                ระบุชื่อผู้ใช้งานและรหัสผ่านที่ได้รับจากกลุ่มงานบริหารทั่วไป
              </p>
              {dataMode === 'DEMO' && (
                <div className="inline-block mt-1.5 px-2.5 py-0.5 rounded-[8px] bg-[var(--iw-warning-soft)] border border-[var(--iw-warning)]/30 text-[12px] font-semibold text-[var(--iw-warning)]">
                  โหมดข้อมูลตัวอย่าง (DEMO)
                </div>
              )}
            </div>
            <PageHelpAction guideKey="login" compact />
          </div>

          <ErrorBanner error={error} />

          <form className="space-y-4" onSubmit={handleSubmit}>
            <div>
              <label htmlFor="username" className="ent-label">
                ชื่อผู้ใช้งาน (Username) <RequiredMark />
              </label>
              <div className="relative flex items-center">
                <User
                  className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="username"
                  name="username"
                  type="text"
                  autoComplete="username"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="ent-input ent-input-with-icon w-full pr-4"
                  placeholder="ระบุชื่อบัญชีผู้ใช้งาน"
                />
              </div>
            </div>

            <div>
              <label htmlFor="password" className="ent-label">
                รหัสผ่าน <RequiredMark />
              </label>
              <div className="relative flex items-center">
                <Lock
                  className="w-4 h-4 text-[var(--iw-text-secondary)] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="ent-input ent-input-with-icon w-full pr-11"
                  placeholder="ระบุรหัสผ่าน"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[var(--iw-text-secondary)] hover:text-[var(--iw-primary)] rounded-[6px] transition-colors cursor-pointer"
                  aria-label={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  title={showPassword ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="ent-btn-primary w-full h-11 text-[15px] mt-1"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              <span>{loading ? 'กำลังตรวจสอบข้อมูลผู้ใช้งาน...' : 'เข้าสู่ระบบ'}</span>
              {!loading && <ArrowRight className="w-4 h-4" />}
            </button>
          </form>

          {/* DEMO-Only Quick Role Switcher (Never rendered in REAL mode) */}
          {dataMode === 'DEMO' && (
            <div className="pt-4 border-t border-[var(--iw-border)] space-y-2.5">
              <div className="text-[12.5px] font-semibold text-[var(--iw-text-secondary)]">
                บัญชีทดสอบตามระดับสิทธิ์ (แสดงเฉพาะโหมด DEMO):
              </div>
              <div className="his-surface divide-y divide-[var(--iw-border)] overflow-hidden">
                <button
                  type="button"
                  onClick={() => fillQuickTestAccount('admin', 'Admin@SamAtt2026')}
                  className="w-full text-left px-3.5 py-2.5 text-[13px] bg-[var(--iw-surface)] hover:bg-[var(--iw-primary-soft)]/50 flex items-center justify-between transition-colors cursor-pointer"
                >
                  <div>
                    <div className="font-semibold text-[var(--iw-primary-hover)] dark:text-[var(--iw-primary)]">ผู้ดูแลระบบ (ADMIN)</div>
                    <div className="text-[12px] text-[var(--iw-text-secondary)]">จัดการทุกเมนู เครื่องสแกน และผู้ใช้งาน</div>
                  </div>
                  <span className="font-mono text-[12px] text-[var(--iw-primary)] font-semibold">admin</span>
                </button>

                <button
                  type="button"
                  onClick={() => fillQuickTestAccount('hrstaff', 'Staff@SamAtt2026')}
                  className="w-full text-left px-3.5 py-2.5 text-[13px] bg-[var(--iw-surface)] hover:bg-[var(--iw-primary-soft)]/50 flex items-center justify-between transition-colors cursor-pointer"
                >
                  <div>
                    <div className="font-semibold text-[var(--iw-info)]">เจ้าหน้าที่งานบุคคล (HR)</div>
                    <div className="text-[12px] text-[var(--iw-text-secondary)]">ตารางเวร ตรวจสอบเวลา และรายงาน</div>
                  </div>
                  <span className="font-mono text-[12px] text-[var(--iw-info)] font-semibold">hrstaff</span>
                </button>

                <button
                  type="button"
                  onClick={() => fillQuickTestAccount('user1003', 'User@SamAtt2026')}
                  className="w-full text-left px-3.5 py-2.5 text-[13px] bg-[var(--iw-surface)] hover:bg-[var(--iw-primary-soft)]/50 flex items-center justify-between transition-colors cursor-pointer"
                >
                  <div>
                    <div className="font-semibold text-[var(--iw-text)]">บุคลากรทั่วไป (Own-Only)</div>
                    <div className="text-[12px] text-[var(--iw-text-secondary)]">ตรวจสอบเวลาและตารางเวรของตนเอง</div>
                  </div>
                  <span className="font-mono text-[12px] text-[var(--iw-text-secondary)] font-semibold">user1003</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
