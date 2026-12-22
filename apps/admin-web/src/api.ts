import type { ApiError, SessionResponse } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: string[] = [],
  ) {
    super(message);
  }
}

/** Kept in memory only. The refresh token is an HttpOnly cookie this code cannot read. */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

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

async function refreshOnce(): Promise<boolean> {
  const response = await send('POST', '/api/v1/auth/refresh', {});
  if (!response.ok) {
    accessToken = null;
    return false;
  }
  accessToken = ((await response.json()) as SessionResponse).accessToken;
  return true;
}

/**
 * A refresh token works once, and using it twice ends the session. So only one refresh may
 * run at a time, in this tab and across tabs.
 */
export function refreshSession(): Promise<boolean> {
  refreshing ??= (
    navigator.locks ? navigator.locks.request('cf-refresh', refreshOnce) : refreshOnce()
  ).finally(() => (refreshing = null));
  return refreshing;
}

export async function api<T>(method: string, path: string, options: Options = {}): Promise<T> {
  let response = await send(method, path, options);
  if (response.status === 401 && accessToken && (await refreshSession())) {
    response = await send(method, path, options);
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new ApiFailure(
      response.status,
      body?.error.code ?? 'REQUEST_FAILED',
      body?.error.message ?? 'The request failed.',
      (body?.error.details?.['fields'] as string[] | undefined) ?? [],
    );
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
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
