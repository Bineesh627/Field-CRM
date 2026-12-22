import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { fieldHelpers, type Job, type Setup, slot } from '../support/field.js';
import { connect, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let s: Setup;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('jobs');
  f = fieldHelpers(t, a);
  s = await f.setup();
});
afterAll(() => t.close());

const technician = () => t.createSignedInUser(a, ['field_worker']);
const assign = (job: Job, userId: string, time: object = {}) =>
  f.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId, ...time });

describe('workflows and job types', () => {
  const statuses = [
    { ref: 'new', label: 'New', category: 'pending' },
    { ref: 'work', label: 'Busy', category: 'in_progress' },
    { ref: 'end', label: 'Finished', category: 'done' },
    { ref: 'no', label: 'Called off', category: 'cancelled' },
  ];
  const createWorkflow = (body: object) =>
    f.api().create('/api/v1/workflows').send({ name: `Flow ${randomUUID().slice(0, 8)}`, statuses, ...body });

  it('builds a forward path and cancelling when no transitions are given', async () => {
    const flow = await f.ok<{ statuses: Array<{ id: string; category: string }>; transitions: unknown[] }>(
      createWorkflow({}), 201,
    );
    // new → work → done, plus cancelling from both unfinished statuses.
    expect(flow.transitions).toHaveLength(4);
  });

  it('rejects a workflow that could not work', async () => {
    for (const body of [
      { statuses: statuses.filter((x) => x.category !== 'done') },
      { statuses: statuses.filter((x) => x.category !== 'cancelled') },
      { statuses: [...statuses, { ref: 'x', label: 'new', category: 'accepted' }] },
      { transitions: [{ from: 'end', to: 'work' }] },
      { transitions: [{ from: 'new', to: 'missing' }] },
    ]) {
      expect((await createWorkflow(body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('lets labels and order change but never a status category', async () => {
    type Flow = { id: string; version: number; statuses: Array<{ id: string; label: string; category: string }> };
    const flow = await f.ok<Flow>(createWorkflow({}), 201);
    const same = flow.statuses.map((x) => ({ ref: x.id, id: x.id, label: x.label, category: x.category }));
    const renamed = await f.ok<Flow>(f.api().put(`/api/v1/workflows/${flow.id}`).send({
      version: flow.version, name: 'Renamed',
      statuses: [{ ...same[1]!, label: 'Underway' }, same[0]!, same[2]!, same[3]!],
    }));
    expect(renamed.statuses.map((x) => x.label)).toEqual(['Underway', 'New', 'Finished', 'Called off']);

    const stale = await f.api().put(`/api/v1/workflows/${flow.id}`)
      .send({ version: flow.version, name: 'Stale', statuses: same });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    const recategorised = await f.api().put(`/api/v1/workflows/${flow.id}`).send({
      version: renamed.version, name: 'x',
      statuses: [{ ...same[0]!, category: 'accepted' }, ...same.slice(1), { ref: 'n', label: 'Other', category: 'pending' }],
    });
    expect(recategorised.body.error.code).toBe('STATUS_CATEGORY_FIXED');
  });

  it('keeps a job inside the workflow of its job type', async () => {
    const other = await f.ok<{ statuses: Array<{ id: string; category: string }> }>(createWorkflow({}), 201);
    const job = await f.job();
    const foreign = other.statuses.find((x) => x.category === 'in_progress')!.id;
    expect((await f.move(job.id, job.version, foreign)).body.error.code).toBe('TRANSITION_NOT_ALLOWED');

    // The database refuses it too, whatever the application does.
    const admin: pg.Client = await connect(inject('database').adminUrl);
    await admin.query('BEGIN');
    expect(await sqlState(admin, 'UPDATE jobs SET status_id = $1 WHERE id = $2', [foreign, job.id])).toBe('23503');
    await admin.query('ROLLBACK');
    await admin.end();
  });

  it('refuses to retire a status that holds an unfinished job', async () => {
    const job = await f.job();
    const flow = await f.ok<{ version: number; name: string; statuses: Array<{ id: string; label: string; category: string }> }>(
      f.api().get(`/api/v1/workflows/${s.workflowId}`),
    );
    const response = await f.api().put(`/api/v1/workflows/${s.workflowId}`).send({
      version: flow.version,
      name: flow.name,
      statuses: [
        ...flow.statuses.map((x) => ({
          ref: x.id, id: x.id, label: x.label, category: x.category, active: x.id !== job.status.id,
        })),
        { ref: 'new', label: 'Booked', category: 'pending' },
      ],
    });
    expect(response.body.error.code).toBe('STATUS_IN_USE');
  });

  it('keeps the form version a job was completed with', async () => {
    const tech = await technician();
    const job = await f.job(slot(4));
    await f.ok(assign(job, tech.id));
    const done = await f.finish(job.id);
    const before = done.formTemplateId;

    const form = await f.ok<{ id: string; version: number; fields: object[] }>(
      f.api().get(`/api/v1/form-templates/${before}`),
    );
    const next = await f.ok<{ id: string; version: number }>(
      f.api().create(`/api/v1/form-templates/${before}/versions`).send({
        baseVersion: form.version,
        fields: [{ key: 'work_done', type: 'text', label: 'What was done', required: true }],
      }),
      201,
    );
    expect(next.version).toBe(form.version + 1);
    expect((await f.getJob(done.id)).formTemplateId).toBe(before);
    const answered = await f.ok<{ templateVersion: number; fields: object[] }>(
      f.api().get(`/api/v1/jobs/${done.id}/form-response`),
    );
    expect(answered).toMatchObject({ templateVersion: form.version, fields: form.fields });
    expect((await f.job()).formTemplateId).toBe(next.id);

    const stale = await f.api().create(`/api/v1/form-templates/${before}/versions`)
      .send({ baseVersion: form.version, fields: form.fields });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    // Put the checklist back for the other tests.
    await f.ok(f.api().create(`/api/v1/form-templates/${next.id}/versions`)
      .send({ baseVersion: next.version, fields: form.fields }), 201);
  });

  it('does not apply an industry template twice', async () => {
    const response = await f.api().post('/api/v1/industry-templates/apply').send({ template: 'ac_hvac' });
    expect(response.body.error.code).toBe('TEMPLATE_ALREADY_APPLIED');
  });
});

describe('transitions', () => {
  it('refuses to skip ahead, go back or finish without the form', async () => {
    const tech = await technician();
    const job = await f.job(slot(5));
    await f.ok(assign(job, tech.id));
    let current = await f.getJob(job.id);

    for (const target of ['done', 'in_progress']) {
      expect((await f.move(job.id, current.version, s.status[target]!.id)).body.error.code).toBe('TRANSITION_NOT_ALLOWED');
    }
    for (const category of ['accepted', 'en_route', 'on_site', 'in_progress']) {
      current = await f.ok<Job>(f.move(job.id, current.version, s.status[category]!.id));
    }
    expect(current.actualStartedAt).not.toBeNull();
    expect((await f.move(job.id, current.version, s.status['accepted']!.id)).body.error.code).toBe('TRANSITION_NOT_ALLOWED');

    const early = await f.move(job.id, current.version, s.status['done']!.id);
    expect(early.body.error.code).toBe('TRANSITION_REQUIREMENTS_MISSING');
    expect(early.body.error.details.missing.sort()).toEqual(
      ['form:after_photo', 'form:before_photo', 'form:customer_signature', 'form:work_done'],
    );

    await f.completeForm(job.id);
    current = await f.getJob(job.id);
    current = await f.ok<Job>(f.move(job.id, current.version, s.status['done']!.id));
    expect(current.actualCompletedAt).not.toBeNull();

    // Finished: no edits, assignments or cancelling until someone reopens it.
    expect((await f.move(job.id, current.version, s.status['cancelled']!.id, { reason: 'x' })).body.error.code)
      .toBe('TRANSITION_NOT_ALLOWED');
    expect((await f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: current.version, description: 'x' })).body.error.code)
      .toBe('JOB_FINISHED');
  });

  it('needs a reason to cancel, releases the bookings and can be reopened', async () => {
    const tech = await technician();
    const booked = await f.job(slot(6));
    await f.ok(assign(booked, tech.id));
    let current = await f.getJob(booked.id);

    const noReason = await f.move(current.id, current.version, s.status['cancelled']!.id);
    expect(noReason.body.error.details).toEqual({ missing: ['reason'] });
    current = await f.ok<Job>(f.move(current.id, current.version, s.status['cancelled']!.id, { reason: 'Customer away' }));
    expect(current.assignments).toEqual([]);

    const other = await f.job(slot(6));
    await f.ok(assign(other, tech.id));

    await f.ok(f.keyed('post', `/api/v1/jobs/${current.id}/reopen`, { version: current.version }), 400);
    const reopened = await f.ok<Job>(
      f.keyed('post', `/api/v1/jobs/${current.id}/reopen`, { version: current.version, reason: 'Back home' }),
    );
    expect(reopened.status.category).toBe('pending');
    const events = await f.ok<{ items: Array<{ kind: string }> }>(f.api().get(`/api/v1/jobs/${current.id}/events`));
    expect(events.items.map((e) => e.kind)).toContain('reopened');
  });

  it('writes every move and cancellation to the audit log, with who and why', async () => {
    const admin = await connect(inject('database').adminUrl);
    const tech = await technician();
    const job = await f.job(slot(20));
    await f.ok(assign(job, tech.id));
    const asTech = fieldHelpers(t, a, tech.token);
    let current = await asTech.getJob(job.id);
    current = await asTech.ok<Job>(asTech.move(job.id, current.version, s.status['accepted']!.id));
    await f.ok(f.move(job.id, current.version, s.status['done']!.id), 409);
    await f.ok(f.move(job.id, current.version, s.status['cancelled']!.id, { reason: 'Customer away' }));

    const { rows } = await admin.query(
      `SELECT action, user_id, changes FROM audit_log WHERE entity_id = $1 AND action <> 'job.created' ORDER BY id`,
      [job.id],
    );
    await admin.end();
    expect(rows).toEqual([
      { action: 'job.status_changed', user_id: tech.id,
        changes: expect.objectContaining({ to: { statusId: s.status['accepted']!.id, category: 'accepted' } }) },
      { action: 'job.cancelled', user_id: a.adminId,
        changes: expect.objectContaining({
          reason: 'Customer away', from: { statusId: s.status['accepted']!.id, category: 'accepted' },
        }) },
    ]);
  });

  it('pauses on an exception until someone resolves it', async () => {
    let job = await f.job();
    job = await f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/exceptions`,
      { version: job.version, exception: 'on_hold', reason: 'Waiting for a part' }));
    expect((await f.move(job.id, job.version, s.status['accepted']!.id)).body.error.code).toBe('JOB_ON_EXCEPTION');
    job = await f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/exceptions/resolve`, { version: job.version }));
    await f.ok(f.move(job.id, job.version, s.status['accepted']!.id));
  });

  it('keeps both the device time and the server time of a move', async () => {
    const job = await f.job();
    const occurredAt = '2026-01-05T08:30:00.000Z';
    await f.ok(f.move(job.id, job.version, s.status['accepted']!.id, { occurredAt }));
    const events = await f.ok<{ items: Array<{ kind: string; occurredAt: string; at: string }> }>(
      f.api().get(`/api/v1/jobs/${job.id}/events`),
    );
    const moved = events.items.find((e) => e.kind === 'status_changed')!;
    expect(moved.occurredAt).toBe(occurredAt);
    expect(Date.parse(moved.at)).toBeGreaterThan(Date.parse(occurredAt));
  });
});

describe('stale writes', () => {
  it('rejects every write made from an old version', async () => {
    const tech = await technician();
    const job = await f.job(slot(7));
    await f.ok(f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, priority: 'high' }));

    for (const call of [
      f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, priority: 'low' }),
      f.move(job.id, job.version, s.status['accepted']!.id),
      assign(job, tech.id),
    ]) {
      const response = await call;
      expect(response.body.error).toMatchObject({ code: 'JOB_VERSION_CONFLICT', details: { current_version: job.version + 1 } });
    }
  });

  it('lets exactly one of two parallel edits win', async () => {
    const job = await f.job();
    const results = await Promise.all(
      ['one', 'two'].map((description) =>
        f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, description })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  });

  it('replays a repeated command instead of applying it twice', async () => {
    const job = await f.job();
    const key = randomUUID();
    const body = { version: job.version, toStatusId: s.status['accepted']!.id };
    const first = await f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/transitions`, body, key));
    const again = await f.ok<Job>(f.keyed('post', `/api/v1/jobs/${job.id}/transitions`, body, key));
    expect(again.version).toBe(first.version);
  });

  it('refuses a second form save from the same version', async () => {
    const job = await f.job();
    const save = (answers: object) => f.keyed('put', `/api/v1/jobs/${job.id}/form-response`, { version: 0, answers });
    await f.ok(save({ work_done: 'first' }));
    expect((await save({ work_done: 'second' })).body.error.code).toBe('VERSION_CONFLICT');
  });

  it('rejects answers that do not fit the form', async () => {
    const job = await f.job();
    for (const answers of [{ nope: 1 }, { gas_pressure_psi: 'high' }, { filter_cleaned: 'yes' }, { before_photo: 'x' }]) {
      await f.ok(f.keyed('put', `/api/v1/jobs/${job.id}/form-response`, { version: 0, answers }), 400);
    }
  });
});

describe('assignments', () => {
  it('refuses overlapping time for one person and allows back-to-back', async () => {
    const tech = await technician();
    const first = await f.job(slot(8, 9, 2));
    await f.ok(assign(first, tech.id));

    const clash = await f.job(slot(8, 10));
    expect((await assign(clash, tech.id)).body.error.code).toBe('ASSIGNMENT_OVERLAP');
    const next = await f.job(slot(8, 11));
    await f.ok(assign(next, tech.id));
    await f.ok(assign(await f.job(slot(8, 10)), (await technician()).id));
  });

  it('lets only one of several parallel bookings of the same hour succeed', async () => {
    const tech = await technician();
    const jobs = [await f.job(slot(9)), await f.job(slot(9)), await f.job(slot(9))];
    const results = await Promise.all(jobs.map((job) => assign(job, tech.id)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it('frees the time again on unassigning', async () => {
    const tech = await technician();
    let first = await f.job(slot(10));
    first = await f.ok<Job>(assign(first, tech.id));
    await f.ok(f.keyed('post', `/api/v1/jobs/${first.id}/unassign`, { version: first.version, userId: tech.id }));
    await f.ok(assign(await f.job(slot(10)), tech.id));
  });

  it('moves bookings with the job, and refuses a move onto a busy time', async () => {
    const tech = await technician();
    await f.ok(assign(await f.job(slot(11, 14)), tech.id));
    let job = await f.job(slot(11, 9));
    job = await f.ok<Job>(assign(job, tech.id));

    const busy = await f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, ...slot(11, 14) });
    expect(busy.body.error.code).toBe('ASSIGNMENT_OVERLAP');
    const moved = await f.ok<Job>(f.keyed('patch', `/api/v1/jobs/${job.id}`, { version: job.version, ...slot(11, 16) }));
    expect(moved.assignments).toEqual([{ userId: tech.id, ...slot(11, 16) }]);
    const cleared = await f.keyed('patch', `/api/v1/jobs/${job.id}`,
      { version: moved.version, startsAt: null, endsAt: null });
    expect(cleared.body.error.code).toBe('JOB_HAS_ASSIGNMENTS');
  });

  it('needs a time and a person who can do field work', async () => {
    const keeper = await t.createSignedInUser(a, ['storekeeper']);
    const unscheduled = await f.job();
    expect((await assign(unscheduled, (await technician()).id)).body.error.code).toBe('ASSIGNMENT_NEEDS_TIME');
    expect((await assign(unscheduled, keeper.id, slot(12))).body.error.code).toBe('USER_NOT_ELIGIBLE');
  });
});

describe('extra work', () => {
  const request = (helpers: typeof f, jobId: string, amount = '150.00') =>
    helpers.keyed('post', `/api/v1/jobs/${jobId}/extra-work`, { description: 'Replace capacitor', amount });

  it('is approved by someone else, once', async () => {
    const tech = await technician();
    const supervisor = await t.createSignedInUser(a, ['supervisor']);
    const job = await f.job(slot(13));
    await f.ok(assign(job, tech.id));
    const asTech = fieldHelpers(t, a, tech.token);
    const asSupervisor = fieldHelpers(t, a, supervisor.token);

    const asked = await asTech.ok<{ id: string; version: number; status: string }>(request(asTech, job.id), 201);
    await asTech.ok(asTech.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version }), 403);
    const approved = await asSupervisor.ok<{ status: string; decidedBy: string; version: number }>(
      asSupervisor.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version }),
    );
    expect(approved).toMatchObject({ status: 'approved', decidedBy: supervisor.id });
    const again = await asSupervisor.keyed('post', `/api/v1/extra-work/${asked.id}/reject`, { version: approved.version });
    expect(again.body.error.code).toBe('ALREADY_DECIDED');
  });

  it('cannot be approved by the requester unless they are an administrator', async () => {
    const both = await t.createSignedInUser(a, ['field_worker', 'supervisor']);
    const job = await f.job(slot(14));
    await f.ok(assign(job, both.id));
    const me = fieldHelpers(t, a, both.token);
    const asked = await me.ok<{ id: string; version: number }>(request(me, job.id), 201);
    const own = await me.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version });
    expect(own.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
    await f.ok(f.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version }));
  });

  it('rejects amounts the currency cannot hold', async () => {
    const job = await f.job();
    for (const amount of ['1.005', '-5', 'free']) await f.ok(request(f, job.id, amount), 400);
  });
});
