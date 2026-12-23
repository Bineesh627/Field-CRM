/** What a job's history means for its clock. No database here, so every rule can be tested alone. */
import type { SlaStatus } from '@core-field/validation';
import { afterWorkingTime, MAX_DAYS, type WorkingCalendar, workingTime } from './calendar.js';

export interface ClockEvent {
  kind: 'exception_raised' | 'exception_resolved' | 'status_changed' | 'reopened';
  at: Date;
  /** The kind of exception, for exception_raised. */
  exception?: string;
  /** Where a status change led. */
  category?: string;
}

/** The targets and the calendar as they were when the clock was set. */
export interface ClockTerms {
  responseMinutes: number;
  resolutionMinutes: number;
  calendar: WorkingCalendar | null;
}

export interface ClockInput {
  terms: ClockTerms;
  startedAt: Date;
  events: ClockEvent[];
  /** When work first started. */
  respondedAt: Date | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  now: Date;
  /** A target that was missed stays missed, with the time it was due. */
  missed: { response: Date | null; resolution: Date | null };
}

export interface Clock {
  status: SlaStatus;
  responseDueAt: Date;
  resolutionDueAt: Date;
  firstResponseAt: Date | null;
  resolvedAt: Date | null;
  responseBreachedAt: Date | null;
  resolutionBreachedAt: Date | null;
  pausedAt: Date | null;
  pausedMinutes: number;
}

const MINUTE = 60_000;

/**
 * The clock stands still while a job is on hold and between its completion and a reopening. It
 * does not for a no-show or a revisit: only "on hold" pauses it.
 */
export function pausesOf(events: ClockEvent[]): { closed: Array<[Date, Date]>; open: Date | null } {
  const closed: Array<[Date, Date]> = [];
  let open: Date | null = null;
  const close = (at: Date) => {
    if (open) closed.push([open, at]);
    open = null;
  };
  for (const event of events) {
    if (event.kind === 'exception_raised') {
      if (event.exception === 'on_hold') open = event.at;
    } else if (event.kind === 'status_changed') {
      if (event.category !== 'done' && event.category !== 'cancelled') continue;
      close(event.at);
      open = event.at;
    } else {
      close(event.at);
    }
  }
  return { closed, open };
}

export function readClock(input: ClockInput): Clock {
  const { terms, startedAt, now } = input;
  const { calendar } = terms;
  const pauses = pausesOf(input.events);
  const finished = input.completedAt ?? input.cancelledAt;
  // The last stretch of a finished job is the end of the work, not a pause.
  const pausedAt = finished ? null : pauses.open;
  const respondedAt = input.respondedAt ?? input.completedAt;
  /** A pause moves a target only if it began before the target was due and before it was reached. */
  const dueAfter = (minutes: number, until: Date | null): Date => {
    let still = 0;
    const due = () => afterWorkingTime(startedAt, minutes * MINUTE + still, calendar)
      ?? new Date(startedAt.getTime() + MAX_DAYS * 86_400_000);
    for (const [from, to] of pauses.closed) {
      if (from >= due() || (until && from >= until)) break;
      still += workingTime(from, to, calendar);
    }
    return due();
  };

  const reached = finished ?? pausedAt ?? now;
  const responseDueAt = input.missed.response ?? dueAfter(terms.responseMinutes, respondedAt);
  const resolutionDueAt = input.missed.resolution ?? dueAfter(terms.resolutionMinutes, null);
  const responseBreachedAt = (respondedAt ?? reached) > responseDueAt ? responseDueAt : input.missed.response;
  const resolutionBreachedAt = reached > resolutionDueAt ? resolutionDueAt : input.missed.resolution;
  const status: SlaStatus = input.completedAt
    ? (responseBreachedAt || resolutionBreachedAt ? 'breached' : 'met')
    : input.cancelledAt ? 'cancelled' : pausedAt ? 'paused' : 'active';
  return {
    status, responseDueAt, resolutionDueAt, firstResponseAt: respondedAt, resolvedAt: input.completedAt,
    responseBreachedAt, resolutionBreachedAt, pausedAt,
    pausedMinutes: Math.round(pauses.closed.reduce((sum, [from, to]) => sum + workingTime(from, to, calendar), 0) / MINUTE),
  };
}

/** How much of a target is used up, in percent. */
export function usedPercent(startedAt: Date, dueAt: Date, minutes: number, now: Date, calendar: WorkingCalendar | null): number {
  if (now >= dueAt) return 100;
  // Counted back from the due time, which already includes the pauses.
  return 100 - (workingTime(now < startedAt ? startedAt : now, dueAt, calendar) / (minutes * MINUTE)) * 100;
}
