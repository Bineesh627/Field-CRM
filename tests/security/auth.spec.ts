import { CSRF_HEADER } from '@core-field/validation';
import { SignJWT, UnsecuredJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, PASSWORD, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('auth');
});
afterAll(() => t.close());

const me = (token: string) => t.as(a.host, token).get('/api/v1/me');
const attempt = (email: string, password: string) =>
  t.as(a.host).post('/api/v1/auth/login').set(CSRF_HEADER, '1').send({ email, password });

describe('passwords and sign-in', () => {
  it('stores an Argon2id hash and only hashes of refresh tokens', async () => {
    const session = await t.login(a.host, a.adminEmail);
    const admin = await connect(inject('database').adminUrl);
    const user = await admin.query('SELECT password_hash FROM users WHERE id = $1', [a.adminId]);
    expect(user.rows[0].password_hash).toMatch(/^\$argon2id\$/);
    const raw = session.cookie.split('=')[1]!;
    const stored = await admin.query('SELECT count(*)::int AS n FROM sessions WHERE refresh_hash = $1', [raw]);
    expect(stored.rows[0].n).toBe(0);
    await admin.end();
  });

  it('sets a host-only, HttpOnly, Secure, SameSite=Strict refresh cookie', async () => {
    const response = await attempt(a.adminEmail, PASSWORD);
    const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^cf_refresh=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/v1/auth');
    expect(cookie).not.toContain('Domain=');
    expect(Object.keys(response.body).sort()).toEqual(['accessToken', 'expiresIn']);
  });

  it('answers a wrong password and an unknown email the same way', async () => {
    const wrong = await attempt(a.adminEmail, 'not-the-password-1');
    const unknown = await attempt('nobody@nowhere.example', 'not-the-password-1');
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
    expect({ ...wrong.body.error, request_id: '' }).toEqual({ ...unknown.body.error, request_id: '' });
  });

  it('rate-limits repeated failures for one account', async () => {
    const email = 'brute@force.example';
    for (let i = 0; i < 10; i++) expect((await attempt(email, 'guess-guess-guess')).status).toBe(401);
    expect((await attempt(email, 'guess-guess-guess')).status).toBe(429);
  });

  it('requires the CSRF header and the exact origin', async () => {
    const credentials = { email: a.adminEmail, password: PASSWORD };
    const none = await t.as(a.host).post('/api/v1/auth/login').send(credentials);
    expect(none.status).toBe(403);
    const session = await t.login(a.host, a.adminEmail);
    for (const origin of ['https://evil.example', `https://other-tenant.cf.test`, 'null']) {
      const response = await t.refresh(a.host, session.cookie).set('Origin', origin);
      expect(response.status, origin).toBe(403);
    }
    expect((await t.refresh(a.host, session.cookie).set('Origin', `http://${a.host}`)).status).toBe(200);
    const noHeader = await t.as(a.host).post('/api/v1/auth/refresh').set('Cookie', session.cookie);
    expect(noHeader.status).toBe(403);
  });
});

describe('sessions', () => {
  it('rotates the refresh token and revokes the family when an old one returns', async () => {
    const first = await t.login(a.host, a.adminEmail);
    const rotated = await t.refresh(a.host, first.cookie);
    expect(rotated.status).toBe(200);
    const second = (rotated.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    expect(second).not.toBe(first.cookie);
    expect((await me(rotated.body.accessToken)).status).toBe(200);

    expect((await t.refresh(a.host, first.cookie)).status).toBe(401); // replay
    expect((await t.refresh(a.host, second)).status).toBe(401); // the whole family is gone
    expect((await me(rotated.body.accessToken)).status).toBe(401);

    const audit = await t.as(a.host, a.adminToken).get('/api/v1/audit-log?limit=100');
    expect(audit.body.items.map((e: { action: string }) => e.action)).toContain('auth.refresh_reuse_detected');
  });

  it('lets only one of two simultaneous refreshes succeed', async () => {
    const session = await t.login(a.host, a.adminEmail);
    const results = await Promise.all([
      t.refresh(a.host, session.cookie),
      t.refresh(a.host, session.cookie),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it('ends the access and refresh tokens at logout', async () => {
    const session = await t.login(a.host, a.adminEmail);
    const out = await t.as(a.host, session.token).post('/api/v1/auth/logout').set(CSRF_HEADER, '1');
    expect(out.status).toBe(204);
    expect((await me(session.token)).status).toBe(401);
    expect((await t.refresh(a.host, session.cookie)).status).toBe(401);
  });

  it('rejects an expired refresh token', async () => {
    const session = await t.login(a.host, a.adminEmail);
    const admin = await connect(inject('database').adminUrl);
    await admin.query(
      `UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = $1`,
      [a.adminId],
    );
    await admin.end();
    expect((await t.refresh(a.host, session.cookie)).status).toBe(401);
    a.adminToken = (await t.login(a.host, a.adminEmail)).token;
  });

  it('stops a deactivated user at once', async () => {
    const user = await t.createSignedInUser(a, ['supervisor']);
    expect((await me(user.token)).status).toBe(200);
    await t.as(a.host, a.adminToken).post(`/api/v1/users/${user.id}/deactivate`).expect(200);
    expect((await me(user.token)).status).toBe(401);
    expect((await t.refresh(a.host, user.cookie)).status).toBe(401);
    expect((await attempt(user.email, PASSWORD)).status).toBe(401);
  });
});

describe('access tokens', () => {
  const secret = new TextEncoder().encode('test-only-staff-signing-secret-0123456789');

  async function forge(options: { audience?: string; key?: Uint8Array; expires?: string; tenantId?: string }) {
    const real = (await t.login(a.host, a.adminEmail)).token;
    const claims = JSON.parse(Buffer.from(real.split('.')[1]!, 'base64url').toString()) as Record<string, string>;
    return new SignJWT({ tid: options.tenantId ?? claims['tid'], sid: claims['sid'] })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims['sub']!)
      .setIssuer('corefield')
      .setAudience(options.audience ?? 'staff')
      .setExpirationTime(options.expires ?? '5m')
      .sign(options.key ?? secret);
  }

  it('accepts only an unexpired staff token signed with the staff key', async () => {
    expect((await me(await forge({}))).status).toBe(200);
    const portalKey = new TextEncoder().encode('a-separate-portal-signing-key-0123456789');
    for (const bad of [
      await forge({ audience: 'portal' }),
      await forge({ key: portalKey }),
      await forge({ audience: 'portal', key: portalKey }),
      await forge({ expires: '-1m' }),
      new UnsecuredJWT({ sub: a.adminId }).setAudience('staff').encode(),
      'not-a-token',
    ]) {
      expect((await me(bad)).status).toBe(401);
    }
  });
});

describe('password reset', () => {
  const forgot = (email: string) => t.as(a.host).post('/api/v1/auth/password/forgot').send({ email });

  it('does not reveal whether an account exists', async () => {
    const before = t.mailer.sent.length;
    const unknown = await forgot('ghost@nowhere.example');
    await t.deliverOutbox();
    expect(unknown.status).toBe(202);
    expect(t.mailer.sent.length).toBe(before);
  });

  it('uses a link once and ends existing sessions', async () => {
    const user = await t.createSignedInUser(a, ['accounts']);
    expect((await forgot(user.email)).status).toBe(202);
    await t.deliverOutbox();
    const token = t.mailer.tokenFor(user.email);
    const reset = (value: string) =>
      t.as(a.host).post('/api/v1/auth/password/reset').send({ token: value, password: 'A-brand-new-password-7' });

    expect((await reset(token)).status).toBe(204);
    expect((await reset(token)).status).toBe(400);
    expect((await me(user.token)).status).toBe(401);
    expect((await attempt(user.email, PASSWORD)).status).toBe(401);
    expect((await attempt(user.email, 'A-brand-new-password-7')).status).toBe(200);

    const admin = await connect(inject('database').adminUrl);
    const leaked = await admin.query(
      `SELECT (SELECT count(*) FROM auth_tokens WHERE token_hash = $1)::int
            + (SELECT count(*) FROM outbox WHERE payload::text LIKE '%' || $1 || '%')::int AS n`,
      [token],
    );
    expect(leaked.rows[0].n).toBe(0);
    await admin.end();
  });

  it('refuses short passwords', async () => {
    const response = await t
      .as(a.host)
      .post('/api/v1/auth/password/reset')
      .send({ token: 'x'.repeat(43), password: 'short' });
    expect(response.status).toBe(400);
  });
});
