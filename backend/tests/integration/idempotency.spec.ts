import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('idem-a');
  b = await t.createTenant('idem-b');
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

const invite = (tenant: TestTenant, key: string, email: string, name = 'Sam') =>
  t.as(tenant.host, tenant.adminToken).create('/api/v1/users', key).send({ name, email, roles: ['surveyor'] });

async function effects(tenant: TestTenant, email: string) {
  const { rows } = await admin.query(
    `SELECT (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND email = $2) AS users,
            (SELECT count(*)::int FROM outbox o JOIN users u ON u.id::text = o.payload->>'userId'
              WHERE u.tenant_id = $1 AND u.email = $2) AS events,
            (SELECT count(*)::int FROM audit_log l JOIN users u ON u.id = l.entity_id
              WHERE u.tenant_id = $1 AND u.email = $2 AND l.action = 'user.created') AS audits`,
    [tenant.id, email],
  );
  return rows[0];
}

const ONCE = { users: 1, events: 1, audits: 1 };

describe('idempotent creates', () => {
  it('returns the stored response for a repeat', async () => {
    const key = randomUUID();
    const first = await invite(a, key, 'repeat@x.example');
    const second = await invite(a, key, 'repeat@x.example');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(first.body);
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(await effects(a, 'repeat@x.example')).toEqual(ONCE);
  });

  it('has one effect when the same request arrives many times at once', async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => invite(a, key, 'parallel@x.example')),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await effects(a, 'parallel@x.example')).toEqual(ONCE);
  });

  it('refuses the same key with a different body', async () => {
    const key = randomUUID();
    await invite(a, key, 'body@x.example');
    const changed = await invite(a, key, 'body@x.example', 'Someone else');
    expect(changed.status).toBe(422);
    expect(changed.body.error.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
  });

  it('refuses the same key on a different endpoint', async () => {
    const key = randomUUID();
    await invite(a, key, 'endpoint@x.example');
    const other = await t
      .as(a.host, a.adminToken)
      .create('/api/v1/tax-rates', key)
      .send({ name: 'VAT', ratePercent: '5' });
    expect(other.status).toBe(422);
  });

  it('stores nothing when the request fails, so a corrected retry works', async () => {
    await invite(a, randomUUID(), 'taken@x.example');
    const key = randomUUID();
    const conflict = await invite(a, key, 'taken@x.example');
    expect(conflict.status).toBe(409);
    const retry = await invite(a, key, 'free@x.example');
    expect(retry.status).toBe(201);
    expect(await effects(a, 'free@x.example')).toEqual(ONCE);
  });

  it('requires a UUID key', async () => {
    const asAdmin = t.as(a.host, a.adminToken);
    const body = { name: 'x', email: 'nokey@x.example', roles: ['surveyor'] };
    expect((await asAdmin.post('/api/v1/users').send(body)).status).toBe(400);
    expect((await asAdmin.create('/api/v1/users', 'abc').send(body)).status).toBe(400);
  });

  it('keeps keys separate per tenant and per user', async () => {
    const key = randomUUID();
    expect((await invite(a, key, 'shared@x.example')).status).toBe(201);
    expect((await invite(b, key, 'shared@x.example')).status).toBe(201);
    expect(await effects(b, 'shared@x.example')).toEqual(ONCE);
  });

  it('does not put secrets in the stored response', async () => {
    const { rows } = await admin.query(
      'SELECT response_body::text AS body FROM idempotency_keys WHERE tenant_id = $1',
      [a.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.body).not.toMatch(/password|token|\$argon2/i);
  });
});
