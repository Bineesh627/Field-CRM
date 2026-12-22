/** A signed-in worker with a browser's cookies, so device binding is exercised for real. */
import { randomUUID } from 'node:crypto';
import type { SyncSnapshot } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { expect } from 'vitest';
import type { fieldHelpers, Job } from './field.js';
import { PASSWORD, type TestApp, type TestTenant } from './harness.js';

export type Phone = ReturnType<typeof phoneFor>;

export function phoneFor(t: TestApp, tenant: TestTenant, email: string) {
  const jar = new Map<string, string>();
  let token = '';
  const keep = (response: { headers: Record<string, unknown> }) => {
    for (const line of (response.headers['set-cookie'] as string[] | undefined) ?? []) {
      const [name, value] = line.split(';')[0]!.split('=') as [string, string];
      jar.set(name, value);
    }
  };
  const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const send = (method: 'get' | 'post' | 'put', path: string, key?: string) => {
    const call = t.http()[method](path).set('Host', tenant.host).set(CSRF_HEADER, '1').set('Cookie', cookies());
    if (token) void call.set('Authorization', `Bearer ${token}`);
    if (key) void call.set(IDEMPOTENCY_HEADER, key);
    return call;
  };
  return {
    jar,
    get: (path: string) => send('get', path),
    write: (method: 'post' | 'put', path: string, body: object, key: string = randomUUID()) =>
      send(method, path, key).send(body),
    put: (path: string) => send('put', path),
    async login() {
      token = '';
      const response = await send('post', '/api/v1/auth/login').send({ email, password: PASSWORD });
      keep(response);
      if (response.status === 200) token = response.body.accessToken;
      return response;
    },
    async refresh() {
      const response = await send('post', '/api/v1/auth/refresh');
      keep(response);
      if (response.status === 200) token = response.body.accessToken;
      return response;
    },
    async register(body: object = { label: 'Test phone', platform: 'test' }) {
      const response = await send('post', '/api/v1/devices').send(body);
      keep(response);
      return response;
    },
    async snapshot(): Promise<SyncSnapshot> {
      const response = await send('get', '/api/v1/sync/bootstrap');
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return response.body as SyncSnapshot;
    },
  };
}

/** A booking that starts this many hours from now. */
export function soon(hours: number, length = 1) {
  const start = Math.floor(Date.now() / 60_000) * 60_000 + hours * 3_600_000;
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + length * 3_600_000).toISOString() };
}

/** A job booked for one person. */
export async function assignedJob(
  f: ReturnType<typeof fieldHelpers>, userId: string, hours: number, body: object = {},
): Promise<Job> {
  const job = await f.job({ ...soon(hours), ...body });
  return f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId }));
}
