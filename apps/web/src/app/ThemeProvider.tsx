import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { MeResponse, SettingsUpdateResponse, ThemePreference } from '../lib/types';
import { useAuth } from './AuthProvider';

export const THEME_STORAGE_KEY = 'synoda.theme';

interface ThemeContextValue {
  /** Stored preference: system / light / dark. */
  theme: ThemePreference;
  /** Effective theme applied to <html data-theme>. */
  resolvedTheme: 'light' | 'dark';
  /** Applies and persists the preference (PATCH /settings when authenticated). */
  setTheme: (next: ThemePreference, options?: { syncServer?: boolean }) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function isThemePreference(value: string | null): value is ThemePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function readStoredTheme(): ThemePreference {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(saved) ? saved : 'system';
  } catch {
    return 'system';
  }
}

function storeTheme(theme: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // localStorage can be unavailable in strict privacy modes
  }
}

function systemPrefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const [theme, setThemeState] = useState<ThemePreference>(() => readStoredTheme());
  const [systemDark, setSystemDark] = useState<boolean>(() => systemPrefersDark());
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    let media: MediaQueryList;
    try {
      media = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return undefined;
    }
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    setSystemDark(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' =
    theme === 'system' ? (systemDark ? 'dark' : 'light') : theme;

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = resolvedTheme;
    root.style.colorScheme = resolvedTheme;
    storeTheme(theme);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = resolvedTheme === 'dark' ? '#0c1d18' : '#f2ede1';
  }, [theme, resolvedTheme]);

  // After login / on profile refresh, the server preference becomes the source of truth.
  const serverTheme = me?.settings.theme;
  useEffect(() => {
    if (!serverTheme) return;
    setThemeState((current) => (current === serverTheme ? current : serverTheme));
  }, [serverTheme]);

  const setTheme = useCallback(
    async (next: ThemePreference, options?: { syncServer?: boolean }) => {
      const previous = themeRef.current;
      themeRef.current = next;
      setThemeState(next);
      storeTheme(next);
      const syncServer = options?.syncServer !== false;
      if (!syncServer || !me) return;
      try {
        const response = await api.patch<SettingsUpdateResponse>('/settings', { theme: next });
        queryClient.setQueryData<MeResponse | null>(['me'], (old) =>
          old
            ? { ...old, user: response.user, settings: response.settings, ai: response.ai ?? old.ai }
            : old,
        );
        void queryClient.invalidateQueries({ queryKey: ['me'] });
        void queryClient.invalidateQueries({ queryKey: ['models'] });
      } catch (error) {
        themeRef.current = previous;
        setThemeState(previous);
        storeTheme(previous);
        throw error;
      }
    },
    [me, queryClient],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme, setTheme],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used inside ThemeProvider');
  return context;
}
