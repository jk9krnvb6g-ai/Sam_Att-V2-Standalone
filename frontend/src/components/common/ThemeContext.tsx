import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type ThemeMode = 'light' | 'dark';
export type TableDensity = 'compact' | 'normal' | 'comfortable';

const STORAGE_KEY = 'sam_att_theme_mode';
const MOTION_STORAGE_KEY = 'sam_att_motion_reduced';
const DENSITY_STORAGE_KEY = 'sam_att_table_density';

interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  setTheme: (mode: ThemeMode) => void;
  toggleTheme: () => void;
  motionReduced: boolean;
  setMotionReduced: (reduced: boolean) => void;
  toggleMotionReduced: () => void;
  density: TableDensity;
  setDensity: (density: TableDensity) => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  isDark: false,
  setTheme: () => {},
  toggleTheme: () => {},
  motionReduced: false,
  setMotionReduced: () => {},
  toggleMotionReduced: () => {},
  density: 'compact',
  setDensity: () => {},
});

function readInitialTheme(): ThemeMode {
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'dark' || saved === 'light') {
        return saved;
      }
    }
  } catch {
    // ignore storage access issues
  }
  return 'light';
}

function readInitialMotionReduced(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(MOTION_STORAGE_KEY);
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    }
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    // ignore media/storage issues
  }
  return false;
}

function readInitialDensity(): TableDensity {
  try {
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(DENSITY_STORAGE_KEY);
      if (saved === 'compact' || saved === 'normal' || saved === 'comfortable') {
        return saved;
      }
    }
  } catch {
    // ignore storage access issues
  }
  return 'compact';
}

export function applyThemeToDocument(mode: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (mode === 'dark') {
    root.classList.add('dark');
    root.setAttribute('data-theme', 'dark');
  } else {
    root.classList.remove('dark');
    root.setAttribute('data-theme', 'light');
  }
}

export function applyMotionPreferenceToDocument(reduced: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (reduced) {
    root.setAttribute('data-motion', 'reduced');
  } else {
    root.removeAttribute('data-motion');
  }
}

export function applyDensityToDocument(density: TableDensity): void {
  if (typeof document === 'undefined') return;
  document.documentElement.setAttribute('data-density', density);
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [motionReduced, setMotionReducedState] = useState<boolean>(readInitialMotionReduced);
  const [density, setDensityState] = useState<TableDensity>(readInitialDensity);

  useEffect(() => {
    applyThemeToDocument(theme);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, theme);
      }
    } catch {
      // ignore storage write errors
    }
  }, [theme]);

  useEffect(() => {
    applyMotionPreferenceToDocument(motionReduced);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(MOTION_STORAGE_KEY, String(motionReduced));
      }
    } catch {
      // ignore storage write errors
    }
  }, [motionReduced]);

  useEffect(() => {
    applyDensityToDocument(density);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DENSITY_STORAGE_KEY, density);
      }
    } catch {
      // ignore storage write errors
    }
  }, [density]);

  const setTheme = useCallback((mode: ThemeMode) => {
    setThemeState(mode === 'dark' ? 'dark' : 'light');
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  const setMotionReduced = useCallback((reduced: boolean) => {
    setMotionReducedState(Boolean(reduced));
  }, []);

  const toggleMotionReduced = useCallback(() => {
    setMotionReducedState((prev) => !prev);
  }, []);

  const setDensity = useCallback((next: TableDensity) => {
    setDensityState(next === 'normal' || next === 'comfortable' ? next : 'compact');
  }, []);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isDark: theme === 'dark',
        setTheme,
        toggleTheme,
        motionReduced,
        setMotionReduced,
        toggleMotionReduced,
        density,
        setDensity,
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
