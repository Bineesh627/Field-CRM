import { Injectable } from '@nestjs/common';
import { MAX_CSV_BYTES } from '@core-field/validation';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { type ImportKind, readCsv } from './csv.js';

@Injectable()
export class ImportsService {
  constructor(private readonly audit: AuditService) {}

  /** Checked before anything else is done with the body. */
  requireCsv(body: unknown): string {
    if (typeof body !== 'string') {
      throw new AppError(415, 'UNSUPPORTED_UPLOAD', 'Send the file as a text/csv body.');
    }
    if (Buffer.byteLength(body) > MAX_CSV_BYTES) {
      throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'The file is too large.');
    }
    return body;
  }

  /** Checks the file can be read, stores it and queues it for the worker. */
  async queue(tx: Tx, staff: Principal, kind: ImportKind, body: string, meta: RequestMeta) {
    const rows = readCsv(kind, body);
    const { id } = await tx.insertInto('import_jobs')
      .values({
        tenant_id: staff.tenantId,
        kind,
        content: body,
        total_rows: rows.length,
        failure: null,
        created_by: staff.userId,
        finished_at: null,
      })
      .returning('id').executeTakeFirstOrThrow();
    await addToOutbox(tx, staff.tenantId, 'import.requested', { importId: id });
    await this.audit.byStaff(tx, staff, 'import.requested', 'import', id, meta, { kind, rows: rows.length });
    return { id, kind, status: 'queued', totalRows: rows.length };
  }

  async get(tx: Tx, kind: ImportKind, id: string) {
    const job = await tx.selectFrom('import_jobs')
      .select(['id', 'kind', 'status', 'total_rows', 'created_rows', 'duplicate_rows', 'failed_rows', 'failure', 'finished_at'])
      .where('id', '=', id).where('kind', '=', kind).executeTakeFirst();
    if (!job) throw notFound();
    const results = await tx.selectFrom('import_row_results')
      .select(['row_number', 'outcome', 'message', 'matched_id'])
      .where('import_id', '=', id).orderBy('row_number').execute();
    return {
      id: job.id,
      kind: job.kind,
      status: job.status,
      totalRows: job.total_rows,
      createdRows: job.created_rows,
      duplicateRows: job.duplicate_rows,
      failedRows: job.failed_rows,
      failure: job.failure,
      finishedAt: job.finished_at?.toISOString() ?? null,
      rows: results.map((r) => ({
        row: r.row_number, outcome: r.outcome, message: r.message, matchedId: r.matched_id,
      })),
    };
  }
}
