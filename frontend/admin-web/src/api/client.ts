import type { ApiError, SessionResponse } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }

  get fields(): string[] {
    return (this.details['fields'] as string[] | undefined) ?? [];
  }
}

/** Kept in memory only. The refresh token is an HttpOnly cookie this code cannot read. */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const expiryListeners = new Set<() => void>();

/** Told once when a signed-in session turns out to have ended. */
export function onSessionExpired(listener: () => void): () => void {
  expiryListeners.add(listener);
  return () => void expiryListeners.delete(listener);
}

function expire(): void {
  if (!accessToken) return;
  accessToken = null;
  expiryListeners.forEach((listener) => listener());
}

interface Options {
  body?: unknown;
  idempotencyKey?: string;
}

function send(method: string, path: string, options: Options): Promise<Response> {
  const headers: Record<string, string> = { [CSRF_HEADER]: '1' };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;
  if (options.idempotencyKey) headers[IDEMPOTENCY_HEADER] = options.idempotencyKey;
  return fetch(path, {
    method,
    headers,
    credentials: 'same-origin',
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

/** False only when the server says there is no session. A failed request throws instead. */
async function refreshOnce(): Promise<boolean> {
  const response = await send('POST', '/api/v1/auth/refresh', {});
  if (response.status === 401 || response.status === 403) return false;
  if (!response.ok) throw await failure(response);
  accessToken = ((await response.json()) as SessionResponse).accessToken;
  return true;
}

/**
 * A refresh token works once, and using it twice ends the session. So only one refresh may
 * run at a time, in this tab and across tabs.
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= Promise.resolve(
    navigator.locks ? navigator.locks.request('cf-refresh', refreshOnce) : refreshOnce(),
  ).finally(() => (refreshing = null));
  return refreshing;
}

async function failure(response: Response): Promise<ApiFailure> {
  const body = (await response.json().catch(() => null)) as ApiError | null;
  return new ApiFailure(
    response.status,
    body?.error.code ?? 'REQUEST_FAILED',
    body?.error.message ?? 'The request failed.',
    body?.error.details,
  );
}

/** A request that renews the access token once if it has run out. */
async function authorised(method: string, path: string, options: Options): Promise<Response> {
  let response = await send(method, path, options);
  if (response.status === 401 && accessToken) {
    if (await refreshSession()) response = await send(method, path, options);
    if (response.status === 401) expire();
  }
  if (!response.ok) throw await failure(response);
  return response;
}

export async function api<T>(method: string, path: string, options: Options = {}): Promise<T> {
  const response = await authorised(method, path, options);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/** A file behind the same authorisation as everything else. */
export async function apiBlob(path: string): Promise<Blob> {
  return (await authorised('GET', path, {})).blob();
}

export async function signIn(email: string, password: string): Promise<void> {
  accessToken = null;
  const session = await api<SessionResponse>('POST', '/api/v1/auth/login', {
    body: { email, password },
  });
  accessToken = session.accessToken;
}

export async function signOut(): Promise<void> {
  try {
    await api('POST', '/api/v1/auth/logout');
  } finally {
    accessToken = null;
  }
}

/** Another tab signed out: forget the token without calling the server again. */
export function forgetSession(): void {
  accessToken = null;
}
