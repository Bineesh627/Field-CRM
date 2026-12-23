import type { ClientBase } from 'pg';

/**
 * Backfill pattern under forced RLS (C-06, ADR-018). The migration identity is subject to
 * RLS, so a plain UPDATE changes nothing. Visit each tenant with its context set.
 * Call inside a transaction, and compare the returned count with what you expect.
 */
export async function forEachTenant(
  db: ClientBase,
  work: (tenantId: string) => Promise<number>,
): Promise<number> {
  await db.query('SET LOCAL ROLE cf_provisioner');
  const { rows } = await db.query<{ id: string }>('SELECT public.list_tenant_ids() AS id');
  await db.query('RESET ROLE');

  let total = 0;
  for (const { id } of rows) {
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [id]);
    total += await work(id);
  }
  await db.query(`SELECT set_config('app.tenant_id', '', true)`);
  return total;
}
