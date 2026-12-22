import { ArrayMaxSize, ArrayUnique, IsArray, IsInt, Max, Min } from 'class-validator';
import {
  COUNTRY_CODES, INVOICE_STATES, type InvoiceState, MAX_DOCUMENT_LINES, PAYMENT_METHODS, type PaymentMethod, QUOTATION_STATUSES, type QuotationStatus,
} from '@core-field/validation';
import { Choice, Day, field, Instant, ListOf, Money, PageQuery, Quantity, Text, Uuid, Version } from '../../kernel/dto.js';

export class LineDto {
  @Text(1000) description!: string;
  @Uuid({ optional: true, nullable: true }) itemId?: string | null;
  @Quantity() quantity!: string;
  @Money() unitPrice!: string;
  @Money({ optional: true }) discountAmount?: string;
  /** Null means that no tax applies. It has to be said, so tax is never left out by accident. */
  @Uuid({ nullable: true }) taxRateId!: string | null;
}

const Lines = () => ListOf(() => LineDto, 1, MAX_DOCUMENT_LINES);

export class CreateQuotationDto {
  @Uuid() customerId!: string;
  @Uuid({ optional: true, nullable: true }) jobId?: string | null;
  @Day({ optional: true, nullable: true }) validUntil?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @Lines() lines!: LineDto[];
}

/** Replaces the whole draft. */
export class UpdateQuotationDto {
  @Version() version!: number;
  @Day({ optional: true, nullable: true }) validUntil?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @Lines() lines!: LineDto[];
}

export class DecideQuotationDto {
  @Version() version!: number;
  @Text(1000, { optional: true }) note?: string;
}

export class QuotationQuery extends PageQuery {
  /** Number or customer name. */
  @Text(100, { optional: true }) q?: string;
  @Uuid({ optional: true }) customerId?: string;
  @Uuid({ optional: true }) jobId?: string;
  @Choice(QUOTATION_STATUSES, { optional: true }) status?: QuotationStatus;
}

export class CreateInvoiceDto {
  /** With a quotation, the customer, job and lines come from what was approved. */
  @Uuid({ optional: true }) quotationId?: string;
  @Uuid({ optional: true }) customerId?: string;
  @Uuid({ optional: true, nullable: true }) jobId?: string | null;
  @Day({ optional: true, nullable: true }) dueOn?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @ListOf(() => LineDto, 1, MAX_DOCUMENT_LINES, { optional: true }) lines?: LineDto[];
}

export class UpdateInvoiceDto {
  @Version() version!: number;
  @Day({ optional: true, nullable: true }) dueOn?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  /** Left out: the lines stay as they are. */
  @ListOf(() => LineDto, 1, MAX_DOCUMENT_LINES, { optional: true }) lines?: LineDto[];
}

export class VoidInvoiceDto {
  @Version() version!: number;
  @Text(1000) reason!: string;
}

export class InvoiceQuery extends PageQuery {
  @Text(100, { optional: true }) q?: string;
  @Uuid({ optional: true }) customerId?: string;
  @Uuid({ optional: true }) jobId?: string;
  @Choice(INVOICE_STATES, { optional: true }) state?: InvoiceState;
}

export class RecordPaymentDto {
  @Money({ positive: true }) amount!: string;
  @Choice(PAYMENT_METHODS) method!: PaymentMethod;
  @Text(200, { optional: true }) reference?: string;
  /** Left out: now. */
  @Instant({ optional: true }) paidAt?: string;
}

export class RefundDto {
  @Uuid() paymentId!: string;
  @Money({ positive: true }) amount!: string;
  @Choice(PAYMENT_METHODS) method!: PaymentMethod;
  @Text(200, { optional: true }) reference?: string;
  @Text(1000) reason!: string;
}

export class CreditLineDto {
  @Uuid() lineId!: string;
  /** A part of a line may be credited: half of one visit is 0.5. */
  @Quantity() quantity!: string;
}

export class CreditNoteDto {
  @Text(1000) reason!: string;
  @ListOf(() => CreditLineDto, 1, MAX_DOCUMENT_LINES) lines!: CreditLineDto[];
}

export class ReminderRulesDto {
  /** Days after the due date. Before it when negative. Empty: no automatic reminders. */
  @field({}, { type: [Number], example: [-3, 1, 7] }, IsArray(), ArrayMaxSize(10), ArrayUnique(),
    IsInt({ each: true }), Min(-60, { each: true }), Max(365, { each: true }))
  offsetDays!: number[];
}

export class ApproveTaxDto {
  @Text(200) accountantName!: string;
  @Choice(COUNTRY_CODES) country!: string;
  @Day() approvedOn!: string;
  @Text(1000, { optional: true }) note?: string;
  /** From GET /tax-approval: the configuration the person has seen. */
  @Text(64) configurationId!: string;
}

export class WithdrawTaxDto {
  @Text(1000, { optional: true }) note?: string;
}
