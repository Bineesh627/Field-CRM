import type { AuditEntry, Page } from '@core-field/shared-types';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { describeError, ErrorText } from '../ui.js';

export function AuditLog() {
  const [items, setItems] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (after: string | null) => {
    try {
      const page = await api<Page<AuditEntry>>('GET', `/api/v1/audit-log?limit=25${after ? `&cursor=${after}` : ''}`);
      setItems((current) => (after ? [...current, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (failure) {
      setError(describeError(failure));
    }
  }, []);
  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <>
      <h1>Audit log</h1>
      <ErrorText error={error} />
      <table>
        <thead>
          <tr><th>When</th><th>Action</th><th>By</th><th>Record</th></tr>
        </thead>
        <tbody>
          {items.map((entry) => (
            <tr key={entry.id}>
              <td>{new Date(entry.at).toLocaleString()}</td>
              <td>{entry.action}</td>
              <td>{entry.actorType === 'user' ? entry.userId?.slice(0, 8) : entry.actorType}</td>
              <td>{entry.entity}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cursor && <button className="secondary" onClick={() => void load(cursor)}>Load more</button>}
    </>
  );
}
