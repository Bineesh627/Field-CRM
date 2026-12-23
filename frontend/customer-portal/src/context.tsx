/** The language, and how this company's money and times are written. */
import type { PortalMe } from '@core-field/shared-types';
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { MESSAGES, type MessageKey } from './messages.js';

export type Language = 'en' | 'ar';

const STORAGE = 'cf-portal-language';

export function translate(language: Language, key: MessageKey, values: Record<string, string | number> = {}): string {
  const text: string = MESSAGES[key][language === 'ar' ? 1 : 0];
  return text.replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));
}

interface Portal {
  me: PortalMe | null;
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: MessageKey, values?: Record<string, string | number>) => string;
  /** A moment, in the company's own time zone. */
  dateTime: (value: string) => string;
  date: (value: string) => string;
  /** A calendar date with no time, such as a due date. */
  day: (value: string) => string;
  money: (amount: string, currency?: string) => string;
}

const Context = createContext<Portal | null>(null);

function initialLanguage(): Language {
  const saved = localStorage.getItem(STORAGE);
  if (saved === 'en' || saved === 'ar') return saved;
  return navigator.language.startsWith('ar') ? 'ar' : 'en';
}

export function PortalProvider({ me, children }: { me: PortalMe | null; children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(initialLanguage);
  useEffect(() => {
    localStorage.setItem(STORAGE, language);
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);

  const value = useMemo<Portal>(() => {
    // Latin digits in Arabic too, so that references and amounts match what is read out.
    const locale = language === 'ar' ? 'ar-AE-u-nu-latn' : me?.locale || 'en';
    const zone = me?.timezone ?? 'UTC';
    const format = (value: string, options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, options).format(new Date(value));
    return {
      me,
      language,
      setLanguage,
      t: (key, values) => translate(language, key, values),
      dateTime: (v) => format(v, { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }),
      date: (v) => format(v, { timeZone: zone, dateStyle: 'medium' }),
      day: (v) => format(`${v}T00:00:00Z`, { timeZone: 'UTC', dateStyle: 'medium' }),
      money: (amount, currency) =>
        new Intl.NumberFormat(locale, { style: 'currency', currency: currency ?? me?.currency ?? 'AED' })
          .format(Number(amount)),
    };
  }, [me, language]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function usePortal(): Portal {
  const value = useContext(Context);
  if (!value) throw new Error('PortalProvider is missing');
  return value;
}
