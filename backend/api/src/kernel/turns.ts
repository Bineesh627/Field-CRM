import { busy } from './errors.js';

interface Line {
  taken: number;
  waiting: Array<() => void>;
}

/**
 * Lets each key, such as a company, hold only so many places at once. Whoever finds none waits in
 * order, and is told that the service is busy when that takes too long.
 */
export class Turns {
  private readonly lines = new Map<string, Line>();

  constructor(
    private readonly limit: number,
    private readonly waitMs: number,
  ) {}

  /** Resolves with the function that gives the place back. Calling it twice does no harm. */
  async take(key: string): Promise<() => void> {
    let line = this.lines.get(key);
    if (!line) this.lines.set(key, (line = { taken: 0, waiting: [] }));
    if (line.taken < this.limit) line.taken++;
    else await this.wait(line);

    let held = true;
    return () => {
      if (!held) return;
      held = false;
      // The place goes straight to the next one waiting, so nobody can slip in between.
      const next = line.waiting.shift();
      if (next) next();
      else if (--line.taken === 0) this.lines.delete(key);
    };
  }

  private wait(line: Line): Promise<void> {
    return new Promise((resolve, reject) => {
      const start = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        line.waiting.splice(line.waiting.indexOf(start), 1);
        reject(busy());
      }, this.waitMs);
      line.waiting.push(start);
    });
  }
}
