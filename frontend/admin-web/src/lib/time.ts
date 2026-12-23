/**
 * Scheduling happens in the company's time zone, whatever the viewer's computer is set to.
 * A "day" here is a calendar date written YYYY-MM-DD, with no zone attached.
 */
export type Day = string;

const DAY_MS = 86_400_000;

/** The wall-clock parts of an instant in a zone. */
function wall(instant: Date, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }).formatToParts(instant).map((p) => [p.type, p.value]),
  );
  return {
    day: `${parts['year']}-${parts['month']}-${parts['day']}`,
    time: `${parts['hour']}:${parts['minute']}`,
    utc: Date.UTC(+parts['year']!, +parts['month']! - 1, +parts['day']!, +parts['hour']!, +parts['minute']!),
  };
}

export const dayOf = (iso: string | Date, zone: string): Day => wall(new Date(iso), zone).day;
export const timeOf = (iso: string | Date, zone: string): string => wall(new Date(iso), zone).time;

/** The instant at which clocks in the zone show this date and time. */
export function instant(day: Day, time: string, zone: string): string {
  const target = Date.parse(`${day}T${time}:00Z`);
  // Correct by the zone's offset, twice, so a change of offset near the time is picked up.
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const shown = wall(new Date(guess), zone).utc;
    guess += target - shown;
  }
  return new Date(guess).toISOString();
}

export function addDays(day: Day, count: number): Day {
  return new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10);
}

export const today = (zone: string): Day => dayOf(new Date(), zone);

/** 0 is Sunday. */
export const weekday = (day: Day): number => new Date(`${day}T00:00:00Z`).getUTCDay();

export const startOfWeek = (day: Day): Day => addDays(day, -((weekday(day) + 6) % 7));

/** The whole weeks that cover a month, Monday first. */
export function monthGrid(day: Day): Day[] {
  const first = `${day.slice(0, 7)}-01`;
  const start = startOfWeek(first);
  const next = addDays(first, 32).slice(0, 7);
  const days: Day[] = [];
  for (let d = start; d.slice(0, 7) < next || days.length % 7 !== 0; d = addDays(d, 1)) days.push(d);
  return days;
}

export function addMonths(day: Day, count: number): Day {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(year!, month! - 1 + count, 1)).toISOString().slice(0, 10);
}

/** Minutes after the zone's midnight of `day`, clipped to that day. */
export function minutesInto(iso: string, day: Day, zone: string): number {
  const value = Date.parse(iso) - Date.parse(instant(day, '00:00', zone));
  return Math.min(Math.max(value / 60_000, 0), 1440);
}
