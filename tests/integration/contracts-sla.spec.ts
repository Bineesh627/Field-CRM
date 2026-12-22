import { randomUUID } from 'node:crypto';
import type { BusinessCalendar, JobSla, SlaPolicy } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sweep } from '../../apps/backend/src/worker/jobs.js';
import { commercialHelpers, day } from '../support/commercial.js';
import type { Job } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let admin: ReturnType<typeof commercialHelpers>;
let workerId: string;
let superuser: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('sla');
  admin = commercialHelpers(t, a);
  workerId = (await t.createSignedInUser(a, ['field_worker'])).id;
  superuser = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await superuser.end();
  await t.close();
});

const code = (response: { status: number; body: { error?: { code: string } } }) => [response.status, response.body.error?.code];
let hour = 0;
/** An hour of the worker's own, starting today or later, inside the contract. */
const visit = () => {
  hour += 1;
  const start = new Date(Date.now() + hour * 3_600_000);
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 1_800_000).toISOString() };
};
async function assigned(body: object = {}): Promise<Job> {
  const job = await admin.job({ ...visit(), ...body });
  return admin.ok<Job>(admin.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: workerId }));
}
const raise = async (id: string, exception: string) => {
  const { version } = await admin.getJob(id);
  return admin.ok<Job>(admin.keyed('post', `/api/v1/jobs/${id}/exceptions`, { version, exception, reason: 'Waiting' }));
};

describe('contract visits', () => {
  it('are used by completing a job, and only by that', async () => {
    const customer = await admin.customer();
    const contract = await admin.contract(customer.id, { visitsTotal: 2, nextVisitOn: day(0), visitIntervalDays: 30 });
    const { status } = await admin.setup();

    const cancelled = await admin.job({ customerId: customer.id, contractId: contract.id, ...visit() });
    await admin.ok(admin.move(cancelled.id, cancelled.version, status['cancelled']!.id, { reason: 'Not today' }));
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 0 });

    const done = await assigned({ customerId: customer.id, contractId: contract.id });
    await raise(done.id, 'revisit');
    const { version } = await admin.getJob(done.id);
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${done.id}/exceptions/resolve`, { version }));
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 0 });
    const finished = await admin.finish(done.id);
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 1, nextVisitOn: day(30), state: 'active' });

    // Reopened, the visit has not been given after all; completed again, it counts once.
    const reopened = await admin.ok<Job>(admin.keyed('post', `/api/v1/jobs/${done.id}/reopen`, { version: finished.version, reason: 'Still leaking' }));
    expect(reopened.status.category).toBe('pending');
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 0 });
    // The checklist is already filled in, so only the customer's signature is needed again.
    let again = await admin.getJob(done.id);
    for (const c of ['accepted', 'en_route', 'on_site', 'in_progress']) {
      again = await admin.ok<Job>(admin.move(done.id, again.version, status[c]!.id));
    }
    await admin.attach(done.id, { kind: 'signature', signedJobVersion: again.version });
    again = await admin.getJob(done.id);
    await admin.ok(admin.move(done.id, again.version, status['done']!.id));
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 1 });
  });

  it('cannot be planned or used beyond what was agreed', async () => {
    const customer = await admin.customer();
    const contract = await admin.contract(customer.id, { visitsTotal: 1 });
    const { jobTypeId } = await admin.setup();
    const create = (body: object = {}) => admin.keyed('post', '/api/v1/jobs', { customerId: customer.id, jobTypeId, contractId: contract.id, ...body });
    // Two people clicking at once plan the last visit once.
    const answers = await Promise.all([create(), create(), create()]);
    expect(answers.filter((r) => r.status === 201)).toHaveLength(1);
    expect(answers.filter((r) => r.status !== 201).map(code)).toEqual(Array(2).fill([409, 'CONTRACT_NOT_USABLE']));

    const stranger = await admin.customer();
    expect((await create({ customerId: stranger.id })).status).toBe(400);
    expect((await create({ contractId: randomUUID() })).status).toBe(400);
    const roomy = await admin.contract(customer.id, { visitsTotal: 5 });
    const late = new Date(Date.now() + 400 * 86_400_000);
    expect(code(await create({
      contractId: roomy.id, startsAt: late.toISOString(), endsAt: new Date(late.getTime() + 3_600_000).toISOString(),
    }))).toEqual([409, 'CONTRACT_NOT_USABLE']);
  });

  it('stop a completion that the contract no longer covers, until the job is taken off it', async () => {
    const customer = await admin.customer();
    const contract = await admin.contract(customer.id, { visitsTotal: 3 });
    const job = await assigned({ customerId: customer.id, contractId: contract.id });
    await admin.post(`/api/v1/contracts/${contract.id}/cancel`, { version: contract.version, reason: 'Moved away' });
    const { status } = await admin.setup();
    let current = await admin.getJob(job.id);
    for (const c of ['accepted', 'en_route', 'on_site', 'in_progress']) {
      current = await admin.ok<Job>(admin.move(job.id, current.version, status[c]!.id));
    }
    await admin.completeForm(job.id);
    current = await admin.getJob(job.id);
    expect(code(await admin.move(job.id, current.version, status['done']!.id))).toEqual([409, 'CONTRACT_NOT_USABLE']);
    expect((await admin.getJob(job.id)).status.category).toBe('in_progress');
    const off = await admin.ok<Job>(admin.keyed('patch', `/api/v1/jobs/${job.id}`, { version: current.version, contractId: null }));
    await admin.ok(admin.move(job.id, off.version, status['done']!.id));
    expect(await admin.getContract(contract.id)).toMatchObject({ visitsUsed: 0, state: 'cancelled' });
  });

  it('are listed when they fall due, and a contract is renewed once', async () => {
    const customer = await admin.customer();
    const due = await admin.contract(customer.id, { nextVisitOn: day(3) });
    const later = await admin.contract(customer.id, { nextVisitOn: day(60) });
    const list = await admin.ok<{ items: Array<{ id: string }> }>(admin.api().get(`/api/v1/contracts?dueBy=${day(7)}&customerId=${customer.id}`));
    expect(list.items.map((c) => c.id)).toEqual([due.id]);
    await admin.job({ customerId: customer.id, contractId: due.id });
    const planned = await admin.ok<{ items: unknown[] }>(admin.api().get(`/api/v1/contracts?dueBy=${day(7)}&customerId=${customer.id}`));
    expect(planned.items).toEqual([]);
    const renewed = await admin.contract(customer.id, { startsOn: day(365), endsOn: day(730), renewsContractId: later.id });
    expect(renewed).toMatchObject({ state: 'upcoming', renewsContractId: later.id });
    const twice = await admin.keyed('post', '/api/v1/contracts', {
      customerId: customer.id, name: 'Again', startsOn: day(365), endsOn: day(730), visitsTotal: 1, renewsContractId: later.id,
    });
    expect(twice.status).toBe(409);
  });
});

describe('SLA', () => {
  const clock = async (id: string) => (await admin.ok<{ sla: JobSla | null }>(admin.api().get(`/api/v1/sla/jobs/${id}`))).sla;
  const policy = (priority: string, body: object = {}) =>
    admin.post<SlaPolicy>('/api/v1/sla/policies', {
      name: `${priority} jobs`, priority, responseMinutes: 60, resolutionMinutes: 240, businessHoursOnly: false, rules: [], ...body,
    }, 201);
  const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000;
  /** Moves a job and all that happened to it into the past, as if the time had gone by. */
  async function age(jobId: string, by: number): Promise<void> {
    const back = `interval '${by} minutes'`;
    await superuser.query(`SET session_replication_role = replica`);
    await superuser.query(`UPDATE jobs SET created_at = created_at - ${back}, actual_started_at = actual_started_at - ${back} WHERE id = $1`, [jobId]);
    await superuser.query(`UPDATE job_events SET at = at - ${back} WHERE job_id = $1`, [jobId]);
    await superuser.query(
      `UPDATE job_sla_instances SET started_at = started_at - ${back}, response_due_at = response_due_at - ${back},
         resolution_due_at = resolution_due_at - ${back}, paused_at = paused_at - ${back} WHERE job_id = $1`, [jobId]);
    await superuser.query(`SET session_replication_role = DEFAULT`);
  }

  it('starts with the job, for priorities that have a policy', async () => {
    await policy('urgent');
    const urgent = await admin.job({ priority: 'urgent' });
    const sla = (await clock(urgent.id))!;
    expect(sla).toMatchObject({ status: 'active', policyName: 'urgent jobs', firstResponseAt: null });
    expect(minutes(sla.startedAt, sla.responseDueAt)).toBe(60);
    expect(minutes(sla.startedAt, sla.resolutionDueAt)).toBe(240);
    expect(await clock((await admin.job({ priority: 'low' })).id)).toBeNull();
    expect(code(await admin.keyed('post', '/api/v1/sla/policies', {
      name: 'Second', priority: 'urgent', responseMinutes: 1, resolutionMinutes: 2, businessHoursOnly: false, rules: [],
    }))).toEqual([409, 'POLICY_EXISTS']);
  });

  it('is met when work starts and ends in time', async () => {
    const job = await assigned({ priority: 'urgent' });
    await admin.finish(job.id);
    expect(await clock(job.id)).toMatchObject({ status: 'met', responseBreachedAt: null, resolutionBreachedAt: null });
  });

  it('stands still while the job is on hold, and gives the time back', async () => {
    const job = await admin.job({ priority: 'urgent' });
    await raise(job.id, 'on_hold');
    const paused = (await clock(job.id))!;
    expect(paused.status).toBe('paused');
    await age(job.id, 600);
    // Ten hours on hold are longer than every target, and none is missed.
    await sweep({ db: t.workerDb });
    expect(await clock(job.id)).toMatchObject({ status: 'paused', responseBreachedAt: null });
    const { version } = await admin.getJob(job.id);
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${job.id}/exceptions/resolve`, { version }));
    const running = (await clock(job.id))!;
    expect(running).toMatchObject({ status: 'active', responseBreachedAt: null, pausedMinutes: 600 });
    expect(Math.round(minutes(running.startedAt, running.responseDueAt))).toBe(660);
  });

  it('warns once for each rule and marks what was missed for good', async () => {
    const boss = await t.createSignedInUser(a, ['supervisor']);
    const high = await policy('high', {
      rules: [
        { target: 'response', thresholdPercent: 50, notifyUserId: boss.id },
        { target: 'response', thresholdPercent: 100, notifyRole: 'supervisor' },
        { target: 'resolution', thresholdPercent: 90, notifyRole: 'supervisor' },
      ],
    });
    expect(high.rules).toHaveLength(3);
    const job = await admin.job({ priority: 'high' });
    const mails = () => t.mailer.sent.filter((m) => m.to === boss.email && m.subject.startsWith('Job')).length;
    await sweep({ db: t.workerDb });
    expect((await clock(job.id))!.escalations).toEqual([]);

    await age(job.id, 35);
    await Promise.all([sweep({ db: t.workerDb }), sweep({ db: t.workerDb }), sweep({ db: t.workerDb })]);
    await t.deliverOutbox();
    expect((await clock(job.id))!.escalations.map((e) => e.thresholdPercent)).toEqual([50]);
    expect(mails()).toBe(1);

    await age(job.id, 30);
    await sweep({ db: t.workerDb });
    await sweep({ db: t.workerDb });
    await t.deliverOutbox();
    const late = (await clock(job.id))!;
    expect(late).toMatchObject({ status: 'active', responseBreachedAt: late.responseDueAt, resolutionBreachedAt: null });
    expect(late.escalations.map((e) => e.thresholdPercent)).toEqual([50, 100]);
    expect(mails()).toBe(2);
    const breached = await admin.ok<{ items: JobSla[] }>(admin.api().get('/api/v1/sla/jobs?breached=true'));
    expect(breached.items.map((c) => c.jobId)).toContain(job.id);

    // An easier priority afterwards does not make the miss go away.
    const { version } = await admin.getJob(job.id);
    await admin.ok(admin.keyed('patch', `/api/v1/jobs/${job.id}`, { version, priority: 'urgent' }));
    expect(await clock(job.id)).toMatchObject({ responseBreachedAt: late.responseDueAt, policyName: 'urgent jobs' });
  });

  it('ends as breached when the work is late', async () => {
    const job = await assigned({ priority: 'urgent' });
    await age(job.id, 300);
    await admin.finish(job.id);
    const sla = (await clock(job.id))!;
    expect(sla).toMatchObject({ status: 'breached', responseBreachedAt: sla.responseDueAt, resolutionBreachedAt: sla.resolutionDueAt });
  });

  it('counts only working hours when the policy says so', async () => {
    const body = { name: 'Office', priority: 'normal', responseMinutes: 60, resolutionMinutes: 480, businessHoursOnly: true, rules: [] };
    expect(code(await admin.keyed('post', '/api/v1/sla/policies', body))).toEqual([409, 'WORKING_HOURS_NEEDED']);
    const hours = Array.from({ length: 7 }, (_, weekday) => ({ weekday, opensMinute: 480, closesMinute: 1020 }));
    const calendar = await admin.ok<BusinessCalendar>(admin.api().put('/api/v1/sla/calendar').send({ hours, holidays: [{ day: day(1), name: 'Holiday' }] }));
    expect(calendar).toMatchObject({ timezone: 'Asia/Dubai', holidays: [{ day: day(1), name: 'Holiday' }] });
    await policy('normal', body);
    const sla = (await clock((await admin.job()).id))!;
    const due = new Date(Date.parse(sla.resolutionDueAt) + 4 * 3_600_000);
    const minute = due.getUTCHours() * 60 + due.getUTCMinutes();
    expect(minute).toBeGreaterThanOrEqual(480);
    expect(minute).toBeLessThanOrEqual(1020);
    expect(due.toISOString().slice(0, 10)).not.toBe(day(1));
    // The hours cannot be taken away from under a policy that needs them.
    expect((await admin.api().put('/api/v1/sla/calendar').send({ hours: [], holidays: [] })).status).toBe(409);
  });

  it('keeps running clocks as they were promised when a policy changes', async () => {
    const job = await admin.job({ priority: 'urgent' });
    const before = (await clock(job.id))!;
    const urgent = (await admin.ok<SlaPolicy[]>(admin.api().get('/api/v1/sla/policies'))).find((p) => p.priority === 'urgent')!;
    await admin.ok(admin.api().patch(`/api/v1/sla/policies/${urgent.id}`).send({ version: urgent.version, responseMinutes: 5 }));
    await raise(job.id, 'no_show');
    expect(await clock(job.id)).toMatchObject({ responseDueAt: before.responseDueAt, status: 'active' });
    const next = (await clock((await admin.job({ priority: 'urgent' })).id))!;
    expect(minutes(next.startedAt, next.responseDueAt)).toBe(5);
  });
});
