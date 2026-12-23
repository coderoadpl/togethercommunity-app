import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';

import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from '#core/domain/index.js';

import { languagePreference } from '../theme-mode.js';
import { en } from './en.js';
import type { Messages } from './messages.js';

const dictionaryImports: Record<Language, () => Promise<Messages>> = {
  en: () => Promise.resolve(en),
  pl: async () => (await import('./pl.js')).pl,
};

const loadedDictionaries: Partial<Record<Language, Messages>> = { en };
const failedDictionaries = new Set<Language>();
const pendingDictionaries = new Map<Language, Promise<Messages>>();

const importDictionary = async (language: Language): Promise<Messages> => {
  try {
    const dictionary = await dictionaryImports[language]();
    loadedDictionaries[language] = dictionary;
    failedDictionaries.delete(language);
    return dictionary;
  } catch (cause) {
    failedDictionaries.add(language);
    throw cause;
  } finally {
    pendingDictionaries.delete(language);
  }
};

const loadDictionary = (language: Language): Promise<Messages> => {
  const loaded = loadedDictionaries[language];
  if (loaded !== undefined) return Promise.resolve(loaded);
  const pending = pendingDictionaries.get(language) ?? importDictionary(language);
  pendingDictionaries.set(language, pending);
  return pending;
};

const isDictionaryLoaded = (language: Language): boolean => loadedDictionaries[language] !== undefined;

export const isDictionaryReady = (language: Language): boolean =>
  isDictionaryLoaded(language) || failedDictionaries.has(language);

const dictionaryOrFallback = (language: Language): Messages | undefined =>
  loadedDictionaries[language] ?? (failedDictionaries.has(language) ? en : undefined);

export const preloadDictionaries = async (): Promise<void> => {
  await Promise.allSettled(LANGUAGES.map(loadDictionary));
};

export const languageOptions: readonly Language[] = LANGUAGES;

interface LanguageContextValue {
  language: Language;
  explicitLanguage: Language | undefined;
  setLanguage: (language: Language) => void;
  setTenantDefaultLanguage: (language: Language) => void;
  t: Messages;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: DEFAULT_LANGUAGE,
  explicitLanguage: undefined,
  setLanguage: () => undefined,
  setTenantDefaultLanguage: () => undefined,
  t: en,
});

export const useLanguage = () => useContext(LanguageContext);

/** Direct-access dictionary for the active language (e.g. `t.checkout.submitIdle`). */
export const useTranslations = (): Messages => useContext(LanguageContext).t;

export const LanguageProvider = ({ children }: { children: ReactNode }) => {
  const [initialExplicitLanguage] = useState<Language | undefined>(languagePreference.loadStored);
  const [language, setLanguageState] = useState<Language>(() => initialExplicitLanguage ?? DEFAULT_LANGUAGE);
  const [explicitLanguage, setExplicitLanguage] = useState<Language | undefined>(initialExplicitLanguage);
  const [, markLoadSettled] = useReducer((count: number) => count + 1, 0);
  const requestedLanguage = useRef(language);

  const showLanguage = useCallback((next: Language) => {
    requestedLanguage.current = next;
    if (isDictionaryLoaded(next)) {
      setLanguageState(next);
      return;
    }
    loadDictionary(next).then(
      () => {
        if (requestedLanguage.current === next) setLanguageState(next);
        markLoadSettled();
      },
      () => markLoadSettled(),
    );
  }, []);

  useEffect(() => {
    if (!isDictionaryLoaded(requestedLanguage.current)) showLanguage(requestedLanguage.current);
  }, [showLanguage]);

  const setLanguage = useCallback((next: Language) => {
    showLanguage(next);
    setExplicitLanguage(next);
    languagePreference.save(next);
  }, [showLanguage]);

  const setTenantDefaultLanguage = useCallback((next: Language) => {
    if (explicitLanguage === undefined) showLanguage(next);
  }, [explicitLanguage, showLanguage]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const t = dictionaryOrFallback(language);
  const value = useMemo<LanguageContextValue | undefined>(
    () => (t === undefined ? undefined : { language, explicitLanguage, setLanguage, setTenantDefaultLanguage, t }),
    [explicitLanguage, language, setLanguage, setTenantDefaultLanguage, t],
  );

  if (value === undefined) return null;
  return <LanguageContext value={value}>{children}</LanguageContext>;
};
