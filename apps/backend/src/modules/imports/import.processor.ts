import { Injectable } from '@nestjs/common';
import type { Tx } from '../../kernel/database/database.js';
import { AuditService } from '../audit/audit.service.js';
import { LeadRecords } from '../crm/lead-records.js';
import { CustomersService } from '../customers/customers.service.js';
import { type CsvRow, readCsv } from './csv.js';

type Outcome =
  | { outcome: 'created' }
  | { outcome: 'duplicate'; message: string; matchedId: string }
  | { outcome: 'error'; message: string };

/**
 * Runs in the worker. The whole file is one transaction, so a crash leaves nothing behind and
 * the retry starts clean; running it twice creates nothing twice.
 */
@Injectable()
export class ImportProcessor {
  constructor(
    private readonly customers: CustomersService,
    private readonly leads: LeadRecords,
    private readonly audit: AuditService,
  ) {}

  async run(tx: Tx, tenantId: string, importId: string): Promise<void> {
    const job = await tx.selectFrom('import_jobs').select(['kind', 'status', 'content', 'created_by'])
      .where('id', '=', importId).forUpdate().executeTakeFirst();
    if (!job || job.status !== 'queued' || job.content === null) return;

    const rows = readCsv(job.kind, job.content);
    const actor = { tenantId, userId: job.created_by };
    if (job.kind === 'customers') await this.customers.lockForDuplicateCheck(tx, tenantId);
    else await this.leads.lockForDuplicateCheck(tx, tenantId);

    const count = { created: 0, duplicate: 0, error: 0 };
    for (const row of rows) {
      const result = row.error
        ? { outcome: 'error' as const, message: row.error }
        : await this.importRow(tx, job.kind, actor, row);
      count[result.outcome]++;
      if (result.outcome === 'created') continue;
      // No row data is copied here; the number points back into the uploaded file.
      await tx.insertInto('import_row_results')
        .values({
          tenant_id: tenantId,
          import_id: importId,
          row_number: row.number,
          outcome: result.outcome,
          message: result.message,
          matched_id: result.outcome === 'duplicate' ? result.matchedId : null,
        })
        .execute();
    }

    await tx.updateTable('import_jobs')
      .set({
        status: 'completed',
        content: null,
        created_rows: count.created,
        duplicate_rows: count.duplicate,
        failed_rows: count.error,
        finished_at: new Date(),
      })
      .where('id', '=', importId).execute();
    await this.audit.record(tx, tenantId,
      { actor: { type: 'system' }, action: 'import.completed', entity: 'import', entityId: importId, changes: count },
      { requestId: importId, ip: null, userAgent: null });
  }

  /** Every retry failed: say so, instead of leaving the import waiting for ever. */
  async abandon(tx: Tx, importId: string): Promise<void> {
    await tx.updateTable('import_jobs')
      .set({
        status: 'failed',
        content: null,
        failure: 'The file could not be processed. Nothing was imported; upload it again.',
        finished_at: new Date(),
      })
      .where('id', '=', importId).where('status', '=', 'queued').execute();
  }

  /** Duplicates are reported and skipped, never written over. */
  private async importRow(
    tx: Tx, kind: 'leads' | 'customers', actor: { tenantId: string; userId: string }, row: CsvRow,
  ): Promise<Outcome> {
    const { name, phone, email, address, service, notes } = row.values;
    if (kind === 'customers') {
      const input = { name: name!, phone, email, address };
      const [match] = await this.customers.findMatches(tx, input);
      if (match) return { outcome: 'duplicate', message: 'matches an existing customer', matchedId: match.id };
      await this.customers.insert(tx, actor, input);
    } else {
      const input = { name: name!, phone, email, service, notes, source: 'import' };
      const match = await this.leads.findDuplicate(tx, input);
      if (match) return { outcome: 'duplicate', message: 'matches an existing lead', matchedId: match };
      await this.leads.insert(tx, actor, input);
    }
    return { outcome: 'created' };
  }
}
