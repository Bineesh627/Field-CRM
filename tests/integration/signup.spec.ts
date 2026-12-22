import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { BASE_DOMAIN, connect, PASSWORD, startApp, type TestApp } from '../support/harness.js';

let t: TestApp;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp();
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

const body = (slug: string, over: Record<string, unknown> = {}) => ({
  company: 'Cool Air',
  slug,
  adminName: 'Owner',
  email: `owner@${slug}.example`,
  password: PASSWORD,
  currency: 'KWD',
  timezone: 'Asia/Kuwait',
  ...over,
});
const signup = (payload: object) => t.as(BASE_DOMAIN).post('/api/v1/signup').send(payload);
const verify = (token: string) => t.as(BASE_DOMAIN).post('/api/v1/signup/verify').send({ token });
const tenantCount = async (slug: string) =>
  (await admin.query('SELECT count(*)::int AS n FROM tenants WHERE slug = $1', [slug])).rows[0].n;
const newSlug = () => `co-${randomUUID().slice(0, 8)}`;

describe('signup', () => {
  it('creates nothing until the email is verified, then provisions everything', async () => {
    const slug = newSlug();
    expect((await signup(body(slug))).status).toBe(202);
    expect(await tenantCount(slug)).toBe(0);

    const token = t.mailer.tokenFor(`owner@${slug}.example`);
    const verified = await verify(token);
    expect(verified.status).toBe(201);
    expect(verified.body).toEqual({ slug, loginUrl: `http://${slug}.${BASE_DOMAIN}/login` });

    const host = `${slug}.${BASE_DOMAIN}`;
    const session = await t.login(host, `owner@${slug}.example`);
    const me = await t.as(host, session.token).get('/api/v1/me');
    expect(me.body.roles).toEqual(['tenant_admin']);
    expect(me.body.roleLabels.field_worker).toBe('Technician');

    const settings = await t.as(host, session.token).get('/api/v1/settings');
    expect(settings.body).toMatchObject({
      currency: 'KWD',
      currencyDecimals: 3,
      timezone: 'Asia/Kuwait',
      roundingMode: 'half_up',
      priceIncludesTax: false,
    });

    const tenantId = me.body.tenant.id;
    const { rows: statuses } = await admin.query(
      `SELECT s.label, s.category FROM workflow_statuses s WHERE tenant_id = $1 ORDER BY position`,
      [tenantId],
    );
    expect(statuses.map((s) => s.category)).toEqual([
      'pending', 'accepted', 'en_route', 'on_site', 'in_progress', 'done', 'cancelled',
    ]);
    const { rows: types } = await admin.query(
      'SELECT name FROM job_types WHERE tenant_id = $1 ORDER BY name',
      [tenantId],
    );
    expect(types.map((r) => r.name)).toEqual(['AC installation', 'AC repair', 'AC service']);
    const forms = await admin.query('SELECT name FROM form_templates WHERE tenant_id = $1', [tenantId]);
    expect(forms.rows).toEqual([{ name: 'AC service checklist' }]);

    const audit = await t.as(host, session.token).get('/api/v1/audit-log?limit=100');
    const event = audit.body.items.find((e: { action: string }) => e.action === 'tenant.signup');
    expect(event).toMatchObject({ actorType: 'system', userId: null, entityId: tenantId });
    expect(event.changes).toEqual({ admin_user_id: me.body.user.id });

    // The link works once.
    expect((await verify(token)).status).toBe(400);
  });

  it('turns concurrent verification into one tenant', async () => {
    const slug = newSlug();
    await signup(body(slug));
    const token = t.mailer.tokenFor(`owner@${slug}.example`);
    const results = await Promise.all([verify(token), verify(token), verify(token)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.every((r) => [201, 400, 409].includes(r.status))).toBe(true);
    expect(await tenantCount(slug)).toBe(1);
  });

  it('refuses reserved, malformed and taken addresses', async () => {
    const slug = newSlug();
    await signup(body(slug));
    await verify(t.mailer.tokenFor(`owner@${slug}.example`));
    for (const bad of ['admin', 'www', 'a--b', '-abc', 'has space', slug, slug.toUpperCase()]) {
      const response = await signup(body(bad, { email: 'someone@else.example' }));
      expect(response.status, bad).toBe(409);
      expect(response.body.error.code).toBe('SLUG_TAKEN');
    }
  });

  it('validates currency, timezone, password and unknown fields', async () => {
    for (const over of [
      { currency: 'ZZZ' },
      { timezone: 'Mars/Olympus' },
      { password: 'short' },
      { email: 'not-an-email' },
      { tenant_id: randomUUID() },
    ]) {
      expect((await signup(body(newSlug(), over))).status, JSON.stringify(over)).toBe(400);
    }
  });
});
