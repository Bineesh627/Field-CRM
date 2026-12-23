import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fieldHelpers, slot } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('crm');
  f = fieldHelpers(t, a);
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

const count = async (table: string, where = 'true') =>
  (await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1 AND ${where}`, [a.id])).rows[0].n as number;

const lead = (body: object = {}) =>
  f.ok<{ id: string; version: number; status: string }>(
    f.api().create('/api/v1/leads').send({ name: `Lead ${randomUUID().slice(0, 8)}`, ...body }),
    201,
  );

const convert = (id: string, body: object, key: string = randomUUID()) =>
  f.keyed('post', `/api/v1/leads/${id}/convert`, body, key);

const phone = () => `+9715${Math.floor(Math.random() * 1e8).toString().padStart(8, '0')}`;

describe('customers, locations, contacts and assets', () => {
  it('warns about a matching phone or email and creates only when told to', async () => {
    const number = phone();
    const first = await f.customer({ name: 'Aisha', phone: number, email: 'Aisha@Example.com' });

    for (const body of [{ phone: `${number.slice(0, 4)} ${number.slice(4)}` }, { email: 'aisha@example.com' }]) {
      const again = await f.api().create('/api/v1/customers').send({ name: 'Someone', ...body });
      expect(again.status).toBe(409);
      expect(again.body.error).toMatchObject({ code: 'DUPLICATE_CUSTOMER', details: { matches: [{ id: first.id }] } });
    }
    await f.customer({ name: 'Aisha again', phone: number, allowDuplicate: true });
  });

  it('lets only one of two parallel creates through for the same phone', async () => {
    const number = phone();
    const results = await Promise.all(
      [1, 2].map(() => f.api().create('/api/v1/customers').send({ name: 'Twin', phone: number })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('keeps contacts, locations and assets under their customer', async () => {
    const one = await f.customer();
    const two = await f.customer();
    await f.ok(f.api().create(`/api/v1/customers/${one.id}/contacts`).send({ name: 'Site manager' }), 201);
    const location = await f.ok<{ id: string }>(
      f.api().create(`/api/v1/customers/${one.id}/locations`).send({ label: 'Villa', address: 'Street 1' }),
      201,
    );
    const locationId = location.id;

    const asset = await f.ok<{ id: string; code: string }>(
      f.api().create('/api/v1/assets').send({ customerId: one.id, locationId, name: 'Split AC', attributes: { tons: 2 } }),
      201,
    );
    expect(asset.code).toMatch(/^AST-\d{6}$/);
    await f.ok(f.api().create('/api/v1/assets').send({ customerId: two.id, locationId, name: 'Wrong site' }), 400);

    const { jobTypeId } = await f.setup();
    const wrong = await f.api().create('/api/v1/jobs').send({ customerId: two.id, jobTypeId, assetId: asset.id });
    expect(wrong.body.error.code).toBe('ASSET_CUSTOMER_MISMATCH');
  });

  it('refuses a stale customer edit', async () => {
    const customer = await f.customer();
    await f.ok(f.api().patch(`/api/v1/customers/${customer.id}`).send({ version: customer.version, name: 'New' }));
    const stale = await f.api().patch(`/api/v1/customers/${customer.id}`).send({ version: customer.version, name: 'Old' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });
});

describe('leads', () => {
  it('records assignment, follow-up and calls on an append-only timeline', async () => {
    const sales = await t.createSignedInUser(a, ['sales_support']);
    const keeper = await t.createSignedInUser(a, ['storekeeper']);
    let current = await lead({ phone: phone() });

    const refused = await f.api().put(`/api/v1/leads/${current.id}/assignee`)
      .send({ version: current.version, userId: keeper.id });
    expect(refused.body.error.code).toBe('USER_NOT_ELIGIBLE');

    current = await f.ok(f.api().put(`/api/v1/leads/${current.id}/assignee`)
      .send({ version: current.version, userId: sales.id }));
    const called = await f.ok<{ lead: typeof current }>(
      f.api().create(`/api/v1/leads/${current.id}/activities`).send({ type: 'called', note: 'No answer' }),
      201,
    );
    expect(called.lead.status).toBe('called');
    current = await f.ok(f.api().put(`/api/v1/leads/${current.id}/follow-up`)
      .send({ version: called.lead.version, at: '2027-02-01T10:00:00+04:00' }));
    expect(current.status).toBe('follow_up');

    const timeline = await f.ok<{ items: Array<{ type: string }> }>(
      f.api().get(`/api/v1/leads/${current.id}/activities`),
    );
    expect(timeline.items.map((i) => i.type).sort()).toEqual(['assigned', 'called', 'created', 'follow_up_scheduled']);
  });

  it('needs a reason to be lost, and a lost lead cannot be converted until reopened', async () => {
    let current = await lead();
    await f.ok(f.api().patch(`/api/v1/leads/${current.id}`).send({ version: current.version, status: 'lost' }), 400);
    current = await f.ok(f.api().patch(`/api/v1/leads/${current.id}`)
      .send({ version: current.version, status: 'lost', lostReason: 'Too expensive' }));
    const refused = await convert(current.id, { version: current.version });
    expect(refused.body.error.code).toBe('LEAD_LOST');
    current = await f.ok(f.api().patch(`/api/v1/leads/${current.id}`).send({ version: current.version, status: 'new' }));
    await f.ok(convert(current.id, { version: current.version }));
  });

  it('cannot be marked converted by editing it', async () => {
    const current = await lead();
    await f.ok(f.api().patch(`/api/v1/leads/${current.id}`).send({ version: current.version, status: 'converted' }), 400);
  });
});

describe('lead conversion', () => {
  it('creates the customer and the job together and records it once', async () => {
    const { jobTypeId } = await f.setup();
    const current = await lead({ name: 'Omar', phone: phone() });
    const result = await f.ok<{ customerId: string; jobId: string; lead: { status: string } }>(
      convert(current.id, { version: current.version, job: { jobTypeId, ...slot(3) } }),
    );
    expect(result.lead.status).toBe('converted');
    const job = await f.getJob(result.jobId);
    expect(job.customerId).toBe(result.customerId);
    expect(job.status.category).toBe('pending');
    expect(await count('lead_activities', `lead_id = '${current.id}' AND activity_type = 'converted'`)).toBe(1);
    expect(await count('audit_log', `action = 'lead.converted' AND entity_id = '${current.id}'`)).toBe(1);
  });

  it('replays the same response to a retry without creating anything', async () => {
    const current = await lead({ phone: phone() });
    const key = randomUUID();
    const first = await f.ok<{ customerId: string }>(convert(current.id, { version: current.version }, key));
    const customers = await count('customers');

    const retry = await convert(current.id, { version: current.version }, key);
    expect(retry.status).toBe(200);
    expect(retry.headers['idempotent-replay']).toBe('true');
    expect(retry.body.customerId).toBe(first.customerId);
    expect(await count('customers')).toBe(customers);
  });

  it('tells a later attempt with a new key which customer it became', async () => {
    const current = await lead({ phone: phone() });
    const first = await f.ok<{ customerId: string }>(convert(current.id, { version: current.version }));
    const second = await convert(current.id, { version: current.version });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({ code: 'LEAD_ALREADY_CONVERTED', details: { customer_id: first.customerId } });
  });

  it('creates exactly one customer when several people convert at once', async () => {
    const current = await lead({ phone: phone() });
    const customers = await count('customers');
    const results = await Promise.all([1, 2, 3, 4].map(() => convert(current.id, { version: current.version })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409, 409]);
    expect(await count('customers')).toBe(customers + 1);
  });

  it('stops at a matching customer until the user reuses it or insists', async () => {
    const number = phone();
    const existing = await f.customer({ phone: number });
    const one = await lead({ phone: number });
    const blocked = await convert(one.id, { version: one.version });
    expect(blocked.body.error).toMatchObject({ code: 'DUPLICATE_CUSTOMER', details: { matches: [{ id: existing.id }] } });

    const customers = await count('customers');
    const reused = await f.ok<{ customerId: string }>(
      convert(one.id, { version: one.version, customerId: existing.id }),
    );
    expect(reused.customerId).toBe(existing.id);
    expect(await count('customers')).toBe(customers);

    const two = await lead({ phone: number });
    const separate = await f.ok<{ customerId: string }>(convert(two.id, { version: two.version, createNew: true }));
    expect(separate.customerId).not.toBe(existing.id);
  });

  it('keeps one customer when two leads for one person convert at once', async () => {
    const number = phone();
    const leads = [await lead({ phone: number }), await lead({ phone: number })];
    const results = await Promise.all(leads.map((l) => convert(l.id, { version: l.version })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count('customers', `phone = '${number}'`)).toBe(1);
  });

  it('changes nothing when any part fails', async () => {
    const number = phone();
    const current = await lead({ phone: number });
    const failed = await convert(current.id, { version: current.version, job: { jobTypeId: randomUUID() } });
    expect(failed.status).toBe(404);
    expect(await count('customers', `phone = '${number}'`)).toBe(0);
    const after = await f.ok<{ status: string; version: number }>(f.api().get(`/api/v1/leads/${current.id}`));
    expect(after).toMatchObject({ status: 'new', version: current.version });
  });

  it('lets sales support convert a lead and book the job', async () => {
    const sales = await t.createSignedInUser(a, ['sales_support']);
    const { jobTypeId } = await f.setup();
    const current = await lead({ phone: phone() });
    const mine = fieldHelpers(t, a, sales.token);
    const result = await mine.ok<{ jobId: string }>(
      mine.keyed('post', `/api/v1/leads/${current.id}/convert`, { version: current.version, job: { jobTypeId } }),
    );
    expect(result.jobId).toBeTruthy();
  });
});
