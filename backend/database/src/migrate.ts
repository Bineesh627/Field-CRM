import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations', import.meta.url));

/** Applies pending migrations in order. Run with the migration identity, never a runtime login. */
export async function migrate(
  databaseUrl: string,
  log: (message: string) => void = () => {},
  /** Stop after this many pending files; used to test an upgrade of a populated database. */
  count = Number.POSITIVE_INFINITY,
): Promise<string[]> {
  const applied = await runner({
    databaseUrl,
    dir: MIGRATIONS_DIR,
    direction: 'up',
    count,
    migrationsTable: 'pgmigrations',
    checkOrder: true,
    singleTransaction: true,
    logger: { info: log, warn: log, error: log, debug: () => {} },
  });
  return applied.map((migration) => migration.name);
}
