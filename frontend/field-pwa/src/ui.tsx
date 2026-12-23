/** Language, formatting and the few building blocks every screen uses. */
import {
  type ButtonHTMLAttributes, cloneElement, createContext, type FormEvent, type InputHTMLAttributes,
  type ReactElement, type ReactNode, useContext, useEffect, useId, useMemo, useRef, useState,
} from 'react';
import { useField } from './controller.js';
import { ApiFailure, NoAnswer } from './engine/api.js';
import { LocalError } from './engine/types.js';
import { MESSAGES, type MessageKey } from './messages.js';

export type Language = 'en' | 'ar';
type Values = Record<string, string | number>;

export const translate = (language: Language, key: MessageKey, values: Values = {}): string =>
  MESSAGES[key][language === 'ar' ? 1 : 0].replace(/\{(\w+)\}/g, (match, name: string) => String(values[name] ?? match));

const isKey = (key: string): key is MessageKey => Object.hasOwn(MESSAGES, key);

interface I18n {
  language: Language;
  setLanguage: (language: Language) => void;
  t: (key: MessageKey, values?: Values) => string;
  /** For keys made from data. Unknown ones show the fallback. */
  label: (prefix: string, value: string, fallback?: string, values?: Values) => string;
}

const Context = createContext<I18n | null>(null);
// Shared with the admin app, which is on the same host.
const STORAGE = 'cf-language';

function initial(): Language {
  const saved = localStorage.getItem(STORAGE);
  return saved === 'en' || saved === 'ar' ? saved : navigator.language.startsWith('ar') ? 'ar' : 'en';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState<Language>(initial);
  useEffect(() => {
    localStorage.setItem(STORAGE, language);
    document.documentElement.lang = language;
    document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  }, [language]);
  const value = useMemo<I18n>(() => ({
    language, setLanguage,
    t: (key, values) => translate(language, key, values),
    label: (prefix, item, fallback = item, values) => {
      const key = `${prefix}.${item}`;
      return isKey(key) ? translate(language, key, values) : fallback;
    },
  }), [language]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(Context);
  if (!value) throw new Error('I18nProvider is missing');
  return value;
}

/** Times are shown in the company's time zone, wherever the phone thinks it is. */
export function useFormat() {
  const { language } = useI18n();
  const { profile } = useField();
  return useMemo(() => {
    const locale = language === 'ar' ? 'ar-AE-u-nu-latn' : 'en-GB';
    const timeZone = profile?.timezone;
    return {
      dateTime: (value: string | number) =>
        new Intl.DateTimeFormat(locale, { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)),
      time: (value: string) => new Intl.DateTimeFormat(locale, { timeZone, timeStyle: 'short' }).format(new Date(value)),
      day: (value: string) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(value)),
      date: (day: string) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(`${day.slice(0, 10)}T00:00:00Z`)),
      money: (amount: string) => new Intl.NumberFormat(locale, {
        style: 'currency', currency: profile?.currency ?? 'USD',
        minimumFractionDigits: profile?.currencyDecimals, maximumFractionDigits: profile?.currencyDecimals,
      }).format(Number(amount)),
    };
  }, [language, profile]);
}

export function useErrorText() {
  const { t, label, language } = useI18n();
  return (error: unknown): string => {
    if (error instanceof NoAnswer) return t('error.network');
    if ((error as DOMException | null)?.name === 'QuotaExceededError') return t('error.STORAGE_FULL');
    if (error instanceof LocalError) return label('error', error.code, t('error.unknown'));
    if (error instanceof ApiFailure) return label('error', error.code, language === 'en' ? error.message : t('error.unknown'));
    return t('error.unknown');
  };
}

export function Button({ variant = 'primary', type = 'button', ...props }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'link' }) {
  return <button type={type} className={`btn ${variant}`} {...props} />;
}

export function Alert({ tone = 'info', children }: { tone?: 'info' | 'error' | 'warn' | 'ok'; children: ReactNode }) {
  return <div className={`alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div>;
}

export const Badge = ({ tone = 'neutral', children }: { tone?: string; children: ReactNode }) =>
  <span className={`badge tone-${tone}`}>{children}</span>;

export function Card({ title, children, tone }: { title: ReactNode; children: ReactNode; tone?: string }) {
  const id = useId();
  return (
    <section className={`card ${tone ?? ''}`} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

export function Labelled({ label, required, children }: {
  label: ReactNode; required?: boolean; children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  const { t } = useI18n();
  return (
    <div className="field">
      <label htmlFor={id}>{label}{required && <span className="hint"> · {t('common.required')}</span>}</label>
      {cloneElement(children, { id })}
    </div>
  );
}

export const Field = ({ label, ...input }: { label: ReactNode } & InputHTMLAttributes<HTMLInputElement>) =>
  <Labelled label={label}><input dir="auto" {...input} /></Labelled>;

/** Runs one action at a time and keeps its error on screen. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const describe = useErrorText();
  async function run(work: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      setError(failure);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, run, note: error ? <Alert tone="error">{describe(error)}</Alert> : null };
}

export function Form({ submit, onSubmit, children, onCancel }: {
  submit: string; onSubmit: () => Promise<unknown>; children: ReactNode; onCancel?: () => void;
}) {
  const { t } = useI18n();
  const { busy, run, note } = useAction();
  const handle = (event: FormEvent) => {
    event.preventDefault();
    void run(onSubmit);
  };
  return (
    <form onSubmit={handle}>
      {children}
      {note}
      <div className="actions">
        <Button type="submit" disabled={busy}>{submit}</Button>
        {onCancel && <Button variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>}
      </div>
    </form>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { t } = useI18n();
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="row">
        <h2 id={id}>{title}</h2>
        <Button variant="link" onClick={onClose}>{t('common.close')}</Button>
      </div>
      {children}
    </dialog>
  );
}

export function Page({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useI18n();
  useEffect(() => {
    document.title = `${title} · ${t('app.name')}`;
  }, [title, t]);
  return <><h1>{title}</h1>{children}</>;
}
