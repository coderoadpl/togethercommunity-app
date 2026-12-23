import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from '#core/domain/index.js';

import { languagePreference } from '../theme-mode.js';
import { en } from './en.js';
import type { Messages } from './messages.js';

const FALLBACK_LANGUAGE: Language = 'en';

const dictionaryImports: Record<Language, () => Promise<Messages>> = {
  en: () => Promise.resolve(en),
  pl: async () => (await import('./pl.js')).pl,
};

const loadedDictionaries: Partial<Record<Language, Messages>> = { [FALLBACK_LANGUAGE]: en };
const failedDictionaries = new Set<Language>();
const pendingDictionaries = new Map<Language, Promise<Messages>>();
const registryListeners = new Set<() => void>();

const isDictionarySettled = (language: Language): boolean =>
  loadedDictionaries[language] !== undefined || failedDictionaries.has(language);

let settledLanguages: readonly Language[] = LANGUAGES.filter(isDictionarySettled);

const publishRegistry = () => {
  settledLanguages = LANGUAGES.filter(isDictionarySettled);
  registryListeners.forEach((listener) => listener());
};

const subscribeRegistry = (listener: () => void) => {
  registryListeners.add(listener);
  return () => { registryListeners.delete(listener); };
};

const readSettledLanguages = () => settledLanguages;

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
    publishRegistry();
  }
};

const loadDictionary = (language: Language): Promise<Messages> => {
  const loaded = loadedDictionaries[language];
  if (loaded !== undefined) return Promise.resolve(loaded);
  const pending = pendingDictionaries.get(language) ?? importDictionary(language);
  pendingDictionaries.set(language, pending);
  return pending;
};

const requestDictionary = (language: Language): void => {
  loadDictionary(language).catch(() => undefined);
};

const displayableLanguage = (language: Language): Language | undefined => {
  if (loadedDictionaries[language] !== undefined) return language;
  return failedDictionaries.has(language) ? FALLBACK_LANGUAGE : undefined;
};

export const preloadDictionaries = async (): Promise<void> => {
  await Promise.allSettled(LANGUAGES.map(loadDictionary));
};

export const languageOptions: readonly Language[] = LANGUAGES;

interface LanguageContextValue {
  language: Language;
  explicitLanguage: Language | undefined;
  settledLanguages: readonly Language[];
  setLanguage: (language: Language) => void;
  setTenantDefaultLanguage: (language: Language) => void;
  t: Messages;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: DEFAULT_LANGUAGE,
  explicitLanguage: undefined,
  settledLanguages: LANGUAGES,
  setLanguage: () => undefined,
  setTenantDefaultLanguage: () => undefined,
  t: en,
});

export const useLanguage = () => useContext(LanguageContext);

/** Direct-access dictionary for the active language (e.g. `t.checkout.submitIdle`). */
export const useTranslations = (): Messages => useContext(LanguageContext).t;

export const LanguageProvider = ({ children }: { children: ReactNode }) => {
  const [initialExplicitLanguage] = useState<Language | undefined>(languagePreference.loadStored);
  const [requestedLanguage, setRequestedLanguage] = useState<Language>(() => initialExplicitLanguage ?? DEFAULT_LANGUAGE);
  const [explicitLanguage, setExplicitLanguage] = useState<Language | undefined>(initialExplicitLanguage);
  const settled = useSyncExternalStore(subscribeRegistry, readSettledLanguages, readSettledLanguages);

  const requestedDisplay = displayableLanguage(requestedLanguage);
  const [shownLanguage, setShownLanguage] = useState(requestedDisplay);
  if (requestedDisplay !== undefined && requestedDisplay !== shownLanguage) setShownLanguage(requestedDisplay);
  const language = requestedDisplay ?? shownLanguage;
  const t = language === undefined ? undefined : loadedDictionaries[language];

  useEffect(() => {
    requestDictionary(initialExplicitLanguage ?? DEFAULT_LANGUAGE);
  }, [initialExplicitLanguage]);

  const setLanguage = useCallback((next: Language) => {
    requestDictionary(next);
    setRequestedLanguage(next);
    setExplicitLanguage(next);
    languagePreference.save(next);
  }, []);

  const setTenantDefaultLanguage = useCallback((next: Language) => {
    if (explicitLanguage !== undefined) return;
    requestDictionary(next);
    setRequestedLanguage(next);
  }, [explicitLanguage]);

  useEffect(() => {
    if (language !== undefined) document.documentElement.lang = language;
  }, [language]);

  const value = useMemo<LanguageContextValue | undefined>(
    () => (language === undefined || t === undefined
      ? undefined
      : { language, explicitLanguage, settledLanguages: settled, setLanguage, setTenantDefaultLanguage, t }),
    [explicitLanguage, language, setLanguage, setTenantDefaultLanguage, settled, t],
  );

  if (value === undefined) return null;
  return <LanguageContext value={value}>{children}</LanguageContext>;
};
