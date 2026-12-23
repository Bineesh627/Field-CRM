/** The few building blocks the portal's screens share. */
import { type ReactNode, useEffect, useId, useRef } from 'react';
import { ApiFailure } from './api.js';
import { usePortal } from './context.js';
import { MESSAGES, type MessageKey } from './messages.js';

export function Card({ title, actions, children }: { title?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section className="card" aria-labelledby={title ? id : undefined}>
      {title && (
        <div className="row">
          <h2 id={id}>{title}</h2>
          {actions}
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

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = usePortal();
  if (!error) return null;
  let key: MessageKey = 'error.network';
  if (error instanceof ApiFailure) {
    const known = `error.${error.code}`;
    key = Object.hasOwn(MESSAGES, known) ? (known as MessageKey) : 'error.generic';
  }
  return (
    <div className="alert" role="alert">
      <span>{t(key)}</span>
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

/** Loading and failure for a query, and its content once there is data. */
export function Loaded<T>({ query, children }: { query: Query<T>; children: (data: T) => ReactNode }) {
  const { t } = usePortal();
  return (
    <>
      <ErrorNote error={query.error} retry={() => void query.refetch()} />
      {query.data !== undefined
        ? children(query.data)
        : query.isPending && !query.error ? <p className="hint" role="status">{t('state.loading')}</p> : null}
    </>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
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
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}

export function PageTitle({ children, actions }: { children: string; actions?: ReactNode }) {
  const { me } = usePortal();
  useEffect(() => {
    document.title = `${children} · ${me?.companyName ?? ''}`;
  }, [children, me]);
  return (
    <div className="row page-title">
      <h1>{children}</h1>
      {actions}
    </div>
  );
}
