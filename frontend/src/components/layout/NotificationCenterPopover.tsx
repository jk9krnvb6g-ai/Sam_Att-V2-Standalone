import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  RefreshCw,
  ArrowRight,
  AlertCircle,
  AlertTriangle,
  Info,
  CheckCircle2,
  Check,
  X,
} from 'lucide-react';
import { apiRequest } from '../../services/api.ts';
import type { NavViewKey } from './Sidebar.tsx';
import { formatThaiDateTime } from '../../utils/thaiFormat.ts';

export interface WorkspaceNotificationItem {
  id: string;
  dedupeKey: string;
  category: string;
  categoryLabelThai: string;
  source?: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  title: string;
  message: string;
  actionLabel?: string;
  targetView?: NavViewKey;
  count?: number;
  cooldownMinutes?: number;
  createdAt: string;
  isRead: boolean;
  acknowledged?: boolean;
  acknowledgedAt?: string | null;
}

export function NotificationCenterPopover({
  onNavigate,
  headerTone = 'surface',
}: {
  onNavigate: (view: NavViewKey) => void;
  headerTone?: 'surface' | 'gradient';
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<WorkspaceNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        items?: WorkspaceNotificationItem[];
        unreadCount?: number;
        checkedAt?: string;
      }>('/notifications');
      setItems(Array.isArray(res?.items) ? res.items : []);
      setUnreadCount(Number(res?.unreadCount ?? 0));
      setCheckedAt(res?.checkedAt || null);
    } catch {
      // Do not break top bar if notification query fails transiently
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  async function markOneReadAndNavigate(item: WorkspaceNotificationItem) {
    if (!item.isRead) {
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, isRead: true } : x)));
      setUnreadCount((c) => Math.max(0, c - 1));
      try {
        await apiRequest(`/notifications/${encodeURIComponent(item.id)}/read`, {
          method: 'POST',
        });
      } catch {
        // best-effort sync
      }
    }
    if (item.targetView) {
      onNavigate(item.targetView);
      setOpen(false);
    }
  }

  async function acknowledgeItem(e: React.MouseEvent, item: WorkspaceNotificationItem) {
    e.stopPropagation();
    setItems((prev) =>
      prev.map((x) =>
        x.id === item.id ? { ...x, isRead: true, acknowledged: true } : x
      )
    );
    if (!item.isRead) {
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    try {
      const res = await apiRequest<{ acknowledgedAt?: string }>(
        `/notifications/${encodeURIComponent(item.id)}/acknowledge`,
        {
          method: 'POST',
          body: JSON.stringify({ cooldownMinutes: item.cooldownMinutes || 60 }),
        }
      );
      if (res.acknowledgedAt) {
        setItems((prev) =>
          prev.map((x) =>
            x.id === item.id ? { ...x, acknowledgedAt: res.acknowledgedAt ?? null } : x
          )
        );
      }
    } catch {
      // best-effort sync
    }
  }

  async function markAllRead() {
    setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
    setUnreadCount(0);
    try {
      await apiRequest('/notifications/read-all', { method: 'POST' });
    } catch {
      // best-effort sync
    }
  }

  const bellBtnClass =
    headerTone === 'gradient'
      ? 'relative h-9 w-9 rounded-lg border border-white/25 bg-white/12 text-white hover:bg-white/22 inline-flex items-center justify-center transition-colors cursor-pointer shrink-0'
      : 'relative p-2 rounded-lg text-[var(--text-secondary)] hover:text-[var(--brand-dark)] hover:bg-[var(--lavender-soft)] transition-colors cursor-pointer';

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void loadNotifications();
        }}
        aria-label="ศูนย์การแจ้งเตือนระบบ"
        aria-expanded={open}
        title="ศูนย์การแจ้งเตือน (Notification Center)"
        className={bellBtnClass}
      >
        <Bell className="w-[18px] h-[18px]" aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[var(--iw-danger)] text-white text-[10.5px] font-bold font-mono tabular-nums flex items-center justify-center ring-2 ring-[#4C1D95]/60"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="รายการแจ้งเตือนเชิงปฏิบัติการ"
          className="fixed sm:absolute right-3 sm:right-0 left-3 sm:left-auto top-[62px] sm:top-full sm:mt-2 sm:w-[430px] max-w-[calc(100vw-1.5rem)] max-h-[80vh] bg-[var(--surface-card)] border border-[var(--border-subtle)] rounded-xl shadow-2xl z-[60] overflow-hidden iw-slide-up"
        >
          <div className="px-4 py-3 bg-[var(--bg-canvas)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <div>
              <div className="text-[14px] font-bold text-[var(--text-primary)]">
                ศูนย์การแจ้งเตือนอัจฉริยะ
              </div>
              <div className="text-[11.5px] text-[var(--text-secondary)]">
                แจ้งเตือนเชิงปฏิบัติการ 8 เหตุการณ์หลัก ({unreadCount} ยังไม่อ่าน)
              </div>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadNotifications()}
                disabled={loading}
                title="รีเฟรชการแจ้งเตือน"
                aria-label="รีเฟรชการแจ้งเตือน"
                className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--brand-dark)] hover:bg-[var(--lavender-soft)] cursor-pointer"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  title="ทำเครื่องหมายว่าอ่านแล้วทั้งหมด"
                  aria-label="ทำเครื่องหมายว่าอ่านแล้วทั้งหมด"
                  className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--brand-dark)] hover:bg-[var(--lavender-soft)] cursor-pointer"
                >
                  <CheckCheck className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="ปิดศูนย์การแจ้งเตือน"
                className="p-1.5 rounded-lg text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--lavender-soft)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="max-h-[62vh] overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {items.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-1.5">
                <CheckCircle2 className="w-7 h-7 text-[var(--status-success)] mx-auto" />
                <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                  ไม่มีรายการแจ้งเตือนค้างดำเนินการ
                </div>
                <div className="text-[12.5px] text-[var(--text-secondary)]">
                  สถานะงานหลักในความรับผิดชอบของคุณเรียบร้อยดี
                </div>
              </div>
            ) : (
              items.map((item) => {
                const SeverityIcon =
                  item.severity === 'CRITICAL'
                    ? AlertCircle
                    : item.severity === 'WARNING'
                      ? AlertTriangle
                      : Info;
                const iconTone =
                  item.severity === 'CRITICAL'
                    ? 'text-[var(--status-danger)] bg-[var(--status-danger-bg)]'
                    : item.severity === 'WARNING'
                      ? 'text-[var(--status-warning)] bg-[var(--status-warning-bg)]'
                      : 'text-[var(--status-info)] bg-[var(--status-info-bg)]';

                return (
                  <div
                    key={item.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => void markOneReadAndNavigate(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        void markOneReadAndNavigate(item);
                      }
                    }}
                    className={`w-full px-4 py-3 text-left flex items-start gap-3 transition-colors cursor-pointer hover:bg-[var(--surface-hover)] ${
                      item.isRead ? 'opacity-80' : 'bg-[var(--lavender-soft)]/35'
                    }`}
                  >
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${iconTone}`}
                      aria-hidden="true"
                    >
                      <SeverityIcon className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[var(--brand-primary)] truncate">
                          {item.categoryLabelThai}
                          {item.source ? ` · ${item.source}` : ''}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {item.acknowledged ? (
                            <span className="text-[10.5px] font-semibold text-[var(--status-success)] inline-flex items-center gap-0.5">
                              <Check className="w-3 h-3" />
                              รับทราบแล้ว
                            </span>
                          ) : !item.isRead ? (
                            <span className="text-[10.5px] font-bold text-[var(--brand-dark)]">
                              ใหม่
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <div className="text-[13.5px] font-bold text-[var(--text-primary)] leading-snug">
                        {item.title}
                      </div>
                      <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                        {item.message}
                      </p>
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11.5px]">
                        <span className="font-mono text-[var(--text-muted)]">
                          {formatThaiDateTime(item.createdAt)}
                        </span>
                        <div className="flex items-center gap-2">
                          {!item.acknowledged && (
                            <button
                              type="button"
                              onClick={(e) => void acknowledgeItem(e, item)}
                              className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--surface-card)] text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--brand-dark)] hover:border-[var(--brand-primary)] cursor-pointer"
                            >
                              รับทราบ
                            </button>
                          )}
                          {item.targetView && (
                            <span className="inline-flex items-center gap-1 font-semibold text-[var(--brand-primary)]">
                              <span>{item.actionLabel || 'เปิดดู'}</span>
                              <ArrowRight className="w-3 h-3" />
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="px-4 py-2.5 bg-[var(--bg-canvas)] border-t border-[var(--border-subtle)] flex items-center justify-between text-[11.5px] text-[var(--text-secondary)]">
            <span>Rule-Based · Cooldown Dedup · Zero PII Broadcast</span>
            <span className="font-mono tabular-nums">
              {checkedAt ? `ตรวจล่าสุด ${formatThaiDateTime(checkedAt)}` : ''}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
