import type { Tx } from './database/database.js';

/**
 * Next document number for a tenant. Call inside the transaction that creates the document:
 * the row lock serialises callers and a rollback leaves no gap.
 */
export async function nextNumber(tx: Tx, tenantId: string, kind: string): Promise<string> {
  const row = await tx
    .insertInto('number_sequences')
    .values({ tenant_id: tenantId, kind, last: 1 })
    .onConflict((oc) =>
      oc
        .columns(['tenant_id', 'kind'])
        .doUpdateSet((eb) => ({ last: eb('number_sequences.last', '+', '1') })),
    )
    .returning('last')
    .executeTakeFirstOrThrow();
  return String(row.last);
}
