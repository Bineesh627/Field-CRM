/** The worker's part: erasing what is due, removing the files, and removing texts that are old enough. */
import type { ErasureRefusal } from '@core-field/validation';
import { sql } from 'kysely';
import type { Database, Tx } from '../../kernel/database/database.js';
import type { RequestMeta } from '../../kernel/request.js';
import type { Storage } from '../../kernel/storage.js';
import type { AuditService } from '../audit/audit.service.js';

const SYSTEM: RequestMeta = { requestId: 'worker', ip: null, userAgent: null };
/** An upload that had begun before the erasure has ended by then, and its file goes with the others. */
export const FILES_AFTER_MINUTES = 15;

interface Deps {
  db: Database;
  storage: Pick<Storage, 'delete'>;
}

/** Every step can be repeated: what is done already is not done again. */
export async function runErasures(deps: Deps, audit: AuditService, tenantId: string, now: Date): Promise<void> {
  const failures: unknown[] = [];
  const due = await deps.db.withTenant(tenantId, (tx) => tx.selectFrom('erasure_requests').select('id')
    .where('status', '=', 'waiting').where('erase_after', '<=', now).orderBy('erase_after').execute());
  for (const { id } of due) {
    await deps.db.withTenant(tenantId, (tx) => erase(tx, audit, tenantId, id)).catch((error: unknown) => failures.push(error));
  }

  const settled = new Date(now.getTime() - FILES_AFTER_MINUTES * 60_000);
  const files = await deps.db.withTenant(tenantId, (tx) => tx.selectFrom('erasure_files as f')
    .innerJoin('erasure_requests as r', (join) => join.onRef('r.tenant_id', '=', 'f.tenant_id').onRef('r.id', '=', 'f.request_id'))
    .select(['f.request_id', 'f.storage_key']).where('f.deleted_at', 'is', null).where('r.erased_at', '<=', settled).limit(1000).execute());
  for (const file of files) {
    try {
      await deps.storage.delete(file.storage_key);
      await deps.db.withTenant(tenantId, (tx) => tx.updateTable('erasure_files').set({ deleted_at: new Date() })
        .where('request_id', '=', file.request_id).where('storage_key', '=', file.storage_key).execute());
    } catch (error) {
      failures.push(error);
    }
  }
  await deps.db.withTenant(tenantId, (tx) => tx.updateTable('erasure_requests').set({ status: 'completed', completed_at: new Date() })
    .where('status', '=', 'erasing').where('erased_at', '<=', settled)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('erasure_files as f').select('f.request_id')
      .whereRef('f.request_id', '=', 'erasure_requests.id').where('f.deleted_at', 'is', null))))
    .execute());
  if (failures.length) throw new AggregateError(failures, (failures[0] as Error).message);
}

async function erase(tx: Tx, audit: AuditService, tenantId: string, requestId: string): Promise<void> {
  const { rows: [answer] } = await sql<{ outcome: string }>`select erase_customer(${requestId}) as outcome`.execute(tx);
  const outcome = answer!.outcome;
  // 'busy' is tried again at the next run, and so is one whose time has not come by the database's clock.
  if (!['erased', 'open_work', 'on_hold'].includes(outcome)) return;
  const refused = outcome !== 'erased';
  if (refused) {
    await tx.updateTable('erasure_requests').set({ status: 'refused', refusal: outcome as ErasureRefusal, closed_at: new Date() })
      .where('id', '=', requestId).execute();
  }
  const { customer_id } = await tx.selectFrom('erasure_requests').select('customer_id').where('id', '=', requestId).executeTakeFirstOrThrow();
  await audit.record(tx, tenantId, {
    actor: { type: 'system' }, action: refused ? 'customer.erasure_refused' : 'customer.erased', entity: 'customer', entityId: customer_id,
    changes: { requestId, ...(refused ? { state: outcome } : {}) },
  }, SYSTEM);
}

/** Texts older than the company's period (D6), and the rest of old invoices once their period is set (D5). */
export async function expireTexts(tx: Tx, audit: AuditService, tenantId: string): Promise<void> {
  const { rows: [n] } = await sql<{ message_texts: number; ai_requests: number; invoice_buyers: number }>`select * from expire_texts()`.execute(tx);
  if (n!.message_texts + n!.ai_requests + n!.invoice_buyers === 0) return;
  await audit.record(tx, tenantId, {
    actor: { type: 'system' }, action: 'texts.expired', entity: 'tenant', entityId: tenantId,
    changes: { messages: n!.message_texts, aiRequests: n!.ai_requests, invoices: n!.invoice_buyers },
  }, SYSTEM);
}
