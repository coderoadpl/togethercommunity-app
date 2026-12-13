import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ThemeProvider } from '@mui/material';

import { DEFAULT_LANGUAGE, languageSchema, type Language } from '#core/domain/index.js';

import { createThemeForMode, MEMBER_BACKGROUND, type ResolvedColorScheme } from './theme.js';

const tryStorageWrite = (write: () => void): void => {
  try {
    write();
  } catch {
    // Blocked site data and some private modes must not break in-memory preferences.
  }
};

/**
 * The one module allowed to touch localStorage (see eslint boundary). Every
 * persisted UI preference goes through this helper so the storage surface stays
 * confined here.
 */
const persistedPreference = <T extends string>(
  key: string,
  isValid: (value: string | null) => value is T,
  fallback: T,
) => ({
  load: (): T => {
    try {
      const stored = localStorage.getItem(key);
      return isValid(stored) ? stored : fallback;
    } catch {
      return fallback;
    }
  },
  loadStored: (): T | undefined => {
    try {
      const stored = localStorage.getItem(key);
      return isValid(stored) ? stored : undefined;
    } catch {
      return undefined;
    }
  },
  save: (value: T): void => tryStorageWrite(() => localStorage.setItem(key, value)),
});

export const persistedJsonPreference = <T,>(
  key: string,
  parse: (value: unknown) => T | undefined,
  fallback: T,
) => ({
  load: (): T => {
    try {
      const stored = localStorage.getItem(key);
      if (stored === null) return fallback;
      const value: unknown = JSON.parse(stored);
      return parse(value) ?? fallback;
    } catch {
      return fallback;
    }
  },
  save: (value: T): void => tryStorageWrite(() => {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined) localStorage.setItem(key, serialized);
  }),
  clear: (): void => tryStorageWrite(() => localStorage.removeItem(key)),
});

export const LIST_LAYOUT_STORAGE_PREFIX = 'together-list-layout:';

const listLayoutCopyListeners = new Set<() => void>();

export const onListLayoutCopiesCleared = (listener: () => void) => {
  listLayoutCopyListeners.add(listener);
  return () => { listLayoutCopyListeners.delete(listener); };
};

export const clearListLayoutCopies = (): void => {
  listLayoutCopyListeners.forEach((listener) => listener());
  tryStorageWrite(() => {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(LIST_LAYOUT_STORAGE_PREFIX)) localStorage.removeItem(key);
    }
  });
};

export const sessionFlag = (key: string) => ({
  load: (): boolean => {
    try { return window.sessionStorage.getItem(key) === '1'; } catch { return false; }
  },
  save: (): void => tryStorageWrite(() => window.sessionStorage.setItem(key, '1')),
  clear: (): void => tryStorageWrite(() => window.sessionStorage.removeItem(key)),
});

const isLanguage = (value: string | null): value is Language =>
  value !== null && languageSchema.safeParse(value).success;

export const languagePreference = persistedPreference(
  'together-language',
  isLanguage,
  DEFAULT_LANGUAGE,
);

export const COLOR_SCHEMES = ['light', 'dark', 'auto'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

const isColorScheme = (value: string | null): value is ColorScheme =>
  value !== null && COLOR_SCHEMES.some((scheme) => scheme === value);

export const colorSchemePreference = persistedPreference(
  'together-color-scheme',
  isColorScheme,
  'auto',
);

interface ColorSchemeContextValue {
  colorScheme: ColorScheme;
  resolvedScheme: ResolvedColorScheme;
  setColorScheme: (scheme: ColorScheme) => void;
}

const ColorSchemeContext = createContext<ColorSchemeContextValue | null>(null);

const systemPrefersDark = (): boolean =>
  typeof window.matchMedia === 'function'
  && window.matchMedia('(prefers-color-scheme: dark)').matches;

export const useColorScheme = (): ColorSchemeContextValue => {
  const value = useContext(ColorSchemeContext);
  if (value === null) throw new Error('useColorScheme must be used within ThemeModeProvider');
  return value;
};

export const ThemeModeProvider = ({ children }: { children: ReactNode }) => {
  const [colorScheme, setStoredColorScheme] = useState<ColorScheme>(colorSchemePreference.load);
  const [prefersDark, setPrefersDark] = useState(systemPrefersDark);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    setPrefersDark(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const resolvedScheme: ResolvedColorScheme = colorScheme === 'auto'
    ? prefersDark ? 'dark' : 'light'
    : colorScheme;

  useEffect(() => {
    document.documentElement.style.backgroundColor = MEMBER_BACKGROUND[resolvedScheme];
    document.documentElement.style.colorScheme = resolvedScheme;
    const lightMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media="(prefers-color-scheme: light)"]');
    const darkMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"][media="(prefers-color-scheme: dark)"]');
    if (lightMeta !== null) lightMeta.content = MEMBER_BACKGROUND.light;
    if (darkMeta !== null) darkMeta.content = MEMBER_BACKGROUND.dark;
    if (colorScheme === 'auto' || (resolvedScheme === 'dark') === prefersDark) return;
    const activeMeta = prefersDark ? darkMeta : lightMeta;
    if (activeMeta !== null) activeMeta.content = MEMBER_BACKGROUND[resolvedScheme];
  }, [colorScheme, prefersDark, resolvedScheme]);

  const theme = useMemo(() => createThemeForMode('shadcn', undefined, resolvedScheme, 'member'), [resolvedScheme]);
  const value = useMemo<ColorSchemeContextValue>(() => ({
    colorScheme,
    resolvedScheme,
    setColorScheme: (scheme) => {
      colorSchemePreference.save(scheme);
      setStoredColorScheme(scheme);
    },
  }), [colorScheme, resolvedScheme]);

  return (
    <ColorSchemeContext value={value}>
      <ThemeProvider theme={theme}>{children}</ThemeProvider>
    </ColorSchemeContext>
  );
};
