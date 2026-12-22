/** What the portal API and the portal screens exchange, and what staff see about it. */
import type {
  ExceptionKind, ExtraWorkStatus, InvoiceState, StatusCategory, TicketCategory, TicketStatus,
} from '@core-field/validation';

export interface PortalMe {
  customerName: string;
  companyName: string;
  currency: string;
  timezone: string;
  locale: string;
  sessionExpiresAt: string;
}

export interface PortalJob {
  id: string;
  number: string;
  type: string;
  status: { label: string; category: StatusCategory };
  exception: ExceptionKind | null;
  description: string | null;
  startsAt: string | null;
  endsAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  asset: { id: string; code: string; name: string } | null;
  site: { label: string; address: string } | null;
}

export interface PortalTimelineEntry {
  id: string;
  kind:
    | 'created' | 'status_changed' | 'rescheduled' | 'reopened' | 'assigned' | 'unassigned'
    | 'exception_raised' | 'exception_resolved' | 'extra_work_requested' | 'extra_work_decided';
  at: string;
  category?: StatusCategory;
  statusLabel?: string;
  technician?: string;
  decision?: 'approved' | 'rejected';
  exception?: ExceptionKind;
}

export interface PortalExtraWork {
  id: string;
  jobId: string;
  jobNumber: string;
  description: string;
  amount: string;
  status: ExtraWorkStatus;
  requestedAt: string;
  decidedAt: string | null;
  decidedByYou: boolean;
  canDecide: boolean;
  version: number;
}

export interface JobFeedback {
  rating: number;
  comment: string | null;
  createdAt: string;
}

export interface PortalJobDetail extends PortalJob {
  technicians: string[];
  timeline: PortalTimelineEntry[];
  extraWork: PortalExtraWork[];
  feedback: JobFeedback | null;
}

export interface PortalReport {
  job: PortalJob;
  technicians: string[];
  answers: Array<{ label: string; value: string | number | boolean }>;
  files: Array<{
    id: string;
    kind: 'before' | 'after' | 'form' | 'signature';
    label: string | null;
    mimeType: string;
    signerName: string | null;
    capturedAt: string;
  }>;
  readings: Array<{ name: string; value: number; unit: string | null; capturedAt: string }>;
  extraWork: PortalExtraWork[];
}

export interface PortalAsset {
  id: string;
  code: string;
  name: string;
  installedOn: string | null;
}

export interface PortalInvoice {
  id: string;
  number: string;
  jobId: string | null;
  currency: string;
  total: string;
  paid: string;
  balance: string;
  state: InvoiceState;
  dueOn: string | null;
  issuedAt: string;
}

export interface PortalInvoiceDetail extends PortalInvoice {
  lines: unknown[];
  subtotal: string;
  tax: string;
  roundingAdjustment: string;
  priceIncludesTax: boolean;
  payments: Array<{ amount: string; method: string; paidAt: string }>;
}

export interface PortalTicket {
  id: string;
  number: string;
  category: TicketCategory;
  subject: string;
  description: string;
  preferredOn: string | null;
  status: TicketStatus;
  response: string | null;
  jobId: string | null;
  assetName: string | null;
  openedAt: string;
  resolvedAt: string | null;
}

/** A customer's request as staff see it. */
export interface ServiceRequest extends PortalTicket {
  customerId: string;
  customerName: string;
  version: number;
}

/** A portal link as staff see it. The token is never part of it. */
export interface PortalLink {
  id: string;
  state: 'active' | 'expired' | 'revoked';
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  sentTo: string | null;
}

/** `url` is returned once, for a link to be copied. `sentTo` is set for one that is emailed. */
export interface IssuedPortalLink {
  id: string;
  expiresAt: string;
  url?: string;
  sentTo?: string;
}
