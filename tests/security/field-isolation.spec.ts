import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digest, FILES, fieldHelpers, type Job, type Setup, slot } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let fa: ReturnType<typeof fieldHelpers>;
let fb: ReturnType<typeof fieldHelpers>;
let bs: Setup;
let theirs: {
  customer: string; asset: string; lead: string; job: string; attachment: string; extra: string;
  importId: string; technician: string;
};

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('fld-a');
  b = await t.createTenant('fld-b');
  fa = fieldHelpers(t, a);
  fb = fieldHelpers(t, b);
  bs = await fb.setup();

  const customer = await fb.customer({ name: 'B secret customer', phone: '+971599999999' });
  const asset = await fb.ok<{ id: string }>(fb.api().create('/api/v1/assets').send({ customerId: customer.id, name: 'B unit' }), 201);
  const lead = await fb.ok<{ id: string }>(fb.api().create('/api/v1/leads').send({ name: 'B lead' }), 201);
  const job = await fb.job({ customerId: customer.id, ...slot(20) });
  const attachment = await fb.attach(job.id, { kind: 'before' });
  const extra = await fb.ok<{ id: string }>(
    fb.keyed('post', `/api/v1/jobs/${job.id}/extra-work`, { description: 'B extra', amount: '10' }), 201,
  );
  const imported = await fb.ok<{ id: string }>(
    fb.api().post('/api/v1/imports/leads').set('Content-Type', 'text/csv')
      .set('Idempotency-Key', randomUUID()).send('name\nB import'),
    202,
  );
  const technician = await t.createSignedInUser(b, ['field_worker']);
  theirs = {
    customer: customer.id, asset: asset.id, lead: lead.id, job: job.id, attachment, extra: extra.id,
    importId: imported.id, technician: technician.id,
  };
});
afterAll(() => t.close());

describe('tenant A against tenant B field data', () => {
  it('gets 404 for every record read by ID', async () => {
    for (const path of [
      `/customers/${theirs.customer}`, `/assets/${theirs.asset}`, `/leads/${theirs.lead}`,
      `/leads/${theirs.lead}/activities`, `/jobs/${theirs.job}`, `/jobs/${theirs.job}/events`,
      `/jobs/${theirs.job}/form-response`, `/jobs/${theirs.job}/attachments`, `/jobs/${theirs.job}/extra-work`,
      `/attachments/${theirs.attachment}/content`, `/workflows/${bs.workflowId}`,
      `/form-templates/${bs.formTemplateId}`, `/imports/leads/${theirs.importId}`,
    ]) {
      expect((await fa.api().get(`/api/v1${path}`)).status, path).toBe(404);
    }
  });

  it('gets 404 for every write on a tenant B record', async () => {
    const version = 1;
    const calls = [
      fa.api().patch(`/api/v1/customers/${theirs.customer}`).send({ version, name: 'x' }),
      fa.api().post(`/api/v1/customers/${theirs.customer}/archive`).send({ version }),
      fa.api().create(`/api/v1/customers/${theirs.customer}/contacts`).send({ name: 'x' }),
      fa.api().patch(`/api/v1/assets/${theirs.asset}`).send({ version, name: 'x' }),
      fa.api().patch(`/api/v1/leads/${theirs.lead}`).send({ version, name: 'x' }),
      fa.keyed('post', `/api/v1/leads/${theirs.lead}/convert`, { version }),
      fa.keyed('patch', `/api/v1/jobs/${theirs.job}`, { version, description: 'x' }),
      fa.move(theirs.job, version, bs.status['accepted']!.id),
      fa.keyed('post', `/api/v1/jobs/${theirs.job}/assign`, { version, userId: a.adminId }),
      fa.keyed('put', `/api/v1/jobs/${theirs.job}/form-response`, { version: 0, answers: {} }),
      fa.keyed('post', `/api/v1/jobs/${theirs.job}/attachments`, {
        id: randomUUID(), kind: 'before', mimeType: 'image/jpeg', size: FILES['image/jpeg'].length,
        sha256: digest(FILES['image/jpeg']), capturedAt: new Date().toISOString(),
      }),
      fa.api().put(`/api/v1/attachments/${theirs.attachment}/content`).set('Content-Type', 'image/jpeg').send(FILES['image/jpeg']),
      fa.keyed('post', `/api/v1/extra-work/${theirs.extra}/approve`, { version }),
      fa.api().patch(`/api/v1/job-types/${bs.jobTypeId}`).send({ version, name: 'x' }),
    ];
    for (const [index, call] of calls.entries()) {
      expect((await call).status, `call ${index}`).toBe(404);
    }
    expect((await fb.getJob(theirs.job)).version).toBeGreaterThanOrEqual(1);
  });

  it('cannot reference a tenant B record from its own data', async () => {
    const own = await fa.customer();
    const as = await fa.setup();
    const mine = await fa.job({ customerId: own.id, ...slot(21) });
    const calls = [
      fa.api().create('/api/v1/jobs').send({ customerId: theirs.customer, jobTypeId: as.jobTypeId }),
      fa.api().create('/api/v1/jobs').send({ customerId: own.id, jobTypeId: bs.jobTypeId }),
      fa.api().create('/api/v1/jobs').send({ customerId: own.id, jobTypeId: as.jobTypeId, assetId: theirs.asset }),
      fa.api().create('/api/v1/assets').send({ customerId: theirs.customer, name: 'x' }),
      fa.api().create('/api/v1/job-types').send({ name: 'x', workflowId: bs.workflowId }),
      fa.keyed('post', `/api/v1/jobs/${mine.id}/assign`, { version: mine.version, userId: theirs.technician }),
    ];
    for (const [index, call] of calls.entries()) {
      expect((await call).status, `call ${index}`).toBe(404);
    }
  });

  it('never lists or matches tenant B data', async () => {
    for (const path of ['/customers', '/assets', '/leads', '/jobs', '/workflows', '/job-types', '/form-templates']) {
      const response = await fa.api().get(`/api/v1${path}`);
      expect(JSON.stringify(response.body), path).not.toContain('B ');
      expect(JSON.stringify(response.body), path).not.toContain(theirs.job);
    }
    // The same phone number is not a duplicate across companies.
    await fa.customer({ phone: '+971599999999' });
  });
});

describe('a field worker sees only their own work', () => {
  let tech: ReturnType<typeof fieldHelpers>;
  let mine: Job;
  let other: Job;

  beforeAll(async () => {
    const user = await t.createSignedInUser(a, ['field_worker']);
    tech = fieldHelpers(t, a, user.token);
    mine = await fa.job(slot(22));
    other = await fa.job(slot(23));
    await fa.ok(fa.keyed('post', `/api/v1/jobs/${mine.id}/assign`, { version: mine.version, userId: user.id }));
  });

  it('lists and reads only assigned jobs and their customers', async () => {
    const list = await tech.ok<{ items: Array<{ id: string }> }>(tech.api().get('/api/v1/jobs'));
    expect(list.items.map((j) => j.id)).toEqual([mine.id]);
    await tech.getJob(mine.id);
    await tech.ok(tech.api().get(`/api/v1/customers/${mine.customerId}`));
    for (const path of [`/jobs/${other.id}`, `/jobs/${other.id}/events`, `/customers/${other.customerId}`]) {
      await tech.ok(tech.api().get(`/api/v1${path}`), 404);
    }
  });

  it('cannot act on someone else’s job, or cancel their own', async () => {
    const s = await tech.setup();
    await tech.ok(tech.move(other.id, other.version, s.status['accepted']!.id), 404);
    const current = await tech.getJob(mine.id);
    await tech.ok(tech.move(mine.id, current.version, s.status['cancelled']!.id, { reason: 'x' }), 403);
    await tech.ok(tech.move(mine.id, current.version, s.status['accepted']!.id));
  });
});

describe('details of a job that need their own permission', () => {
  it.each([
    ['tenant_admin', true, true], ['supervisor', true, true], ['dispatcher', true, true],
    ['sales_support', true, false], ['accounts', true, false], ['storekeeper', false, false],
  ] as const)('%s: extra work %s, exceptions %s', async (role, extraWork, exceptions) => {
    const job = await fa.job();
    await fa.ok(fa.keyed('post', `/api/v1/jobs/${job.id}/extra-work`, { description: 'Part', amount: '777.00' }), 201);
    await fa.ok(fa.keyed('post', `/api/v1/jobs/${job.id}/exceptions`,
      { version: job.version, exception: 'on_hold', reason: 'Private reason' }));
    const user = await t.createSignedInUser(a, [role]);
    const as = fieldHelpers(t, a, user.token);

    const events = await as.ok<{ items: Array<{ kind: string }> }>(as.api().get(`/api/v1/jobs/${job.id}/events`));
    const history = JSON.stringify(events);
    expect(events.items.map((e) => e.kind)).toContain('created');
    expect(history.includes('777.00')).toBe(extraWork);
    expect(history.includes('Private reason')).toBe(exceptions);

    const one = await as.getJob(job.id);
    const list = await as.ok<{ items: object[] }>(as.api().get(`/api/v1/jobs?customerId=${job.customerId}`));
    for (const view of [one, list.items[0]!]) {
      expect('exception' in view).toBe(exceptions);
      expect(JSON.stringify(view).includes('Private reason')).toBe(exceptions);
    }
  });
});
