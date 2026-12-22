import type { Tx } from './database/database.js';

export type OutboxTopic =
  | 'user.invited' | 'auth.password_reset' | 'import.requested' | 'portal.link_requested'
  | 'invoice.reminder' | 'sla.escalated' | 'export.requested' | 'whatsapp.event' | 'ai.requested';

/** Written in the same transaction as the change. Payloads carry IDs, never secrets. */
export async function addToOutbox(
  tx: Tx,
  tenantId: string,
  topic: OutboxTopic,
  payload: Record<string, string>,
): Promise<void> {
  await tx
    .insertInto('outbox')
    .values({ tenant_id: tenantId, topic, payload: JSON.stringify(payload), published_at: null })
    .execute();
}
