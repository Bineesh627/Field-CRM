/** Shifts, leave and attendance, and what they stop a dispatcher doing. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fieldHelpers } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

interface Row { id: string; version: number; status?: string; userId: string }

let t: TestApp;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('crew');
  b = await t.createTenant('rival');
});
afterAll(() => t.close());

const admin = () => fieldHelpers(t, a);
const as = (token: string) => fieldHelpers(t, a, token);
const worker = () => t.createSignedInUser(a, ['field_worker']);
/** A time in January 2027, given in Dubai (UTC+4) wall-clock time. */
const local = (day: number, hour: number) => new Date(Date.UTC(2027, 0, day, hour - 4)).toISOString();

async function leaveFor(userId: string, day: number, days = 1) {
  return admin().ok<Row>(admin().keyed('post', '/api/v1/leave',
    { userId, type: 'annual', startsAt: local(day, 0), endsAt: local(day + days, 0) }), 201);
}
const approve = (leave: Row, f = admin()) =>
  f.keyed('post', `/api/v1/leave/${leave.id}/approve`, { version: leave.version });
const shift = (userId: string, from: string, to: string, type = 'working') =>
  admin().ok<Row>(admin().keyed('post', '/api/v1/shifts', { userId, startsAt: from, endsAt: to, type }), 201);

async function book(userId: string, startsAt: string, endsAt: string) {
  const job = await admin().job();
  return admin().keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId, startsAt, endsAt });
}

describe('approved leave', () => {
  it('refuses a booking and a reschedule, while pending and cancelled leave do not', async () => {
    const person = await worker();
    const leave = await leaveFor(person.id, 5);
    expect((await book(person.id, local(5, 9), local(5, 10))).status).toBe(200); // still pending
    const other = await leaveFor(person.id, 6);
    const approved = await admin().ok<Row>(approve(other));
    const refused = await book(person.id, local(6, 9), local(6, 10));
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain('ASSIGNEE_ON_LEAVE');

    // Moving a booked job into the leave is the same booking by another door.
    const job = await admin().job({ startsAt: local(7, 9), endsAt: local(7, 10) });
    const booked = await admin().ok<{ version: number }>(
      admin().keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: person.id }));
    await admin().ok(admin().keyed('patch', `/api/v1/jobs/${job.id}`,
      { version: booked.version, startsAt: local(6, 9), endsAt: local(6, 10) }), 409);

    await admin().ok(admin().keyed('post', `/api/v1/leave/${approved.id}/cancel`, { version: approved.version }));
    expect((await book(person.id, local(6, 9), local(6, 10))).status).toBe(200);
    expect(leave.status).toBe('pending');
  });

  it('is not approved over unfinished work until the job is reassigned', async () => {
    const person = await worker();
    const job = await admin().job({ startsAt: local(9, 9), endsAt: local(9, 10) });
    const booked = await admin().ok<{ version: number }>(
      admin().keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: person.id }));
    const leave = await leaveFor(person.id, 9);
    const refused = await approve(leave);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain(job.id);

    await admin().ok(admin().keyed('post', `/api/v1/jobs/${job.id}/unassign`, { version: booked.version, userId: person.id }));
    await admin().ok(approve(leave));
  });

  it('and a booking made at the same moment: exactly one succeeds', async () => {
    const person = await worker();
    for (const day of [11, 12, 13, 14, 15]) {
      const leave = await leaveFor(person.id, day);
      const job = await admin().job({ startsAt: local(day, 9), endsAt: local(day, 10) });
      const both = await Promise.all([
        approve(leave),
        admin().keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: person.id }),
      ]);
      expect(both.map((r) => r.status).sort(), JSON.stringify(both.map((r) => r.body))).toEqual([200, 409]);
    }
  });

  it('is approved by someone else, unless the requester is an administrator', async () => {
    const boss = await t.createSignedInUser(a, ['supervisor']);
    const f = as(boss.token);
    const own = await f.ok<Row>(f.keyed('post', '/api/v1/leave',
      { type: 'sick', startsAt: local(16, 0), endsAt: local(17, 0) }), 201);
    await f.ok(approve(own, f), 403);
    await admin().ok(approve(own));
  });

  it('is asked for by each person for themselves, and only approvers see everyone', async () => {
    const one = await worker();
    const two = await worker();
    const f = as(one.token);
    await f.ok(f.keyed('post', '/api/v1/leave',
      { userId: two.id, type: 'annual', startsAt: local(18, 0), endsAt: local(19, 0) }), 403);
    const theirs = await leaveFor(two.id, 18);
    const mine = await f.ok<{ items: Row[] }>(f.api().get(`/api/v1/leave?userId=${two.id}`));
    expect(mine.items).toEqual([]);
    await f.ok(approve(theirs, f), 403);
    await f.ok(f.keyed('post', `/api/v1/leave/${theirs.id}/cancel`, { version: theirs.version }), 404);
  });
});

describe('shifts', () => {
  it('limit the days that have one, and leave other days open', async () => {
    const person = await worker();
    await shift(person.id, local(20, 8), local(20, 17));
    await shift(person.id, local(20, 12), local(20, 13), 'break');

    expect((await book(person.id, local(20, 9), local(20, 10))).status).toBe(200);
    expect(JSON.stringify((await book(person.id, local(20, 17), local(20, 18))).body)).toContain('ASSIGNEE_OFF_SHIFT');
    expect(JSON.stringify((await book(person.id, local(20, 11), local(20, 13))).body)).toContain('ASSIGNEE_ON_BREAK');
    // The next day has no shift at all.
    expect((await book(person.id, local(21, 22), local(21, 23))).status).toBe(200);
  });

  it('count by the company day, across midnight', async () => {
    const person = await worker();
    await shift(person.id, local(23, 20), local(24, 4)); // a night shift
    expect((await book(person.id, local(23, 23), local(24, 2))).status).toBe(200);
    // 02:00 in Dubai is still the 23rd in UTC; the company day is what counts.
    expect((await book(person.id, local(23, 15), local(23, 16))).status).toBe(409);
    // No shift starts on the 24th, so that day is open.
    expect((await book(person.id, local(24, 9), local(24, 10))).status).toBe(200);
  });

  it('are managed by dispatchers, seen by their owner, and can be cancelled', async () => {
    const dispatcher = await t.createSignedInUser(a, ['dispatcher']);
    const person = await worker();
    const other = await worker();
    const f = as(dispatcher.token);
    const made = await f.ok<Row>(f.keyed('post', '/api/v1/shifts',
      { userId: person.id, startsAt: local(25, 8), endsAt: local(25, 17) }), 201);
    await shift(other.id, local(25, 8), local(25, 17));

    const mine = as(person.token);
    const range = `from=${local(25, 0)}&to=${local(26, 0)}`;
    const seen = await mine.ok<{ shifts: Row[] }>(mine.api().get(`/api/v1/availability?${range}&userId=${other.id}`));
    expect(seen.shifts.map((s) => s.userId)).toEqual([person.id]);
    await mine.ok(mine.keyed('patch', `/api/v1/shifts/${made.id}`, { version: made.version, cancelled: true }), 403);

    await f.ok(f.keyed('patch', `/api/v1/shifts/${made.id}`, { version: made.version, cancelled: true }));
    await f.ok(f.keyed('patch', `/api/v1/shifts/${made.id}`, { version: made.version, cancelled: true }), 409);
    expect((await book(person.id, local(25, 20), local(25, 21))).status).toBe(200);
  });

  it('refuses impossible periods', async () => {
    const person = await worker();
    for (const [from, to] of [[local(27, 9), local(27, 9)], [local(27, 0), local(28, 1)]] as const) {
      await admin().ok(admin().keyed('post', '/api/v1/shifts', { userId: person.id, startsAt: from, endsAt: to }), 400);
    }
    await admin().ok(admin().api().get(`/api/v1/availability?from=${local(1, 0)}&to=2027-06-01T00:00:00.000Z`), 400);
  });
});

describe('attendance', () => {
  it('keeps one open record per person, even when two arrive together', async () => {
    const person = await worker();
    const f = as(person.token);
    const both = await Promise.all([1, 2].map(() => f.keyed('post', '/api/v1/attendance/check-in', {})));
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    await f.ok(f.keyed('post', '/api/v1/attendance/check-out', {}));
    await f.ok(f.keyed('post', '/api/v1/attendance/check-out', {}), 409);
  });

  it('is corrected by a supervisor, audited, and private to its owner', async () => {
    const person = await worker();
    const colleague = await worker();
    const boss = await t.createSignedInUser(a, ['supervisor']);
    const f = as(person.token);
    const row = await f.ok<Row>(f.keyed('post', '/api/v1/attendance/check-in', {}), 201);
    const earlier = new Date(Date.now() - 3_600_000).toISOString();
    await f.ok(f.keyed('patch', `/api/v1/attendance/${row.id}`, { version: row.version, checkInAt: earlier }), 403);

    const s = as(boss.token);
    await s.ok(s.keyed('patch', `/api/v1/attendance/${row.id}`, { version: row.version, checkInAt: earlier }));
    const log = await s.ok<{ items: Array<{ action: string }> }>(s.api().get('/api/v1/audit-log?action=attendance.'));
    expect(log.items.map((e) => e.action)).toContain('attendance.corrected');

    const c = as(colleague.token);
    const seen = await c.ok<{ items: Row[] }>(c.api().get(`/api/v1/attendance?userId=${person.id}`));
    expect(seen.items).toEqual([]);
  });
});

describe('another company', () => {
  it('cannot see or change any of it', async () => {
    const person = await worker();
    const made = await shift(person.id, local(29, 8), local(29, 17));
    const leave = await leaveFor(person.id, 30);
    const rival = fieldHelpers(t, b);
    const range = `from=${local(29, 0)}&to=${local(31, 0)}`;
    expect(await rival.ok(rival.api().get(`/api/v1/availability?${range}`))).toEqual({ shifts: [], leave: [] });
    await rival.ok(rival.keyed('patch', `/api/v1/shifts/${made.id}`, { version: 1, cancelled: true }), 404);
    await rival.ok(rival.keyed('post', `/api/v1/leave/${leave.id}/approve`, { version: 1 }), 404);
    await rival.ok(rival.keyed('post', '/api/v1/shifts',
      { userId: person.id, startsAt: local(29, 8), endsAt: local(29, 9) }), 404);
  });
});
