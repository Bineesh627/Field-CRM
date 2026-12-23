/** The design system: every screen is built from these. */
import {
  cloneElement, type FormEvent, type InputHTMLAttributes, type ReactElement, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes, useEffect, useId, useRef, useState,
} from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../i18n/index.js';
import { useErrorText } from './errors.js';

export function PageHeader({ title, actions, back }: { title: ReactNode; actions?: ReactNode; back?: [string, string] }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const { t } = useI18n();
  useEffect(() => {
    document.title = `${ref.current?.textContent ?? ''} · ${t('app.name')}`;
  });
  return (
    <header className="page-header">
      <div>
        {back && <Link className="back" to={back[0]}>{back[1]}</Link>}
        <h1 ref={ref}>{title}</h1>
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="card" aria-labelledby={title ? id : undefined}>
      {title && (
        <div className="card-head">
          <h2 id={id}>{title}</h2>
          {actions && <div className="actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Button({
  variant = 'primary', type = 'button', className, ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'link' }) {
  return <button type={type} className={className ? `btn ${variant} ${className}` : `btn ${variant}`} {...props} />;
}

export function Badge({ tone = 'neutral', children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge tone-${tone}`}>{children}</span>;
}

/** Phone numbers, emails and codes read left to right inside Arabic text too. */
export function Ltr({ children }: { children: ReactNode }) {
  return <bdi dir="ltr">{children}</bdi>;
}

/* States */

export function Loading() {
  const { t } = useI18n();
  return <p className="state" role="status">{t('state.loading')}</p>;
}

export function Empty({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  return <p className="state">{children ?? t('state.empty')}</p>;
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  const describe = useErrorText();
  const { t } = useI18n();
  if (!error) return null;
  return (
    <div className="alert error" role="alert">
      <span>{describe(error)}</span>
      {retry && <Button variant="secondary" onClick={retry}>{t('state.retry')}</Button>}
    </div>
  );
}

interface Query<T> {
  data: T | undefined;
  error: unknown;
  isPending: boolean;
  refetch: () => unknown;
}

/** Shows loading and failure for a query, and its content once there is data. */
export function Loaded<T>({ query, children }: { query: Query<T>; children: (data: T) => ReactNode }) {
  return (
    <>
      <ErrorNote error={query.error} retry={() => void query.refetch()} />
      {query.data !== undefined ? children(query.data) : query.isPending && !query.error ? <Loading /> : null}
    </>
  );
}

/* Form controls */

function Wrapper({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactElement<{ id?: string; 'aria-describedby'?: string }> }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, { id, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) })}
      {hint && <span className="hint" id={`${id}-hint`}>{hint}</span>}
    </div>
  );
}

export function Field({ label, hint, ...input }: { label: ReactNode; hint?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  // Addresses, numbers and times are written left to right in both languages.
  const ltr = ['email', 'tel', 'password', 'number', 'url'].includes(input.type ?? '');
  return (
    <Wrapper label={label} hint={hint}>
      <input {...(ltr ? { dir: 'ltr' } : { dir: 'auto' })} {...input} />
    </Wrapper>
  );
}

export function TextArea({ label, hint, ...input }: { label: ReactNode; hint?: ReactNode } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <Wrapper label={label} hint={hint}>
      <textarea dir="auto" rows={3} {...input} />
    </Wrapper>
  );
}

export type Option = readonly [value: string, label: string];

export function Select({
  label, hint, options, placeholder, ...input
}: { label: ReactNode; hint?: ReactNode; options: readonly Option[]; placeholder?: string } & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Wrapper label={label} hint={hint}>
      <select {...input}>
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </Wrapper>
  );
}

export function Checkbox({ label, ...input }: { label: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="check">
      <input type="checkbox" {...input} />
      <span>{label}</span>
    </label>
  );
}

/** A form that runs one action at a time and shows why it failed. */
export function ActionForm({
  onSubmit, submit, children, onCancel, extra,
}: {
  onSubmit: () => Promise<unknown>;
  submit: string;
  children: ReactNode;
  onCancel?: () => void;
  extra?: (error: unknown) => ReactNode;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  async function handle(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(event) => void handle(event)}>
      {children}
      <ErrorNote error={error} />
      {extra?.(error)}
      <div className="form-actions">
        <Button type="submit" disabled={busy}>{submit}</Button>
        {onCancel && <Button variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>}
      </div>
    </form>
  );
}

/** A modal dialog. The browser keeps focus inside it and returns it afterwards. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const { t } = useI18n();
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement as HTMLElement | null;
    // jsdom has no showModal; an open dialog is enough for component tests.
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => {
      dialog.close?.();
      opener?.focus();
    };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <div className="card-head">
        <h2 id={id}>{title}</h2>
        <Button variant="link" onClick={onClose}>{t('common.close')}</Button>
      </div>
      {children}
    </dialog>
  );
}

/* Lists */

export interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  /** The server's sort key, when the column can be sorted. */
  sort?: string;
}

export interface Sorting {
  sort: string;
  order: 'asc' | 'desc';
  onSort: (sort: string, order: 'asc' | 'desc') => void;
}

export function DataTable<T>({
  caption, columns, rows, rowKey, sorting, empty,
}: {
  caption: string;
  columns: Array<Column<T> | null | false>;
  rows: T[];
  rowKey: (row: T) => string;
  sorting?: Sorting;
  empty?: ReactNode;
}) {
  const { t } = useI18n();
  const shown = columns.filter(Boolean) as Array<Column<T>>;
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-scroll" tabIndex={0} role="region" aria-label={caption}>
      <table className="cards" role="table">
        <caption className="visually-hidden">{caption}</caption>
        <thead role="rowgroup">
          <tr role="row">
            {shown.map((column) => {
              const active = sorting && column.sort === sorting.sort;
              return (
                <th key={column.header} scope="col" role="columnheader" aria-sort={active ? (sorting.order === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {column.sort && sorting ? (
                    <button
                      type="button"
                      className="sort"
                      title={t('table.sortBy', { column: column.header })}
                      onClick={() => sorting.onSort(column.sort!, active && sorting.order === 'asc' ? 'desc' : 'asc')}
                    >
                      {column.header}
                      <span aria-hidden="true">{active ? (sorting.order === 'asc' ? ' ▲' : ' ▼') : ' ↕'}</span>
                    </button>
                  ) : column.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={rowKey(row)} role="row">
              {shown.map((column) => (
                <td role="cell" data-label={column.header} key={column.header}>{column.cell(row)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ page, onPrevious, onNext }: { page: number; onPrevious?: () => void; onNext?: () => void }) {
  const { t } = useI18n();
  if (!onPrevious && !onNext) return null;
  return (
    <nav className="pager" aria-label={t('pager.page', { page })}>
      <Button variant="secondary" disabled={!onPrevious} onClick={onPrevious}>{t('pager.previous')}</Button>
      <span>{t('pager.page', { page })}</span>
      <Button variant="secondary" disabled={!onNext} onClick={onNext}>{t('pager.next')}</Button>
    </nav>
  );
}

export function FilterBar({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  return <div className="filters" role="search" aria-label={t('common.filters')}>{children}</div>;
}

export function Tabs({ label, tabs }: { label: string; tabs: Array<{ to: string; label: string; current: boolean }> }) {
  return (
    <nav className="tabs" aria-label={label}>
      {tabs.map((tab) => (
        <Link key={tab.to} to={tab.to} aria-current={tab.current ? 'page' : undefined}>{tab.label}</Link>
      ))}
    </nav>
  );
}
