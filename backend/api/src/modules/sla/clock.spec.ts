import { describe, expect, it } from 'vitest';
import { afterWorkingTime, type WorkingCalendar, workingTime } from './calendar.js';
import { type ClockEvent, type ClockInput, pausesOf, readClock, usedPercent } from './clock.js';

const MINUTE = 60_000;
/** Dubai is UTC+4. Monday to Friday, 08:00 to 17:00. 2026-06-03 is a Wednesday. */
const dubai: WorkingCalendar = {
  timezone: 'Asia/Dubai',
  hours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, opensMinute: 480, closesMinute: 1020 })),
  holidays: ['2026-06-04'],
};
/** A time on the wall in Dubai. */
const at = (day: string, time: string) => new Date(`${day}T${time}:00+04:00`);
const after = (from: Date, minutes: number, calendar: WorkingCalendar | null = dubai) =>
  afterWorkingTime(from, minutes * MINUTE, calendar);

describe('working time', () => {
  it.each([
    ['inside one day', at('2026-06-01', '09:00'), 60, at('2026-06-01', '10:00')],
    ['ends exactly at closing time', at('2026-06-01', '16:00'), 60, at('2026-06-01', '17:00')],
    ['carries on the next morning', at('2026-06-01', '16:30'), 60, at('2026-06-02', '08:30')],
    ['starts at opening when raised at night', at('2026-06-01', '22:00'), 30, at('2026-06-02', '08:30')],
    ['starts at opening when raised before work', at('2026-06-02', '05:00'), 30, at('2026-06-02', '08:30')],
    ['skips a holiday', at('2026-06-03', '16:30'), 60, at('2026-06-05', '08:30')],
    ['skips the weekend', at('2026-06-05', '16:30'), 60, at('2026-06-08', '08:30')],
  ])('%s', (_, from, minutes, expected) => {
    expect(after(from, minutes)).toEqual(expected);
    expect(workingTime(from, expected, dubai)).toBe(minutes * MINUTE);
  });

  it('counts every minute without a calendar', () => {
    expect(after(at('2026-06-05', '16:30'), 60 * 24, null)).toEqual(at('2026-06-06', '16:30'));
  });

  it('gives half an hour its place in India', () => {
    const india = { ...dubai, timezone: 'Asia/Kolkata', holidays: [] };
    expect(after(new Date('2026-06-01T02:00:00Z'), 60, india)).toEqual(new Date('2026-06-01T03:30:00Z'));
  });

  it('follows a change of the clocks', () => {
    // London moved to summer time in the night to Sunday 29 March 2026.
    const london: WorkingCalendar = { timezone: 'Europe/London', hours: dubai.hours, holidays: [] };
    expect(after(new Date('2026-03-27T16:30:00Z'), 60, london)).toEqual(new Date('2026-03-30T07:30:00Z'));
  });

  it('is never reached without working hours', () => {
    expect(after(at('2026-06-01', '09:00'), 1, { ...dubai, hours: [] })).toBeNull();
  });

  it('is nothing when the end is not later', () => {
    expect(workingTime(at('2026-06-02', '09:00'), at('2026-06-01', '09:00'), dubai)).toBe(0);
  });
});

describe('the clock of a job', () => {
  const start = at('2026-06-01', '09:00');
  const clock = (events: ClockEvent[], more: Partial<ClockInput>) => readClock({
    terms: { responseMinutes: 60, resolutionMinutes: 240, calendar: dubai }, startedAt: start, events, respondedAt: null,
    completedAt: null, cancelledAt: null, now: at('2026-06-01', '09:30'), missed: { response: null, resolution: null }, ...more,
  });
  const hold = (from: Date, to?: Date): ClockEvent[] => [
    { kind: 'exception_raised', exception: 'on_hold', at: from }, ...(to ? [{ kind: 'exception_resolved' as const, at: to }] : []),
  ];

  it('runs from creation', () => {
    expect(clock([], {})).toMatchObject({
      status: 'active', responseDueAt: at('2026-06-01', '10:00'), resolutionDueAt: at('2026-06-01', '13:00'),
      responseBreachedAt: null, pausedMinutes: 0,
    });
  });

  it('is met when both targets are', () => {
    expect(clock([], { respondedAt: at('2026-06-01', '10:00'), completedAt: at('2026-06-01', '13:00') })).toMatchObject({
      status: 'met', responseBreachedAt: null, resolutionBreachedAt: null,
    });
  });

  it('is breached when either target is, with the time it was due', () => {
    expect(clock([], { respondedAt: at('2026-06-01', '10:01'), completedAt: at('2026-06-01', '12:00') })).toMatchObject({
      status: 'breached', responseBreachedAt: at('2026-06-01', '10:00'), resolutionBreachedAt: null,
    });
  });

  it('stands still on hold, in working time only', () => {
    const paused = clock(hold(at('2026-06-01', '09:30')), { now: at('2026-06-03', '12:00') });
    expect(paused).toMatchObject({ status: 'paused', responseBreachedAt: null, pausedAt: at('2026-06-01', '09:30') });
    // 16:30 to 08:30 the next morning is one working hour.
    const resumed = clock(hold(at('2026-06-01', '16:30'), at('2026-06-02', '08:30')), { respondedAt: at('2026-06-01', '09:10'), now: at('2026-06-02', '08:31') });
    expect(resumed).toMatchObject({ pausedMinutes: 60, resolutionBreachedAt: at('2026-06-01', '13:00') });
  });

  it('gives back the time on hold to both targets, but not to an answer already given', () => {
    const pause = hold(at('2026-06-01', '09:30'), at('2026-06-01', '10:30'));
    expect(clock(pause, { now: at('2026-06-01', '10:31') })).toMatchObject({
      responseDueAt: at('2026-06-01', '11:00'), resolutionDueAt: at('2026-06-01', '14:00'), pausedMinutes: 60,
    });
    expect(clock(pause, { respondedAt: at('2026-06-01', '09:20'), now: at('2026-06-01', '10:31') })).toMatchObject({
      responseDueAt: at('2026-06-01', '10:00'), resolutionDueAt: at('2026-06-01', '14:00'),
    });
  });

  it('does not stop for other exceptions', () => {
    expect(clock([{ kind: 'exception_raised', exception: 'no_show', at: at('2026-06-01', '09:10') }], {}).status).toBe('active');
  });

  it('does not count the time a job was finished before it was reopened', () => {
    const events: ClockEvent[] = [
      { kind: 'status_changed', category: 'in_progress', at: at('2026-06-01', '09:30') },
      { kind: 'status_changed', category: 'done', at: at('2026-06-01', '11:00') },
      { kind: 'reopened', at: at('2026-06-01', '15:00') },
    ];
    expect(clock(events, { respondedAt: at('2026-06-01', '09:30'), now: at('2026-06-01', '15:00') })).toMatchObject({
      status: 'active', pausedMinutes: 240, resolutionDueAt: at('2026-06-01', '17:00'),
    });
  });

  it('keeps what was missed, whatever happens later', () => {
    const missed = { response: at('2026-06-01', '10:00'), resolution: null };
    expect(clock(hold(at('2026-06-01', '10:10'), at('2026-06-01', '12:10')), { missed, now: at('2026-06-01', '12:10') })).toMatchObject({
      responseBreachedAt: at('2026-06-01', '10:00'), responseDueAt: at('2026-06-01', '10:00'), resolutionDueAt: at('2026-06-01', '15:00'),
    });
  });

  it('ends without a verdict when the job is cancelled', () => {
    expect(clock([], { cancelledAt: at('2026-06-01', '09:40') })).toMatchObject({ status: 'cancelled', resolvedAt: null, responseBreachedAt: null });
  });

  it('closes a pause that a finish ended', () => {
    expect(pausesOf([...hold(start), { kind: 'status_changed', category: 'cancelled', at: at('2026-06-01', '10:00') }])).toEqual({
      closed: [[start, at('2026-06-01', '10:00')]], open: at('2026-06-01', '10:00'),
    });
  });

  it('knows how much of a target is used', () => {
    const due = at('2026-06-01', '13:00');
    expect(usedPercent(start, due, 240, at('2026-06-01', '11:00'), dubai)).toBe(50);
    expect(usedPercent(start, due, 240, start, dubai)).toBe(0);
    expect(usedPercent(start, due, 240, at('2026-06-01', '14:00'), dubai)).toBe(100);
  });
});
