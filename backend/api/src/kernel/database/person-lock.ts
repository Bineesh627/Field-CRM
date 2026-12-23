import { sql } from 'kysely';
import type { Tx } from './database.js';

/**
 * Serialises everything that changes one person's time: bookings, shifts and leave approval.
 * Of two requests that cannot both be true, the second sees what the first committed.
 */
export async function lockPerson(tx: Tx, tenantId: string, userId: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`assign:${tenantId}:${userId}`}, 0))`.execute(tx);
}
