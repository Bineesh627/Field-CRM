/** Where one person cannot be booked on one company day, as the server will judge it. */
import type { Availability } from '@core-field/shared-types';
import { addDays, type Day, dayOf, minutesInto } from './time.js';

/** Minutes after the company's midnight. */
export interface Span {
  from: number;
  to: number;
}

export interface DayAvailability {
  leave: Span[];
  breaks: Span[];
  /** Outside working shifts, on a day that has one. A day with no shift is open. */
  off: Span[];
}

export function dayAvailability(all: Availability, userId: string, day: Day, zone: string): DayAvailability {
  const clip = (entry: { startsAt: string; endsAt: string }): Span => ({
    from: minutesInto(entry.startsAt, day, zone), to: minutesInto(entry.endsAt, day, zone),
  });
  const real = (span: Span) => span.to > span.from;
  const shifts = all.shifts.filter((s) => s.userId === userId && !s.cancelled);
  const working = shifts.filter((s) => s.type === 'working');

  const off: Span[] = [];
  if (working.some((s) => dayOf(s.startsAt, zone) === day)) {
    let covered = 0;
    for (const span of working.map(clip).filter(real).sort((a, b) => a.from - b.from)) {
      if (span.from > covered) off.push({ from: covered, to: span.from });
      covered = Math.max(covered, span.to);
    }
    if (covered < 1440) off.push({ from: covered, to: 1440 });
  }
  return {
    leave: all.leave.filter((l) => l.userId === userId).map(clip).filter(real),
    breaks: shifts.filter((s) => s.type === 'break').map(clip).filter(real),
    off,
  };
}

export const overlaps = (a: Span, spans: Span[]) => spans.some((b) => a.from < b.to && b.from < a.to);

export type Unavailable = 'leave' | 'break' | 'off';

/** Why the person cannot be booked for this period, or null. Each company day is judged apart. */
export function unavailable(
  all: Availability, userId: string, startsAt: string, endsAt: string, zone: string,
): Unavailable | null {
  const last = dayOf(new Date(Date.parse(endsAt) - 1), zone);
  for (let day = dayOf(startsAt, zone); day <= last; day = addDays(day, 1)) {
    const booking = { from: minutesInto(startsAt, day, zone), to: minutesInto(endsAt, day, zone) };
    const found = dayAvailability(all, userId, day, zone);
    for (const reason of ['leave', 'break', 'off'] as const) {
      if (overlaps(booking, reason === 'break' ? found.breaks : found[reason])) return reason;
    }
  }
  return null;
}
