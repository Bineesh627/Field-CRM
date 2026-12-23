/**
 * CSV exports. The worker writes the file, because a year of records takes longer than a request
 * should. The text is kept in the database for a week and then cleared; who asked for it and who
 * fetched it stays in the audit log.
 */
import { Injectable } from '@nestjs/common';
import type { ExportJob, Page, Permission } from '@core-field/shared-types';
import { type ExportKind, MAX_EXPORT_ROWS } from '@core-field/validation';
import { type RawBuilder, sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import { type PageRequest, pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { csv } from './csv.js';
import type { CreateExportDto } from './dto.js';
import { boundsOf } from './reports.service.js';

const KEEP_DAYS = 7;
/** An export shows a whole area, so it needs the right to that area's reports as well. */
const AREA: Record<ExportKind, Permission> = {
  invoices: 'report.view.finance', invoice_lines: 'report.view.finance', payments: 'report.view.finance',
  credit_notes: 'report.view.finance', quotations: 'report.view.sales', jobs: 'report.view.operations',
  stock_movements: 'report.view.stock', stock_levels: 'report.view.stock',
};

@Injectable()
export class ExportsService {
  constructor(private readonly audit: AuditService) {}

  async request(tx: Tx, staff: Principal, dto: CreateExportDto, meta: RequestMeta): Promise<ExportJob> {
    if (!staff.permissions[AREA[dto.kind]]) throw forbidden();
    await boundsOf(tx, staff.tenantId, dto);
    const { id } = await tx.insertInto('export_jobs').values({
      tenant_id: staff.tenantId, kind: dto.kind, from_day: dto.from, to_day: dto.to, row_count: null, content: null,
      requested_by: staff.userId, finished_at: null,
    }).returning('id').executeTakeFirstOrThrow();
    await addToOutbox(tx, staff.tenantId, 'export.requested', { exportId: id });
    await this.audit.byStaff(tx, staff, 'export.requested', 'export', id, meta, { ...dto });
    return view((await this.query(tx).where('e.id', '=', id).executeTakeFirstOrThrow()));
  }

  async list(tx: Tx, query: PageRequest): Promise<Page<ExportJob>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await this.query(tx).orderBy('e.created_at', 'desc').orderBy('e.id').offset(offset).limit(fetch).execute();
    return toPage(rows.map(view), query);
  }

  async download(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<{ name: string; content: string }> {
    const row = await tx.selectFrom('export_jobs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    if (!staff.permissions[AREA[row.kind]]) throw forbidden();
    if (row.content === null) {
      throw row.status === 'expired'
        ? new AppError(410, 'EXPORT_EXPIRED', 'This file is no longer kept. Ask for a new one.')
        : new AppError(409, 'EXPORT_NOT_READY', 'This file is not ready.');
    }
    await this.audit.byStaff(tx, staff, 'export.downloaded', 'export', id, meta, { kind: row.kind });
    return { name: `${row.kind}_${row.from_day}_${row.to_day}.csv`, content: row.content };
  }

  /** Run by the worker. A repeated message finds the job finished and does nothing. */
  async run(tx: Tx, tenantId: string, id: string): Promise<void> {
    const job = await tx.selectFrom('export_jobs').selectAll().where('id', '=', id).where('status', '=', 'queued')
      .forUpdate().executeTakeFirst();
    if (!job) return;
    const b = await boundsOf(tx, tenantId, { from: job.from_day, to: job.to_day });
    const { timezone } = await tx.selectFrom('tenants').select('timezone').where('id', '=', tenantId).executeTakeFirstOrThrow();
    const source = SOURCES[job.kind]({
      tenant: tenantId, timezone, within: (column) => sql`${sql.ref(column)} >= ${b.start} and ${sql.ref(column)} < ${b.end}`,
    });
    const { rows } = await sql<Record<string, string | number | null>>`${source} limit ${sql.lit(MAX_EXPORT_ROWS + 1)}`.execute(tx);
    // Half a list would look like all of it, so a period that is too long gives no file.
    const tooMany = rows.length > MAX_EXPORT_ROWS;
    const header = COLUMNS[job.kind];
    await tx.updateTable('export_jobs').set(tooMany
      ? { status: 'failed', row_count: rows.length, finished_at: new Date() }
      : {
          status: 'completed', row_count: rows.length, finished_at: new Date(),
          content: csv(header, rows.map((row) => header.map((column) => row[column] ?? null))),
        }).where('id', '=', id).execute();
  }

  async abandon(tx: Tx, id: string): Promise<void> {
    await tx.updateTable('export_jobs').set({ status: 'failed', finished_at: new Date() })
      .where('id', '=', id).where('status', '=', 'queued').execute();
  }

  async expire(tx: Tx, now: Date): Promise<void> {
    await tx.updateTable('export_jobs').set({ status: 'expired', content: null })
      .where('status', '=', 'completed').where('finished_at', '<', new Date(now.getTime() - KEEP_DAYS * 86_400_000)).execute();
  }

  private query(tx: Tx) {
    return tx.selectFrom('export_jobs as e')
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'e.tenant_id').onRef('u.id', '=', 'e.requested_by'))
      .select(['e.id', 'e.kind', 'e.from_day', 'e.to_day', 'e.status', 'e.row_count', 'e.created_at', 'u.name']);
  }
}

const view = (e: Awaited<ReturnType<ReturnType<ExportsService['query']>['executeTakeFirstOrThrow']>>): ExportJob => ({
  id: e.id, kind: e.kind, from: e.from_day, to: e.to_day, status: e.status, rowCount: e.row_count, requestedBy: e.name,
  createdAt: e.created_at.toISOString(),
});

interface Scope {
  tenant: string;
  timezone: string;
  within: (column: string) => RawBuilder<unknown>;
}

/** The headings of each file. They are part of what other programs read, so they stay in English. */
const COLUMNS: Record<ExportKind, readonly string[]> = {
  invoices: [
    'number', 'issued_at', 'due_on', 'customer', 'job', 'quotation', 'state', 'currency', 'subtotal', 'tax', 'rounding', 'total',
    'paid', 'refunded', 'credited', 'balance', 'voided_at',
  ],
  invoice_lines: [
    'invoice', 'line', 'issued_at', 'document', 'customer', 'description', 'sku', 'quantity', 'unit_price', 'discount', 'tax_name',
    'tax_rate_percent', 'currency', 'net', 'tax', 'gross',
  ],
  payments: ['kind', 'number', 'at', 'invoice', 'customer', 'method', 'reference', 'provider', 'recorded_by', 'currency', 'amount'],
  credit_notes: ['number', 'issued_at', 'invoice', 'customer', 'reason', 'issued_by', 'currency', 'subtotal', 'tax', 'rounding', 'total'],
  quotations: ['number', 'revision', 'created_at', 'customer', 'job', 'status', 'valid_until', 'sent_at', 'decided_at', 'currency', 'subtotal', 'tax', 'rounding', 'total'],
  jobs: [
    'number', 'created_at', 'customer', 'job_type', 'status', 'category', 'priority', 'starts_at', 'ends_at', 'started_at',
    'completed_at', 'cancelled_at', 'people', 'contract', 'revisit_of', 'rating',
  ],
  stock_movements: ['at', 'sku', 'item', 'reason', 'from', 'to', 'quantity', 'unit', 'job', 'goods_receipt', 'by', 'note'],
  stock_levels: ['sku', 'item', 'unit', 'location', 'on_hand', 'reserved', 'available', 'minimum'],
};

/** Times are written in the company's time zone. Amounts are written as they are stored. */
const SOURCES: Record<ExportKind, (scope: Scope) => RawBuilder<unknown>> = {
  invoices: ({ tenant, timezone, within }) => sql`
    select i.number, ${time('i.issued_at', timezone)} as issued_at, i.due_on::text, k.name as customer, j.number as job, q.number as quotation,
      s.state, i.currency, i.subtotal, i.tax, i.rounding_adjustment as rounding, i.total, s.paid, s.refunded, s.credited, s.balance,
      ${time('i.voided_at', timezone)} as voided_at
    from invoices i join invoice_settlement s on s.tenant_id = i.tenant_id and s.invoice_id = i.id
      join customers k on k.tenant_id = i.tenant_id and k.id = i.customer_id
      left join jobs j on j.tenant_id = i.tenant_id and j.id = i.job_id
      left join quotations q on q.tenant_id = i.tenant_id and q.id = i.quotation_id
    where i.tenant_id = ${tenant} and ${within('i.issued_at')} order by i.number`,
  invoice_lines: ({ tenant, timezone, within }) => sql`
    select i.number as invoice, l.line_number as line, ${time('i.issued_at', timezone)} as issued_at, i.document_status as document,
      k.name as customer, l.description, x.sku, l.quantity, l.unit_price, l.discount_amount as discount, l.tax_name, l.tax_rate_percent,
      i.currency, l.net_amount as net, l.tax_amount as tax, l.gross_amount as gross
    from invoices i join invoice_lines l on l.tenant_id = i.tenant_id and l.invoice_id = i.id
      join customers k on k.tenant_id = i.tenant_id and k.id = i.customer_id
      left join items x on x.tenant_id = l.tenant_id and x.id = l.item_id
    where i.tenant_id = ${tenant} and ${within('i.issued_at')} order by i.number, l.line_number`,
  payments: ({ tenant, timezone, within }) => sql`
    select * from (
      select 'payment' as kind, p.number, ${time('p.paid_at', timezone)} as at, i.number as invoice, k.name as customer, p.method,
        p.payment_reference as reference, p.provider, u.name as recorded_by, i.currency, p.amount
      from payments p join invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
        join customers k on k.tenant_id = i.tenant_id and k.id = i.customer_id
        left join users u on u.tenant_id = p.tenant_id and u.id = p.received_by
      where p.tenant_id = ${tenant} and ${within('p.paid_at')}
      union all
      select 'refund', r.number, ${time('r.refunded_at', timezone)}, i.number, k.name, r.method, r.reference, null, u.name, i.currency, -r.amount
      from refunds r join invoices i on i.tenant_id = r.tenant_id and i.id = r.invoice_id
        join customers k on k.tenant_id = i.tenant_id and k.id = i.customer_id
        join users u on u.tenant_id = r.tenant_id and u.id = r.refunded_by
      where r.tenant_id = ${tenant} and ${within('r.refunded_at')}) x order by at, kind, number`,
  credit_notes: ({ tenant, timezone, within }) => sql`
    select c.number, ${time('c.issued_at', timezone)} as issued_at, i.number as invoice, k.name as customer, c.reason, u.name as issued_by,
      c.currency, c.subtotal, c.tax, c.rounding_adjustment as rounding, c.total
    from credit_notes c join invoices i on i.tenant_id = c.tenant_id and i.id = c.invoice_id
      join customers k on k.tenant_id = c.tenant_id and k.id = c.customer_id
      join users u on u.tenant_id = c.tenant_id and u.id = c.issued_by
    where c.tenant_id = ${tenant} and ${within('c.issued_at')} order by c.number`,
  quotations: ({ tenant, timezone, within }) => sql`
    select q.number, r.revision, ${time('r.created_at', timezone)} as created_at, k.name as customer, j.number as job, r.status,
      r.valid_until::text, ${time('r.sent_at', timezone)} as sent_at, ${time('r.decided_at', timezone)} as decided_at, r.currency,
      r.subtotal, r.tax, r.rounding_adjustment as rounding, r.total
    from quotation_revisions r join quotations q on q.tenant_id = r.tenant_id and q.id = r.quotation_id
      join customers k on k.tenant_id = q.tenant_id and k.id = q.customer_id
      left join jobs j on j.tenant_id = q.tenant_id and j.id = q.job_id
    where r.tenant_id = ${tenant} and ${within('r.created_at')} order by q.number, r.revision`,
  jobs: ({ tenant, timezone, within }) => sql`
    select j.number, ${time('j.created_at', timezone)} as created_at, k.name as customer, y.name as job_type, s.label as status, s.category,
      j.priority, ${time('j.starts_at', timezone)} as starts_at, ${time('j.ends_at', timezone)} as ends_at,
      ${time('j.actual_started_at', timezone)} as started_at, ${time('j.actual_completed_at', timezone)} as completed_at,
      ${time('j.cancelled_at', timezone)} as cancelled_at,
      (select string_agg(u.name, '; ' order by u.name) from job_assignments a join users u on u.tenant_id = a.tenant_id and u.id = a.user_id
        where a.tenant_id = j.tenant_id and a.job_id = j.id and a.active) as people,
      c.number as contract, p.number as revisit_of, f.rating
    from jobs j join customers k on k.tenant_id = j.tenant_id and k.id = j.customer_id
      join job_types y on y.tenant_id = j.tenant_id and y.id = j.job_type_id
      join workflow_statuses s on s.tenant_id = j.tenant_id and s.id = j.status_id
      left join contracts c on c.tenant_id = j.tenant_id and c.id = j.contract_id
      left join jobs p on p.tenant_id = j.tenant_id and p.id = j.parent_job_id
      left join job_feedback f on f.tenant_id = j.tenant_id and f.job_id = j.id
    where j.tenant_id = ${tenant} and ${within('j.created_at')} order by j.number`,
  stock_movements: ({ tenant, timezone, within }) => sql`
    select ${time('m.at', timezone)} as at, i.sku, i.name as item, m.reason, a.name as "from", b.name as "to", m.qty as quantity, i.unit,
      j.number as job, g.number as goods_receipt, u.name as by, m.note
    from stock_movements m join items i on i.tenant_id = m.tenant_id and i.id = m.item_id
      join users u on u.tenant_id = m.tenant_id and u.id = m.actor_id
      left join stock_locations a on a.tenant_id = m.tenant_id and a.id = m.from_location
      left join stock_locations b on b.tenant_id = m.tenant_id and b.id = m.to_location
      left join jobs j on j.tenant_id = m.tenant_id and j.id = m.job_id
      left join goods_receipts g on g.tenant_id = m.tenant_id and g.id = m.goods_receipt_id
    where m.tenant_id = ${tenant} and ${within('m.at')} order by m.at, m.id`,
  // What is there now. The period does not matter to it.
  stock_levels: ({ tenant }) => sql`
    select i.sku, i.name as item, i.unit, l.name as location, s.on_hand, s.reserved, s.on_hand - s.reserved as available, i.min_qty as minimum
    from stock_balances s join items i on i.tenant_id = s.tenant_id and i.id = s.item_id
      join stock_locations l on l.tenant_id = s.tenant_id and l.id = s.location_id
    where s.tenant_id = ${tenant} order by i.sku, l.name`,
};

const time = (column: string, timezone: string) => sql`to_char(${sql.ref(column)} at time zone ${timezone}, 'YYYY-MM-DD HH24:MI:SS')`;
