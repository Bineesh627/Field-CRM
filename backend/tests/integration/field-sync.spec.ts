import { randomUUID } from 'node:crypto';
import type { SyncReviewDetail } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { digest, FILES, fieldHelpers, type Job, type Setup } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { assignedJob, type Phone, phoneFor } from '../support/phone.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let setup: Setup;
let hours = 1;
const PNG = FILES['image/png'];
const now = () => new Date().toISOString();

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('sync');
  f = fieldHelpers(t, a);
  setup = await f.setup();
});
afterAll(() => t.close());

async function worker() {
  const user = await t.createSignedInUser(a, ['field_worker']);
  const phone = phoneFor(t, a, user.email);
  expect((await phone.login()).status).toBe(200);
  expect((await phone.register()).status).toBe(200);
  return { ...user, phone };
}
const book = (userId: string, body: object = {}) => assignedJob(f, userId, (hours += 1.5), body);

const signature = (scope: unknown, version: number, extra: object = {}) => ({
  id: randomUUID(), kind: 'signature', mimeType: 'image/png', size: PNG.length, sha256: digest(PNG),
  capturedAt: now(), signedJobVersion: version, signedScope: scope, signerName: 'Customer', ...extra,
});

describe('devices', () => {
  const reviewsUrl = '/api/v1/sync/bootstrap';

  it('must be registered before syncing, and registering twice makes one device', async () => {
    const user = await t.createSignedInUser(a, ['field_worker']);
    const phone = phoneFor(t, a, user.email);
    await phone.login();
    const early = await phone.get(reviewsUrl);
    expect([early.status, early.body.error.code]).toEqual([409, 'DEVICE_NOT_REGISTERED']);

    const first = await phone.register();
    const cookie = String(first.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    // The credential itself is never in a body.
    expect(JSON.stringify(first.body)).not.toContain([...phone.jar].find(([k]) => k.startsWith('cf_device'))![1]);
    expect((await phone.register()).body.id).toBe(first.body.id);

    // The answer to the first call got lost, so its cookie never arrived.
    for (const name of [...phone.jar.keys()].filter((k) => k.startsWith('cf_device'))) phone.jar.delete(name);
    expect((await phone.register()).body.id).toBe(first.body.id);
    const list = await f.ok<{ items: unknown[] }>(f.api().get(`/api/v1/devices?userId=${user.id}`));
    expect(list.items).toHaveLength(1);

    // Signing in again on the same phone is the same device.
    await phone.login();
    expect((await phone.get(reviewsUrl)).status).toBe(200);
  });

  it('stores only a hash of the credential', async () => {
    const { phone } = await worker();
    const secret = [...phone.jar].find(([k]) => k.startsWith('cf_device'))![1];
    const db = await connect(inject('database').adminUrl);
    const { rows } = await db.query('SELECT device_key_hash FROM user_devices');
    await db.end();
    expect(rows.map((r) => r.device_key_hash)).toContain(digest(Buffer.from(secret)));
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it('ties the session to the credential', async () => {
    const { phone } = await worker();
    for (const name of [...phone.jar.keys()].filter((k) => k.startsWith('cf_device'))) phone.jar.delete(name);
    expect((await phone.refresh()).status).toBe(401);
  });

  it('is locked out at once when revoked, and a password does not bring it back', async () => {
    const w = await worker();
    const job = await book(w.id);
    const device = (await w.phone.register()).body;
    expect((await w.phone.get('/api/v1/devices')).status).toBe(403);
    await f.ok(f.keyed('post', `/api/v1/devices/${device.id}/revoke`, {}));

    for (const response of [
      await w.phone.get(reviewsUrl),
      await w.phone.write('post', `/api/v1/jobs/${job.id}/transitions`, { version: job.version, toStatusId: setup.status['accepted']!.id }),
      await w.phone.refresh(),
      await w.phone.login(),
    ]) {
      expect([response.status, response.body.error.code]).toEqual([401, 'DEVICE_REVOKED']);
    }
    expect((await f.getJob(job.id)).version).toBe(job.version);
    // Another phone of the same person still works.
    const other = phoneFor(t, a, w.email);
    expect((await other.login()).status).toBe(200);
    expect((await other.register()).body.id).not.toBe(device.id);
  });

  it('says why a deactivated worker is stopped', async () => {
    const w = await worker();
    await f.ok(f.api().post(`/api/v1/users/${w.id}/deactivate`));
    const response = await w.phone.get(reviewsUrl);
    expect([response.status, response.body.error.code]).toEqual([401, 'ACCOUNT_DISABLED']);
  });
});

describe('the snapshot', () => {
  it('holds the caller\'s own jobs for the offline window and nothing else', async () => {
    const w = await worker();
    const other = await worker();
    const customer = await f.customer({ name: 'Snapshot customer', phone: '+971501112233', email: 'x@y.example', notes: 'gate code is hidden' });
    const asset = await f.ok<{ id: string; code: string }>(
      f.api().create('/api/v1/assets').send({ customerId: customer.id, name: 'Roof unit' }), 201);
    const mine = await book(w.id, { customerId: customer.id, assetId: asset.id, description: 'Clean the unit' });
    const theirs = await book(other.id);
    const far = await assignedJob(f, w.id, 24 * 9);
    const near = await assignedJob(f, w.id, 24 * 6);

    const snapshot = await w.phone.snapshot();
    expect(snapshot.offlineWindowDays).toBe(7);
    expect(snapshot.jobs.map((j) => j.id)).toEqual([mine.id, near.id]);
    expect(JSON.stringify(snapshot)).not.toContain(theirs.id);
    expect(JSON.stringify(snapshot)).not.toContain(far.id);
    const job = snapshot.jobs[0]!;
    expect(job).toMatchObject({
      version: mine.version, customer: { name: 'Snapshot customer', phone: '+971501112233' },
      asset: { code: asset.code }, answersVersion: 0, surveyed: false,
      scope: { description: 'Clean the unit', assetId: asset.id, extraWork: [] },
    });
    // The least that is needed: no notes, no email addresses.
    expect(JSON.stringify(snapshot)).not.toMatch(/gate code|x@y\.example/);
    expect(snapshot.workflows.map((x) => x.id)).toEqual([setup.workflowId]);
    expect(snapshot.forms.map((x) => x.id)).toEqual([setup.formTemplateId]);
  });

  it('drops customer details when a job is done, and the job when it is reassigned', async () => {
    const w = await worker();
    const done = await book(w.id);
    const moved = await book(w.id);
    await f.finish(done.id);
    await f.ok(f.keyed('post', `/api/v1/jobs/${moved.id}/unassign`, { version: moved.version, userId: w.id }));
    const { jobs } = await w.phone.snapshot();
    expect(jobs.map((j) => j.id)).toEqual([done.id]);
    expect(jobs[0]).toMatchObject({ customer: null, contact: null, site: null, status: { category: 'done' } });
  });

  it('is refused to roles that do no field work', async () => {
    const accounts = await t.createSignedInUser(a, ['accounts']);
    expect((await t.as(a.host, accounts.token).get('/api/v1/sync/bootstrap')).status).toBe(403);
  });
});

describe('readings and the survey', () => {
  it('record a reading once, however often it is sent', async () => {
    const w = await worker();
    const job = await book(w.id);
    const reading = { id: randomUUID(), name: 'Suction pressure', value: 118.25, unit: 'psi', capturedAt: now() };
    const url = `/api/v1/jobs/${job.id}/readings`;
    const key = randomUUID();
    const sent = await Promise.all([1, 2, 3].map(() => w.phone.write('post', url, reading, key)));
    expect(sent.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await w.phone.write('post', url, reading)).status).toBe(201);
    expect((await w.phone.write('post', url, { ...reading, value: 3 })).body.error.code).toBe('READING_ID_REUSED');
    const list = await f.ok<Array<{ value: number }>>(f.api().get(url));
    expect(list).toHaveLength(1);
    expect(list[0]!.value).toBe(118.25);
    const events = await f.ok<{ items: Array<{ kind: string }> }>(f.api().get(`/api/v1/jobs/${job.id}/events`));
    expect(events.items.filter((e) => e.kind === 'reading_recorded')).toHaveLength(1);
    expect((await w.phone.write('post', url, { ...reading, id: randomUUID(), value: 'high' })).status).toBe(400);
  });

  it('take one survey answer, also after completion, and keep it out of the history', async () => {
    const w = await worker();
    const job = await book(w.id);
    await f.finish(job.id);
    const url = `/api/v1/jobs/${job.id}/survey`;
    expect((await w.phone.write('post', url, { rating: 6, capturedAt: now() })).status).toBe(400);
    expect((await w.phone.write('post', url, { rating: 4, comment: 'Very tidy', capturedAt: now() })).status).toBe(201);
    expect((await w.phone.write('post', url, { rating: 1, capturedAt: now() })).body.error.code).toBe('SURVEY_EXISTS');
    expect((await f.ok<{ survey: object }>(f.api().get(url))).survey).toMatchObject({ rating: 4, comment: 'Very tidy' });
    const events = await f.api().get(`/api/v1/jobs/${job.id}/events`);
    expect(JSON.stringify(events.body)).toContain('survey_recorded');
    expect(JSON.stringify(events.body)).not.toContain('Very tidy');
  });

  it('point out a phone clock that runs ahead', async () => {
    const w = await worker();
    const job = await book(w.id);
    const capturedAt = new Date(Date.now() + 5 * 3_600_000).toISOString();
    await w.phone.write('post', `/api/v1/jobs/${job.id}/transitions`,
      { version: job.version, toStatusId: setup.status['accepted']!.id, occurredAt: capturedAt }).expect(200);
    const events = await f.ok<{ items: Array<{ kind: string; data: object; occurredAt: string }> }>(
      f.api().get(`/api/v1/jobs/${job.id}/events`));
    const moved = events.items.find((e) => e.kind === 'status_changed')!;
    expect(moved.data).toMatchObject({ clockAhead: true });
    expect(moved.occurredAt).toBe(capturedAt);
  });
});

describe('a signature taken offline', () => {
  it('stands when only the version moved, and not when the scope or price did', async () => {
    const w = await worker();
    const job = await book(w.id, { description: 'One unit' });
    const { scope } = (await w.phone.snapshot()).jobs[0]!;
    const url = `/api/v1/jobs/${job.id}/attachments`;
    const moved = await f.ok<Job>(f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, priority: 'high' }));
    expect(moved.version).toBeGreaterThan(job.version);
    // The strict rule still holds for a caller that does not say what was shown.
    expect((await w.phone.write('post', url, signature(undefined, job.version))).body.error.code).toBe('JOB_VERSION_CONFLICT');
    const good = await w.phone.write('post', url, signature(scope, job.version));
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    expect(good.body.signerName).toBe('Customer');

    const extra = await f.ok<{ id: string; version: number }>(
      f.keyed('post', `/api/v1/jobs/${job.id}/extra-work`, { description: 'Gas', amount: '80' }), 201);
    await f.ok(f.keyed('post', `/api/v1/extra-work/${extra.id}/approve`, { version: extra.version }));
    const outdated = await w.phone.write('post', url, signature(scope, job.version));
    expect([outdated.status, outdated.body.error.code]).toEqual([409, 'SIGNATURE_OUTDATED']);
    // With the scope as it is now, which the snapshot gives unchanged.
    const current = (await w.phone.snapshot()).jobs[0]!;
    expect((await w.phone.write('post', url, signature(current.scope, current.version))).status).toBe(201);
    expect((await w.phone.write('post', url, signature(current.scope, current.version + 1))).status).toBe(409);
  });
});

describe('held work', () => {
  const operation = (type: string, payload: object) => ({ id: randomUUID(), type, capturedAt: now(), payload });
  const file = (extra: object = {}) => ({
    id: randomUUID(), kind: 'after', fieldKey: 'after_photo', mimeType: 'image/png', size: PNG.length,
    sha256: digest(PNG), capturedAt: now(), ...extra,
  });
  const submit = (phone: Phone, body: object, key?: string) => phone.write('post', '/api/v1/sync/reviews', body, key);
  const sendFile = (phone: Phone, review: string, id: string, body = PNG) =>
    phone.put(`/api/v1/sync/reviews/${review}/files/${id}`).set('Content-Type', 'image/png').send(body);
  const resolve = (id: string, body: object, token?: string) =>
    fieldHelpers(t, a, token).keyed('post', `/api/v1/sync/reviews/${id}/resolve`, body);

  it('from a reassigned job reaches a supervisor and is added once', async () => {
    const w = await worker();
    const supervisor = await t.createSignedInUser(a, ['supervisor']);
    const job = await book(w.id);
    await f.ok(f.keyed('post', `/api/v1/jobs/${job.id}/unassign`, { version: job.version, userId: w.id }));
    // The ordinary route no longer reaches the job.
    expect((await w.phone.write('post', `/api/v1/jobs/${job.id}/survey`, { rating: 5, capturedAt: now() })).status).toBe(404);

    const photo = file();
    const signed = file({ kind: 'signature', fieldKey: undefined, signedJobVersion: 1 });
    const body = {
      id: randomUUID(), jobId: job.id, reason: 'worker_request',
      operations: [
        operation('transition', { toStatusId: setup.status['done']!.id }),
        operation('answers', { answers: { work_done: 'Replaced filter' } }),
        operation('reading', { id: randomUUID(), name: 'Temperature', value: 7, capturedAt: now() }),
        operation('extra_work', { description: 'New filter', amount: '45' }),
        operation('survey', { rating: 5, capturedAt: now() }),
        operation('attachment', photo),
        operation('attachment', signed),
      ],
    };
    const key = randomUUID();
    const sent = await submit(w.phone, body, key);
    expect(sent.status, JSON.stringify(sent.body)).toBe(201);
    expect(sent.body).toMatchObject({ reason: 'job_reassigned', status: 'open', complete: false });
    expect((await submit(w.phone, body, key)).body.id).toBe(body.id);
    expect((await submit(w.phone, body)).status).toBe(201);
    expect((await submit(w.phone, { ...body, operations: body.operations.slice(1) })).body.error.code).toBe('REVIEW_ID_REUSED');

    // Nothing touches the job, and nobody can accept half of it.
    expect((await f.getJob(job.id)).status.category).toBe('pending');
    const early = await resolve(body.id, { version: 1, decision: 'accept' }, supervisor.token);
    expect(early.body.error.code).toBe('REVIEW_INCOMPLETE');
    const tampered = Buffer.from(PNG);
    tampered[8] = 1;
    expect((await sendFile(w.phone, body.id, photo.id, tampered)).body.error.details.reason).toBe('checksum');
    for (const id of [photo.id, photo.id, signed.id]) expect((await sendFile(w.phone, body.id, id)).status).toBe(200);
    expect((await w.phone.get('/api/v1/sync/reviews')).status).toBe(403);
    expect((await w.phone.snapshot()).reviews).toMatchObject([{ id: body.id, status: 'open' }]);

    const accepted = await f.ok<SyncReviewDetail>(resolve(body.id, { version: 1, decision: 'accept' }, supervisor.token));
    expect(accepted.status).toBe('accepted');
    expect(accepted.outcome!.map((o) => [o.type, o.applied])).toEqual([
      ['transition', false], ['answers', true], ['reading', true], ['extra_work', true], ['survey', true],
      ['attachment', true], ['attachment', true],
    ]);
    expect((await resolve(body.id, { version: accepted.version, decision: 'accept' }, supervisor.token)).body.error.code).toBe('ALREADY_DECIDED');

    const readings = await f.ok<Array<{ recordedBy: string }>>(f.api().get(`/api/v1/jobs/${job.id}/readings`));
    expect(readings.map((r) => r.recordedBy)).toEqual([w.id]);
    const files = await f.ok<Array<{ id: string; state: string; superseded: boolean }>>(f.api().get(`/api/v1/jobs/${job.id}/attachments`));
    expect(files).toHaveLength(2);
    expect(files.every((x) => x.state === 'stored' && !x.superseded)).toBe(true);
    await f.ok(f.api().get(`/api/v1/attachments/${photo.id}/content`));
    // A person moves the job, never the queue.
    expect((await f.getJob(job.id)).status.category).toBe('pending');
  });

  it('never replaces what the job already has', async () => {
    const w = await worker();
    const job = await book(w.id);
    await f.finish(job.id);
    const before = await f.ok<{ answers: object }>(f.api().get(`/api/v1/jobs/${job.id}/form-response`));
    const signed = file({ kind: 'signature', fieldKey: undefined, signedJobVersion: 1 });
    const body = {
      id: randomUUID(), jobId: job.id, reason: 'worker_request',
      operations: [operation('answers', { answers: { work_done: 'Something else' } }), operation('attachment', signed)],
    };
    expect((await submit(w.phone, body)).body.reason).toBe('job_finished');
    await sendFile(w.phone, body.id, signed.id);
    const done = await f.ok<SyncReviewDetail>(resolve(body.id, { version: 1, decision: 'accept' }));
    expect(done.outcome![0]).toMatchObject({ applied: false, reason: 'ALREADY_ANSWERED' });
    expect((await f.ok<{ answers: object }>(f.api().get(`/api/v1/jobs/${job.id}/form-response`))).answers).toEqual(before.answers);
    const files = await f.ok<Array<{ id: string; superseded: boolean }>>(f.api().get(`/api/v1/jobs/${job.id}/attachments`));
    expect(files.find((x) => x.id === signed.id)!.superseded).toBe(true);
  });

  it('is rejected only with a reason, which the worker sees', async () => {
    const w = await worker();
    const job = await book(w.id);
    const body = { id: randomUUID(), jobId: job.id, reason: 'signature_outdated', operations: [operation('survey', { rating: 2, capturedAt: now() })] };
    expect((await submit(w.phone, body)).body.reason).toBe('signature_outdated');
    expect((await resolve(body.id, { version: 1, decision: 'reject' })).status).toBe(400);
    await f.ok(resolve(body.id, { version: 1, decision: 'reject', note: 'Wrong job' }));
    expect((await w.phone.snapshot()).reviews).toMatchObject([{ status: 'rejected', note: 'Wrong job' }]);
    expect((await f.ok<{ survey: null }>(f.api().get(`/api/v1/jobs/${job.id}/survey`))).survey).toBeNull();
  });

  it('is not decided by the person who sent it, except an administrator', async () => {
    const user = await t.createSignedInUser(a, ['supervisor', 'field_worker']);
    const phone = phoneFor(t, a, user.email);
    await phone.login();
    await phone.register();
    const job = await book(user.id);
    const body = { id: randomUUID(), jobId: job.id, reason: 'worker_request', operations: [operation('survey', { rating: 5, capturedAt: now() })] };
    expect((await submit(phone, body)).status).toBe(201);
    expect((await phone.write('post', `/api/v1/sync/reviews/${body.id}/resolve`, { version: 1, decision: 'accept' })).body.error.code)
      .toBe('SELF_APPROVAL_FORBIDDEN');
    await f.ok(resolve(body.id, { version: 1, decision: 'accept' }));
  });

  it('is refused for a job the sender never had, and for malformed actions', async () => {
    const w = await worker();
    const other = await worker();
    const job = await book(other.id);
    const body = { id: randomUUID(), jobId: job.id, reason: 'worker_request', operations: [operation('survey', { rating: 5, capturedAt: now() })] };
    expect((await submit(w.phone, body)).status).toBe(404);
    const mine = await book(w.id);
    for (const bad of [
      operation('survey', { rating: 9, capturedAt: now() }),
      operation('survey', { rating: 5, capturedAt: now(), tenant_id: a.id }),
      operation('invoice', {}),
    ]) {
      expect((await submit(w.phone, { ...body, jobId: mine.id, operations: [bad] })).status).toBe(400);
    }
    // One worker cannot add files to another one's review.
    const held = file();
    const theirs = { ...body, operations: [operation('attachment', held)] };
    expect((await submit(other.phone, theirs)).status).toBe(201);
    expect((await sendFile(w.phone, body.id, held.id)).status).toBe(404);
  });

  it('and devices of another company cannot be reached', async () => {
    const b = await t.createTenant('sync-b');
    const w = await worker();
    const job = await book(w.id);
    const held = file();
    const body = { id: randomUUID(), jobId: job.id, reason: 'worker_request', operations: [operation('attachment', held)] };
    await submit(w.phone, body);
    await sendFile(w.phone, body.id, held.id);
    const device = (await w.phone.register()).body;
    const theirs = fieldHelpers(t, b);
    for (const call of [
      theirs.api().get(`/api/v1/sync/reviews/${body.id}`),
      theirs.api().get(`/api/v1/sync/reviews/${body.id}/files/${held.id}`),
      theirs.keyed('post', `/api/v1/sync/reviews/${body.id}/resolve`, { version: 1, decision: 'accept' }),
      theirs.keyed('post', `/api/v1/devices/${device.id}/revoke`, {}),
      theirs.api().get(`/api/v1/jobs/${job.id}/readings`),
      theirs.api().get(`/api/v1/jobs/${job.id}/survey`),
      theirs.keyed('post', `/api/v1/jobs/${job.id}/survey`, { rating: 1, capturedAt: now() }),
    ]) {
      expect((await call).status).toBe(404);
    }
    expect((await theirs.ok<{ items: unknown[] }>(theirs.api().get('/api/v1/sync/reviews'))).items).toEqual([]);
    expect((await theirs.ok<{ items: unknown[] }>(theirs.api().get('/api/v1/devices'))).items).toEqual([]);
  });
});
