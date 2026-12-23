/**
 * Invoices (ADR-020, decided 2026-12-22). A draft has no number and can be rewritten. Issuing
 * gives it its number, freezes both parties and the lines, and is refused by the database unless
 * lines, tax and total agree. After that only a void is possible, and only while nothing has been
 * paid or credited; anything later is a credit note.
 *
 * This is not a claim that a document meets any country's tax invoice rules (PO-01).
 */
import { Injectable } from '@nestjs/common';
import type {
  CreditNote, Invoice, InvoiceDetail, InvoiceParty, InvoiceReminder, Page, Payment, Refund, TaxAmount,
} from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import type { CreateInvoiceDto, InvoiceQuery, UpdateInvoiceDto, VoidInvoiceDto } from './dto.js';
import { lineColumns, lineView, type PricedLines, PricingService } from './pricing.service.js';
import { TaxApprovalService } from './tax-approval.service.js';

@Injectable()
export class InvoicesService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly pricing: PricingService,
    private readonly taxApproval: TaxApprovalService,
  ) {}

  async list(tx: Tx, query: InvoiceQuery): Promise<Page<Invoice>> {
    const { offset, fetch } = pageBounds(query);
    // Drafts first, then the newest number.
    let select = invoiceQuery(tx).orderBy(sql`i.number desc nulls first`).orderBy('i.created_at', 'desc').orderBy('i.id')
      .offset(offset).limit(fetch);
    if (query.customerId) select = select.where('i.customer_id', '=', query.customerId);
    if (query.jobId) select = select.where('i.job_id', '=', query.jobId);
    select = query.state ? select.where('s.state', '=', query.state) : select.where('i.document_status', '<>', 'discarded');
    if (query.q) {
      const term = query.q.trim();
      select = select.where((eb) => eb.or([
        eb('k.name', 'ilike', contains(term)), eb(sql<string>`i.number::text`, '=', term.replace(/^#/, '')),
      ]));
    }
    return toPage((await select.execute()).map(invoiceView), query);
  }

  async get(tx: Tx, id: string): Promise<InvoiceDetail> {
    const row = await invoiceQuery(tx).where('i.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return invoiceDetail(tx, row);
  }

  async create(tx: Tx, staff: Principal, dto: CreateInvoiceDto, meta: RequestMeta): Promise<InvoiceDetail> {
    const source = dto.quotationId ? await this.fromQuotation(tx, dto) : await this.fromLines(tx, staff, dto);
    await this.customers.require(tx, source.customerId, { allowArchived: true });
    if (source.jobId) {
      const job = await tx.selectFrom('jobs').select('id').where('id', '=', source.jobId)
        .where('customer_id', '=', source.customerId).executeTakeFirst();
      if (!job) throw invalid('The job must belong to the same customer.');
    }
    const { priced } = source;
    const { id } = await tx.insertInto('invoices').values({
      tenant_id: staff.tenantId, number: null, customer_id: source.customerId, job_id: source.jobId,
      quotation_id: dto.quotationId ?? null, ...money(priced), due_on: dto.dueOn ?? null, notes: trimmed(dto.notes),
      snapshot: null, created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.insertLines(tx, staff.tenantId, id, priced);
    await this.audit.byStaff(tx, staff, 'invoice.created', 'invoice', id, meta, {
      customerId: source.customerId, total: priced.total, ...(dto.quotationId ? { quotationId: dto.quotationId } : {}),
    });
    return this.get(tx, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateInvoiceDto, meta: RequestMeta): Promise<InvoiceDetail> {
    await this.lockDraft(tx, id, dto.version);
    let priced: PricedLines | null = null;
    if (dto.lines) {
      priced = await this.pricing.price(tx, staff.tenantId, dto.lines);
      await tx.deleteFrom('invoice_line_taxes').where('invoice_id', '=', id).execute();
      await tx.deleteFrom('invoice_lines').where('invoice_id', '=', id).execute();
      await this.insertLines(tx, staff.tenantId, id, priced);
    }
    await tx.updateTable('invoices').set({
      document_status: 'draft',
      ...(priced ? money(priced) : {}),
      ...(dto.dueOn !== undefined ? { due_on: dto.dueOn } : {}),
      ...(dto.notes !== undefined ? { notes: trimmed(dto.notes) } : {}),
    }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'invoice.updated', 'invoice', id, meta, priced ? { total: priced.total } : {});
    return this.get(tx, id);
  }

  /** A draft was never a document, so it leaves no number behind. */
  async discard(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<InvoiceDetail> {
    await this.lockDraft(tx, id, version);
    await tx.updateTable('invoices').set({ document_status: 'discarded' }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'invoice.discarded', 'invoice', id, meta);
    return this.get(tx, id);
  }

  async issue(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<InvoiceDetail> {
    const draft = await this.lockDraft(tx, id, version);
    const tenant = await tx.selectFrom('tenants')
      .select(['name', 'document_details', sql<string>`(now() at time zone timezone)::date::text`.as('today')])
      .where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    if (!draft.due_on || draft.due_on < tenant.today) {
      throw new AppError(409, 'DUE_DATE_NEEDED', 'Give a due date, today or later, before issuing.');
    }
    await this.taxApproval.assertMayIssue(tx, staff.tenantId, draft);
    const customer = await tx.selectFrom('customers').select(['name', 'address', 'email', 'phone'])
      .where('id', '=', draft.customer_id).executeTakeFirstOrThrow();
    const snapshot: { seller: InvoiceParty; buyer: InvoiceParty } = {
      seller: { name: tenant.name, details: tenant.document_details },
      buyer: {
        name: customer.name,
        details: [customer.address, customer.phone, customer.email].filter(Boolean).join('\n') || null,
      },
    };
    // The last step, so a refusal leaves no gap: the number belongs to this transaction.
    const number = await nextNumber(tx, staff.tenantId, 'invoice');
    await tx.updateTable('invoices').set({
      document_status: 'issued', number, issued_at: new Date(), issued_by: staff.userId, snapshot: JSON.stringify(snapshot),
    }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'invoice.issued', 'invoice', id, meta, {
      number, subtotal: draft.subtotal, tax: draft.tax, rounding: draft.rounding_adjustment, total: draft.total, currency: draft.currency,
    });
    return this.get(tx, id);
  }

  async void(tx: Tx, staff: Principal, id: string, dto: VoidInvoiceDto, meta: RequestMeta): Promise<InvoiceDetail> {
    const invoice = await lockInvoice(tx, id);
    if (invoice.version !== dto.version) throw versionConflict(invoice.version);
    if (invoice.document_status !== 'issued') throw notIssued();
    const { paid, credited } = await settlement(tx, id);
    if (Number(paid) > 0 || Number(credited) > 0) {
      throw new AppError(409, 'INVOICE_SETTLED', 'Something has been paid or credited on this invoice. Use a credit note.');
    }
    const reason = dto.reason.trim();
    await tx.updateTable('invoices')
      .set({ document_status: 'void', voided_at: new Date(), voided_by: staff.userId, void_reason: reason }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'invoice.voided', 'invoice', id, meta, { number: String(invoice.number), total: invoice.total, reason });
    return this.get(tx, id);
  }

  private async fromLines(tx: Tx, staff: Principal, dto: CreateInvoiceDto) {
    if (!dto.customerId || !dto.lines) throw invalid('Give a customer and at least one line, or a quotation.');
    return { customerId: dto.customerId, jobId: dto.jobId ?? null, priced: await this.pricing.price(tx, staff.tenantId, dto.lines) };
  }

  /** Copies what was approved to the last digit. It is not worked out again. */
  private async fromQuotation(tx: Tx, dto: CreateInvoiceDto): Promise<{ customerId: string; jobId: string | null; priced: PricedLines }> {
    if (dto.lines || dto.customerId || dto.jobId) throw invalid('An invoice from a quotation takes its customer, job and lines from it.');
    const quote = await tx.selectFrom('quotations').selectAll().where('id', '=', dto.quotationId!).forUpdate().executeTakeFirst();
    if (!quote) throw notFound();
    if (quote.status !== 'approved') throw new AppError(409, 'QUOTATION_NOT_APPROVED', 'Only an approved quotation can be invoiced.');
    const existing = await tx.selectFrom('invoices').select('id').where('quotation_id', '=', quote.id)
      .where('document_status', 'in', ['draft', 'issued']).executeTakeFirst();
    if (existing) throw new AppError(409, 'QUOTATION_INVOICED', 'This quotation already has an invoice.', { invoice_id: existing.id });
    const revision = await tx.selectFrom('quotation_revisions').selectAll().where('quotation_id', '=', quote.id)
      .where('revision', '=', quote.current_revision).executeTakeFirstOrThrow();
    const lines = await tx.selectFrom('quotation_lines').selectAll().where('quotation_id', '=', quote.id)
      .where('revision', '=', quote.current_revision).orderBy('line_number').execute();
    return {
      customerId: quote.customer_id,
      jobId: quote.job_id,
      priced: {
        currency: revision.currency, priceIncludesTax: revision.price_includes_tax, subtotal: revision.subtotal, tax: revision.tax,
        roundingAdjustment: revision.rounding_adjustment, total: revision.total,
        lines: lines.map((l) => lineView(l, l.taxes as TaxAmount[])),
      },
    };
  }

  private async insertLines(tx: Tx, tenantId: string, id: string, priced: PricedLines): Promise<void> {
    const rows = await tx.insertInto('invoice_lines')
      .values(priced.lines.map((line) => ({ tenant_id: tenantId, invoice_id: id, ...lineColumns(line) })))
      .returning(['id', 'line_number']).execute();
    const taxes = priced.lines.flatMap((line) => line.taxes.map((t, i) => ({
      tenant_id: tenantId, invoice_id: id, line_id: rows.find((r) => r.line_number === line.lineNumber)!.id,
      position: i + 1, name: t.name, rate_percent: t.ratePercent, amount: t.amount,
    })));
    if (taxes.length) await tx.insertInto('invoice_line_taxes').values(taxes).execute();
  }

  private async lockDraft(tx: Tx, id: string, version: number) {
    const invoice = await lockInvoice(tx, id);
    if (invoice.version !== version) throw versionConflict(invoice.version);
    if (invoice.document_status !== 'draft') throw new AppError(409, 'INVOICE_NOT_DRAFT', 'Only a draft can be changed or issued.');
    return invoice;
  }
}

const money = (p: PricedLines) => ({
  currency: p.currency, price_includes_tax: p.priceIncludesTax, subtotal: p.subtotal, tax: p.tax,
  rounding_adjustment: p.roundingAdjustment, total: p.total,
  // Invoices are written in the company's own currency for now, so both totals are the same.
  base_currency: p.currency, base_total: p.total,
});

export const notIssued = () => new AppError(409, 'INVOICE_NOT_ISSUED', 'This invoice is not open.');

/** Everything that changes what is owed takes this lock first, so parallel requests queue up. */
export async function lockInvoice(tx: Tx, id: string) {
  const invoice = await tx.selectFrom('invoices').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
  if (!invoice) throw notFound();
  return invoice;
}

export const settlement = (tx: Tx, id: string) =>
  tx.selectFrom('invoice_settlement').select(['paid', 'refunded', 'credited', 'balance', 'state'])
    .where('invoice_id', '=', id).executeTakeFirstOrThrow();

export function invoiceQuery(tx: Tx) {
  return tx.selectFrom('invoices as i')
    .innerJoin('invoice_settlement as s', (join) => join.onRef('s.tenant_id', '=', 'i.tenant_id').onRef('s.invoice_id', '=', 'i.id'))
    .innerJoin('customers as k', (join) => join.onRef('k.tenant_id', '=', 'i.tenant_id').onRef('k.id', '=', 'i.customer_id'))
    .selectAll('i').select(['s.paid', 's.refunded', 's.credited', 's.balance', 's.state', 'k.name as customer_name']);
}

export type InvoiceRow = Awaited<ReturnType<ReturnType<typeof invoiceQuery>['executeTakeFirstOrThrow']>>;

export const invoiceView = (i: InvoiceRow): Invoice => ({
  id: i.id, number: i.number === null ? null : String(i.number), customerId: i.customer_id, customerName: i.customer_name,
  jobId: i.job_id, quotationId: i.quotation_id, state: i.state, currency: i.currency, total: i.total, paid: i.paid,
  refunded: i.refunded, credited: i.credited, balance: i.balance, dueOn: i.due_on, issuedAt: i.issued_at?.toISOString() ?? null,
  createdAt: i.created_at.toISOString(), version: i.version,
});

/** The tax of an invoice by name and rate. */
export async function invoiceTaxes(tx: Tx, id: string): Promise<TaxAmount[]> {
  const rows = await tx.selectFrom('invoice_line_taxes')
    .select(['name', 'rate_percent', sql<string>`sum(amount)::numeric(14,3)`.as('amount')])
    .where('invoice_id', '=', id).groupBy(['name', 'rate_percent']).orderBy('name').orderBy('rate_percent').execute();
  return rows.map((r) => ({ name: r.name, ratePercent: r.rate_percent, amount: r.amount }));
}

async function invoiceDetail(tx: Tx, row: InvoiceRow): Promise<InvoiceDetail> {
  const id = row.id;
  const lines = await tx.selectFrom('invoice_lines').selectAll()
    .select(sql<string>`(select coalesce(sum(c.quantity), 0) from credit_note_lines c
      where c.tenant_id = invoice_lines.tenant_id and c.invoice_line_id = invoice_lines.id)::numeric(14,3)`.as('credited'))
    .where('invoice_id', '=', id).orderBy('line_number').execute();
  const parts = await tx.selectFrom('invoice_line_taxes').select(['line_id', 'name', 'rate_percent', 'amount'])
    .where('invoice_id', '=', id).orderBy('position').execute();
  const parties = row.snapshot as { seller: InvoiceParty; buyer: InvoiceParty } | null;
  return {
    ...invoiceView(row),
    priceIncludesTax: row.price_includes_tax, subtotal: row.subtotal, tax: row.tax, roundingAdjustment: row.rounding_adjustment,
    notes: row.notes, voidReason: row.void_reason, seller: parties?.seller ?? null, buyer: parties?.buyer ?? null,
    taxes: await invoiceTaxes(tx, id),
    lines: lines.map((l) => ({
      id: l.id, creditedQuantity: l.credited,
      ...lineView(l, parts.filter((p) => p.line_id === l.id).map((p) => ({ name: p.name, ratePercent: p.rate_percent, amount: p.amount }))),
    })),
    payments: await payments(tx, id),
    creditNotes: await creditNotes(tx, id),
    refunds: await refunds(tx, id),
    reminders: await reminders(tx, id),
  };
}

async function payments(tx: Tx, id: string): Promise<Payment[]> {
  const rows = await tx.selectFrom('payments as p')
    .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'p.tenant_id').onRef('u.id', '=', 'p.received_by'))
    .selectAll('p').select([
      'u.name as received_by_name',
      sql<string>`(select coalesce(sum(r.amount), 0) from refunds r
        where r.tenant_id = p.tenant_id and r.payment_id = p.id)::numeric(14,3)`.as('refunded'),
    ])
    .where('p.invoice_id', '=', id).orderBy('p.paid_at').orderBy('p.id').execute();
  return rows.map((p) => ({
    id: p.id, number: p.number === null ? null : String(p.number), amount: p.amount, method: p.method, reference: p.payment_reference,
    provider: p.provider, receivedBy: p.received_by_name, paidAt: p.paid_at.toISOString(), refunded: p.refunded,
  }));
}

async function refunds(tx: Tx, id: string): Promise<Refund[]> {
  const rows = await tx.selectFrom('refunds as r')
    .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'r.tenant_id').onRef('u.id', '=', 'r.refunded_by'))
    .selectAll('r').select('u.name').where('r.invoice_id', '=', id).orderBy('r.number').execute();
  return rows.map((r) => ({
    id: r.id, number: String(r.number), paymentId: r.payment_id, amount: r.amount, method: r.method, reference: r.reference,
    reason: r.reason, refundedBy: r.name, refundedAt: r.refunded_at.toISOString(),
  }));
}

async function creditNotes(tx: Tx, id: string): Promise<CreditNote[]> {
  const notes = await tx.selectFrom('credit_notes as c')
    .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'c.tenant_id').onRef('u.id', '=', 'c.issued_by'))
    .selectAll('c').select('u.name').where('c.invoice_id', '=', id).orderBy('c.number').execute();
  if (!notes.length) return [];
  const lines = await tx.selectFrom('credit_note_lines as c')
    .innerJoin('invoice_lines as l', (join) => join.onRef('l.tenant_id', '=', 'c.tenant_id').onRef('l.id', '=', 'c.invoice_line_id'))
    .selectAll('c').select('l.description').where('c.invoice_id', '=', id).orderBy('l.line_number').execute();
  return notes.map((c) => ({
    id: c.id, number: String(c.number), reason: c.reason, currency: c.currency, subtotal: c.subtotal, tax: c.tax,
    roundingAdjustment: c.rounding_adjustment, total: c.total, issuedBy: c.name, issuedAt: c.issued_at.toISOString(),
    lines: lines.filter((l) => l.credit_note_id === c.id).map((l) => ({
      lineId: l.invoice_line_id, description: l.description, quantity: l.quantity, net: l.net_amount, tax: l.tax_amount, gross: l.gross_amount,
    })),
  }));
}

async function reminders(tx: Tx, id: string): Promise<InvoiceReminder[]> {
  const rows = await tx.selectFrom('invoice_reminders').select(['sent_to', 'offset_days', 'created_at'])
    .where('invoice_id', '=', id).orderBy('created_at', 'desc').orderBy('id').limit(50).execute();
  return rows.map((r) => ({ sentTo: r.sent_to, offsetDays: r.offset_days, at: r.created_at.toISOString() }));
}
