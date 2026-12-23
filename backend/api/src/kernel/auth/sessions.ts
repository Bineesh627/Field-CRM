import type { Schema } from '../database/schema.js';
import type { Tx } from '../database/database.js';

type Reason = NonNullable<Schema['sessions']['revoked_reason']>;

export async function revokeSessionFamily(tx: Tx, familyId: string, reason: Reason): Promise<void> {
  await tx
    .updateTable('sessions')
    .set({ revoked_at: new Date(), revoked_reason: reason })
    .where('family_id', '=', familyId)
    .where('revoked_at', 'is', null)
    .execute();
}

export async function revokeUserSessions(tx: Tx, userId: string, reason: Reason): Promise<void> {
  await tx
    .updateTable('sessions')
    .set({ revoked_at: new Date(), revoked_reason: reason })
    .where('user_id', '=', userId)
    .where('revoked_at', 'is', null)
    .execute();
}
