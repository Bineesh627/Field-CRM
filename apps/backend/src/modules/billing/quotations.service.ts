/**
 * Quotations. A draft can be rewritten; what has been sent is fixed by the database, and a change
 * after that is a new revision. The customer decides through the portal, or staff record the
 * decision for them.
 */
import { Injectable } from '@nestjs/common';
import type { Page, Quotation, QuotationDetail, QuotationRevision, TaxAmount } from '@core-field/shared-types';
import { type Selectable, sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedCustomerIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import type { Schema } from '../../kernel/database/schema.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { type Actor, AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import type { CreateQuotationDto, DecideQuotationDto, QuotationQuery, UpdateQuotationDto } from './dto.js';
import { lineColumns, type PricedLines, lineView, PricingService } from './pricing.service.js';

const TODAY = sql<string>`(now() at time zone t.timezone)::date`;

@Injectable()
export class QuotationsService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly pricing: PricingService,
  ) {}

  async list(tx: Tx, staff: Principal, query: QuotationQuery): Promise<Page<Quotation>> {
    const own = limitedTo(staff, 'quotation.view');
    const { offset, fetch } = pageBounds(query);
    let select = quotationQuery(tx).orderBy('q.number', 'desc').offset(offset).limit(fetch);
    if (own) select = select.where('q.created_by', '=', own);
    if (query.customerId) select = select.where('q.customer_id', '=', query.customerId);
    if (query.jobId) select = select.where('q.job_id', '=', query.jobId);
    if (query.status) select = select.where('q.status', '=', query.status);
    if (query.q) {
      const term = query.q.trim();
      select = select.where((eb) => eb.or([
        eb('k.name', 'ilike', contains(term)), eb(sql<string>`q.number::text`, '=', term.replace(/^#/, '')),
      ]));
    }
    return toPage((await select.execute()).map(quotationView), query);
  }

  async get(tx: Tx, staff: Principal, id: string): Promise<QuotationDetail> {
    const own = limitedTo(staff, 'quotation.view');
    let select = quotationQuery(tx).where('q.id', '=', id);
    if (own) select = select.where('q.created_by', '=', own);
    const row = await select.executeTakeFirst();
    if (!row) throw notFound();
    const invoice = await tx.selectFrom('invoices').select('id').where('quotation_id', '=', id)
      .where('document_status', 'in', ['draft', 'issued']).executeTakeFirst();
    return { ...quotationView(row), invoiceId: invoice?.id ?? null, revisions: await quotationRevisions(tx, id) };
  }

  async create(tx: Tx, staff: Principal, dto: CreateQuotationDto, meta: RequestMeta): Promise<QuotationDetail> {
    await this.customers.require(tx, dto.customerId);
    // A surveyor quotes only for customers whose job they are on.
    const reach = limitedTo(staff, 'customer.view');
    if (reach) {
      const mine = await assignedCustomerIds(tx, reach).where('jobs.customer_id', '=', dto.customerId).executeTakeFirst();
      if (!mine) throw notFound();
    }
    if (dto.jobId) {
      const job = await tx.selectFrom('jobs').select('id').where('id', '=', dto.jobId)
        .where('customer_id', '=', dto.customerId).executeTakeFirst();
      if (!job) throw invalid('The job must belong to the same customer.');
    }
    const priced = await this.pricing.price(tx, staff.tenantId, dto.lines);
    const number = await nextNumber(tx, staff.tenantId, 'quotation');
    const { id } = await tx.insertInto('quotations').values({
      tenant_id: staff.tenantId, number, customer_id: dto.customerId, job_id: dto.jobId ?? null, created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.addRevision(tx, staff, id, 1, priced, dto);
    await this.audit.byStaff(tx, staff, 'quotation.created', 'quotation', id, meta, { number, total: priced.total });
    return this.get(tx, staff, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateQuotationDto, meta: RequestMeta): Promise<QuotationDetail> {
    const quote = await this.lock(tx, id, dto.version, limitedTo(staff, 'quotation.draft'));
    if (quote.status !== 'draft') throw new AppError(409, 'QUOTATION_NOT_DRAFT', 'A sent quotation cannot be changed. Make a new revision.');
    const priced = await this.pricing.price(tx, staff.tenantId, dto.lines);
    await tx.deleteFrom('quotation_lines').where('quotation_id', '=', id).where('revision', '=', quote.current_revision).execute();
    await tx.updateTable('quotation_revisions').set({
      currency: priced.currency, price_includes_tax: priced.priceIncludesTax, ...totals(priced),
      valid_until: dto.validUntil ?? null, notes: trimmed(dto.notes),
    }).where('quotation_id', '=', id).where('revision', '=', quote.current_revision).execute();
    await this.insertLines(tx, staff.tenantId, id, quote.current_revision, priced);
    await tx.updateTable('quotations').set({ status: 'draft' }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'quotation.updated', 'quotation', id, meta, { revision: quote.current_revision, total: priced.total });
    return this.get(tx, staff, id);
  }

  /** From here on the customer can see it and answer it. */
  async send(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<QuotationDetail> {
    const quote = await this.lock(tx, id, version, null);
    if (quote.status !== 'draft') throw new AppError(409, 'QUOTATION_NOT_DRAFT', 'This quotation has already been sent.');
    const { valid } = await tx.selectFrom('quotation_revisions as r').innerJoin('tenants as t', 't.id', 'r.tenant_id')
      .select(sql<boolean | null>`r.valid_until >= ${TODAY}`.as('valid'))
      .where('r.quotation_id', '=', id).where('r.revision', '=', quote.current_revision).executeTakeFirstOrThrow();
    if (!valid) throw new AppError(409, 'VALIDITY_NEEDED', 'Give a day until which the quotation is valid, today or later.');
    await tx.updateTable('quotation_revisions').set({ status: 'sent', sent_at: new Date() })
      .where('quotation_id', '=', id).where('revision', '=', quote.current_revision).execute();
    await tx.updateTable('quotations').set({ status: 'sent' }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'quotation.sent', 'quotation', id, meta, { revision: quote.current_revision });
    return this.get(tx, staff, id);
  }

  /** Opens a new draft with the same lines, priced again. An unanswered one is withdrawn. */
  async revise(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<QuotationDetail> {
    const quote = await this.lock(tx, id, version, null);
    if (quote.status !== 'sent' && quote.status !== 'rejected') {
      throw new AppError(409, 'QUOTATION_NOT_REVISABLE', 'Only a sent or rejected quotation can be revised.');
    }
    const old = quote.current_revision;
    const lines = await tx.selectFrom('quotation_lines').selectAll().where('quotation_id', '=', id)
      .where('revision', '=', old).orderBy('line_number').execute();
    const { notes } = await tx.selectFrom('quotation_revisions').select('notes').where('quotation_id', '=', id)
      .where('revision', '=', old).executeTakeFirstOrThrow();
    // No rate means "no tax", so a rate that is no longer used must not quietly become that.
    const wanted = lines.flatMap((l) => l.tax_rate_id ?? []);
    const rates = await usable(tx, 'tax_rates', wanted);
    if (wanted.some((rate) => !rates.has(rate))) {
      throw new AppError(409, 'TAX_RATE_NOT_ACTIVE',
        'A tax rate on this quotation is no longer active. Make it active again, or write a new quotation.');
    }
    // An item that is no longer used leaves its description behind.
    const items = await usable(tx, 'items', lines.flatMap((l) => l.item_id ?? []));
    const priced = await this.pricing.price(tx, staff.tenantId, lines.map((l) => ({
      description: l.description, itemId: l.item_id && items.has(l.item_id) ? l.item_id : null, quantity: l.quantity,
      unitPrice: l.unit_price, discountAmount: l.discount_amount,
      taxRateId: l.tax_rate_id,
    })));
    if (quote.status === 'sent') {
      await tx.updateTable('quotation_revisions').set({ status: 'superseded' })
        .where('quotation_id', '=', id).where('revision', '=', old).execute();
    }
    await this.addRevision(tx, staff, id, old + 1, priced, { validUntil: null, notes });
    await tx.updateTable('quotations').set({ status: 'draft', current_revision: old + 1 }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'quotation.revised', 'quotation', id, meta, { revision: old + 1 });
    return this.get(tx, staff, id);
  }

  /** Staff record what the customer decided. Nobody approves their own quotation. */
  async decide(
    tx: Tx, staff: Principal, id: string, decision: 'approved' | 'rejected', dto: DecideQuotationDto, meta: RequestMeta,
  ): Promise<QuotationDetail> {
    const quote = await this.lock(tx, id, dto.version, null);
    const author = await tx.selectFrom('quotation_revisions').select('created_by').where('quotation_id', '=', id)
      .where('revision', '=', quote.current_revision).executeTakeFirstOrThrow();
    const own = quote.created_by === staff.userId || author.created_by === staff.userId;
    if (decision === 'approved' && own && !staff.roles.includes('tenant_admin')) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Someone else has to approve your request.');
    }
    await this.close(tx, quote, decision, dto.note, { decided_by: staff.userId },
      { type: 'user', userId: staff.userId }, own ? { selfApproval: true } : {}, meta);
    return this.get(tx, staff, id);
  }

  /** The customer's own answer, through the portal. The version is the one they were shown. */
  async decideAsCustomer(
    tx: Tx, who: { tenantId: string; customerId: string; linkId: string }, id: string, decision: 'approved' | 'rejected',
    dto: DecideQuotationDto, meta: RequestMeta,
  ): Promise<void> {
    const quote = await tx.selectFrom('quotations').selectAll()
      .where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId).where('id', '=', id)
      .where('status', '<>', 'draft').forUpdate().executeTakeFirst();
    if (!quote) throw notFound();
    if (quote.version !== dto.version) throw versionConflict(quote.version);
    await this.close(tx, quote, decision, dto.note, { decided_by_customer: who.customerId },
      { type: 'customer', customerId: who.customerId }, { linkId: who.linkId }, meta);
  }

  private async close(
    tx: Tx, quote: Selectable<Schema['quotations']>, decision: 'approved' | 'rejected', note: string | undefined,
    by: { decided_by: string } | { decided_by_customer: string }, actor: Actor, extra: Record<string, unknown>, meta: RequestMeta,
  ): Promise<void> {
    if (quote.status !== 'sent') {
      throw quote.status === 'draft'
        ? new AppError(409, 'QUOTATION_NOT_SENT', 'This quotation has not been sent yet.')
        : new AppError(409, 'ALREADY_DECIDED', 'This quotation has already been decided.');
    }
    const revision = await tx.selectFrom('quotation_revisions as r').innerJoin('tenants as t', 't.id', 'r.tenant_id')
      .select(['r.total', 'r.currency', sql<boolean>`r.valid_until < ${TODAY}`.as('expired')])
      .where('r.tenant_id', '=', quote.tenant_id).where('r.quotation_id', '=', quote.id)
      .where('r.revision', '=', quote.current_revision).executeTakeFirstOrThrow();
    if (decision === 'approved' && revision.expired) {
      throw new AppError(409, 'QUOTATION_EXPIRED', 'This quotation is past its date. Ask for a new one.');
    }
    await tx.updateTable('quotation_revisions')
      .set({ status: decision, decided_at: new Date(), decision_note: trimmed(note), ...by })
      .where('tenant_id', '=', quote.tenant_id).where('quotation_id', '=', quote.id)
      .where('revision', '=', quote.current_revision).execute();
    await tx.updateTable('quotations').set({ status: decision })
      .where('tenant_id', '=', quote.tenant_id).where('id', '=', quote.id).execute();
    // The amount is kept with the decision: it is what was agreed to.
    await this.audit.record(tx, quote.tenant_id, {
      actor, action: `quotation.${decision}`, entity: 'quotation', entityId: quote.id,
      changes: { revision: quote.current_revision, total: revision.total, currency: revision.currency, ...extra },
    }, meta);
  }

  private async addRevision(
    tx: Tx, staff: Principal, id: string, revision: number, priced: PricedLines,
    dto: { validUntil?: string | null; notes?: string | null },
  ): Promise<void> {
    await tx.insertInto('quotation_revisions').values({
      tenant_id: staff.tenantId, quotation_id: id, revision, currency: priced.currency,
      price_includes_tax: priced.priceIncludesTax, ...totals(priced), valid_until: dto.validUntil ?? null,
      notes: trimmed(dto.notes), created_by: staff.userId,
    }).execute();
    await this.insertLines(tx, staff.tenantId, id, revision, priced);
  }

  private async insertLines(tx: Tx, tenantId: string, id: string, revision: number, priced: PricedLines): Promise<void> {
    await tx.insertInto('quotation_lines').values(priced.lines.map((line) => ({
      tenant_id: tenantId, quotation_id: id, revision, ...lineColumns(line), taxes: JSON.stringify(line.taxes),
    }))).execute();
  }

  private async lock(tx: Tx, id: string, version: number, own: string | null) {
    let select = tx.selectFrom('quotations').selectAll().where('id', '=', id);
    if (own) select = select.where('created_by', '=', own);
    const quote = await select.forUpdate().executeTakeFirst();
    if (!quote) throw notFound();
    if (quote.version !== version) throw versionConflict(quote.version);
    return quote;
  }
}

const totals = (p: PricedLines) => ({
  subtotal: p.subtotal, tax: p.tax, rounding_adjustment: p.roundingAdjustment, total: p.total,
});

async function usable(tx: Tx, table: 'tax_rates' | 'items', ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = table === 'items'
    ? await tx.selectFrom('items').select('id').where('id', 'in', ids).where('archived_at', 'is', null).execute()
    : await tx.selectFrom('tax_rates').select('id').where('id', 'in', ids).where('active', '=', true).execute();
  return new Set(rows.map((r) => r.id));
}

export function quotationQuery(tx: Tx) {
  return tx.selectFrom('quotations as q')
    .innerJoin('tenants as t', 't.id', 'q.tenant_id')
    .innerJoin('customers as k', (join) => join.onRef('k.tenant_id', '=', 'q.tenant_id').onRef('k.id', '=', 'q.customer_id'))
    .innerJoin('quotation_revisions as r', (join) => join.onRef('r.tenant_id', '=', 'q.tenant_id')
      .onRef('r.quotation_id', '=', 'q.id').onRef('r.revision', '=', 'q.current_revision'))
    .selectAll('q')
    .select([
      'k.name as customer_name', 'r.currency', 'r.total', 'r.valid_until', 'r.sent_at',
      sql<boolean>`q.status = 'sent' and r.valid_until < ${TODAY}`.as('expired'),
    ]);
}

export const quotationView = (
  q: Awaited<ReturnType<ReturnType<typeof quotationQuery>['executeTakeFirstOrThrow']>>,
): Quotation => ({
  id: q.id, number: String(q.number), customerId: q.customer_id, customerName: q.customer_name, jobId: q.job_id,
  revision: q.current_revision, status: q.status, expired: q.expired, currency: q.currency, total: q.total,
  validUntil: q.valid_until, createdBy: q.created_by, createdAt: q.created_at.toISOString(), version: q.version,
});

export async function quotationRevisions(tx: Tx, id: string): Promise<QuotationRevision[]> {
  const revisions = await tx.selectFrom('quotation_revisions as r')
    .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'r.tenant_id').onRef('u.id', '=', 'r.decided_by'))
    .selectAll('r').select('u.name as decided_by_name')
    .where('r.quotation_id', '=', id).orderBy('r.revision', 'desc').execute();
  const lines = await tx.selectFrom('quotation_lines').selectAll().where('quotation_id', '=', id).orderBy('line_number').execute();
  return revisions.map((r) => ({
    revision: r.revision, status: r.status, currency: r.currency, priceIncludesTax: r.price_includes_tax, subtotal: r.subtotal,
    tax: r.tax, roundingAdjustment: r.rounding_adjustment, total: r.total, validUntil: r.valid_until, notes: r.notes,
    createdAt: r.created_at.toISOString(), sentAt: r.sent_at?.toISOString() ?? null, decidedAt: r.decided_at?.toISOString() ?? null,
    decidedBy: r.decided_by ? 'staff' : r.decided_by_customer ? 'customer' : null, decidedByName: r.decided_by_name,
    decisionNote: r.decision_note,
    lines: lines.filter((l) => l.revision === r.revision).map((l) => lineView(l, l.taxes as TaxAmount[])),
  }));
}
