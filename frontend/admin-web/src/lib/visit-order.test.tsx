import { describe, expect, it } from 'vitest';
import { kilometres, length, suggestOrder } from './visit-order.js';

const stop = (id: string, lng: number) => ({ id, lat: 25, lng });
const ids = (route: Array<{ id: string }>) => route.map((s) => s.id).join('');

describe('suggested visit order', () => {
  it('measures straight-line distance', () => {
    expect(kilometres({ lat: 25, lng: 55 }, { lat: 26, lng: 55 })).toBeCloseTo(111.2, 0);
  });

  it('keeps the first visit and shortens the rest, leaving the input alone', () => {
    const booked = [stop('a', 55.0), stop('c', 55.3), stop('b', 55.1), stop('d', 55.4)];
    const suggested = suggestOrder(booked);
    expect(ids(suggested)).toBe('abcd');
    expect(length(suggested)).toBeLessThan(length(booked));
    expect(ids(booked)).toBe('acbd');
  });

  it('has nothing to suggest for two visits, or an order already shortest', () => {
    for (const booked of [[stop('a', 55.2), stop('b', 55)], [stop('a', 55), stop('b', 55.1), stop('c', 55.2)]]) {
      expect(suggestOrder(booked)).toEqual(booked);
    }
  });

  it('handles a long day without trying every order', () => {
    const booked = [0, 5, 2, 9, 1, 7, 4, 11, 3, 10, 6, 8].map((n) => stop(String(n), 55 + n / 100));
    const suggested = suggestOrder(booked);
    expect(suggested).toHaveLength(booked.length);
    expect(suggested.map((s) => Number(s.id))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});
