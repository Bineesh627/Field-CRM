import { CSRF_HEADER } from '@core-field/validation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_DOMAIN, PASSWORD, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let bTaxRate: string;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('web-a');
  b = await t.createTenant('web-b');
  const rate = await t
    .as(b.host, b.adminToken)
    .create('/api/v1/tax-rates')
    .send({ name: 'B only', ratePercent: '5', isDefault: true });
  bTaxRate = rate.body.id;
});

afterAll(() => t.close());

const asA = () => t.as(a.host, a.adminToken);

describe('tenant A over HTTP', () => {
  it('cannot use its token on tenant B', async () => {
    for (const path of ['/api/v1/me', '/api/v1/users', '/api/v1/settings', '/api/v1/audit-log']) {
      expect((await t.as(b.host, a.adminToken).get(path)).status, path).toBe(401);
    }
  });

  it('cannot read or change a tenant B record by ID', async () => {
    const calls = [
      asA().get(`/api/v1/users/${b.adminId}`),
      asA().patch(`/api/v1/users/${b.adminId}`).send({ name: 'taken over' }),
      asA().put(`/api/v1/users/${b.adminId}/roles`).send({ roles: ['field_worker'] }),
      asA().post(`/api/v1/users/${b.adminId}/deactivate`),
      asA().post(`/api/v1/users/${b.adminId}/activate`),
      asA().patch(`/api/v1/tax-rates/${bTaxRate}`).send({ name: 'taken over', active: false }),
    ];
    for (const [index, call] of calls.entries()) {
      expect((await call).status, `call ${index}`).toBe(404);
    }

    const users = await t.as(b.host, b.adminToken).get('/api/v1/users');
    expect(users.body).toMatchObject([{ id: b.adminId, name: 'Admin', active: true, roles: ['tenant_admin'] }]);
    const rates = await t.as(b.host, b.adminToken).get('/api/v1/tax-rates');
    expect(rates.body).toMatchObject([{ id: bTaxRate, name: 'B only', active: true }]);
  });

  it('only ever lists its own data', async () => {
    expect((await asA().get('/api/v1/users')).body.map((u: { id: string }) => u.id)).toEqual([a.adminId]);
    expect((await asA().get('/api/v1/tax-rates')).body).toEqual([]);
    expect((await asA().get('/api/v1/settings')).body.slug).toBe(a.slug);
    const audit = await asA().get('/api/v1/audit-log?limit=100');
    expect(JSON.stringify(audit.body)).not.toContain(b.adminId);
  });

  it('cannot choose a tenant in the body, query or headers', async () => {
    const bodies = [
      asA().create('/api/v1/users').send({ tenant_id: b.id, name: 'x', email: 'x@x.example', roles: ['surveyor'] }),
      asA().create('/api/v1/tax-rates').send({ tenantId: b.id, name: 'x', ratePercent: '1' }),
      asA().patch('/api/v1/settings').send({ tenant_id: b.id, name: 'x' }),
      asA().patch('/api/v1/settings').send({ id: b.id }),
      asA().patch('/api/v1/settings').send({ slug: 'another' }),
      asA().get(`/api/v1/audit-log?tenant_id=${b.id}`),
    ];
    for (const call of bodies) expect((await call).status).toBe(400);

    const users = await asA()
      .get(`/api/v1/users?tenant_id=${b.id}`)
      .set('X-Tenant-Id', b.id)
      .set('X-Forwarded-Host', b.host);
    expect(users.body.map((u: { id: string }) => u.id)).toEqual([a.adminId]);
  });

  it('cannot sign in, refresh or accept an invitation on tenant B', async () => {
    const login = await t
      .as(b.host)
      .post('/api/v1/auth/login')
      .set(CSRF_HEADER, '1')
      .send({ email: a.adminEmail, password: PASSWORD });
    expect(login.status).toBe(401);

    const session = await t.login(a.host, a.adminEmail);
    expect((await t.refresh(b.host, session.cookie)).status).toBe(401);
    // The failed attempt elsewhere did not consume it.
    expect((await t.refresh(a.host, session.cookie)).status).toBe(200);

    const invited = await t.createUser(a, ['surveyor']);
    await t.deliverOutbox();
    const token = t.mailer.tokenFor(invited.email);
    const onB = await t.as(b.host).post('/api/v1/auth/invitation/accept').send({ token, password: PASSWORD });
    expect(onB.status).toBe(400);
    const onA = await t.as(a.host).post('/api/v1/auth/invitation/accept').send({ token, password: PASSWORD });
    expect(onA.status).toBe(204);
  });

  it('gets 404 for an unknown subdomain or the root domain', async () => {
    for (const host of [`nobody-here.${BASE_DOMAIN}`, BASE_DOMAIN, 'evil.example']) {
      expect((await t.as(host, a.adminToken).get('/api/v1/me')).status, host).toBe(404);
    }
  });
});
