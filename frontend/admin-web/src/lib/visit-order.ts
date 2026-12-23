/**
 * A suggested order for one person's visits, by straight-line distance. It knows nothing of
 * roads, traffic or appointment times, and it only ever suggests: nothing is changed.
 */
import type { Point } from './geo.js';

export function kilometres(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const length = (route: Point[]) =>
  route.slice(1).reduce((sum, point, i) => sum + kilometres(route[i]!, point), 0);

/** Above this many, trying every order takes too long and nearest-next is used. */
const EVERY_ORDER = 8;

/** The first visit stays first: the day starts where it was booked to start. */
export function suggestOrder<T extends Point>(visits: T[]): T[] {
  const [first, ...rest] = visits;
  if (!first || rest.length < 2) return visits;
  if (rest.length > EVERY_ORDER) return nearestNext(first, rest);
  let best = visits;
  let shortest = length(visits);
  const extend = (route: T[], left: T[], travelled: number) => {
    if (travelled >= shortest) return;
    if (!left.length) {
      best = route;
      shortest = travelled;
      return;
    }
    for (const next of left) {
      extend([...route, next], left.filter((v) => v !== next), travelled + kilometres(route.at(-1)!, next));
    }
  };
  extend([first], rest, 0);
  return best;
}

function nearestNext<T extends Point>(first: T, rest: T[]): T[] {
  const route = [first];
  let left = rest;
  while (left.length) {
    const from = route.at(-1)!;
    const next = left.reduce((a, b) => (kilometres(from, b) < kilometres(from, a) ? b : a));
    route.push(next);
    left = left.filter((v) => v !== next);
  }
  // Never suggest something longer than what is already booked.
  return length(route) < length([first, ...rest]) ? route : [first, ...rest];
}
