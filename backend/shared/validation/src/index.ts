/** Rules shared by the API and the web app. The API is always the authority. */

export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'account', 'accounts', 'admin', 'administrator', 'api', 'app', 'apps', 'assets', 'auth',
  'billing', 'blog', 'cdn', 'corefield', 'dashboard', 'demo', 'dev', 'docs', 'email', 'files',
  'ftp', 'health', 'help', 'internal', 'login', 'mail', 'portal', 'public', 'root', 'secure',
  'signup', 'smtp', 'staging', 'static', 'status', 'support', 'system', 'test', 'webhooks', 'www',
]);

export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug) && !slug.includes('--') && !RESERVED_SLUGS.has(slug);
}

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export const CSRF_HEADER = 'x-corefield-csrf';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

export const ALLOWED_UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_CSV_ROWS = 2000;

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const EXCEPTIONS = ['no_show', 'on_hold', 'revisit'] as const;
export type ExceptionKind = (typeof EXCEPTIONS)[number];
export const LEAD_STATUSES = ['new', 'called', 'follow_up', 'converted', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** Statuses a person may set directly. "converted" happens only through conversion. */
export const SETTABLE_STATUSES = ['new', 'called', 'follow_up', 'lost'] as const;
export const LOGGABLE_ACTIVITIES = ['called', 'email_sent', 'message_sent', 'note_added'] as const;
export const STATUS_CATEGORIES = [
  'pending', 'accepted', 'en_route', 'on_site', 'in_progress', 'done', 'cancelled',
] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];
export const FIELD_TYPES = ['photo', 'checkbox', 'number', 'text', 'signature', 'select'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export const REQUIRED_FIELDS = [
  'form_complete', 'assignment', 'schedule', 'signature', 'description',
] as const;
export type RequiredField = (typeof REQUIRED_FIELDS)[number];
export const TRANSITION_PERMISSIONS = ['job.transition', 'job.edit', 'job.assign', 'job.reopen'] as const;
export type TransitionPermission = (typeof TRANSITION_PERMISSIONS)[number];
export type ExtraWorkStatus = 'pending' | 'approved' | 'rejected';

export const PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const JOB_SORTS = ['createdAt', 'startsAt', 'number', 'priority'] as const;
export const CUSTOMER_SORTS = ['createdAt', 'name'] as const;
export const LEAD_SORTS = ['createdAt', 'name', 'nextFollowUpAt', 'status'] as const;
export const ASSET_SORTS = ['createdAt', 'name', 'code', 'installedOn'] as const;
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/** Every action the audit log records. The server cannot write one that is not listed. */
export const AUDIT_ACTIONS = [
  'tenant.signup',
  'tenant.settings_updated',
  'tax_rate.created',
  'tax_rate.updated',
  'auth.login',
  'auth.login_failed',
  'auth.logout',
  'auth.refresh_reuse_detected',
  'auth.password_reset_requested',
  'auth.password_reset',
  'auth.invitation_accepted',
  'user.created',
  'user.updated',
  'user.roles_changed',
  'user.activated',
  'user.deactivated',
  'role_label.changed',
  'customer.created',
  'customer.updated',
  'customer.archived',
  'customer.restored',
  'customer.contact_added',
  'customer.contact_updated',
  'customer.location_added',
  'customer.location_updated',
  'customer.erasure_requested',
  'customer.erasure_cancelled',
  'customer.erasure_refused',
  'customer.erased',
  'customer.hold_placed',
  'customer.hold_lifted',
  'texts.expired',
  'asset.created',
  'asset.updated',
  'asset.archived',
  'asset.restored',
  'lead.converted',
  'import.requested',
  'import.completed',
  'workflow.created',
  'workflow.updated',
  'form_template.created',
  'form_template.version_created',
  'job_type.created',
  'job_type.updated',
  'industry_template.applied',
  'job.created',
  'job.status_changed',
  'job.cancelled',
  'job.reopened',
  'extra_work.approved',
  'extra_work.rejected',
  'shift.created',
  'shift.updated',
  'leave.requested',
  'leave.approved',
  'leave.rejected',
  'leave.cancelled',
  'attendance.corrected',
  'device.registered',
  'device.revoked',
  'sync_review.submitted',
  'sync_review.accepted',
  'sync_review.rejected',
  'portal_link.created',
  'portal_link.revoked',
  'portal.signed_in',
  'portal.signed_out',
  'service_ticket.created',
  'service_ticket.updated',
  'job.feedback_received',
  'item.created',
  'item.updated',
  'item.archived',
  'item.restored',
  'stock_location.created',
  'stock_location.updated',
  'stock.issued',
  'stock.used',
  'stock.returned',
  'stock.adjusted',
  'stock.reserved',
  'stock.released',
  'stock_use.held',
  'stock_use.accepted',
  'stock_use.rejected',
  'purchase_order.created',
  'purchase_order.cancelled',
  'goods_receipt.created',
  'contract.created',
  'contract.updated',
  'contract.cancelled',
  'contract.visit_used',
  'contract.visit_returned',
  'quotation.created',
  'quotation.updated',
  'quotation.sent',
  'quotation.revised',
  'quotation.approved',
  'quotation.rejected',
  'invoice.created',
  'invoice.updated',
  'invoice.issued',
  'invoice.voided',
  'invoice.discarded',
  'invoice.reminder_sent',
  'payment.recorded',
  'payment.refunded',
  'credit_note.issued',
  'sla_policy.created',
  'sla_policy.updated',
  'sla_calendar.updated',
  'reminder_rules.updated',
  'export.requested',
  'export.downloaded',
  'tax_approval.recorded',
  'tax_approval.withdrawn',
  'whatsapp_channel.created',
  'whatsapp_channel.updated',
  'whatsapp_channel.verified',
  'whatsapp_channel.disabled',
  'whatsapp_templates.synced',
  'whatsapp_contact.linked',
  'whatsapp_contact.opted_out',
  'whatsapp_contact.opted_in',
  'whatsapp_consent.granted',
  'whatsapp_consent.withdrawn',
  'webhook_event.retried',
  'message.queued',
  'ai_settings.updated',
  'ai.requested',
  'ai_suggestion.created',
  'ai_suggestion.approved',
  'ai_suggestion.executed',
  'ai_suggestion.rejected',
  'ai_suggestion.expired',
  'ai_suggestion.stale',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export const AUDIT_ENTITIES = [
  'tenant',
  'tax_rate',
  'user',
  'role_label',
  'customer',
  'asset',
  'lead',
  'import',
  'workflow',
  'form_template',
  'job_type',
  'job',
  'extra_work',
  'shift',
  'leave',
  'attendance',
  'device',
  'sync_review',
  'portal_link',
  'portal_session',
  'service_ticket',
  'item',
  'stock_location',
  'stock_movement',
  'stock_reservation',
  'stock_use',
  'purchase_order',
  'goods_receipt',
  'contract',
  'quotation',
  'invoice',
  'payment',
  'refund',
  'credit_note',
  'sla_policy',
  'sla_calendar',
  'reminder_rules',
  'export',
  'tax_approval',
  'whatsapp_channel',
  'whatsapp_contact',
  'webhook_event',
  'message',
  'ai_settings',
  'ai_run',
  'ai_suggestion',
] as const;

/** A shift is time the person works, or a break inside it. */
export const SHIFT_TYPES = ['working', 'break'] as const;
export type ShiftType = (typeof SHIFT_TYPES)[number];
export const LEAVE_TYPES = ['annual', 'sick', 'unpaid', 'other'] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];
export const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type LeaveStatus = (typeof LEAVE_STATUSES)[number];
/** The longest period one availability request may cover. */
export const MAX_AVAILABILITY_DAYS = 62;

/** Field app. The kinds of work a phone captures and sends later. */
export const OPERATION_TYPES = [
  'transition', 'answers', 'attachment', 'reading', 'extra_work', 'survey',
] as const;
export type OperationType = (typeof OPERATION_TYPES)[number];
export const ATTACHMENT_KINDS = ['before', 'after', 'form', 'signature'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];
/** Why work waits for a person. The first three are found by the server, whatever the phone says. */
export const REVIEW_REASONS = [
  'job_cancelled', 'job_finished', 'job_reassigned', 'signature_outdated', 'worker_request',
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
export const REVIEW_STATUSES = ['open', 'accepted', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];
export const MAX_REVIEW_OPERATIONS = 200;
/** A phone clock further out than this is pointed out. */
export const CLOCK_TOLERANCE_MS = 5 * 60_000;

/** Customer portal (Phase 5). */
export const PORTAL_LINK_DEFAULT_DAYS = 7;
export const PORTAL_LINK_MAX_DAYS = 30;
export const TICKET_CATEGORIES = ['service', 'renewal'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_STATUSES = [
  'open', 'assigned', 'in_progress', 'waiting_customer', 'resolved', 'closed',
] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
/** What the office can move a request to from each status. Assignment arrives in Phase 6. */
export const TICKET_MOVES: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ['in_progress', 'resolved', 'closed'],
  assigned: ['in_progress', 'resolved', 'closed'],
  in_progress: ['resolved', 'closed'],
  waiting_customer: ['in_progress', 'resolved', 'closed'],
  resolved: ['in_progress', 'closed'],
  closed: [],
};

/** Commercial (Phase 6). Amounts and quantities are decimal strings, never floating point. */
export const MONEY_PATTERN = /^\d{1,11}(\.\d{1,3})?$/;
export const QUANTITY_PATTERN = /^\d{1,9}(\.\d{1,3})?$/;
export const RATE_PATTERN = /^\d{1,3}(\.\d{1,4})?$/;
export const MAX_DOCUMENT_LINES = 100;
export const MAX_TAX_COMPONENTS = 6;

/** ISO 3166-1. Their names come from the browser, in the person's language. */
export const COUNTRY_CODES = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR '
  + 'CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU '
  + 'ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ '
  + 'MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI '
  + 'SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'
).split(' ');

export const QUOTATION_STATUSES = ['draft', 'sent', 'approved', 'rejected'] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];
/** The document itself. What has been paid is a separate question (ADR-020). */
export type InvoiceDocument = 'draft' | 'issued' | 'void' | 'discarded';
export const INVOICE_STATES = [
  'draft', 'unpaid', 'part_paid', 'overdue', 'paid', 'credited', 'void', 'discarded',
] as const;
export type InvoiceState = (typeof INVOICE_STATES)[number];
export const PAYMENT_METHODS = ['cash', 'bank_transfer', 'card', 'cheque', 'online', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const STOCK_LOCATION_KINDS = ['head_office', 'van'] as const;
export type StockLocationKind = (typeof STOCK_LOCATION_KINDS)[number];
export const MOVEMENT_REASONS = ['grn', 'issue', 'use', 'return', 'adjust'] as const;
export type MovementReason = (typeof MOVEMENT_REASONS)[number];
export type ReservationStatus = 'reserved' | 'released' | 'consumed' | 'expired';
export const PURCHASE_ORDER_STATUSES = ['ordered', 'partial', 'received', 'cancelled'] as const;
export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const CONTRACT_STATES = ['upcoming', 'active', 'used_up', 'ended', 'cancelled'] as const;
export type ContractState = (typeof CONTRACT_STATES)[number];

export const SLA_TARGETS = ['response', 'resolution'] as const;
export type SlaTarget = (typeof SLA_TARGETS)[number];
export type SlaStatus = 'active' | 'paused' | 'met' | 'breached' | 'cancelled';

export const EXPORT_KINDS = [
  'invoices', 'invoice_lines', 'payments', 'credit_notes', 'quotations', 'jobs', 'stock_movements', 'stock_levels',
] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];
export type ExportStatus = 'queued' | 'completed' | 'failed' | 'expired';
export const MAX_EXPORT_ROWS = 50_000;
/** The longest period one report or export may cover. */
export const MAX_REPORT_DAYS = 366;
/** KPI definitions (PO-27, documented defaults that the company has not yet confirmed). */
export const REVISIT_WINDOW_DAYS = 30;
export const ARRIVAL_TOLERANCE_MINUTES = 15;

/** WhatsApp (Phase 7). */
export const PROVIDER_ID_PATTERN = /^[0-9]{5,32}$/;
export const CHANNEL_STATUSES = ['pending', 'active', 'disabled'] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'read', 'failed'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export type MessageDirection = 'in' | 'out';
export type MessageOrigin = 'customer' | 'staff' | 'bot' | 'ai';
export type MessageKind = 'text' | 'template' | 'other';
export type BotState = 'menu' | 'describe_request' | 'person';
export type WebhookEventStatus = 'received' | 'processed' | 'dead';
export const MAX_MESSAGE_LENGTH = 4096;
/** Meta lets a company write freely for this long after the customer's last message. */
export const REPLY_WINDOW_HOURS = 24;
/** What one sender may send in a minute before their messages are only stored. */
export const MAX_INBOUND_PER_MINUTE = 10;
export const MAX_SEND_ATTEMPTS = 5;

/** Consent to WhatsApp messages (decision D3). */
export const CONSENT_PURPOSES = ['service', 'marketing'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const CONSENT_CHOICES = ['granted', 'withdrawn'] as const;
export type ConsentStatus = (typeof CONSENT_CHOICES)[number] | 'invalid';
/** How the office can have heard it. The other sources write their own entries. */
export const OFFICE_CONSENT_SOURCES = ['paper', 'web_form', 'phone', 'in_person', 'email'] as const;
export type OfficeConsentSource = (typeof OFFICE_CONSENT_SOURCES)[number];
export type ConsentSource = OfficeConsentSource | 'whatsapp' | 'portal' | 'system';
/** Meta's categories that need consent to service messages only. Any other counts as marketing. */
export const isServiceTemplate = (category: string) => ['UTILITY', 'AUTHENTICATION'].includes(category.toUpperCase());
/** What a person agrees to: who writes, about what, and how to stop it. The portal shows exactly what is stored. */
export function consentWording(purpose: ConsentPurpose, language: 'en' | 'ar', company: string): string {
  if (language === 'ar') {
    return `أوافق على أن ترسل لي ${company} رسائل عبر واتساب ${purpose === 'service' ? 'بشأن طلباتي وأوامر العمل والمواعيد وعروض الأسعار والفواتير' : 'تتضمن عروضًا وأخبارًا'}. يمكنني إيقافها في أي وقت بإرسال "إيقاف".`;
  }
  return `I agree that ${company} may send me WhatsApp messages ${purpose === 'service' ? 'about my requests, jobs, appointments, quotations and invoices' : 'with offers and news'}. I can stop them at any time by sending STOP.`;
}

/** Erasing customers and removing old texts (decisions D4 to D7). The database holds the same rules. */
export const ERASURE_WAIT_DAYS = 7;
export const MIN_RETENTION_MONTHS = 1;
export const MAX_RETENTION_MONTHS = 60;
export type ErasureStatus = 'waiting' | 'cancelled' | 'refused' | 'erasing' | 'completed';
export type ErasureRefusal = 'open_work' | 'on_hold';

/** AI (Phase 7). None of these can approve, issue, pay, move stock or change a job's status. */
export const SUGGESTION_KINDS = [
  'lead_score', 'lead_summary', 'message_draft', 'job_summary', 'service_recommendation', 'follow_up', 'sla_risk',
  'operational_insight',
] as const;
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
/** What a person can ask the model for. SLA risks come from a fixed rule. */
export const REQUESTABLE_KINDS = [
  'lead_score', 'lead_summary', 'message_draft', 'job_summary', 'service_recommendation', 'follow_up', 'operational_insight',
] as const;
export type RequestableKind = (typeof REQUESTABLE_KINDS)[number];
export const SUGGESTION_STATUSES = ['proposed', 'accepted', 'rejected', 'expired', 'stale'] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];
export type SuggestionTarget = 'lead' | 'job' | 'customer' | 'tenant';
export const TARGET_OF: Record<SuggestionKind, SuggestionTarget> = {
  lead_score: 'lead', lead_summary: 'lead', follow_up: 'lead', message_draft: 'customer', service_recommendation: 'customer',
  job_summary: 'job', sla_risk: 'job', operational_insight: 'tenant',
};
