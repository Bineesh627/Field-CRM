/** The reads the admin app needs: schedule fields, filters, sorting, counts. */
import type { DashboardSummary } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fieldHelpers, slot } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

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

describe('dashboard figures', () => {
  const HOUR = 3_600_000;
  /** A moment `hours` after midnight today in Dubai, which is always four hours ahead of UTC. */
  const fromMidnight = (hours: number) => {
    const day = new Date(Date.now() + 4 * HOUR).toISOString().slice(0, 10);
    return new Date(Date.parse(`${day}T00:00:00+04:00`) + hours * HOUR).toISOString();
  };
  const at = (hours: number) => ({ startsAt: fromMidnight(hours), endsAt: fromMidnight(hours + 1 / 60) });

  it('counts today, overdue, completed this week, exceptions and follow-ups as seeded', async () => {
    const c = await t.createTenant('figures');
    const f = fieldHelpers(t, c);
    const { status } = await f.setup();
    const worker = await t.createSignedInUser(c, ['field_worker']);

    // Either side of the company's midnight, which is not the server's.
    await f.job(at(-0.5)); // yesterday: overdue
    const early = await f.job(at(0)); // today
    await f.job(at(23.5)); // today, late
    await f.job(at(24.5)); // tomorrow

    const cancelled = await f.job(at(0));
    await f.ok(f.move(cancelled.id, cancelled.version, status['cancelled']!.id, { reason: 'Called off' }));
    await f.ok(f.keyed('post', `/api/v1/jobs/${early.id}/exceptions`,
      { version: early.version, exception: 'on_hold', reason: 'Waiting for a part' }));

    // Two finished jobs, one of them then dated to before this week.
    const finished: string[] = [];
    for (const day of [40, 41]) {
      const job = await f.job(at(day * 24));
      await f.ok(f.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: worker.id }));
      await f.finish(job.id);
      finished.push(job.id);
    }
    const owner = await connect(inject('database').adminUrl);
    try {
      await owner.query(`UPDATE jobs SET actual_started_at = now() - interval '9 days',
        actual_completed_at = now() - interval '8 days' WHERE id = $1`, [finished[1]]);
    } finally {
      await owner.end();
    }

    const lead = async (followUpHours: number | null, lost = false) => {
      let row = await f.ok<{ id: string; version: number }>(
        f.api().create('/api/v1/leads').send({ name: `Caller ${followUpHours}`, phone: '0501234567' }), 201);
      if (followUpHours !== null) {
        row = await f.ok(f.api().put(`/api/v1/leads/${row.id}/follow-up`)
          .send({ version: row.version, at: new Date(Date.now() + followUpHours * HOUR).toISOString() }));
      }
      if (lost) {
        await f.ok(f.api().patch(`/api/v1/leads/${row.id}`)
          .send({ version: row.version, status: 'lost', lostReason: 'Too far' }));
      }
    };
    await lead(-2); // due
    await lead(48); // later
    await lead(-2, true); // lost, so not chased
    await lead(null);

    const summary = await f.ok<DashboardSummary>(f.api().get('/api/v1/dashboard'));
    expect(summary.jobs).toMatchObject({
      today: 2, open: 4, completedThisWeek: 1, exceptions: 1,
      byCategory: { pending: 4, done: 2, cancelled: 1 },
    });
    // Right after midnight only yesterday's is overdue; late in the evening today's 23:30 is as well.
    expect(summary.jobs!.overdue).toBe([-0.5, 0, 23.5].filter((hour) => Date.parse(at(hour).endsAt) < Date.now()).length);
    expect(summary.leads!.followUpsDue).toBe(1);
    expect(Object.values(summary.leads!.byStatus).reduce((sum, n) => sum + n, 0)).toBe(4);
    expect(summary.leads!.byStatus.lost).toBe(1);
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
