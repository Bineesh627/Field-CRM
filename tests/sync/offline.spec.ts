import { randomUUID } from 'node:crypto';
import type { SyncReviewDetail } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalError } from '../../apps/field-pwa/src/engine/types.js';
import { type Fault, Phone, picture } from '../support/device.js';
import { fieldHelpers, type Job, type Setup } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { assignedJob } from '../support/phone.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let setup: Setup;
let hours = 1;
let serial = 0;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('offline');
  f = fieldHelpers(t, a);
  setup = await f.setup();
});
afterAll(() => t.close());

async function worker() {
  const user = await t.createSignedInUser(a, ['field_worker']);
  const phone = new Phone(t, a);
  return { id: user.id, email: user.email, phone };
}
const book = (userId: string, body: object = {}) => assignedJob(f, userId, (hours += 1.5), body);

/** A signed-in worker with one job on the phone. */
async function onSite(body: object = {}) {
  const w = await worker();
  const job = await book(w.id, body);
  expect(await w.phone.signIn(w.email)).toBe('ok');
  return { ...w, job };
}

const photo = (kind: 'before' | 'after') =>
  ({ kind, fieldKey: `${kind}_photo`, bytes: picture((serial += 1)), mimeType: 'image/jpeg' });

async function sign(phone: Phone, jobId: string) {
  const { job } = await phone.view(jobId);
  return phone.capture.sign(jobId, {
    bytes: picture((serial += 1), 'png'), signerName: 'Mariam', shown: { version: job.version, scope: job.scope },
  });
}

/** Everything a worker does on a job, start to finish. */
async function workThrough(phone: Phone, jobId: string) {
  for (const step of ['accepted', 'en_route', 'on_site', 'in_progress']) await phone.moveTo(jobId, step);
  await phone.capture.addPhoto(jobId, photo('before'));
  await phone.capture.answer(jobId, 'work_done', 'Cleaned the coils');
  await phone.capture.addReading(jobId, { name: 'Suction pressure', value: 118.5, unit: 'psi' });
  await phone.capture.addPhoto(jobId, photo('after'));
  await phone.capture.requestExtraWork(jobId, { description: 'New capacitor', amount: '90.00' });
  await sign(phone, jobId);
  await phone.moveTo(jobId, 'done');
  await phone.capture.survey(jobId, { rating: 5, comment: 'Quick' });
}

async function history(jobId: string) {
  const { items } = await f.ok<{ items: Array<{ kind: string; data: { to?: { category: string } } }> }>(
    f.api().get(`/api/v1/jobs/${jobId}/events?limit=100`));
  return items;
}

/** One of each, and nothing twice. */
async function expectOnce(jobId: string) {
  const events = await history(jobId);
  const count = (kind: string) => events.filter((e) => e.kind === kind).length;
  expect(events.filter((e) => e.kind === 'status_changed').map((e) => e.data.to!.category).sort())
    .toEqual(['accepted', 'done', 'en_route', 'in_progress', 'on_site']);
  expect({
    readings: count('reading_recorded'), files: count('attachment_stored'), extra: count('extra_work_requested'),
    survey: count('survey_recorded'), form: count('form_response_saved'),
  }).toEqual({ readings: 1, files: 3, extra: 1, survey: 1, form: 1 });
  const api = f.api();
  expect(await f.ok(api.get(`/api/v1/jobs/${jobId}/readings`))).toHaveLength(1);
  expect(await f.ok(api.get(`/api/v1/jobs/${jobId}/extra-work`))).toHaveLength(1);
  const files = await f.ok<Array<{ state: string }>>(api.get(`/api/v1/jobs/${jobId}/attachments`));
  expect(files.map((x) => x.state)).toEqual(['stored', 'stored', 'stored']);
  expect((await f.getJob(jobId)).status.category).toBe('done');
}

describe('a whole job without a connection', () => {
  it('survives closing the app and arrives exactly once, however often it syncs', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await workThrough(phone, job.id);

    const before = await phone.view(job.id);
    expect(before.completionWaiting).toBe(true);
    // The server's copy on the phone still says what the server said.
    expect(before.job.status.category).toBe('pending');
    expect(await phone.sync()).toBe('offline');

    await phone.restart();
    const after = await phone.view(job.id);
    expect(after.ops.map((op) => op.id)).toEqual(before.ops.map((op) => op.id));
    expect(after.answers).toEqual({ work_done: 'Cleaned the coils' });
    expect(after.completionWaiting).toBe(true);
    expect((await f.getJob(job.id)).status.category).toBe('pending');

    phone.online = true;
    const runs = await Promise.all([phone.sync(), phone.sync(), phone.sync()]);
    expect(runs).toEqual(['ok', 'ok', 'ok']);
    for (let i = 0; i < 3; i++) expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    await expectOnce(job.id);

    const confirmed = await phone.view(job.id);
    expect(confirmed.job.status.category).toBe('done');
    expect(confirmed.completionWaiting).toBe(false);
  });

  it('keeps the time of the work and the time of arrival apart', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    phone.skew = -3 * 3_600_000;
    await phone.moveTo(job.id, 'accepted');
    phone.skew = 0;
    phone.online = true;
    await phone.sync();
    const { items } = await f.ok<{ items: Array<{ kind: string; at: string; occurredAt: string }> }>(
      f.api().get(`/api/v1/jobs/${job.id}/events`));
    const moved = items.find((e) => e.kind === 'status_changed')!;
    const gap = Date.parse(moved.at) - Date.parse(moved.occurredAt);
    expect(gap).toBeGreaterThan(2.9 * 3_600_000);
    expect(gap).toBeLessThan(3.1 * 3_600_000);
  });
});

describe('a failing network', () => {
  it.each<[string, Fault]>([
    ['the request is lost', 'lost-request'], ['the answer is lost after the server acted', 'lost-answer'],
    ['a login page answers', 'portal'], ['the server is unavailable', 'unavailable'],
  ])('on every write, when %s, still has one effect each', async (_name, fault) => {
    const { phone, job } = await onSite();
    phone.online = false;
    await workThrough(phone, job.id);
    phone.online = true;
    // Every write fails the first time it is tried, so every kind of retry is exercised.
    const seen = new Set<string>();
    phone.log.length = 0;
    phone.fault = (method, path) => {
      if (method === 'GET' || path.includes('/auth/')) return undefined;
      const id = `${method} ${path} ${phone.log.at(-1)!.key}`;
      if (seen.has(id)) return undefined;
      seen.add(id);
      return fault;
    };
    let runs = 0;
    while ((await phone.waiting()) > 0 && runs < 60) {
      if (runs % 5 === 4) await phone.restart();
      await phone.sync();
      runs++;
    }
    expect(await phone.waiting()).toBe(0);
    expect(seen.size).toBeGreaterThanOrEqual(13);
    await expectOnce(job.id);
    // A retry is the same request with the same key.
    const moves = phone.sentTo('POST', '/transitions');
    expect(new Set(moves.map((m) => m.key)).size).toBe(5);
    expect(moves.length).toBeGreaterThanOrEqual(10);
  });

  it('waits longer after each failure, and goes on when told to', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await phone.moveTo(job.id, 'accepted');
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      // Signed in already, so the failure is the action's own.
      phone.online = true;
      phone.fault = (method) => (method === 'POST' ? 'lost-request' : undefined);
      await phone.sync();
      waits.push((await phone.store.ops())[0]!.nextAttemptAt - phone.now());
    }
    expect(waits[0]).toBeGreaterThan(500);
    expect(waits[3]).toBeGreaterThan(waits[0]!);
    const tried = phone.sentTo('POST', '/transitions').length;
    phone.fault = () => undefined;
    await phone.engine.run();
    expect(phone.sentTo('POST', '/transitions')).toHaveLength(tried);
    await phone.sync();
    expect(await phone.waiting()).toBe(0);
  });

  it('never stores a photo that arrived damaged, and keeps the good one', async () => {
    const { phone, job } = await onSite();
    const id = await phone.capture.addPhoto(job.id, photo('before'));
    let damaged = 2;
    phone.fault = (method) => (method === 'PUT' && damaged-- > 0 ? 'corrupt' : undefined);
    await phone.sync();
    expect((await f.api().get(`/api/v1/attachments/${id}/content`)).status).toBe(404);
    expect(await phone.store.blob(id)).not.toBeNull();
    await phone.sync();
    await phone.sync();
    expect((await f.api().get(`/api/v1/attachments/${id}/content`)).status).toBe(200);
    // The phone's copy goes only now.
    expect(await phone.store.blob(id)).toBeNull();
  });

  it('continues an upload that was cut off by closing the app', async () => {
    const { phone, job } = await onSite();
    const id = await phone.capture.addPhoto(job.id, photo('before'));
    phone.fault = (method) => (method === 'PUT' ? 'lost-answer' : undefined);
    expect(await phone.sync()).toBe('offline');
    await phone.restart();
    phone.fault = () => undefined;
    await phone.sync();
    expect(await phone.waiting()).toBe(0);
    expect(phone.sentTo('POST', '/attachments')).toHaveLength(1);
    expect((await history(job.id)).filter((e) => e.kind === 'attachment_stored')).toHaveLength(1);
    expect((await phone.view(job.id)).files.map((x) => x.id)).toEqual([id]);
  });

  it('refuses the same picture twice, before and after it was sent', async () => {
    const { phone, job } = await onSite();
    const picked = photo('before');
    await phone.capture.addPhoto(job.id, picked);
    await expect(phone.capture.addPhoto(job.id, picked)).rejects.toMatchObject({ code: 'DUPLICATE_PHOTO' });
    await phone.sync();
    await expect(phone.capture.addPhoto(job.id, picked)).rejects.toMatchObject({ code: 'DUPLICATE_PHOTO' });
  });
});

describe('changes made in the office meanwhile', () => {
  const edit = async (id: string, changes: object) => {
    const { version } = await f.getJob(id);
    return f.ok<Job>(f.keyed('patch', `/api/v1/jobs/${id}`, { version, ...changes }));
  };

  it('do not stop a step that is still right, and are pointed out', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await phone.moveTo(job.id, 'accepted');
    await phone.moveTo(job.id, 'en_route');
    await edit(job.id, { priority: 'urgent', description: 'Bring a ladder' });
    phone.online = true;
    expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    const now = await f.getJob(job.id);
    expect(now.status.category).toBe('en_route');
    // The edit was not overwritten.
    expect(now).toMatchObject({ priority: 'urgent', description: 'Bring a ladder' });
    expect((await phone.view(job.id)).changed).toEqual(expect.arrayContaining(['description', 'priority']));
    const keys = phone.sentTo('POST', '/transitions').map((x) => x.key);
    expect(new Set(keys).size).toBe(3);
    await phone.capture.dismissChanges(job.id);
    expect((await phone.view(job.id)).changed).toEqual([]);
  });

  it('count as done when the job is already where the worker moved it', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await phone.moveTo(job.id, 'accepted');
    await f.ok(f.move(job.id, job.version, setup.status['accepted']!.id));
    phone.online = true;
    await phone.sync();
    expect(await phone.waiting()).toBe(0);
    expect((await history(job.id)).filter((e) => e.kind === 'status_changed')).toHaveLength(1);
  });

  it('ask the worker when the job went another way', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await phone.moveTo(job.id, 'accepted');
    let current = await f.ok<Job>(f.move(job.id, job.version, setup.status['accepted']!.id));
    current = await f.ok<Job>(f.move(job.id, current.version, setup.status['en_route']!.id));
    phone.online = true;
    await phone.sync();
    const [op] = (await phone.view(job.id)).conflicts;
    expect(op!.error).toMatchObject({ code: 'STATUS_CHANGED', server: { status: setup.status['en_route']!.label } });
    expect((await f.getJob(job.id)).version).toBe(current.version);
    await phone.capture.takeBack(op!.id);
    expect((await phone.view(job.id)).status.category).toBe('en_route');
  });

  it('merge into the checklist when they touch other answers, and ask when they touch the same', async () => {
    const form = await f.ok<{ id: string }>(f.api().create('/api/v1/form-templates').send({
      name: `Merge ${randomUUID().slice(0, 6)}`,
      fields: ['one', 'two', 'three'].map((key) => ({ key, type: 'text', label: key, required: false })),
    }), 201);
    const type = await f.ok<{ id: string }>(f.api().create('/api/v1/job-types').send({
      name: `Merge ${randomUUID().slice(0, 6)}`, workflowId: setup.workflowId, formTemplateId: form.id,
    }), 201);
    const w = await worker();
    const job = await book(w.id, { jobTypeId: type.id });
    const office = (version: number, answers: object) =>
      f.ok(f.keyed('put', `/api/v1/jobs/${job.id}/form-response`, { version, answers }));
    const answers = async () => (await f.ok<{ answers: object }>(f.api().get(`/api/v1/jobs/${job.id}/form-response`))).answers;
    await office(0, { one: 'a', two: 'b' });
    await w.phone.signIn(w.email);
    const { phone } = w;

    phone.online = false;
    await phone.capture.answer(job.id, 'one', 'worker');
    await phone.capture.saveAnswers(job.id);
    await office(1, { one: 'a', two: 'office', three: 'new' });
    phone.online = true;
    await phone.sync();
    expect(await answers()).toEqual({ one: 'worker', two: 'office', three: 'new' });
    expect(await phone.waiting()).toBe(0);

    phone.online = false;
    await phone.capture.answer(job.id, 'two', 'worker');
    await phone.capture.answer(job.id, 'three', 'mine too');
    await phone.capture.saveAnswers(job.id);
    await phone.capture.addReading(job.id, { name: 'After the checklist', value: 1 });
    await office(3, { one: 'worker', two: 'office again', three: 'new' });
    phone.online = true;
    await phone.sync();
    const [op] = (await phone.view(job.id)).conflicts;
    expect(op!.error!.fields).toEqual([{ key: 'two', mine: 'worker', theirs: 'office again' }]);
    // Nothing was overwritten, and what follows waits its turn.
    expect(await answers()).toMatchObject({ two: 'office again' });
    expect(phone.sentTo('POST', '/readings')).toHaveLength(0);
    // The details survive a restart.
    await phone.restart();
    expect((await phone.view(job.id)).conflicts[0]!.error!.fields).toHaveLength(1);

    await expect(phone.capture.resolveAnswers(op!.id, {})).rejects.toBeInstanceOf(LocalError);
    await phone.capture.resolveAnswers(op!.id, { two: 'mine' });
    await phone.sync();
    expect(await answers()).toEqual({ one: 'worker', two: 'worker', three: 'mine too' });
    expect(await phone.waiting()).toBe(0);
  });

  it('send work on a cancelled job to a supervisor, complete with its files', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await workThrough(phone, job.id);
    await f.ok(f.move(job.id, job.version, setup.status['cancelled']!.id, { reason: 'Customer called' }));
    phone.online = true;
    // The first answer about the review is lost as well.
    let once = true;
    phone.fault = (method, path) => (method === 'POST' && path.endsWith('/sync/reviews') && once ? ((once = false), 'lost-answer') : undefined);
    expect(await phone.sync()).toBe('offline');
    await phone.restart();
    expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);

    const { items } = await f.ok<{ items: Array<{ id: string }> }>(f.api().get(`/api/v1/sync/reviews?jobId=${job.id}`));
    expect(items).toHaveLength(1);
    const review = await f.ok<SyncReviewDetail>(f.api().get(`/api/v1/sync/reviews/${items[0]!.id}`));
    expect(review).toMatchObject({ reason: 'job_cancelled', complete: true });
    expect(review.operations.map((o) => o.type)).toEqual([
      'transition', 'transition', 'transition', 'transition', 'attachment', 'answers', 'reading', 'attachment',
      'extra_work', 'attachment', 'transition', 'survey',
    ]);
    expect((await f.getJob(job.id)).status.category).toBe('cancelled');
    expect((await phone.store.catalog()).reviews).toMatchObject([{ id: review.id, status: 'open' }]);
    // The job itself leaves the phone.
    expect(await phone.store.job(job.id)).toBeNull();
  });

  it('do the same when the job was given to somebody else, drafts included', async () => {
    const { phone, job, id } = await onSite();
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'Temperature', value: 8 });
    await phone.capture.answer(job.id, 'work_done', 'Half written');
    await f.ok(f.keyed('post', `/api/v1/jobs/${job.id}/unassign`, { version: job.version, userId: id }));
    phone.online = true;
    await phone.sync();
    const { items } = await f.ok<{ items: Array<{ id: string; reason: string }> }>(f.api().get(`/api/v1/sync/reviews?jobId=${job.id}`));
    expect(items).toMatchObject([{ reason: 'job_reassigned' }]);
    const review = await f.ok<SyncReviewDetail>(f.api().get(`/api/v1/sync/reviews/${items[0]!.id}`));
    expect(review.operations.map((o) => o.type)).toEqual(['reading', 'answers']);
  });

  it('end a signature when the price changed, and let the customer sign again', async () => {
    const { phone, job } = await onSite();
    const asked = await f.ok<{ id: string; version: number }>(
      f.keyed('post', `/api/v1/jobs/${job.id}/extra-work`, { description: 'Gas', amount: '80.00' }), 201);
    await phone.sync();
    const shown = (await phone.view(job.id)).job.scope;
    expect(shown.extraWork).toEqual([]);
    phone.online = false;
    await workThrough(phone, job.id);
    await f.ok(f.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version }));
    phone.online = true;
    await phone.sync();
    const [op] = (await phone.view(job.id)).conflicts;
    expect(op!.error!.code).toBe('SIGNATURE_OUTDATED');
    // The completion behind it waits: an unsigned price is never closed.
    expect((await f.getJob(job.id)).status.category).toBe('in_progress');
    // What the customer sees now includes the new price.
    const view = await phone.view(job.id);
    expect(view.job.scope.extraWork).toEqual([{ id: asked.id, amount: '80.000' }]);
    await expect(phone.capture.sign(job.id, { bytes: picture(900, 'png'), signerName: 'M', shown: { version: 1, scope: shown } }))
      .rejects.toMatchObject({ code: 'SCOPE_CHANGED' });
    await sign(phone, job.id);
    await phone.sync();
    expect(await phone.waiting()).toBe(0);
    expect((await f.getJob(job.id)).status.category).toBe('done');
  });

  it('let the worker hand an outdated signature to a supervisor instead', async () => {
    const { phone, job } = await onSite({ description: 'Old scope' });
    phone.online = false;
    const signature = await sign(phone, job.id);
    await edit(job.id, { description: 'New scope' });
    phone.online = true;
    await phone.sync();
    await phone.capture.sendToSupervisor(job.id);
    await phone.sync();
    expect(await phone.waiting()).toBe(0);
    const { items } = await f.ok<{ items: Array<{ id: string; reason: string }> }>(f.api().get(`/api/v1/sync/reviews?jobId=${job.id}`));
    expect(items).toMatchObject([{ reason: 'signature_outdated' }]);
    await f.ok(f.keyed('post', `/api/v1/sync/reviews/${items[0]!.id}/resolve`, { version: 1, decision: 'accept' }));
    const files = await f.ok<Array<{ id: string; superseded: boolean; signerName: string }>>(f.api().get(`/api/v1/jobs/${job.id}/attachments`));
    expect(files).toMatchObject([{ id: signature, superseded: false, signerName: 'Mariam' }]);
  });
});

describe('sessions and devices', () => {
  const endSession = (phone: Phone) => phone.jar.delete('cf_refresh');

  it('keep the work when the session ends, and send it after signing in', async () => {
    const { phone, job, email } = await onSite();
    phone.online = false;
    await workThrough(phone, job.id);
    await phone.restart();
    endSession(phone);
    phone.online = true;
    const waiting = await phone.waiting();
    expect(await phone.sync()).toBe('session');
    expect((await phone.store.meta()).session).toBe('sign_in');
    expect(await phone.waiting()).toBe(waiting);
    expect(await phone.signIn(email)).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    await expectOnce(job.id);
  });

  it('stop a revoked phone at once and keep what it holds', async () => {
    const { phone, job, id, email } = await onSite();
    const spare = await book(id);
    await phone.sync();
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'Temperature', value: 8 });
    const { items } = await f.ok<{ items: Array<{ id: string }> }>(f.api().get(`/api/v1/devices?userId=${id}`));
    expect(items).toHaveLength(1);
    await f.ok(f.keyed('post', `/api/v1/devices/${items[0]!.id}/revoke`, {}));
    phone.online = true;
    expect(await phone.sync()).toBe('session');
    expect((await phone.store.meta()).session).toBe('device_revoked');
    expect(await f.ok(f.api().get(`/api/v1/jobs/${job.id}/readings`))).toHaveLength(0);
    // The reading stays; customer details and the other job go.
    expect(await phone.waiting()).toBe(1);
    expect(await phone.store.job(spare.id)).toBeNull();
    expect((await phone.view(job.id)).job).toMatchObject({ customer: null, site: null, description: null });
    await expect(phone.capture.addReading(job.id, { name: 'x', value: 1 })).rejects.toMatchObject({ code: 'SESSION_BLOCKED' });
    await expect(phone.signIn(email)).rejects.toMatchObject({ code: 'DEVICE_REVOKED' });
  });

  it('never send one person\'s work as another on a shared phone', async () => {
    const { phone, job, email, id } = await onSite();
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'First worker', value: 1 });
    phone.online = true;

    const second = await worker();
    expect(await phone.signIn(second.email)).toBe('ok');
    expect(await phone.store.jobs()).toEqual([]);
    expect(await phone.waiting()).toBe(0);

    // It went nowhere until its owner came back.
    const readings = () => f.ok<Array<{ recordedBy: string }>>(f.api().get(`/api/v1/jobs/${job.id}/readings`));
    expect(await readings()).toEqual([]);
    expect(await phone.signIn(email)).toBe('ok');
    expect(await readings()).toMatchObject([{ recordedBy: id }]);
  });

  it('stop a sync that runs under somebody else\'s session', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'First worker', value: 1 });
    phone.online = true;
    const other = new Phone(t, a);
    const second = await worker();
    await other.signIn(second.email);
    // The second person signed in on this phone: the cookie is theirs now.
    await phone.restart();
    phone.jar.set('cf_refresh', other.jar.get('cf_refresh')!);
    for (const [name, value] of other.jar) if (name.startsWith('cf_device')) phone.jar.set(name, value);
    expect(await phone.sync()).toBe('session');
    expect(await phone.waiting()).toBe(1);
    expect(phone.sentTo('POST', '/readings')).toHaveLength(0);
  });
});

describe('the offline period', () => {
  const DAY = 86_400_000;

  it('ends after seven days: job data goes, unsent work stays and still arrives', async () => {
    const { phone, job, id } = await onSite({ description: 'Private detail' });
    const spare = await book(id);
    await phone.sync();
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'Temperature', value: 8 });
    phone.skew = 6.9 * DAY;
    expect(await phone.engine.enforceWindow()).toBe(false);
    phone.skew = 7.1 * DAY;
    expect(await phone.engine.enforceWindow()).toBe(true);
    expect(await phone.store.job(spare.id)).toBeNull();
    expect((await phone.view(job.id)).job).toMatchObject({ customer: null, description: null });
    await expect(phone.capture.addReading(job.id, { name: 'x', value: 1 })).rejects.toMatchObject({ code: 'WINDOW_EXPIRED' });
    // Turning the clock back does not open it again.
    phone.skew = 0;
    await expect(phone.capture.addReading(job.id, { name: 'x', value: 1 })).rejects.toMatchObject({ code: 'WINDOW_EXPIRED' });

    phone.online = true;
    expect(await phone.sync()).toBe('ok');
    expect(await f.ok(f.api().get(`/api/v1/jobs/${job.id}/readings`))).toHaveLength(1);
    expect((await phone.view(job.id)).job.description).toBe('Private detail');
    expect(await phone.store.job(spare.id)).not.toBeNull();
    await phone.capture.addReading(job.id, { name: 'y', value: 1 });
  });
});

describe('what the worker may do on the phone', () => {
  it('locks a finished job until the completion is taken back', async () => {
    const { phone, job } = await onSite();
    phone.online = false;
    await workThrough(phone, job.id);
    await expect(phone.capture.addPhoto(job.id, photo('after'))).rejects.toMatchObject({ code: 'COMPLETION_WAITING' });
    await expect(phone.capture.answer(job.id, 'work_done', 'x')).rejects.toMatchObject({ code: 'COMPLETION_WAITING' });
    const view = await phone.view(job.id);
    const picture1 = view.ops.find((op) => op.type === 'attachment')!;
    await expect(phone.capture.takeBack(picture1.id)).rejects.toMatchObject({ code: 'COMPLETION_WAITING' });
    const done = view.ops.filter((op) => op.type === 'transition').at(-1)!;
    await phone.capture.takeBack(done.id);
    await phone.capture.addPhoto(job.id, photo('after'));
    expect((await phone.view(job.id)).status.category).toBe('in_progress');
  });

  it('does not take back what may have reached the server', async () => {
    const { phone, job } = await onSite();
    phone.fault = (method, path) => (method === 'POST' && path.includes('/transitions') ? 'lost-answer' : undefined);
    await phone.moveTo(job.id, 'accepted');
    await phone.sync();
    const [op] = await phone.store.ops(job.id);
    await expect(phone.capture.takeBack(op!.id)).rejects.toMatchObject({ code: 'ALREADY_SENT' });
    expect((await f.getJob(job.id)).status.category).toBe('accepted');
  });

  it('asks for everything the company requires before completion', async () => {
    const { phone, job } = await onSite();
    for (const step of ['accepted', 'en_route', 'on_site', 'in_progress']) await phone.moveTo(job.id, step);
    await expect(phone.moveTo(job.id, 'done')).rejects.toMatchObject({
      code: 'REQUIREMENTS_MISSING', details: { missing: expect.arrayContaining(['form:work_done', 'form:before_photo']) },
    });
  });

  it('keeps nothing readable in the phone\'s storage', async () => {
    const { phone, job } = await onSite({ description: 'Secret scope text' });
    await phone.capture.addReading(job.id, { name: 'Secret reading', value: 1 });
    const { name } = phone.store.account;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(new Error(String(open.error)));
    });
    let dump = '';
    for (const table of [...db.objectStoreNames]) {
      if (table === 'keys') continue;
      const rows = await new Promise<unknown[]>((resolve) => {
        const all = db.transaction(table).objectStore(table).getAll();
        all.onsuccess = () => resolve(all.result);
      });
      dump += JSON.stringify(rows, (_k, v: unknown) =>
        (v instanceof ArrayBuffer ? Buffer.from(v).toString('latin1') : v));
    }
    db.close();
    expect(dump.length).toBeGreaterThan(1000);
    for (const secret of ['Secret', 'Customer', phone.jar.get('cf_refresh')!, 'accessToken']) expect(dump).not.toContain(secret);
  });
});
