/**
 * The portal's only way to the server. The session is an HttpOnly cookie, so this code holds no
 * token, and it never names a customer or a company: the server takes both from the session.
 */
import type { ApiError, PortalMe } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

export const BASE = '/portal/v1';

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const endListeners = new Set<() => void>();

/** Told when the server no longer accepts the session. */
export function onSessionEnded(listener: () => void): () => void {
  endListeners.add(listener);
  return () => void endListeners.delete(listener);
}

interface Options {
  body?: unknown;
  idempotencyKey?: string;
}

export async function api<T>(method: 'GET' | 'POST' | 'DELETE', path: string, options: Options = {}): Promise<T> {
  const headers: Record<string, string> = { [CSRF_HEADER]: '1' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers[IDEMPOTENCY_HEADER] = options.idempotencyKey;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    const failure = new ApiFailure(
      response.status, body?.error.code ?? 'REQUEST_FAILED', body?.error.message ?? 'The request failed.',
    );
    // A refused link is not an ended session; the screen for it is different.
    if (failure.status === 401 && failure.code !== 'PORTAL_LINK_INVALID') endListeners.forEach((l) => l());
    throw failure;
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/**
 * Called once, before anything renders. A link's token is in the fragment, which is never sent
 * to a server or in a referrer, and it is taken out of the address bar at once.
 */
export async function openPortal(): Promise<PortalMe> {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (token) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    await api('POST', '/session', { body: { token } });
  }
  return api<PortalMe>('GET', '/session');
}

/** Work still moving is asked about again, so the customer sees it change. */
export const LIVE_MS = 30_000;

export function useGet<T>(path: string, options: { live?: boolean } = {}) {
  return useQuery({
    queryKey: [path],
    queryFn: () => api<T>('GET', path),
    refetchInterval: options.live ? LIVE_MS : false,
  });
}

/**
 * A command that changes something. Sending the same one again after a lost reply carries the
 * same key, so an approval or a request cannot happen twice.
 */
export function useCommand<T = unknown>() {
  const client = useQueryClient();
  const keys = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async ({ path, body }: { path: string; body: object }) => {
      const command = JSON.stringify([path, body]);
      const key = keys.current.get(command) ?? crypto.randomUUID();
      keys.current.set(command, key);
      try {
        const result = await api<T>('POST', path, { body, idempotencyKey: key });
        keys.current.delete(command);
        return result;
      } catch (error) {
        // The server answered, so nothing is in doubt.
        if (error instanceof ApiFailure && error.status < 500) keys.current.delete(command);
        throw error;
      }
    },
    // Also after a refusal: what is on screen may be why it was refused.
    onSettled: () => client.invalidateQueries(),
  });
}
