/** Phase 6: what the API returns for stock, contracts, quotations, invoices, SLAs and reports. */
import type {
  ContractState, ExportKind, ExportStatus, InvoiceState, MovementReason, PaymentMethod, Priority, PurchaseOrderStatus,
  QuotationStatus, ReservationStatus, SlaStatus, SlaTarget, StockLocationKind,
} from '@core-field/validation';
import type { StaffRole } from './roles.js';

/* Every amount and quantity is a decimal string. */

export interface Item {
  id: string;
  sku: string;
  name: string;
  unit: string;
  minQty: string;
  salePrice: string | null;
  taxRateId: string | null;
  onHand: string;
  reserved: string;
  /** On hand less what is reserved. */
  available: string;
  archivedAt: string | null;
  version: number;
}

export interface StockLocation {
  id: string;
  kind: StockLocationKind;
  name: string;
  userId: string | null;
  userName: string | null;
  archivedAt: string | null;
  version: number;
}

export interface StockLevel {
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  locationId: string;
  locationName: string;
  onHand: string;
  reserved: string;
  available: string;
}

export interface StockMovement {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  fromName: string | null;
  toName: string | null;
  qty: string;
  reason: MovementReason;
  note: string | null;
  jobId: string | null;
  jobNumber: string | null;
  receiptNumber: string | null;
  actorName: string;
  at: string;
}

export interface StockReservation {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  locationId: string;
  locationName: string;
  jobId: string;
  jobNumber: string;
  qty: string;
  status: ReservationStatus;
  expiresAt: string | null;
  createdAt: string;
}

/** Stock a phone recorded as used while the books say it was not there. */
export interface StockUseHold {
  id: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  locationName: string;
  jobId: string;
  jobNumber: string;
  qty: string;
  usedBy: string;
  usedAt: string;
  status: 'held' | 'accepted' | 'rejected';
  note: string | null;
}

export type StockUseResult = { held: false; movementId: string } | { held: true; holdId: string };

export interface PurchaseOrder {
  id: string;
  number: string;
  supplier: string;
  currency: string;
  status: PurchaseOrderStatus;
  expectedOn: string | null;
  notes: string | null;
  /** Quantities times agreed costs. No tax and no stock valuation is implied. */
  total: string;
  createdAt: string;
  version: number;
}

export interface GoodsReceipt {
  id: string;
  number: string;
  locationName: string;
  supplierReference: string | null;
  receivedBy: string;
  receivedAt: string;
  lines: Array<{ lineId: string; sku: string; itemName: string; qty: string }>;
}

export interface PurchaseOrderDetail extends PurchaseOrder {
  lines: Array<{
    id: string; itemId: string; sku: string; itemName: string; unit: string;
    qty: string; unitCost: string; receivedQty: string;
  }>;
  receipts: GoodsReceipt[];
}

export interface Contract {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  name: string;
  jobTypeId: string | null;
  startsOn: string;
  endsOn: string;
  visitsTotal: number;
  visitsUsed: number;
  nextVisitOn: string | null;
  visitIntervalDays: number | null;
  price: string | null;
  currency: string;
  notes: string | null;
  state: ContractState;
  renewsContractId: string | null;
  cancellationReason: string | null;
  version: number;
  createdAt: string;
}

export interface ContractDetail extends Contract {
  assets: Array<{ id: string; code: string; name: string }>;
  jobs: Array<{ id: string; number: string; statusLabel: string; startsAt: string | null; visitUsedOn: string | null }>;
}

export interface TaxAmount {
  name: string;
  ratePercent: string;
  amount: string;
}

export interface DocumentLine {
  lineNumber: number;
  description: string;
  itemId: string | null;
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  taxRateId: string | null;
  taxName: string | null;
  taxRatePercent: string;
  net: string;
  tax: string;
  gross: string;
  taxes: TaxAmount[];
}

export interface DocumentTotals {
  currency: string;
  priceIncludesTax: boolean;
  subtotal: string;
  tax: string;
  roundingAdjustment: string;
  total: string;
}

export interface Quotation {
  id: string;
  number: string;
  customerId: string;
  customerName: string;
  jobId: string | null;
  revision: number;
  status: QuotationStatus;
  /** Sent, but past its date. */
  expired: boolean;
  currency: string;
  total: string;
  validUntil: string | null;
  createdBy: string;
  createdAt: string;
  version: number;
}

export interface QuotationRevision extends DocumentTotals {
  revision: number;
  status: QuotationStatus | 'superseded';
  validUntil: string | null;
  notes: string | null;
  createdAt: string;
  sentAt: string | null;
  decidedAt: string | null;
  decidedBy: 'staff' | 'customer' | null;
  decidedByName: string | null;
  decisionNote: string | null;
  lines: DocumentLine[];
}

export interface QuotationDetail extends Quotation {
  invoiceId: string | null;
  /** Newest first. */
  revisions: QuotationRevision[];
}

export interface Invoice {
  id: string;
  /** Given when it is issued. */
  number: string | null;
  customerId: string;
  customerName: string;
  jobId: string | null;
  quotationId: string | null;
  state: InvoiceState;
  currency: string;
  total: string;
  paid: string;
  refunded: string;
  credited: string;
  /** Below zero when the company owes the customer. */
  balance: string;
  dueOn: string | null;
  issuedAt: string | null;
  createdAt: string;
  version: number;
}

export interface InvoiceParty {
  name: string;
  details: string | null;
}

export interface InvoiceLine extends DocumentLine {
  id: string;
  creditedQuantity: string;
}

export interface Payment {
  id: string;
  number: string | null;
  amount: string;
  method: PaymentMethod;
  reference: string | null;
  provider: string | null;
  receivedBy: string | null;
  paidAt: string;
  refunded: string;
}

export interface Refund {
  id: string;
  number: string;
  paymentId: string;
  amount: string;
  method: PaymentMethod;
  reference: string | null;
  reason: string;
  refundedBy: string;
  refundedAt: string;
}

export interface CreditNote extends Omit<DocumentTotals, 'priceIncludesTax'> {
  id: string;
  number: string;
  reason: string;
  issuedBy: string;
  issuedAt: string;
  lines: Array<{ lineId: string; description: string; quantity: string; net: string; tax: string; gross: string }>;
}

export interface InvoiceReminder {
  sentTo: string;
  /** Days after the due date, or null when a person asked for it. */
  offsetDays: number | null;
  at: string;
}

export interface InvoiceDetail extends Invoice, DocumentTotals {
  notes: string | null;
  voidReason: string | null;
  /** As they were when the invoice was issued. */
  seller: InvoiceParty | null;
  buyer: InvoiceParty | null;
  /** The tax by name and rate, over all lines. */
  taxes: TaxAmount[];
  lines: InvoiceLine[];
  payments: Payment[];
  creditNotes: CreditNote[];
  refunds: Refund[];
  reminders: InvoiceReminder[];
}

export interface SlaPolicy {
  id: string;
  name: string;
  priority: Priority;
  responseMinutes: number;
  resolutionMinutes: number;
  businessHoursOnly: boolean;
  active: boolean;
  version: number;
  rules: SlaRule[];
}

export interface SlaRule {
  id: string;
  target: SlaTarget;
  thresholdPercent: number;
  notifyRole: StaffRole | null;
  notifyUserId: string | null;
  active: boolean;
}

export interface BusinessCalendar {
  timezone: string;
  /** 0 is Sunday. Minutes after midnight. A day that is not listed is closed. */
  hours: Array<{ weekday: number; opensMinute: number; closesMinute: number }>;
  holidays: Array<{ day: string; name: string }>;
}

export interface JobSla {
  jobId: string;
  jobNumber: string;
  priority: Priority;
  policyName: string;
  status: SlaStatus;
  startedAt: string;
  responseDueAt: string;
  resolutionDueAt: string;
  firstResponseAt: string | null;
  resolvedAt: string | null;
  responseBreachedAt: string | null;
  resolutionBreachedAt: string | null;
  pausedAt: string | null;
  pausedMinutes: number;
  escalations: Array<{ target: SlaTarget; thresholdPercent: number; at: string }>;
}

/** A figure with the rule it was worked out by, so nobody has to guess what it means. */
export interface Metric {
  key: string;
  /** Null when there is nothing to work it out from. */
  value: string | null;
  unit: 'count' | 'percent' | 'minutes' | 'rating' | 'money' | 'quantity';
  /** What a percentage or average is taken over. */
  outOf?: number;
  /** For an amount of money. */
  currency?: string;
}

export interface TechnicianMetrics {
  userId: string;
  name: string;
  metrics: Metric[];
}

export interface OperationsReport {
  from: string;
  to: string;
  metrics: Metric[];
  technicians: TechnicianMetrics[];
}

export interface SalesReport {
  from: string;
  to: string;
  metrics: Metric[];
  leads: Array<{ status: string; count: number }>;
}

export interface FinanceReport {
  from: string;
  to: string;
  /** Kept apart by currency: amounts in different currencies are never added. */
  currencies: Array<{
    currency: string;
    invoiced: DocumentTotalsOnly;
    voided: DocumentTotalsOnly;
    credited: DocumentTotalsOnly;
    /** Invoiced less voided and credited in the period. */
    net: DocumentTotalsOnly;
    received: string;
    refunded: string;
    /** On the last day of the period. */
    outstanding: string;
    overdue: string;
    ageing: { notDue: string; days30: string; days60: string; days90: string; older: string };
    taxes: Array<{ name: string; ratePercent: string; invoiced: string; voided: string; credited: string; net: string }>;
  }>;
  reconciliation: Reconciliation;
}

export interface DocumentTotalsOnly {
  count: number;
  subtotal: string;
  tax: string;
  rounding: string;
  total: string;
}

/** Each check compares two ways of reaching the same figure. All differences must be zero. */
export interface Reconciliation {
  balanced: boolean;
  checks: Array<{ key: string; compared: number; differences: number }>;
}

export interface StockReport {
  from: string;
  to: string;
  metrics: Metric[];
  low: Array<{ itemId: string; sku: string; name: string; unit: string; onHand: string; minQty: string }>;
  movements: Array<{ reason: MovementReason; count: number; qty: string }>;
  reconciliation: Reconciliation;
}

export interface ExportJob {
  id: string;
  kind: ExportKind;
  from: string;
  to: string;
  status: ExportStatus;
  rowCount: number | null;
  requestedBy: string;
  createdAt: string;
}

/**
 * Whether invoices with tax may be issued. Core Field records who approved the configuration and
 * what exactly it was; it does not check the approval or the rates against any country's rules.
 */
export interface TaxApproval {
  state: 'open' | 'never_approved' | 'changed' | 'withdrawn';
  /** Names the configuration as it is now. An approval is given for this one and no other. */
  configurationId: string;
  approval: {
    accountantName: string;
    country: string;
    approvedOn: string;
    note: string | null;
    recordedBy: string;
    recordedAt: string;
  } | null;
}
