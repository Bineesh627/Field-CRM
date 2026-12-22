import { type FormEvent, type InputHTMLAttributes, type ReactNode, useCallback, useEffect, useState } from 'react';
import { api, ApiFailure } from './api.js';

export function describeError(error: unknown): string {
  if (!(error instanceof ApiFailure)) return 'Could not reach the server.';
  return error.fields.length ? `${error.message} Check: ${error.fields.join(', ')}.` : error.message;
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

export function Field({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="field">
      <span>{label}</span>
      <input {...input} />
    </label>
  );
}

/** A form that runs one action at a time and shows why it failed. */
export function ActionForm({
  onSubmit,
  submit,
  children,
}: {
  onSubmit: () => Promise<void>;
  submit: string;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function handle(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(event) => void handle(event)}>
      {children}
      <ErrorText error={error} />
      <button type="submit" disabled={busy}>
        {submit}
      </button>
    </form>
  );
}

export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setData(await api<T>('GET', path));
      setError(null);
    } catch (failure) {
      setError(describeError(failure));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload, setData, setError };
}
