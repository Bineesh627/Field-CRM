import { PAGE_SIZE } from '@core-field/validation';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Params } from '../api/hooks.js';

/** Waits until typing pauses, so each letter is not a request. */
export function useDebounced<T>(value: T, delay = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return settled;
}

/**
 * A list's filters, sorting and page live in the address, so they survive a reload and the
 * back button, and can be shared.
 */
export function useListState(defaults: { sort: string; order: 'asc' | 'desc' }) {
  const [search, setSearch] = useSearchParams();
  const get = (key: string) => search.get(key) ?? '';
  const page = Math.max(1, Number(search.get('page')) || 1);
  const sort = get('sort') || defaults.sort;
  const order = (get('order') || defaults.order) as 'asc' | 'desc';

  function set(changes: Record<string, string>) {
    setSearch((current) => {
      const next = new URLSearchParams(current);
      // A different filter or order starts again at the first page.
      if (!('page' in changes)) next.delete('page');
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    }, { replace: true });
  }

  return {
    get,
    set,
    page,
    params: (extra: Params = {}): Params => ({
      sort, order, limit: PAGE_SIZE, cursor: page > 1 ? (page - 1) * PAGE_SIZE : undefined, ...extra,
    }),
    sorting: { sort, order, onSort: (s: string, o: 'asc' | 'desc') => set({ sort: s, order: o }) },
    pager: (nextCursor: string | null | undefined) => ({
      page,
      ...(page > 1 ? { onPrevious: () => set({ page: String(page - 1) }) } : {}),
      ...(nextCursor ? { onNext: () => set({ page: String(page + 1) }) } : {}),
    }),
  };
}
