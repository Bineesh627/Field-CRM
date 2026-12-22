/**
 * Money that comes in and goes back. Every write locks the invoice first and works out what is
 * owed from the records under that lock, never from what the caller says. The database checks the
 * same limits again after the insert (migration 012).
 */
import { Injectable } from '@nestjs/common';
import type { TaxAmount } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound } from '../../kernel/errors.js';
import { addMoney, compareMoney, fitsCurrency, fromUnits, type MoneyRules, shareOf, subtractMoney, toUnits } from '../../kernel/money.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreditNoteDto, RecordPaymentDto, RefundDto } from './dto.js';
import { InvoicesService, lockInvoice, notIssued, settlement } from './invoices.service.js';
import { PricingService } from './pricing.service.js';

/** What a payment provider says happened, already checked for its signature by its adapter. */
export interface ProviderPayment {
  provider: string;
  /** The provider's own name for this message. The same one is only ever acted on once. */
  eventKey: string;
  providerPaymentId: string;
  invoiceId: string;
  amount: string;
  currency: string;
}

export type ProviderOutcome = 'recorded' | 'duplicate' | 'needs_review';

@Injectable()
export class SettlementService {
  constructor(
    private readonly audit: AuditService,
    private readonly invoices: InvoicesService,
    private readonly pricing: PricingService,
  ) {}

  async pay(tx: Tx, staff: Principal, id: string, dto: RecordPaymentDto, meta: RequestMeta) {
    const invoice = await this.open(tx, id);
    await this.assertAmount(tx, staff.tenantId, dto.amount);
    if (dto.paidAt && Date.parse(dto.paidAt) > Date.now() + 60_000) throw invalid('A payment cannot be in the future.');
    const { balance } = await settlement(tx, id);
    if (compareMoney(dto.amount, balance) > 0) {
      throw new AppError(409, 'PAYMENT_EXCEEDS_BALANCE', 'That is more than is still owed.', { balance });
    }
    const number = await nextNumber(tx, staff.tenantId, 'payment');
    const { id: paymentId } = await tx.insertInto('payments').values({
      tenant_id: staff.tenantId, number, invoice_id: id, amount: dto.amount, method: dto.method,
      payment_reference: trimmed(dto.reference), provider: null, provider_payment_id: null, received_by: staff.userId,
      ...(dto.paidAt ? { paid_at: dto.paidAt } : {}),
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'payment.recorded', 'payment', paymentId, meta, {
      invoiceId: id, invoiceNumber: String(invoice.number), amount: dto.amount, currency: invoice.currency, method: dto.method,
    });
    return this.invoices.get(tx, id);
  }

  /** Money handed back. The payment stays as it was; the refund is a record of its own. */
  async refund(tx: Tx, staff: Principal, id: string, dto: RefundDto, meta: RequestMeta) {
    const invoice = await this.open(tx, id);
    await this.assertAmount(tx, staff.tenantId, dto.amount);
    const payment = await tx.selectFrom('payments').select('amount').where('id', '=', dto.paymentId).where('invoice_id', '=', id).executeTakeFirst();
    if (!payment) throw notFound();
    const earlier = await tx.selectFrom('refunds').select('amount').where('payment_id', '=', dto.paymentId).execute();
    const left = subtractMoney(payment.amount, addMoney('0', ...earlier.map((r) => r.amount)));
    if (compareMoney(dto.amount, left) > 0) {
      throw new AppError(409, 'REFUND_EXCEEDS_PAYMENT', 'That is more than was paid.', { left });
    }
    const number = await nextNumber(tx, staff.tenantId, 'refund');
    const { id: refundId } = await tx.insertInto('refunds').values({
      tenant_id: staff.tenantId, number, invoice_id: id, payment_id: dto.paymentId, amount: dto.amount, method: dto.method,
      reference: trimmed(dto.reference), reason: dto.reason.trim(), refunded_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'payment.refunded', 'refund', refundId, meta, {
      invoiceId: id, invoiceNumber: String(invoice.number), paymentId: dto.paymentId, amount: dto.amount, reason: dto.reason.trim(),
    });
    return this.invoices.get(tx, id);
  }

  /**
   * Takes back all or part of an invoice's lines. Each amount is the line's share up to the new
   * quantity less what was credited before, so crediting a line in pieces ends on exactly what was
   * invoiced. The coin rounding goes with whatever completes the invoice.
   */
  async credit(tx: Tx, staff: Principal, id: string, dto: CreditNoteDto, meta: RequestMeta) {
    const invoice = await this.open(tx, id);
    if (new Set(dto.lines.map((l) => l.lineId)).size !== dto.lines.length) throw invalid('Give each line once.');
    const rules = await this.pricing.rules(tx, staff.tenantId);
    const lines = await tx.selectFrom('invoice_lines').selectAll().where('invoice_id', '=', id).orderBy('line_number').execute();
    const parts = await tx.selectFrom('invoice_line_taxes').selectAll().where('invoice_id', '=', id).orderBy('position').execute();
    const before = await tx.selectFrom('credit_note_lines').selectAll().where('invoice_id', '=', id).execute();

    let complete = true;
    const credited = lines.flatMap((line) => {
      const earlier = before.filter((b) => b.invoice_line_id === line.id);
      const wanted = dto.lines.find((l) => l.lineId === line.id);
      const upTo = addMoney('0', ...earlier.map((e) => e.quantity), wanted?.quantity ?? '0');
      if (compareMoney(upTo, line.quantity) < 0) complete = false;
      if (!wanted) return [];
      if (compareMoney(upTo, line.quantity) > 0) {
        throw new AppError(409, 'CREDIT_EXCEEDS_INVOICE', 'That is more than was invoiced.', { line_id: line.id });
      }
      const part = (whole: string, done: string[]) =>
        subtractMoney(share(whole, upTo, line.quantity, rules), addMoney('0', ...done));
      const taxes: TaxAmount[] = parts.filter((p) => p.line_id === line.id).map((p, i) => ({
        name: p.name, ratePercent: p.rate_percent,
        amount: part(p.amount, earlier.map((e) => (e.taxes as TaxAmount[])[i]!.amount)),
      }));
      const net = part(line.net_amount, earlier.map((e) => e.net_amount));
      const tax = addMoney('0', ...taxes.map((t) => t.amount));
      return [{ line, quantity: wanted.quantity, net, tax, gross: addMoney(net, tax), taxes }];
    });
    if (credited.length !== dto.lines.length) throw notFound();

    const subtotal = addMoney('0', ...credited.map((c) => c.net));
    const tax = addMoney('0', ...credited.map((c) => c.tax));
    const { credited: creditedBefore } = await settlement(tx, id);
    const over = subtractMoney(subtractMoney(invoice.total, creditedBefore), addMoney(subtotal, tax));
    // What is left once all lines are back is the coin rounding. A part never exceeds the total.
    const rounding = complete || compareMoney(over, '0') < 0 ? over : '0.000';
    const total = addMoney(subtotal, tax, rounding);
    if (compareMoney(total, '0') <= 0) throw invalid('There is nothing to credit.');

    const number = await nextNumber(tx, staff.tenantId, 'credit_note');
    const { id: noteId } = await tx.insertInto('credit_notes').values({
      tenant_id: staff.tenantId, number, invoice_id: id, customer_id: invoice.customer_id, currency: invoice.currency,
      reason: dto.reason.trim(), subtotal, tax, rounding_adjustment: rounding, total, issued_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await tx.insertInto('credit_note_lines').values(credited.map((c) => ({
      tenant_id: staff.tenantId, credit_note_id: noteId, invoice_id: id, invoice_line_id: c.line.id, quantity: c.quantity,
      net_amount: c.net, tax_amount: c.tax, gross_amount: c.gross, taxes: JSON.stringify(c.taxes),
    }))).execute();
    await this.audit.byStaff(tx, staff, 'credit_note.issued', 'credit_note', noteId, meta, {
      number, invoiceId: id, invoiceNumber: String(invoice.number), total, reason: dto.reason.trim(),
    });
    return this.invoices.get(tx, id);
  }

  /**
   * The provider-neutral half of online payments (PO-09: the provider is not chosen yet, so no
   * route reaches this). A message is stored once and acts once, however often it is repeated and
   * however many copies arrive together. What does not fit is kept for a person, never guessed at.
   */
  async receive(tx: Tx, tenantId: string, event: ProviderPayment, meta: RequestMeta): Promise<{ outcome: ProviderOutcome; repeated: boolean }> {
    const invoice = await tx.selectFrom('invoices').select(['id', 'document_status', 'currency'])
      .where('id', '=', event.invoiceId).forUpdate().executeTakeFirst();
    const seen = await tx.selectFrom('payment_events').select('outcome')
      .where('provider', '=', event.provider).where('event_key', '=', event.eventKey).executeTakeFirst();
    if (seen) return { outcome: seen.outcome, repeated: true };

    const known = await tx.selectFrom('payments').select('id').where('provider', '=', event.provider)
      .where('provider_payment_id', '=', event.providerPaymentId).executeTakeFirst();
    let outcome: ProviderOutcome = 'needs_review';
    let detail: string | null = null;
    let paymentId: string | null = known?.id ?? null;
    if (known) {
      outcome = 'duplicate';
    } else if (!invoice || invoice.document_status !== 'issued') {
      detail = 'no open invoice';
    } else if (invoice.currency !== event.currency) {
      detail = 'another currency';
    } else if (compareMoney(event.amount, '0') <= 0) {
      detail = 'no amount';
    } else if (compareMoney(event.amount, (await settlement(tx, invoice.id)).balance) > 0) {
      detail = 'more than is owed';
    } else {
      const number = await nextNumber(tx, tenantId, 'payment');
      const payment = await tx.insertInto('payments').values({
        tenant_id: tenantId, number, invoice_id: invoice.id, amount: event.amount, method: 'online', payment_reference: null,
        provider: event.provider, provider_payment_id: event.providerPaymentId, received_by: null,
      }).returning('id').executeTakeFirstOrThrow();
      paymentId = payment.id;
      outcome = 'recorded';
      await this.audit.record(tx, tenantId, {
        actor: { type: 'system' }, action: 'payment.recorded', entity: 'payment', entityId: paymentId,
        changes: { invoiceId: invoice.id, amount: event.amount, provider: event.provider, providerPaymentId: event.providerPaymentId },
      }, meta);
    }
    await tx.insertInto('payment_events').values({
      tenant_id: tenantId, provider: event.provider, event_key: event.eventKey, provider_payment_id: event.providerPaymentId,
      invoice_id: invoice?.id ?? null, amount: event.amount, currency: event.currency, outcome, detail, payment_id: paymentId,
    }).execute();
    return { outcome, repeated: false };
  }

  private async open(tx: Tx, id: string) {
    const invoice = await lockInvoice(tx, id);
    if (invoice.document_status !== 'issued') throw notIssued();
    return invoice;
  }

  private async assertAmount(tx: Tx, tenantId: string, amount: string): Promise<void> {
    const { currencyDecimals } = await this.pricing.rules(tx, tenantId);
    if (!fitsCurrency(amount, currencyDecimals)) throw invalid(`This currency has ${currencyDecimals} decimal places.`);
  }
}

/** The whole amount exactly once everything is credited, whatever the settings are by then. */
function share(whole: string, upTo: string, quantity: string, rules: MoneyRules): string {
  return toUnits(upTo) === toUnits(quantity) ? fromUnits(toUnits(whole)) : shareOf(whole, upTo, quantity, rules);
}
