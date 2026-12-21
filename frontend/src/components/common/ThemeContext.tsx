/**
 * ============================================================================
 * บริบทจัดการธีม แถบสี ความหนาแน่น การเคลื่อนไหว และขนาดตัวอักษรทั้งระบบ
 * ไฟล์: frontend/src/components/common/ThemeContext.tsx
 * ============================================================================
 * รองรับ:
 * - โหมดแสดงผล: light | dark | system (จัดเก็บใน localStorage และปรับ class="dark" ทันที)
 * - ความหนาแน่นตาราง: compact | normal | comfortable (แยกอิสระจากขนาดตัวอักษรอย่างสมบูรณ์)
 * - โหมดลดการเคลื่อนไหว: motionReduced (รองรับ prefers-reduced-motion และสลับเปิด-ปิดเองได้)
 * - ขนาดตัวอักษรทั้งระบบ (Global Font Size Offset):
 *     +0 px (มาตรฐาน) | +4 px (ใหญ่) | +8 px (ใหญ่มาก) | +12 px (ใหญ่พิเศษ)
 *   - ปรับผ่าน CSS Custom Property (--iw-font-offset) + data-font-offset โดยไม่ใช้ Browser Zoom หรือ transform: scale()
 *   - แยกจัดเก็บใน localStorage ตามบัญชีผู้ใช้ (sam_att_font_offset:<userScope>)
 *   - ใช้ร่วมกันระหว่างปุ่มบน Header, เมนูโปรไฟล์ผู้ใช้ และเมนูมือถือ (Single Shared State)
 *   - ไม่กระทบขนาดตัวอักษรในเอกสาร PDF / Excel / Print Layout (@media print)
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type TableDensity = 'compact' | 'normal' | 'comfortable';
export type FontSizeOffset = 0 | 4 | 8 | 12;

export const FONT_SIZE_STEP = 4 as const;
export const FONT_SIZE_OFFSETS: readonly FontSizeOffset[] = [0, 4, 8, 12] as const;

export const FONT_SIZE_META: Record<
  FontSizeOffset,
  {
    offset: FontSizeOffset;
    labelThai: string;
    shortLabelThai: string;
    badgeText: string;
    descriptionThai: string;
  }
> = {
  0: {
    offset: 0,
    labelThai: 'มาตรฐาน (+0 px)',
    shortLabelThai: 'มาตรฐาน',
    badgeText: 'ปกติ',
    descriptionThai: 'ขนาดตัวอักษรมาตรฐานของระบบ',
  },
  4: {
    offset: 4,
    labelThai: 'ใหญ่ (+4 px)',
    shortLabelThai: 'ใหญ่',
    badgeText: '+4px',
    descriptionThai: 'เพิ่มขนาดตัวอักษร +4 px อ่านสบายตา',
  },
  8: {
    offset: 8,
    labelThai: 'ใหญ่มาก (+8 px)',
    shortLabelThai: 'ใหญ่มาก',
    badgeText: '+8px',
    descriptionThai: 'เพิ่มขนาดตัวอักษร +8 px สำหรับผู้ต้องการตัวอักษรชัดเจนขึ้น',
  },
  12: {
    offset: 12,
    labelThai: 'ใหญ่พิเศษ (+12 px)',
    shortLabelThai: 'ใหญ่พิเศษ',
    badgeText: '+12px',
    descriptionThai: 'ขนาดตัวอักษรใหญ่สูงสุดของระบบ (+12 px)',
  },
};

const THEME_STORAGE_KEY = 'sam_att_theme_mode';
const DENSITY_STORAGE_KEY = 'sam_att_table_density';
const MOTION_STORAGE_KEY = 'sam_att_motion_reduced';
const FONT_OFFSET_STORAGE_PREFIX = 'sam_att_font_offset';
const GUEST_FONT_SCOPE = 'guest';

export interface ThemeContextValue {
  mode: ThemeMode;
  theme: ResolvedTheme;
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
  density: TableDensity;
  setDensity: (density: TableDensity) => void;
  motionReduced: boolean;
  reducedMotion: boolean;
  setMotionReduced: (reduced: boolean) => void;
  toggleMotionReduced: () => void;
  fontOffset: FontSizeOffset;
  setFontOffset: (offset: FontSizeOffset) => void;
  increaseFontOffset: () => void;
  decreaseFontOffset: () => void;
  resetFontOffset: () => void;
  canIncreaseFont: boolean;
  canDecreaseFont: boolean;
  fontUserScope: string;
  setFontUserScope: (userKey: string | null | undefined) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function normalizeFontOffset(value: unknown): FontSizeOffset {
  const num = Number(value);
  if (num >= 12) return 12;
  if (num >= 8) return 8;
  if (num >= 4) return 4;
  return 0;
}

export function buildFontStorageKey(userScope?: string | null): string {
  const clean = String(userScope || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]/g, '_');
  return `${FONT_OFFSET_STORAGE_PREFIX}:${clean || GUEST_FONT_SCOPE}`;
}

export function getStoredFontOffset(userScope?: string | null): FontSizeOffset {
  if (typeof window === 'undefined') return 0;
  try {
    const scopedKey = buildFontStorageKey(userScope);
    const saved = window.localStorage.getItem(scopedKey);
    if (saved !== null) {
      return normalizeFontOffset(saved);
    }
    const fallback = window.localStorage.getItem(buildFontStorageKey(GUEST_FONT_SCOPE));
    if (fallback !== null) {
      return normalizeFontOffset(fallback);
    }
  } catch {
    // ignore storage errors
  }
  return 0;
}

export function saveStoredFontOffset(offset: FontSizeOffset, userScope?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const normalized = normalizeFontOffset(offset);
    window.localStorage.setItem(buildFontStorageKey(userScope), String(normalized));
  } catch {
    // ignore storage errors
  }
}

export function applyFontOffsetToDocument(offset: FontSizeOffset): void {
  if (typeof document === 'undefined') return;
  const normalized = normalizeFontOffset(offset);
  const root = document.documentElement;
  root.setAttribute('data-font-offset', String(normalized));
  root.style.setProperty('--iw-font-offset', `${normalized}px`);
}

function getSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getStoredMode(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'light';
}

function getStoredDensity(): TableDensity {
  if (typeof window === 'undefined') return 'compact';
  try {
    const saved = window.localStorage.getItem(DENSITY_STORAGE_KEY);
    if (saved === 'compact' || saved === 'normal' || saved === 'comfortable') {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'compact';
}

function getInitialMotionReduced(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const saved = window.localStorage.getItem(MOTION_STORAGE_KEY);
    if (saved === 'true') return true;
    if (saved === 'false') return false;
  } catch {
    // ignore storage errors
  }
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
  return false;
}

function applyThemeToDocument(resolved: ResolvedTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (resolved === 'dark') {
    root.classList.add('dark');
    root.setAttribute('data-theme', 'dark');
  } else {
    root.classList.remove('dark');
    root.setAttribute('data-theme', 'light');
  }
}

function applyDensityToDocument(density: TableDensity) {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-density', density);
}

function applyMotionToDocument(reduced: boolean) {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-motion', reduced ? 'reduced' : 'normal');
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(() => getStoredMode());
  const [systemTheme, setSystemTheme] = useState<ResolvedTheme>(() => getSystemTheme());
  const [density, setDensityState] = useState<TableDensity>(() => getStoredDensity());
  const [motionReduced, setMotionReducedState] = useState<boolean>(() => getInitialMotionReduced());
  const [fontUserScope, setFontUserScopeState] = useState<string>(GUEST_FONT_SCOPE);
  const [fontOffset, setFontOffsetState] = useState<FontSizeOffset>(() =>
    getStoredFontOffset(GUEST_FONT_SCOPE)
  );

  const resolvedTheme: ResolvedTheme = mode === 'system' ? systemTheme : mode;

  useEffect(() => {
    applyThemeToDocument(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    applyDensityToDocument(density);
  }, [density]);

  useEffect(() => {
    applyMotionToDocument(motionReduced);
  }, [motionReduced]);

  useEffect(() => {
    applyFontOffsetToDocument(fontOffset);
  }, [fontOffset]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mqTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const mqMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const onThemeChange = (e: MediaQueryListEvent) => setSystemTheme(e.matches ? 'dark' : 'light');
    const onMotionChange = (e: MediaQueryListEvent) => {
      try {
        if (window.localStorage.getItem(MOTION_STORAGE_KEY) === null) {
          setMotionReducedState(e.matches);
        }
      } catch {
        setMotionReducedState(e.matches);
      }
    };

    if (typeof mqTheme.addEventListener === 'function') {
      mqTheme.addEventListener('change', onThemeChange);
      mqMotion.addEventListener('change', onMotionChange);
      return () => {
        mqTheme.removeEventListener('change', onThemeChange);
        mqMotion.removeEventListener('change', onMotionChange);
      };
    }
    return undefined;
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setMode(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [resolvedTheme, setMode]);

  const setDensity = useCallback((next: TableDensity) => {
    setDensityState(next);
    try {
      window.localStorage.setItem(DENSITY_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  const setMotionReduced = useCallback((reduced: boolean) => {
    setMotionReducedState(reduced);
    try {
      window.localStorage.setItem(MOTION_STORAGE_KEY, String(reduced));
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleMotionReduced = useCallback(() => {
    setMotionReducedState((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(MOTION_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const setFontUserScope = useCallback((userKey: string | null | undefined) => {
    const clean = String(userKey || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.:-]/g, '_');
    const resolvedScope = clean || GUEST_FONT_SCOPE;
    setFontUserScopeState((prev) => {
      if (prev === resolvedScope) return prev;
      const loaded = getStoredFontOffset(resolvedScope);
      setFontOffsetState(loaded);
      applyFontOffsetToDocument(loaded);
      return resolvedScope;
    });
  }, []);

  const setFontOffset = useCallback(
    (next: FontSizeOffset) => {
      const normalized = normalizeFontOffset(next);
      setFontOffsetState(normalized);
      saveStoredFontOffset(normalized, fontUserScope);
      applyFontOffsetToDocument(normalized);
    },
    [fontUserScope]
  );

  const increaseFontOffset = useCallback(() => {
    setFontOffsetState((prev) => {
      const idx = FONT_SIZE_OFFSETS.indexOf(prev);
      const next = FONT_SIZE_OFFSETS[Math.min(FONT_SIZE_OFFSETS.length - 1, idx + 1)];
      saveStoredFontOffset(next, fontUserScope);
      applyFontOffsetToDocument(next);
      return next;
    });
  }, [fontUserScope]);

  const decreaseFontOffset = useCallback(() => {
    setFontOffsetState((prev) => {
      const idx = FONT_SIZE_OFFSETS.indexOf(prev);
      const next = FONT_SIZE_OFFSETS[Math.max(0, idx - 1)];
      saveStoredFontOffset(next, fontUserScope);
      applyFontOffsetToDocument(next);
      return next;
    });
  }, [fontUserScope]);

  const resetFontOffset = useCallback(() => {
    setFontOffset(0);
  }, [setFontOffset]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      theme: resolvedTheme,
      resolvedTheme,
      setMode,
      toggleTheme,
      density,
      setDensity,
      motionReduced,
      reducedMotion: motionReduced,
      setMotionReduced,
      toggleMotionReduced,
      fontOffset,
      setFontOffset,
      increaseFontOffset,
      decreaseFontOffset,
      resetFontOffset,
      canIncreaseFont: fontOffset < 12,
      canDecreaseFont: fontOffset > 0,
      fontUserScope,
      setFontUserScope,
    }),
    [
      mode,
      resolvedTheme,
      setMode,
      toggleTheme,
      density,
      setDensity,
      motionReduced,
      setMotionReduced,
      toggleMotionReduced,
      fontOffset,
      setFontOffset,
      increaseFontOffset,
      decreaseFontOffset,
      resetFontOffset,
      fontUserScope,
      setFontUserScope,
    ]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      mode: 'light',
      theme: 'light',
      resolvedTheme: 'light',
      setMode: () => undefined,
      toggleTheme: () => undefined,
      density: 'compact',
      setDensity: () => undefined,
      motionReduced: false,
      reducedMotion: false,
      setMotionReduced: () => undefined,
      toggleMotionReduced: () => undefined,
      fontOffset: 0,
      setFontOffset: () => undefined,
      increaseFontOffset: () => undefined,
      decreaseFontOffset: () => undefined,
      resetFontOffset: () => undefined,
      canIncreaseFont: true,
      canDecreaseFont: false,
      fontUserScope: GUEST_FONT_SCOPE,
      setFontUserScope: () => undefined,
    };
  }
  return ctx;
}
