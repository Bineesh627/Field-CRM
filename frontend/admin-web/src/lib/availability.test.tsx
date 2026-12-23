import type { Availability, Shift } from '@core-field/shared-types';
import { describe, expect, it } from 'vitest';
import { dayAvailability, overlaps, unavailable } from './availability.js';
import { instant } from './time.js';

const zone = 'Asia/Dubai';
const at = (day: string, time: string) => instant(day, time, zone);
const shift = (from: [string, string], to: [string, string], type: Shift['type'] = 'working'): Shift => ({
  id: from.join(), userId: 'u', startsAt: at(...from), endsAt: at(...to), type, cancelled: false, version: 1,
});

describe('a day of availability', () => {
  const all: Availability = {
    shifts: [
      shift(['2027-01-04', '08:00'], ['2027-01-04', '12:00']),
      shift(['2027-01-04', '13:00'], ['2027-01-04', '17:00']),
      shift(['2027-01-04', '10:00'], ['2027-01-04', '10:30'], 'break'),
      shift(['2027-01-05', '22:00'], ['2027-01-06', '06:00']),
    ],
    leave: [{ userId: 'u', startsAt: at('2027-01-07', '00:00'), endsAt: at('2027-01-08', '00:00') }],
  };
  const of = (day: string) => dayAvailability(all, 'u', day, zone);

  it('is closed outside the shifts of a day that has them', () => {
    expect(of('2027-01-04').off).toEqual([{ from: 0, to: 480 }, { from: 720, to: 780 }, { from: 1020, to: 1440 }]);
    expect(of('2027-01-04').breaks).toEqual([{ from: 600, to: 630 }]);
  });

  it('is open when no shift starts that day, even after a night shift', () => {
    expect(of('2027-01-06').off).toEqual([]);
    expect(of('2027-01-09')).toEqual({ leave: [], breaks: [], off: [] });
    expect(of('2027-01-05').off).toEqual([{ from: 0, to: 1320 }]);
  });

  it('says why a period cannot be booked, across midnight too', () => {
    const why = (from: [string, string], to: [string, string]) => unavailable(all, 'u', at(...from), at(...to), zone);
    expect(why(['2027-01-04', '08:00'], ['2027-01-04', '09:00'])).toBeNull();
    expect(why(['2027-01-04', '10:00'], ['2027-01-04', '11:00'])).toBe('break');
    expect(why(['2027-01-04', '16:00'], ['2027-01-04', '18:00'])).toBe('off');
    expect(why(['2027-01-06', '23:00'], ['2027-01-07', '01:00'])).toBe('leave');
    expect(why(['2027-01-05', '23:00'], ['2027-01-06', '01:00'])).toBeNull();
  });

  it('marks leave, and finds what runs into it', () => {
    expect(of('2027-01-07').leave).toEqual([{ from: 0, to: 1440 }]);
    expect(overlaps({ from: 60, to: 120 }, of('2027-01-07').leave)).toBe(true);
    expect(overlaps({ from: 480, to: 600 }, of('2027-01-04').breaks)).toBe(false);
  });
});
