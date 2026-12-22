import type { Page } from '@core-field/shared-types';
import { MAX_PAGE_SIZE } from '@core-field/validation';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { api, ApiFailure } from './client.js';

export type Params = Record<string, string | number | boolean | undefined | null>;

export function withParams(path: string, params: Params = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) query.set(key, String(value));
  }
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/**
 * Every query key starts with its resource, so a write can name what it made stale.
 * A null path means "not yet": the query waits.
 */
export function useGet<T>(resource: string, path: string | null, refetchInterval?: number) {
  return useQuery({
    ...(refetchInterval ? { refetchInterval } : {}),
    queryKey: [resource, path],
    queryFn: () => api<T>('GET', path!),
    enabled: path !== null,
    placeholderData: keepPreviousData,
  });
}

/** Asks again every ten seconds while the screen is open and in front. */
export const useLive = <T,>(resource: string, path: string | null) => useGet<T>(resource, path, 10_000);

/** Follows the cursor to the end. For bounded sets only, such as one day's jobs. */
export async function everyPage<T>(path: string, params: Params, maxPages = 20): Promise<Page<T>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const result: Page<T> = await api<Page<T>>('GET', withParams(path, { ...params, limit: MAX_PAGE_SIZE, cursor }));
    items.push(...result.items);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  // A cursor left over tells the screen that it is not showing everything.
  return { items, nextCursor: cursor };
}

export function useAll<T>(resource: string, path: string | null, params: Params = {}) {
  return useQuery({
    queryKey: [resource, 'all', path, params],
    queryFn: () => everyPage<T>(path!, params),
    enabled: path !== null,
    placeholderData: keepPreviousData,
  });
}

export interface Write {
  method: 'POST' | 'PATCH' | 'PUT';
  path: string;
  body?: unknown;
}

/**
 * A command and the resources it changes. A repeat of the same command after a lost reply
 * carries the same idempotency key, so it cannot take effect twice.
 */
export function useWrite<T = unknown>(invalidates: string[]) {
  const client = useQueryClient();
  const keys = useRef(new Map<string, string>());
  const refresh = () =>
    Promise.all([...invalidates, 'dashboard', 'audit', 'reports'].map((key) => client.invalidateQueries({ queryKey: [key] })));
  return useMutation({
    mutationFn: async ({ method, path, body }: Write) => {
      const command = JSON.stringify([method, path, body]);
      const key = keys.current.get(command) ?? crypto.randomUUID();
      keys.current.set(command, key);
      try {
        const result = await api<T>(method, path, { body, idempotencyKey: key });
        keys.current.delete(command);
        return result;
      } catch (error) {
        // The server answered, so nothing is in doubt: the next attempt is a new command.
        if (error instanceof ApiFailure && error.status < 500) keys.current.delete(command);
        throw error;
      }
    },
    onSuccess: refresh,
    // Out of date: load what is there now, so the person can decide again.
    onError: (error) => (error instanceof ApiFailure && error.status === 409 ? refresh() : undefined),
  });
}
