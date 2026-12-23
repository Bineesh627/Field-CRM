import { Injectable } from '@nestjs/common';
import type { Database, Tx } from '../../kernel/database/database.js';
import { AuditService } from '../audit/audit.service.js';
import { LeadRecords } from '../crm/lead-records.js';
import { CustomersService } from '../customers/customers.service.js';
import { type CsvRow, readCsv } from './csv.js';

type Outcome =
  | { outcome: 'created' }
  | { outcome: 'duplicate'; message: string; matchedId: string }
  | { outcome: 'error'; message: string };

/** Rows per transaction. Each holds the company's duplicate-check lock for a fraction of a second. */
const BATCH = 50;

/**
 * Runs in the worker, in short transactions, so that people can go on adding customers meanwhile.
 * Each batch is counted in the transaction that writes it. A retry therefore goes on after the last
 * finished batch, and running it twice creates nothing twice.
 */
@Injectable()
export class ImportProcessor {
  constructor(
    private readonly customers: CustomersService,
    private readonly leads: LeadRecords,
    private readonly audit: AuditService,
  ) {}

  async run(db: Database, tenantId: string, importId: string): Promise<void> {
    const job = await db.withTenant(tenantId, (tx) => tx.selectFrom('import_jobs').select(['kind', 'content'])
      .where('id', '=', importId).where('status', '=', 'queued').executeTakeFirst());
    if (!job || job.content === null) return;
    const rows = readCsv(job.kind, job.content);
    while (await db.withTenant(tenantId, (tx) => this.batch(tx, tenantId, importId, rows)));
  }

  /** Imports the next rows. Returns whether any are left. */
  private async batch(tx: Tx, tenantId: string, importId: string, rows: CsvRow[]): Promise<boolean> {
    const job = await tx.selectFrom('import_jobs')
      .select(['kind', 'status', 'created_by', 'created_rows', 'duplicate_rows', 'failed_rows'])
      .where('id', '=', importId).forUpdate().executeTakeFirst();
    if (job?.status !== 'queued') return false;

    const count = { created: job.created_rows, duplicate: job.duplicate_rows, error: job.failed_rows };
    const from = processed(job);
    const actor = { tenantId, userId: job.created_by };
    if (job.kind === 'customers') await this.customers.lockForDuplicateCheck(tx, tenantId);
    else await this.leads.lockForDuplicateCheck(tx, tenantId);

    for (const row of rows.slice(from, from + BATCH)) {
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

    const more = from + BATCH < rows.length;
    await tx.updateTable('import_jobs')
      .set({
        created_rows: count.created,
        duplicate_rows: count.duplicate,
        failed_rows: count.error,
        ...(more ? {} : { status: 'completed' as const, content: null, finished_at: new Date() }),
      })
      .where('id', '=', importId).execute();
    if (more) return true;
    await this.audit.record(tx, tenantId,
      { actor: { type: 'system' }, action: 'import.completed', entity: 'import', entityId: importId, changes: count },
      { requestId: importId, ip: null, userAgent: null });
    return false;
  }

  /** Every retry failed: say so, and how far it came, instead of leaving the import waiting for ever. */
  async abandon(tx: Tx, importId: string): Promise<void> {
    const job = await tx.selectFrom('import_jobs').select(['created_rows', 'duplicate_rows', 'failed_rows', 'total_rows'])
      .where('id', '=', importId).where('status', '=', 'queued').forUpdate().executeTakeFirst();
    if (!job) return;
    const done = processed(job);
    await tx.updateTable('import_jobs')
      .set({
        status: 'failed',
        content: null,
        failure: done === 0
          ? 'The file could not be processed. Nothing was imported; upload it again.'
          : `The import stopped after ${done} of ${job.total_rows} rows. Upload the file again: rows that were already imported are found as duplicates and skipped.`,
        finished_at: new Date(),
      })
      .where('id', '=', importId).execute();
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

const processed = (job: { created_rows: number; duplicate_rows: number; failed_rows: number }) =>
  job.created_rows + job.duplicate_rows + job.failed_rows;
