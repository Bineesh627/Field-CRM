/**
 * Everything a customer reads. Each query names both the tenant and the customer of the session.
 * Row-level security repeats both underneath (see migration 011), but nothing here relies on it.
 *
 * Only what is meant for the customer is selected: no internal notes, no reasons written by the
 * office, no staff contact details and no storage keys.
 */
import { Injectable } from '@nestjs/common';
import type {
  InvoiceParty, Page, PortalAsset, PortalContract, PortalExtraWork, PortalInvoice, PortalInvoiceDetail, PortalJob,
  PortalJobDetail, PortalLine, PortalQuotation, PortalQuotationDetail, PortalReport, PortalTimelineEntry,
} from '@core-field/shared-types';
import type { ContractState, ExceptionKind, StatusCategory } from '@core-field/validation';
import { sql } from 'kysely';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { notFound } from '../../kernel/errors.js';
import { type PageRequest, pageBounds, toPage } from '../../kernel/paging.js';
import { Storage } from '../../kernel/storage.js';

const CLOSED: StatusCategory[] = ['done', 'cancelled'];
/** The job events a customer may see. Anything not listed here stays in the office. */
const TIMELINE = [
  'created', 'status_changed', 'rescheduled', 'reopened', 'assigned', 'unassigned',
  'exception_raised', 'exception_resolved', 'extra_work_requested', 'extra_work_decided',
];

const iso = (value: Date | null) => value?.toISOString() ?? null;

@Injectable()
export class PortalRecordsService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
  ) {}

  /** The customer's own jobs, newest first. Past ones are the service history. */
  async jobs(
    tx: Tx, who: PortalPrincipal, query: PageRequest & { state?: 'active' | 'past' },
  ): Promise<Page<PortalJob>> {
    const { offset, fetch } = pageBounds(query);
    let select = jobQuery(tx, who)
      .orderBy(sql`coalesce(jobs.starts_at, jobs.created_at) desc, jobs.id`)
      .offset(offset).limit(fetch);
    if (query.state) {
      select = select.where('workflow_statuses.category', query.state === 'past' ? 'in' : 'not in', CLOSED);
    }
    return toPage((await select.execute()).map(jobView), query);
  }

  async job(tx: Tx, who: PortalPrincipal, id: string): Promise<PortalJobDetail> {
    const job = await ownJob(tx, who, id);
    const feedback = await tx.selectFrom('job_feedback').select(['rating', 'comment', 'created_at'])
      .where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId)
      .where('job_id', '=', id).executeTakeFirst();
    return {
      ...jobView(job),
      technicians: await technicians(tx, who, id),
      timeline: await this.timeline(tx, who, id),
      extraWork: await extraWorkQuery(tx, who).where('extra_work.job_id', '=', id).execute()
        .then((rows) => rows.map(extraWorkView)),
      feedback: feedback
        ? { rating: feedback.rating, comment: feedback.comment, createdAt: feedback.created_at.toISOString() }
        : null,
    };
  }

  private async timeline(tx: Tx, who: PortalPrincipal, jobId: string): Promise<PortalTimelineEntry[]> {
    const events = await tx.selectFrom('job_events')
      .select(['id', 'kind', 'data', 'occurred_at'])
      .where('tenant_id', '=', who.tenantId).where('job_id', '=', jobId)
      .where('kind', 'in', TIMELINE)
      .orderBy(sql`at desc, id`).limit(100).execute();
    const data = events.map((e) => e.data as {
      userId?: string; decision?: 'approved' | 'rejected'; exception?: ExceptionKind;
      to?: { statusId?: string; category?: StatusCategory } | StatusCategory;
    });
    const userIds = data.flatMap((d) => d.userId ?? []);
    const statusIds = data.flatMap((d) => (typeof d.to === 'object' ? (d.to.statusId ?? []) : []));
    const users = userIds.length
      ? await tx.selectFrom('users').select(['id', 'name']).where('tenant_id', '=', who.tenantId)
          .where('id', 'in', userIds).execute()
      : [];
    const statuses = statusIds.length
      ? await tx.selectFrom('workflow_statuses').select(['id', 'label']).where('tenant_id', '=', who.tenantId)
          .where('id', 'in', statusIds).execute()
      : [];

    // Each field is picked by hand: the stored data also holds reasons written for the office.
    return events.map((event, i) => {
      const d = data[i]!;
      const to = typeof d.to === 'object' ? d.to : undefined;
      return {
        id: event.id,
        kind: event.kind as PortalTimelineEntry['kind'],
        at: event.occurred_at.toISOString(),
        ...(to?.category ? { category: to.category } : {}),
        ...(to?.statusId ? { statusLabel: statuses.find((s) => s.id === to.statusId)?.label } : {}),
        ...(d.userId ? { technician: users.find((u) => u.id === d.userId)?.name } : {}),
        ...(d.decision ? { decision: d.decision } : {}),
        ...(event.kind === 'exception_raised' && d.exception ? { exception: d.exception } : {}),
      };
    });
  }

  /** The work report, once the job is finished. */
  async report(tx: Tx, who: PortalPrincipal, id: string): Promise<PortalReport> {
    const job = await finishedJob(tx, who, id);
    const template = job.form_template_id
      ? await tx.selectFrom('form_templates').select('fields')
          .where('tenant_id', '=', who.tenantId).where('id', '=', job.form_template_id).executeTakeFirst()
      : undefined;
    const response = await tx.selectFrom('job_form_responses').select('answers')
      .where('tenant_id', '=', who.tenantId).where('job_id', '=', id).executeTakeFirst();
    const answers = (response?.answers ?? {}) as Record<string, string | number | boolean>;
    const fields = (template?.fields ?? []) as Array<{ key: string; label: string; type: string }>;
    const files = await reportFiles(tx, who, id).orderBy('captured_at').orderBy('id').execute();
    const readings = await tx.selectFrom('job_readings').select(['name', 'value', 'unit', 'captured_at'])
      .where('tenant_id', '=', who.tenantId).where('job_id', '=', id)
      .orderBy('captured_at').orderBy('id').execute();
    const approved = await extraWorkQuery(tx, who)
      .where('extra_work.job_id', '=', id).where('extra_work.status', '=', 'approved').execute();
    return {
      job: jobView(job),
      technicians: await technicians(tx, who, id),
      answers: fields
        .filter((f) => answers[f.key] !== undefined)
        .map((f) => ({ label: f.label, value: answers[f.key]! })),
      files: files.map((f) => ({
        id: f.id,
        kind: f.kind,
        label: fields.find((x) => x.key === f.field_key)?.label ?? null,
        mimeType: f.mime_type,
        signerName: f.signer_name,
        capturedAt: f.captured_at.toISOString(),
      })),
      readings: readings.map((r) => ({
        name: r.name, value: Number(r.value), unit: r.unit, capturedAt: r.captured_at.toISOString(),
      })),
      extraWork: approved.map(extraWorkView),
    };
  }

  /** A photo or signature from a report. The job must be the customer's and the file the job's. */
  async file(who: PortalPrincipal, jobId: string, attachmentId: string) {
    const row = await this.db.withCustomer(who.tenantId, who.customerId, async (tx) => {
      await finishedJob(tx, who, jobId);
      return reportFiles(tx, who, jobId).where('id', '=', attachmentId).executeTakeFirst();
    });
    if (!row) throw notFound();
    return { body: await this.storage.get(row.storage_key), type: row.mime_type, id: row.id };
  }

  async extraWork(tx: Tx, who: PortalPrincipal): Promise<PortalExtraWork[]> {
    // Waiting ones first, then the newest.
    const rows = await extraWorkQuery(tx, who)
      .orderBy(sql`(extra_work.status = 'pending') desc`)
      .orderBy('extra_work.created_at', 'desc')
      .limit(100).execute();
    return rows.map(extraWorkView);
  }

  async assets(tx: Tx, who: PortalPrincipal): Promise<PortalAsset[]> {
    const rows = await tx.selectFrom('assets').select(['id', 'code', 'name', 'installed_on'])
      .where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId)
      .where('archived_at', 'is', null).orderBy('name').orderBy('id').limit(200).execute();
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, installedOn: r.installed_on }));
  }

  async invoices(tx: Tx, who: PortalPrincipal, query: PageRequest): Promise<Page<PortalInvoice>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await invoiceQuery(tx, who)
      .orderBy('i.issued_at', 'desc').orderBy('i.id').offset(offset).limit(fetch).execute();
    return toPage(rows.map(invoiceView), query);
  }

  async invoice(tx: Tx, who: PortalPrincipal, id: string): Promise<PortalInvoiceDetail> {
    const row = await invoiceQuery(tx, who).where('i.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const lines = await tx.selectFrom('invoice_lines').selectAll()
      .where('tenant_id', '=', who.tenantId).where('invoice_id', '=', id).orderBy('line_number').execute();
    const taxes = await tx.selectFrom('invoice_line_taxes')
      .select(['name', 'rate_percent', sql<string>`sum(amount)::numeric(14,3)`.as('amount')])
      .where('tenant_id', '=', who.tenantId).where('invoice_id', '=', id)
      .groupBy(['name', 'rate_percent']).orderBy('name').orderBy('rate_percent').execute();
    const payments = await tx.selectFrom('payments').select(['amount', 'method', 'paid_at'])
      .where('tenant_id', '=', who.tenantId).where('invoice_id', '=', id)
      .orderBy('paid_at').orderBy('id').execute();
    const refunds = await tx.selectFrom('refunds').select(['amount', 'method', 'refunded_at'])
      .where('tenant_id', '=', who.tenantId).where('invoice_id', '=', id).orderBy('number').execute();
    const credits = await tx.selectFrom('credit_notes').select(['number', 'total', 'issued_at'])
      .where('tenant_id', '=', who.tenantId).where('invoice_id', '=', id).orderBy('number').execute();
    return {
      ...invoiceView(row),
      seller: (row.snapshot as { seller: InvoiceParty }).seller,
      buyer: (row.snapshot as { buyer: InvoiceParty }).buyer,
      notes: row.notes,
      lines: lines.map(portalLine),
      taxes: taxes.map((t) => ({ name: t.name, ratePercent: t.rate_percent, amount: t.amount })),
      subtotal: row.subtotal,
      tax: row.tax,
      roundingAdjustment: row.rounding_adjustment,
      priceIncludesTax: row.price_includes_tax,
      payments: payments.map((p) => ({ amount: p.amount, method: p.method, paidAt: p.paid_at.toISOString() })),
      refunds: refunds.map((r) => ({ amount: r.amount, method: r.method, refundedAt: r.refunded_at.toISOString() })),
      creditNotes: credits.map((c) => ({ number: String(c.number), total: c.total, issuedAt: c.issued_at.toISOString() })),
    };
  }

  async quotations(tx: Tx, who: PortalPrincipal, query: PageRequest): Promise<Page<PortalQuotation>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await quotationQuery(tx, who).orderBy('r.sent_at', 'desc').orderBy('q.id').offset(offset).limit(fetch).execute();
    return toPage(rows.map(quotationView), query);
  }

  /** The current revision only. Earlier ones no longer count. */
  async quotation(tx: Tx, who: PortalPrincipal, id: string): Promise<PortalQuotationDetail> {
    const row = await quotationQuery(tx, who).where('q.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const lines = await tx.selectFrom('quotation_lines').selectAll()
      .where('tenant_id', '=', who.tenantId).where('quotation_id', '=', id).where('revision', '=', row.current_revision)
      .orderBy('line_number').execute();
    return {
      ...quotationView(row), subtotal: row.subtotal, tax: row.tax, roundingAdjustment: row.rounding_adjustment,
      priceIncludesTax: row.price_includes_tax, notes: row.notes, lines: lines.map(portalLine),
    };
  }

  /** What was agreed and what is left of it. The price and the office's notes are not shown. */
  async contracts(tx: Tx, who: PortalPrincipal): Promise<PortalContract[]> {
    const rows = await tx.selectFrom('contracts as c').innerJoin('tenants as t', 't.id', 'c.tenant_id')
      .select([
        'c.id', 'c.number', 'c.name', 'c.starts_on', 'c.ends_on', 'c.visits_total', 'c.visits_used', 'c.next_visit_on',
        sql<ContractState>`case when c.cancelled_at is not null then 'cancelled'
          when c.ends_on < (now() at time zone t.timezone)::date then 'ended'
          when c.visits_used >= c.visits_total then 'used_up'
          when c.starts_on > (now() at time zone t.timezone)::date then 'upcoming' else 'active' end`.as('state'),
      ])
      .where('c.tenant_id', '=', who.tenantId).where('c.customer_id', '=', who.customerId)
      .orderBy('c.ends_on', 'desc').orderBy('c.id').limit(100).execute();
    return rows.map((c) => ({
      id: c.id, number: String(c.number), name: c.name, startsOn: c.starts_on, endsOn: c.ends_on, visitsTotal: c.visits_total,
      visitsUsed: c.visits_used, nextVisitOn: c.next_visit_on, state: c.state,
    }));
  }
}

/** The one place a portal job query starts: the session's tenant and customer. */
function jobQuery(tx: Tx, who: Pick<PortalPrincipal, 'tenantId' | 'customerId'>) {
  return tx.selectFrom('jobs')
    .innerJoin('workflow_statuses', (join) => join
      .onRef('workflow_statuses.tenant_id', '=', 'jobs.tenant_id')
      .onRef('workflow_statuses.id', '=', 'jobs.status_id'))
    .innerJoin('job_types', (join) => join
      .onRef('job_types.tenant_id', '=', 'jobs.tenant_id')
      .onRef('job_types.id', '=', 'jobs.job_type_id'))
    .leftJoin('assets', (join) => join
      .onRef('assets.tenant_id', '=', 'jobs.tenant_id')
      .onRef('assets.id', '=', 'jobs.asset_id')
      .onRef('assets.customer_id', '=', 'jobs.customer_id'))
    .leftJoin('customer_locations as site', (join) => join
      .onRef('site.tenant_id', '=', 'jobs.tenant_id')
      .onRef('site.id', '=', 'jobs.location_id')
      .onRef('site.customer_id', '=', 'jobs.customer_id'))
    .select([
      'jobs.id', 'jobs.number', 'jobs.description', 'jobs.starts_at', 'jobs.ends_at', 'jobs.exception',
      'jobs.actual_started_at', 'jobs.actual_completed_at', 'jobs.cancelled_at', 'jobs.created_at',
      'jobs.form_template_id', 'jobs.asset_id',
      'workflow_statuses.label as status_label', 'workflow_statuses.category',
      'job_types.name as type_name', 'assets.name as asset_name', 'assets.code as asset_code',
      'site.label as site_label', 'site.address as site_address',
    ])
    .where('jobs.tenant_id', '=', who.tenantId)
    .where('jobs.customer_id', '=', who.customerId);
}

type JobRow = Awaited<ReturnType<ReturnType<typeof jobQuery>['executeTakeFirstOrThrow']>>;

/** 404 for a job that is missing and for one that is somebody else's, so they look the same. */
export async function ownJob(tx: Tx, who: Pick<PortalPrincipal, 'tenantId' | 'customerId'>, id: string): Promise<JobRow> {
  const job = await jobQuery(tx, who).where('jobs.id', '=', id).executeTakeFirst();
  if (!job) throw notFound();
  return job;
}

/** Names only. Callers have already checked that the job is the customer's. */
async function technicians(tx: Tx, who: PortalPrincipal, jobId: string): Promise<string[]> {
  const rows = await tx.selectFrom('job_assignments as a')
    .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'a.tenant_id').onRef('u.id', '=', 'a.user_id'))
    .select('u.name')
    .where('a.tenant_id', '=', who.tenantId).where('a.job_id', '=', jobId).where('a.active', '=', true)
    .orderBy('u.name').execute();
  return rows.map((r) => r.name);
}

async function finishedJob(tx: Tx, who: PortalPrincipal, id: string): Promise<JobRow> {
  const job = await ownJob(tx, who, id);
  if (job.category !== 'done') throw notFound();
  return job;
}

function jobView(job: JobRow): PortalJob {
  return {
    id: job.id,
    number: String(job.number),
    type: job.type_name,
    status: { label: job.status_label, category: job.category as StatusCategory },
    // Which kind of hold-up, but not the office's note about it.
    exception: job.exception,
    description: job.description,
    startsAt: iso(job.starts_at),
    endsAt: iso(job.ends_at),
    startedAt: iso(job.actual_started_at),
    completedAt: iso(job.actual_completed_at),
    cancelledAt: iso(job.cancelled_at),
    createdAt: job.created_at.toISOString(),
    asset: job.asset_id ? { id: job.asset_id, code: job.asset_code!, name: job.asset_name! } : null,
    site: job.site_address ? { label: job.site_label!, address: job.site_address } : null,
  };
}

/** Files that belong in a report: received, and not a signature that no longer stands. */
function reportFiles(tx: Tx, who: PortalPrincipal, jobId: string) {
  return tx.selectFrom('attachments')
    .select(['id', 'kind', 'field_key', 'mime_type', 'signer_name', 'captured_at', 'storage_key'])
    .where('tenant_id', '=', who.tenantId)
    .where('job_id', '=', jobId)
    .where('upload_state', '=', 'stored')
    .where('superseded_at', 'is', null);
}

function extraWorkQuery(tx: Tx, who: PortalPrincipal) {
  return tx.selectFrom('extra_work')
    .innerJoin('jobs', (join) => join
      .onRef('jobs.tenant_id', '=', 'extra_work.tenant_id')
      .onRef('jobs.id', '=', 'extra_work.job_id'))
    .innerJoin('workflow_statuses', (join) => join
      .onRef('workflow_statuses.tenant_id', '=', 'jobs.tenant_id')
      .onRef('workflow_statuses.id', '=', 'jobs.status_id'))
    .select([
      'extra_work.id', 'extra_work.job_id', 'extra_work.description', 'extra_work.amount',
      'extra_work.status', 'extra_work.decided_at', 'extra_work.decided_via', 'extra_work.version',
      'extra_work.created_at', 'jobs.number', 'workflow_statuses.category',
    ])
    .where('extra_work.tenant_id', '=', who.tenantId)
    .where('jobs.customer_id', '=', who.customerId);
}

function extraWorkView(row: Awaited<ReturnType<ReturnType<typeof extraWorkQuery>['executeTakeFirstOrThrow']>>): PortalExtraWork {
  return {
    id: row.id,
    jobId: row.job_id,
    jobNumber: String(row.number),
    description: row.description,
    amount: row.amount,
    status: row.status,
    requestedAt: row.created_at.toISOString(),
    decidedAt: iso(row.decided_at),
    decidedByYou: row.decided_via === 'portal',
    // Nothing on a cancelled job is waiting for an answer.
    canDecide: row.status === 'pending' && row.category !== 'cancelled',
    version: row.version,
  };
}

/**
 * Issued invoices of the customer. What is owed comes from the settlement view, which works it out
 * from the payments, refunds and credit notes; it is never taken from a client.
 */
function invoiceQuery(tx: Tx, who: PortalPrincipal) {
  return tx.selectFrom('invoices as i')
    .innerJoin('invoice_settlement as s', (join) => join.onRef('s.tenant_id', '=', 'i.tenant_id').onRef('s.invoice_id', '=', 'i.id'))
    .selectAll('i')
    .select(['s.paid', 's.refunded', 's.credited', 's.balance', 's.state'])
    .where('i.tenant_id', '=', who.tenantId)
    .where('i.customer_id', '=', who.customerId)
    // A draft is not yet a bill.
    .where('i.document_status', 'in', ['issued', 'void']);
}

function invoiceView(row: Awaited<ReturnType<ReturnType<typeof invoiceQuery>['executeTakeFirstOrThrow']>>): PortalInvoice {
  return {
    id: row.id,
    number: String(row.number),
    jobId: row.job_id,
    currency: row.currency,
    total: row.total,
    paid: row.paid,
    refunded: row.refunded,
    credited: row.credited,
    balance: row.balance,
    state: row.state,
    dueOn: row.due_on,
    issuedAt: row.issued_at!.toISOString(),
  };
}

const portalLine = (l: {
  description: string; quantity: string; unit_price: string; discount_amount: string; tax_name: string | null;
  net_amount: string; tax_amount: string; gross_amount: string;
}): PortalLine => ({
  description: l.description, quantity: l.quantity, unitPrice: l.unit_price, discountAmount: l.discount_amount,
  taxName: l.tax_name, net: l.net_amount, tax: l.tax_amount, gross: l.gross_amount,
});

/** What has been sent to the customer. A draft, or a revision being written, stays in the office. */
function quotationQuery(tx: Tx, who: PortalPrincipal) {
  return tx.selectFrom('quotations as q')
    .innerJoin('tenants as t', 't.id', 'q.tenant_id')
    .innerJoin('quotation_revisions as r', (join) => join.onRef('r.tenant_id', '=', 'q.tenant_id')
      .onRef('r.quotation_id', '=', 'q.id').onRef('r.revision', '=', 'q.current_revision'))
    .select([
      'q.id', 'q.number', 'q.job_id', 'q.status', 'q.current_revision', 'q.version', 'r.currency', 'r.price_includes_tax',
      'r.subtotal', 'r.tax', 'r.rounding_adjustment', 'r.total', 'r.valid_until', 'r.notes', 'r.sent_at', 'r.decided_at',
      'r.decided_by_customer',
      sql<boolean>`q.status = 'sent' and r.valid_until < (now() at time zone t.timezone)::date`.as('expired'),
    ])
    .where('q.tenant_id', '=', who.tenantId)
    .where('q.customer_id', '=', who.customerId)
    .where('q.status', '<>', 'draft');
}

function quotationView(row: Awaited<ReturnType<ReturnType<typeof quotationQuery>['executeTakeFirstOrThrow']>>): PortalQuotation {
  return {
    id: row.id,
    number: String(row.number),
    revision: row.current_revision,
    jobId: row.job_id,
    status: row.status as PortalQuotation['status'],
    expired: row.expired,
    currency: row.currency,
    total: row.total,
    validUntil: row.valid_until,
    sentAt: row.sent_at!.toISOString(),
    decidedAt: iso(row.decided_at),
    decidedByYou: row.decided_by_customer !== null,
    canDecide: row.status === 'sent' && !row.expired,
    version: row.version,
  };
}
