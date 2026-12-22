/**
 * Calls to the server. The access token lives in memory only; the refresh token and the device
 * credential are HttpOnly cookies that no script here can read.
 */
import type { ApiError, SessionResponse } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { withLock } from './locks.js';

export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    /** Seconds the server asked to wait. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

/** No answer, or one that did not come from the server. Whether it acted is unknown. */
export class NoAnswer extends Error {}

/** The session is over. The code tells an expired one from a revoked device or closed account. */
export class SessionEnded extends Error {
  constructor(readonly code: 'sign_in' | 'device_revoked' | 'account_disabled') {
    super(code);
  }
}

export interface Claims {
  userId: string;
  tenantId: string;
  sessionId: string;
}

export interface Call {
  body?: unknown;
  key?: string;
  bytes?: { data: ArrayBuffer; type: string };
}

export type Fetch = (path: string, init: RequestInit) => Promise<Response>;

const TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 120_000;

/** Read, never trusted. */
export function claimsOf(token: string): Claims {
  const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
  const claims = JSON.parse(atob(part)) as { sub: string; tid: string; sid: string };
  return { userId: claims.sub, tenantId: claims.tid, sessionId: claims.sid };
}

const ENDED: Record<string, SessionEnded['code']> = {
  DEVICE_REVOKED: 'device_revoked', ACCOUNT_DISABLED: 'account_disabled',
};

export class Api {
  private token: string | null = null;
  private owner: Pick<Claims, 'userId' | 'tenantId'> | null = null;

  constructor(private readonly fetch: Fetch = (path, init) => globalThis.fetch(path, init)) {}

  /**
   * From now on this connection speaks for one person only. The session cookie is shared by the
   * whole browser, so a renewal can answer with the session of a colleague who signed in since.
   */
  bindTo(owner: Pick<Claims, 'userId' | 'tenantId'>): void {
    this.owner = owner;
  }

  /** The signed-in person, renewing the session when there is none in memory. */
  async identity(): Promise<Claims> {
    if (!this.token) await this.refresh(null);
    return claimsOf(this.token!);
  }

  async signIn(email: string, password: string): Promise<Claims> {
    this.token = null;
    const session = await this.send<SessionResponse>('POST', '/api/v1/auth/login', { body: { email, password } });
    this.token = session.accessToken;
    return claimsOf(session.accessToken);
  }

  async signOut(): Promise<void> {
    await this.call('POST', '/api/v1/auth/logout');
    this.token = null;
  }

  /** A request that renews the access token once if it has run out. */
  async call<T>(method: string, path: string, call: Call = {}): Promise<T> {
    if (!this.token) await this.refresh(null);
    const used = this.token;
    try {
      return await this.send<T>(method, path, call);
    } catch (error) {
      if (!(error instanceof ApiFailure) || error.status !== 401) throw error;
      if (ENDED[error.code]) this.end(error.code);
      await this.refresh(used);
      try {
        return await this.send<T>(method, path, call);
      } catch (again) {
        if (again instanceof ApiFailure && again.status === 401) this.end(again.code);
        throw again;
      }
    }
  }

  private end(code: string): never {
    this.token = null;
    throw new SessionEnded(ENDED[code] ?? 'sign_in');
  }

  /** A refresh token works once, so only one refresh may run in this browser at a time. */
  private refresh(used: string | null): Promise<void> {
    return withLock('cf-refresh', async () => {
      if (this.token && this.token !== used) return;
      try {
        const { accessToken } = await this.send<SessionResponse>('POST', '/api/v1/auth/refresh', {}, false);
        const claims = claimsOf(accessToken);
        if (this.owner && (claims.userId !== this.owner.userId || claims.tenantId !== this.owner.tenantId)) this.end('OTHER_PERSON');
        this.token = accessToken;
      } catch (error) {
        if (error instanceof ApiFailure && (error.status === 401 || error.status === 403)) this.end(error.code);
        throw error;
      }
    });
  }

  private async send<T>(method: string, path: string, call: Call, authorise = true): Promise<T> {
    const headers: Record<string, string> = { [CSRF_HEADER]: '1', Accept: 'application/json' };
    if (authorise && this.token) headers['Authorization'] = `Bearer ${this.token}`;
    if (call.key) headers[IDEMPOTENCY_HEADER] = call.key;
    if (call.bytes) headers['Content-Type'] = call.bytes.type;
    else if (call.body !== undefined) headers['Content-Type'] = 'application/json';
    const body = call.bytes?.data ?? (call.body === undefined ? undefined : JSON.stringify(call.body));

    let response: Response;
    let text: string;
    try {
      response = await this.fetch(path, {
        method, headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(call.bytes ? UPLOAD_TIMEOUT_MS : TIMEOUT_MS),
        ...(body === undefined ? {} : { body }),
      });
      text = await response.text();
    } catch (error) {
      throw new NoAnswer(String(error));
    }
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // A hotel login page or a proxy's error page says nothing about our request.
      throw new NoAnswer(`unreadable answer, status ${response.status}`);
    }
    if (response.ok) {
      if (parsed === null && response.status !== 204) throw new NoAnswer('empty answer');
      return parsed as T;
    }
    const failure = (parsed as ApiError | null)?.error;
    if (!failure?.code) throw new NoAnswer(`foreign answer, status ${response.status}`);
    const after = Number(response.headers.get('Retry-After'));
    throw new ApiFailure(response.status, failure.code, failure.message, failure.details, after > 0 ? after : null);
  }
}
