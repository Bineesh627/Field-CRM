/** The customer portal from the customer's side and the office's, end to end over HTTP. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { QuotationDetail } from '@core-field/shared-types';
import { commercialHelpers, day as calendarDay } from '../support/commercial.js';
import { fieldHelpers, type Job, slot } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { exchange, issueLink, portalClient, seedInvoice, signIn } from '../support/portal.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let technician: { id: string };
let day = 2;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('pjourney');
  f = fieldHelpers(t, a);
  technician = await t.createSignedInUser(a, ['field_worker']);
});
afterAll(() => t.close());

const staff = () => t.as(a.host, a.adminToken);

/** A new customer, signed in to the portal with a link staff copied. */
async function newCustomer(email?: string) {
  const customer = await f.customer(email ? { email } : {});
  const link = await issueLink(t, a, customer.id);
  const cookie = await signIn(t, a.host, link.token);
  return { id: customer.id, link, cookie, portal: portalClient(t, a.host, cookie) };
}

async function assignedJob(customerId: string, description = 'AC not cooling') {
  const job = await f.job({ customerId, description, ...slot((day += 1)) });
  return f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: technician.id }));
}

const extraWork = (jobId: string, description: string, amount: string) =>
  f.ok<{ id: string; version: number }>(
    f.keyed('post', `/api/v1/jobs/${jobId}/extra-work`, { description, amount }), 201,
  );

describe('approving work from a magic link', () => {
  it('needs no password, account or staff token', async () => {
    const customer = await f.customer();
    const job = await assignedJob(customer.id);
    const extra = await extraWork(job.id, 'Replace the capacitor', '175.50');

    // Everything from here uses only what is in the link.
    const link = await issueLink(t, a, customer.id);
    expect(link.url).toMatch(new RegExp(`^http://${a.host.replace(/\./g, '\\.')}(:\\d+)?/portal/#token=`));
    const portal = portalClient(t, a.host, await signIn(t, a.host, link.token));

    const waiting = await portal.get('/extra-work');
    expect(waiting.body).toMatchObject([
      { id: extra.id, amount: '175.500', description: 'Replace the capacitor', status: 'pending', canDecide: true },
    ]);
    const key = randomUUID();
    const approved = await portal.write(`/extra-work/${extra.id}/approve`, { version: waiting.body[0].version }, key);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.status).toBe('approved');

    // The same tap again is the same decision, not a second one.
    const replay = await portal.write(`/extra-work/${extra.id}/approve`, { version: waiting.body[0].version }, key);
    expect([replay.status, replay.headers['idempotent-replay']]).toEqual([200, 'true']);

    const seenByStaff = await staff().get(`/api/v1/jobs/${job.id}/extra-work`);
    expect(seenByStaff.body).toMatchObject([{ status: 'approved', decidedBy: null, decidedVia: 'portal' }]);
    const after = await portal.get('/extra-work');
    expect(after.body[0]).toMatchObject({ status: 'approved', decidedByYou: true, canDecide: false });

    const audit = await staff().get('/api/v1/audit-log?limit=100');
    const decisions = audit.body.items.filter((e: { action: string }) => e.action === 'extra_work.approved');
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ actorType: 'customer', userId: null, entityId: extra.id });

    const events = await staff().get(`/api/v1/jobs/${job.id}/events`);
    const decided = events.body.items.find((e: { kind: string }) => e.kind === 'extra_work_decided');
    expect(decided).toMatchObject({ actorId: null, data: { by: 'customer', decision: 'approved' } });
  });

  it('lets only the first decision stand, whoever makes it', async () => {
    const c = await newCustomer();
    const job = await assignedJob(c.id);
    const first = await extraWork(job.id, 'First', '10');
    const second = await extraWork(job.id, 'Second', '20');

    expect((await c.portal.write(`/extra-work/${first.id}/reject`, { version: first.version, note: 'Too dear' })).status).toBe(200);
    const late = await f.keyed('post', `/api/v1/extra-work/${first.id}/approve`, { version: first.version + 1 });
    expect(late.body.error.code).toBe('ALREADY_DECIDED');

    await f.ok(f.keyed('post', `/api/v1/extra-work/${second.id}/approve`, { version: second.version }));
    const tooLate = await c.portal.write(`/extra-work/${second.id}/reject`, { version: second.version + 1 });
    expect(tooLate.body.error.code).toBe('ALREADY_DECIDED');
    const stale = await c.portal.write(`/extra-work/${second.id}/reject`, { version: second.version });
    expect(stale.status).toBe(409);
  });

  it('refuses a write without an idempotency key', async () => {
    const c = await newCustomer();
    const job = await assignedJob(c.id);
    const extra = await extraWork(job.id, 'Part', '10');
    const response = await c.portal.post(`/extra-work/${extra.id}/approve`).send({ version: extra.version });
    expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });
});

describe('a link sent by email', () => {
  it('is made by the worker when it sends, and works once delivered', async () => {
    const email = `mail-${randomUUID().slice(0, 8)}@customer.example`;
    const customer = await f.customer({ email });
    const sent = await staff().post(`/api/v1/customers/${customer.id}/portal-links`).send({ delivery: 'email' });
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ sentTo: email });
    expect(sent.body).not.toHaveProperty('url');

    await t.deliverOutbox();
    const response = await exchange(t, a.host, t.mailer.tokenFor(email));
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const listed = await staff().get(`/api/v1/customers/${customer.id}/portal-links`);
    expect(listed.body[0]).toMatchObject({ state: 'active', sentTo: email });
    expect(listed.body[0].lastUsedAt).not.toBeNull();
  });

  it('is not sent for a link revoked before the worker got to it', async () => {
    const email = `gone-${randomUUID().slice(0, 8)}@customer.example`;
    const customer = await f.customer({ email });
    const sent = await staff().post(`/api/v1/customers/${customer.id}/portal-links`).send({ delivery: 'email' });
    await staff().post(`/api/v1/portal-links/${sent.body.id}/revoke`);
    await t.deliverOutbox();
    expect(t.mailer.sent.filter((m) => m.to === email)).toEqual([]);
  });

  it('needs an address to send to', async () => {
    const customer = await f.customer();
    const response = await staff().post(`/api/v1/customers/${customer.id}/portal-links`).send({ delivery: 'email' });
    expect(response.body.error.code).toBe('CUSTOMER_HAS_NO_EMAIL');
  });

  it('is given out only by those who may manage portal access', async () => {
    const customer = await f.customer();
    const dispatcher = await t.createSignedInUser(a, ['dispatcher']);
    const response = await t.as(a.host, dispatcher.token)
      .post(`/api/v1/customers/${customer.id}/portal-links`).send({ delivery: 'copy' });
    expect(response.status).toBe(403);
  });
});

describe('job status, progress and the work report', () => {
  it('shows where a job is, without what the office wrote for itself', async () => {
    const c = await newCustomer();
    let job = await assignedJob(c.id, 'Leaking unit');
    job = await f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/exceptions`, {
      version: job.version, exception: 'on_hold', reason: 'SECRET supplier is unreliable',
    }));

    const detail = await c.portal.get(`/jobs/${job.id}`);
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body).toMatchObject({ description: 'Leaking unit', exception: 'on_hold', technicians: ['field_worker'] });
    const kinds = detail.body.timeline.map((e: { kind: string }) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['created', 'assigned', 'exception_raised']));
    expect(JSON.stringify(detail.body)).not.toMatch(/SECRET|@|password|storage/i);

    // There is no report until the work is done.
    expect((await c.portal.get(`/jobs/${job.id}/report`)).status).toBe(404);
  });

  it('gives the report and its photos once the job is finished', async () => {
    const c = await newCustomer();
    const job = await assignedJob(c.id);
    await f.finish(job.id);

    const report = await c.portal.get(`/jobs/${job.id}/report`);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body.job.status.category).toBe('done');
    expect(report.body.answers).toContainEqual(expect.objectContaining({ value: 'Cleaned' }));
    expect(report.body.files.map((x: { kind: string }) => x.kind).sort()).toEqual(['after', 'before', 'signature']);
    expect(JSON.stringify(report.body)).not.toMatch(/storageKey|storage_key/);

    const photo = await c.portal.get(`/jobs/${job.id}/files/${report.body.files[0].id}`);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toBe('image/jpeg');
    expect(photo.headers['x-content-type-options']).toBe('nosniff');

    const history = await c.portal.get('/jobs?state=past');
    expect(history.body.items.map((x: { id: string }) => x.id)).toEqual([job.id]);
    expect((await c.portal.get('/jobs?state=active')).body.items).toEqual([]);
  });
});

describe('invoices and payments', () => {
  it('shows issued invoices with what has been paid, worked out by the server', async () => {
    const c = await newCustomer();
    const make = (number: number, extra: object) =>
      seedInvoice(a, { customerId: c.id, number, total: 100, ...extra });
    const unpaid = await make(901, {});
    const part = await make(902, { paid: 40 });
    const paid = await make(903, { paid: 100 });
    const overdue = await make(904, { dueOn: '2020-01-01' });
    const draft = await make(905, { issued: false });

    const list = await c.portal.get('/invoices');
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    const byId = Object.fromEntries(list.body.items.map((i: { id: string }) => [i.id, i]));
    expect(byId[unpaid]).toMatchObject({ state: 'unpaid', paid: '0.000', balance: '100.000' });
    expect(byId[part]).toMatchObject({ state: 'part_paid', paid: '40.000', balance: '60.000' });
    expect(byId[paid]).toMatchObject({ state: 'paid', balance: '0.000' });
    expect(byId[overdue]).toMatchObject({ state: 'overdue' });
    expect(byId[draft]).toBeUndefined();
    expect((await c.portal.get(`/invoices/${draft}`)).status).toBe(404);

    const one = await c.portal.get(`/invoices/${part}`);
    expect(one.body).toMatchObject({ payments: [{ amount: '40.000', method: 'cash' }], lines: [{ description: 'Service' }] });
  });
});

describe('quotations', () => {
  const office = () => commercialHelpers(t, a);
  async function sent(customerId: string, body: object = {}) {
    const quote = await office().quotation(customerId, [{ description: 'New compressor', quantity: '2', unitPrice: '150' }], body);
    return office().post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
  }

  it('are approved once by the customer, and only as they were sent', async () => {
    const c = await newCustomer();
    const hidden = await office().quotation(c.id, [{ description: 'Still being written' }]);
    const first = await sent(c.id);
    const list = await c.portal.get('/quotations');
    expect(list.body.items).toMatchObject([{ id: first.id, status: 'sent', total: '300.000', canDecide: true }]);
    expect((await c.portal.get(`/quotations/${hidden.id}`)).status).toBe(404);
    const seen = (await c.portal.get(`/quotations/${first.id}`)).body;
    expect(seen).toMatchObject({ revision: 1, lines: [{ description: 'New compressor', quantity: '2.000', net: '300.000' }] });

    // The office changes the offer while the customer is reading it.
    const revised = await office().post<QuotationDetail>(`/api/v1/quotations/${first.id}/revise`, { version: first.version });
    expect((await c.portal.write(`/quotations/${first.id}/approve`, { version: seen.version })).status).not.toBe(200);
    // A new offer needs a new date, so that an old one is never extended by accident.
    expect(revised.revisions[0]!.validUntil).toBeNull();
    const dated = await office().ok<QuotationDetail>(staff().patch(`/api/v1/quotations/${first.id}`)
      .send({ version: revised.version, validUntil: calendarDay(5), lines: [office().line({ description: 'New compressor', quantity: '2', unitPrice: '150' })] }));
    await office().post(`/api/v1/quotations/${first.id}/send`, { version: dated.version });
    expect((await c.portal.write(`/quotations/${first.id}/approve`, { version: seen.version })).body.error.code).toBe('VERSION_CONFLICT');

    const { version } = (await c.portal.get(`/quotations/${first.id}`)).body;
    const key = randomUUID();
    const answers = [
      await c.portal.write(`/quotations/${first.id}/approve`, { version }, key),
      await c.portal.write(`/quotations/${first.id}/approve`, { version }, key),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect(answers[0]!.body).toMatchObject({ status: 'approved', decidedByYou: true, canDecide: false, revision: 2 });
    const late = await c.portal.write(`/quotations/${first.id}/reject`, { version: answers[0]!.body.version });
    expect(late.body.error.code).toBe('ALREADY_DECIDED');

    const staffView = await office().ok<QuotationDetail>(staff().get(`/api/v1/quotations/${first.id}`));
    expect(staffView.revisions[0]).toMatchObject({ status: 'approved', decidedBy: 'customer' });
    const audit = await staff().get('/api/v1/audit-log?limit=100');
    const decisions = audit.body.items.filter((e: { entityId: string; action: string }) => e.entityId === first.id && e.action.endsWith('approved'));
    expect(decisions).toMatchObject([{ actorType: 'customer', userId: null }]);

    // What the customer agreed to is what the invoice says.
    const draft = await office().post<{ id: string; version: number; total: string }>('/api/v1/invoices', { quotationId: first.id, dueOn: calendarDay(9) }, 201);
    expect(draft.total).toBe('300.000');
    expect((await c.portal.get(`/invoices/${draft.id}`)).status).toBe(404);
    await office().issue(draft);
    expect((await c.portal.get(`/invoices/${draft.id}`)).body).toMatchObject({
      total: '300.000', balance: '300.000', lines: [{ description: 'New compressor', gross: '300.000' }],
    });
  });

  it('can be rejected, and contracts can be seen', async () => {
    const c = await newCustomer();
    const quote = await sent(c.id);
    const { version } = (await c.portal.get(`/quotations/${quote.id}`)).body;
    expect((await c.portal.write(`/quotations/${quote.id}/reject`, { version })).body).toMatchObject({ status: 'rejected' });
    const contract = await office().contract(c.id, { visitsTotal: 4 });
    expect((await c.portal.get('/contracts')).body).toMatchObject([{ id: contract.id, visitsTotal: 4, visitsUsed: 0, state: 'active' }]);
  });
});

describe('service and renewal requests', () => {
  it('reaches the office, and the office’s answer reaches the customer', async () => {
    const c = await newCustomer();
    const made = await c.portal.write('/requests', {
      category: 'renewal', subject: ' Renew the contract ', description: 'Same terms please', preferredOn: '2027-06-01',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body).toMatchObject({ category: 'renewal', subject: 'Renew the contract', status: 'open', response: null });

    const inbox = await staff().get('/api/v1/service-requests?status=open&limit=100');
    const item = inbox.body.items.find((x: { id: string }) => x.id === made.body.id);
    expect(item).toMatchObject({ customerId: c.id, preferredOn: '2027-06-01' });

    const change = (body: object) => staff().patch(`/api/v1/service-requests/${item.id}`).send(body);
    const started = await change({ version: item.version, status: 'in_progress', response: 'We will call you.' });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect((await c.portal.get('/requests')).body.items[0]).toMatchObject({ status: 'in_progress', response: 'We will call you.' });

    expect((await change({ version: item.version, status: 'closed' })).body.error.code).toBe('VERSION_CONFLICT');
    const closed = await change({ version: started.body.version, status: 'closed' });
    expect(closed.body.status).toBe('closed');
    const reopened = await change({ version: closed.body.version, status: 'in_progress' });
    expect(reopened.body.error.code).toBe('REQUEST_TRANSITION_NOT_ALLOWED');
  });

  it('checks what a request points at, and how many one customer sends', async () => {
    const c = await newCustomer();
    const body = { category: 'service', subject: 's', description: 'd' };
    expect((await c.portal.write('/requests', { ...body, jobId: randomUUID() })).status).toBe(404);
    expect((await c.portal.write('/requests', { ...body, subject: '   ' })).status).toBe(400);
    expect((await c.portal.write('/requests', { ...body, category: 'refund' })).status).toBe(400);

    const d = await newCustomer();
    for (let i = 0; i < 10; i++) expect((await d.portal.write('/requests', body)).status).toBe(201);
    expect((await d.portal.write('/requests', body)).status).toBe(429);
  });
});

describe('feedback', () => {
  it('is taken once, for finished work, and the office sees it', async () => {
    const c = await newCustomer();
    const job = await assignedJob(c.id);
    const early = await c.portal.write(`/jobs/${job.id}/feedback`, { rating: 5 });
    expect(early.body.error.code).toBe('JOB_NOT_FINISHED');
    await f.finish(job.id);

    expect((await c.portal.write(`/jobs/${job.id}/feedback`, { rating: 6 })).status).toBe(400);
    const given = await c.portal.write(`/jobs/${job.id}/feedback`, { rating: 4, comment: 'Quick and tidy' });
    expect(given.status, JSON.stringify(given.body)).toBe(201);
    expect((await c.portal.write(`/jobs/${job.id}/feedback`, { rating: 1 })).body.error.code).toBe('FEEDBACK_EXISTS');

    expect((await c.portal.get(`/jobs/${job.id}`)).body.feedback).toMatchObject({ rating: 4, comment: 'Quick and tidy' });
    const office = await staff().get(`/api/v1/jobs/${job.id}/feedback`);
    expect(office.body.feedback).toMatchObject({ rating: 4 });
  });
});

describe('the sign-in itself', () => {
  it('limits guessing from one address', async () => {
    const other = await t.createTenant('plimit');
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await exchange(t, other.host, `x${randomUUID()}`)).status);
    expect(statuses.slice(0, 30).every((s) => s === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it('signs a customer out', async () => {
    const c = await newCustomer();
    const me = await c.portal.get('/session');
    expect(me.body).toMatchObject({ companyName: `${a.slug} company`, currency: 'AED', timezone: 'Asia/Dubai' });
    expect((await c.portal.delete('/session')).status).toBe(204);
    expect((await c.portal.get('/session')).status).toBe(401);
  });
});
