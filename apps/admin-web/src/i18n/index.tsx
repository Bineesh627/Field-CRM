import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { MESSAGES, type MessageKey } from './messages.js';

export type Language = 'en' | 'ar';
export type { MessageKey };

const STORAGE = 'cf-language';

export function translate(language: Language, key: MessageKey, values: Record<string, string | number> = {}): string {
  const text: string = MESSAGES[key][language === 'ar' ? 1 : 0];
  return text.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
}

const isKey = (key: string): key is MessageKey => Object.hasOwn(MESSAGES, key);

interface I18n {
  language: Language;
  dir: 'ltr' | 'rtl';
  setLanguage: (language: Language) => void;
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
  /** For keys built from data, such as a status from the server. Unknown ones show as sent. */
  label: (prefix: string, value: string) => string;
}

const Context = createContext<I18n | null>(null);

function initialLanguage(): Language {
  const saved = localStorage.getItem(STORAGE);
  if (saved === 'en' || saved === 'ar') return saved;
  return navigator.language.startsWith('ar') ? 'ar' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  useEffect(() => {
    localStorage.setItem(STORAGE, language);
    document.documentElement.lang = language;
    document.documentElement.dir = dir;
  }, [language, dir]);

  const value = useMemo<I18n>(() => ({
    language,
    dir,
    setLanguage,
    t: (key, values) => translate(language, key, values),
    label: (prefix, item) => {
      const key = `${prefix}.${item}`;
      return isKey(key) ? translate(language, key) : item;
    },
  }), [language, dir]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('I18nProvider is missing');
  return value;
}
