/**
 * Counting minutes the way a company works: in its own time zone, inside its working hours and
 * not on its holidays. Without a calendar every minute counts.
 */
export interface WorkingCalendar {
  timezone: string;
  /** 0 is Sunday. Minutes after midnight. A weekday that is missing is closed. */
  hours: Array<{ weekday: number; opensMinute: number; closesMinute: number }>;
  holidays: string[];
}

const MINUTE = 60_000;
const DAY = 86_400_000;
/** Ten years. A target that cannot be reached by then is refused when it is set. */
export const MAX_DAYS = 3660;

const formats = new Map<string, Intl.DateTimeFormat>();
/** How far the zone's wall clock is ahead of UTC at a moment. */
function offsetAt(timezone: string, at: number): number {
  let format = formats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timezone, format);
  }
  const p = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(p['year']!, p['month']! - 1, p['day'], p['hour'], p['minute'], p['second']) - Math.floor(at / 1000) * 1000;
}

const offsets = new Map<string, number>();
/** The moment at which the zone's clocks show this wall time. */
function momentOf(timezone: string, wall: number): number {
  const key = `${timezone}|${wall}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    // Asked twice, because the first answer may lie on the other side of a clock change.
    offset = offsetAt(timezone, wall - offsetAt(timezone, wall));
    if (offsets.size > 50_000) offsets.clear();
    offsets.set(key, offset);
  }
  return wall - offset;
}

/** The working periods from a moment on, day by day. */
function* periods(from: number, calendar: WorkingCalendar): Generator<[number, number]> {
  const holidays = new Set(calendar.holidays);
  const first = Math.floor((from + offsetAt(calendar.timezone, from)) / DAY) * DAY;
  for (let i = 0; i < MAX_DAYS; i += 1) {
    const day = first + i * DAY;
    const hours = calendar.hours.find((h) => h.weekday === new Date(day).getUTCDay());
    if (!hours || holidays.has(new Date(day).toISOString().slice(0, 10))) continue;
    const opens = momentOf(calendar.timezone, day + hours.opensMinute * MINUTE);
    const closes = momentOf(calendar.timezone, day + hours.closesMinute * MINUTE);
    if (closes > from) yield [Math.max(opens, from), closes];
  }
}

/** Working milliseconds between two moments; 0 when the second is not later. */
export function workingTime(from: Date, to: Date, calendar: WorkingCalendar | null): number {
  const end = to.getTime();
  if (end <= from.getTime()) return 0;
  if (!calendar) return end - from.getTime();
  let total = 0;
  for (const [start, stop] of periods(from.getTime(), calendar)) {
    if (start >= end) break;
    total += Math.min(stop, end) - start;
  }
  return total;
}

/** The moment at which that much working time has passed, or null if it never does. */
export function afterWorkingTime(from: Date, duration: number, calendar: WorkingCalendar | null): Date | null {
  if (!calendar) return new Date(from.getTime() + duration);
  let left = duration;
  for (const [start, stop] of periods(from.getTime(), calendar)) {
    if (left <= stop - start) return new Date(start + left);
    left -= stop - start;
  }
  return null;
}
