import type { Tx } from './database/database.js';
import { AppError } from './errors.js';

/**
 * For files, which the database cannot refuse: those of an erased customer are neither taken nor given
 * out, also while the worker is still removing them from storage.
 */
export async function assertNotErased(tx: Tx, jobId: string): Promise<void> {
  const customer = await tx.selectFrom('jobs').innerJoin('customers', 'customers.id', 'jobs.customer_id')
    .select('customers.erased_at').where('jobs.id', '=', jobId).executeTakeFirst();
  if (customer?.erased_at) {
    throw new AppError(409, 'CUSTOMER_ERASED', 'This customer has been erased. Nothing can be added or changed.');
  }
}
