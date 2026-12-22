/** The reads the admin app needs: schedule fields, filters, sorting, counts. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fieldHelpers, slot } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('reads');
  b = await t.createTenant('other');
});
afterAll(() => t.close());

describe('job list', () => {
  it('carries the bookings, customer and site, and filters for a dispatch board', async () => {
    const f = fieldHelpers(t, a);
    const worker = await t.createSignedInUser(a, ['field_worker']);
    const customer = await f.customer({ name: 'Zed Towers', address: 'Office', lat: 25.2, lng: 55.3 });
    const booked = await f.job({ customerId: customer.id, ...slot(3) });
    const waiting = await f.job({ customerId: customer.id });
    await f.ok(f.keyed('post', `/api/v1/jobs/${booked.id}/assign`, { version: booked.version, userId: worker.id }));

    type Listed = { items: Array<Record<string, unknown>> };
    const all = await f.ok<Listed>(f.api().get('/api/v1/jobs?q=zed&sort=startsAt'));
    expect(all.items.map((j) => j.id)).toEqual([booked.id, waiting.id]);
    expect(all.items[0]).toMatchObject({
      customerName: 'Zed Towers',
      site: { address: 'Office', lat: 25.2, lng: 55.3 },
      assignments: [{ userId: worker.id }],
    });
    const unassigned = await f.ok<Listed>(f.api().get('/api/v1/jobs?unassigned=true&open=true'));
    expect(unassigned.items.map((j) => j.id)).toEqual([waiting.id]);

    // The worker sees the job but, limited to assigned customers, gets no site in lists.
    const mine = await t.as(a.host, worker.token).get('/api/v1/jobs').expect(200);
    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0]).not.toHaveProperty('customerName');
    expect(mine.body.items[0]).not.toHaveProperty('site');
    // Nor can they find a job by guessing the customer's name.
    const guess = await t.as(a.host, worker.token).get('/api/v1/jobs?q=zed').expect(200);
    expect(guess.body.items).toEqual([]);
  });

  it('accepts only the listed sort keys', async () => {
    const f = fieldHelpers(t, a);
    await f.ok(f.api().get('/api/v1/jobs?sort=tenant_id'), 400);
    await f.ok(f.api().get('/api/v1/customers?sort=name&order=sideways'), 400);
    for (const path of ['jobs?sort=priority', 'customers?sort=name', 'leads?sort=nextFollowUpAt', 'assets?sort=code']) {
      await f.ok(f.api().get(`/api/v1/${path}`));
    }
  });
});

describe('dashboard', () => {
  it('counts one company only, and only what the caller may see', async () => {
    const f = fieldHelpers(t, b);
    await f.job(slot(4));
    await f.job();
    const summary = await f.ok<Record<string, unknown>>(f.api().get('/api/v1/dashboard'));
    expect(summary.jobs).toMatchObject({ open: 2, unassigned: 2, byCategory: { pending: 2 } });
    expect(summary.customers).toEqual({ active: 2 });

    const worker = await t.createSignedInUser(b, ['field_worker']);
    const limited = await t.as(b.host, worker.token).get('/api/v1/dashboard').expect(200);
    expect(limited.body).toEqual({});
  });
});

describe('me and audit', () => {
  it('tells the app the company time zone and filters the audit log', async () => {
    const f = fieldHelpers(t, a);
    const me = await f.ok<Record<string, unknown>>(f.api().get('/api/v1/me'));
    expect(me.tenant).toMatchObject({ timezone: 'Asia/Dubai', currency: 'AED', currencyDecimals: 2 });
    const page = await f.ok<{ items: Array<{ action: string; entity: string }> }>(
      f.api().get(`/api/v1/audit-log?entity=customer&action=customer.&userId=${a.adminId}`),
    );
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((e) => e.entity === 'customer' && e.action.startsWith('customer.'))).toBe(true);
  });
});
