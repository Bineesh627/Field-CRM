import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('manage');
});
afterAll(() => t.close());

const asAdmin = () => t.as(a.host, a.adminToken);
const auditActions = async () =>
  (await asAdmin().get('/api/v1/audit-log?limit=100')).body.items as Array<{
    action: string;
    actorType: string;
    userId: string | null;
    changes: Record<string, unknown>;
    requestId: string;
  }>;

describe('settings', () => {
  it('updates currency and rounding settings and audits what changed', async () => {
    const response = await asAdmin()
      .patch('/api/v1/settings')
      .set('X-Request-Id', 'settings-change-1')
      .send({ currency: 'BHD', currencyDecimals: 3, cashIncrement: '0.05', priceIncludesTax: true });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ currency: 'BHD', currencyDecimals: 3, cashIncrement: '0.050' });

    const event = (await auditActions()).find((e) => e.action === 'tenant.settings_updated')!;
    expect(event).toMatchObject({ actorType: 'user', userId: a.adminId, requestId: 'settings-change-1' });
    expect(event.changes).toMatchObject({ before: { currency: 'AED' }, after: { currency: 'BHD' } });
  });

  it('rejects invalid values', async () => {
    for (const body of [{ currencyDecimals: 4 }, { currency: 'usd' }, { name: null }, { cashIncrement: -1 }]) {
      expect((await asAdmin().patch('/api/v1/settings').send(body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('tax rates', () => {
  it('keeps exactly one active default, even under parallel requests', async () => {
    const results = await Promise.all(
      ['A', 'B', 'C', 'D'].map((name) =>
        asAdmin().create('/api/v1/tax-rates').send({ name, ratePercent: '5', isDefault: true }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const rates = (await asAdmin().get('/api/v1/tax-rates')).body as Array<{ id: string; isDefault: boolean }>;
    expect(rates.filter((r) => r.isDefault)).toHaveLength(1);

    const current = rates.find((r) => r.isDefault)!;
    const off = await asAdmin().patch(`/api/v1/tax-rates/${current.id}`).send({ active: false });
    expect(off.body).toMatchObject({ active: false, isDefault: false });
    const bad = await asAdmin().patch(`/api/v1/tax-rates/${current.id}`).send({ isDefault: true });
    expect(bad.status).toBe(400);
  });
});

describe('role labels', () => {
  it('overrides a label and falls back to the default', async () => {
    const set = await asAdmin().put('/api/v1/role-labels').send({ role: 'field_worker', label: 'Washer' });
    expect(set.body.find((l: { role: string }) => l.role === 'field_worker')).toMatchObject({
      label: 'Washer',
      isDefault: false,
    });
    const reset = await asAdmin().put('/api/v1/role-labels').send({ role: 'field_worker', label: null });
    expect(reset.body.find((l: { role: string }) => l.role === 'field_worker')).toMatchObject({
      label: 'Field Worker',
      isDefault: true,
    });
    const customer = await asAdmin().put('/api/v1/role-labels').send({ role: 'customer', label: 'Client' });
    expect(customer.status).toBe(200);
  });
});

describe('the last administrator', () => {
  const demote = (token: string, id: string) =>
    t.as(a.host, token).put(`/api/v1/users/${id}/roles`).send({ roles: ['supervisor'] });

  it('cannot be demoted or deactivated', async () => {
    for (const response of [
      await demote(a.adminToken, a.adminId),
      await asAdmin().post(`/api/v1/users/${a.adminId}/deactivate`),
    ]) {
      expect(response.status).toBe(409);
      expect(response.body.error.code).toBe('LAST_ADMIN_PROTECTED');
    }
  });

  it('is not replaced by an administrator who has not accepted the invitation', async () => {
    await t.createUser(a, ['tenant_admin']);
    expect((await demote(a.adminToken, a.adminId)).status).toBe(409);
  });

  it('survives two administrators demoting each other at once', async () => {
    const second = await t.createSignedInUser(a, ['tenant_admin']);
    const results = await Promise.all([
      demote(a.adminToken, second.id),
      demote(second.token, a.adminId),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    // The loser is stopped by the rule, or by having just lost the permission.
    expect([403, 409]).toContain(statuses[1]);

    const survivor = results[0].status === 200 ? a.adminToken : second.token;
    const users = await t.as(a.host, survivor).get('/api/v1/users');
    const admins = users.body.filter(
      (u: { roles: string[]; active: boolean; invited: boolean }) =>
        u.roles.includes('tenant_admin') && u.active && !u.invited,
    );
    expect(admins).toHaveLength(1);
  });
});

describe('errors', () => {
  it('use one envelope and leak nothing', async () => {
    const response = await t
      .as(a.host)
      .post('/api/v1/auth/password/forgot')
      .set('Content-Type', 'application/json')
      .send('{not json');
    expect(response.status).toBe(400);
    expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message', 'request_id']);
    expect(response.text).not.toMatch(/at |SyntaxError|node_modules/);
  });

  it('report health without detail', async () => {
    expect((await t.as('localhost').get('/health/live')).body).toEqual({ status: 'ok' });
    expect((await t.as('localhost').get('/health/ready')).body).toEqual({ status: 'ok' });
  });
});
