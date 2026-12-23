/** The frontend hosted apart from the backend, on Vercel. */
import { CSRF_HEADER } from '@core-field/validation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROXY_SECRET_HEADER } from '../../api/src/kernel/frontend-proxy.js';
import { BASE_DOMAIN, PASSWORD, startApp, type TestApp, type TestTenant } from '../support/harness.js';

const SECRET = 'test-only-frontend-proxy-secret-0123456789';

let direct: TestApp;
let t: TestApp;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  // Both use one database: companies are made without the secret and used with it.
  direct = await startApp();
  a = await direct.createTenant('front');
  b = await direct.createTenant('other');
  t = await startApp({ FRONTEND_PROXY_SECRET: SECRET, TRUST_PROXY_HOPS: '2' });
});
afterAll(async () => {
  await t.close();
  await direct.close();
});

/** A call as the frontend's host forwards it: our own name as Host, the visitor's beside it. */
const forwarded = (method: 'get' | 'post', path: string, visitorHost: string, secret = SECRET) =>
  t.http()[method](path).set('Host', 'backend.example.net').set('X-Forwarded-Host', visitorHost).set(PROXY_SECRET_HEADER, secret);

const login = (tenant: TestTenant, origin = `https://${tenant.host}`) =>
  forwarded('post', '/api/v1/auth/login', tenant.host)
    .set(CSRF_HEADER, '1').set('Origin', origin).send({ email: tenant.adminEmail, password: PASSWORD });

describe('a backend behind a frontend hosted elsewhere', () => {
  it('reads the company from the host the visitor asked for', async () => {
    const session = await login(a).expect(200);
    const me = await forwarded('get', '/api/v1/me', a.host)
      .set('Authorization', `Bearer ${session.body.accessToken}`).expect(200);
    expect(me.body.tenant.id).toBe(a.id);
  });

  it('keeps companies and origins apart', async () => {
    await forwarded('get', '/api/v1/me', b.host).set('Authorization', `Bearer ${a.adminToken}`).expect(401);
    await login(a, `https://${b.host}`).expect(403);
  });

  it('answers nobody who goes around the frontend', async () => {
    await t.as(a.host, a.adminToken).get('/api/v1/me').expect(403);
    await forwarded('get', '/api/v1/me', a.host, 'a-guess').set('Authorization', `Bearer ${a.adminToken}`).expect(403);
    await t.http().post('/webhooks/whatsapp').set('Content-Type', 'application/json').send('{}').expect(403);
    await t.http().get('/health/live').expect(200);
  });

  it('ignores X-Forwarded-Host when no secret is set', async () => {
    await direct.http().post('/api/v1/auth/login').set('Host', BASE_DOMAIN).set('X-Forwarded-Host', a.host)
      .set(CSRF_HEADER, '1').send({ email: a.adminEmail, password: PASSWORD }).expect(404);
  });
});
