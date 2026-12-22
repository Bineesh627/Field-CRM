import { describe, expect, it } from 'vitest';
import { addDays, addMonths, dayOf, instant, minutesInto, monthGrid, startOfWeek, timeOf } from './time.js';

describe('company time', () => {
  it('reads and writes wall-clock time in the zone, not the computer', () => {
    expect(instant('2026-03-10', '09:30', 'Asia/Dubai')).toBe('2026-03-10T05:30:00.000Z');
    expect(timeOf('2026-03-10T05:30:00.000Z', 'Asia/Dubai')).toBe('09:30');
    expect(dayOf('2026-03-09T22:00:00.000Z', 'Asia/Dubai')).toBe('2026-03-10');
  });

  it('follows the offset across a clock change', () => {
    expect(instant('2026-03-28', '09:00', 'Europe/London')).toBe('2026-03-28T09:00:00.000Z');
    expect(instant('2026-03-30', '09:00', 'Europe/London')).toBe('2026-03-30T08:00:00.000Z');
    expect(minutesInto('2026-03-29T08:00:00.000Z', '2026-03-29', 'Europe/London')).toBe(8 * 60);
  });

  it('keeps a booking from another day inside the day shown', () => {
    expect(minutesInto('2026-03-09T00:00:00.000Z', '2026-03-10', 'UTC')).toBe(0);
    expect(minutesInto('2026-03-12T00:00:00.000Z', '2026-03-10', 'UTC')).toBe(1440);
  });

  it('counts calendar days, weeks from Monday and whole month grids', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-01');
    expect(startOfWeek('2026-03-15')).toBe('2026-03-09');
    const grid = monthGrid('2026-03-15');
    expect([grid[0], grid.at(-1), grid.length]).toEqual(['2026-02-23', '2026-04-05', 42]);
  });
});
