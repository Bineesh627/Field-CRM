/**
 * Erasing a customer (decisions D4 to D7). One administrator asks, the database makes it wait seven
 * days, and until then it can be cancelled. The worker does the erasing (erasure.runner.ts). What goes
 * and what stays is written in migration 018.
 */
import { Injectable } from '@nestjs/common';
import type { CustomerErasure, ErasureRequest, Page } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import { pageBounds, type PageRequest, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import type { PlaceHoldDto } from './dto.js';

const erased = () => new AppError(409, 'CUSTOMER_ERASED', 'This customer has been erased. Nothing can be added or changed.');

@Injectable()
export class ErasureService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
  ) {}

  async list(tx: Tx, query: PageRequest): Promise<Page<ErasureRequest>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await requests(tx).orderBy('r.requested_at', 'desc').orderBy('r.id').offset(offset).limit(fetch).execute();
    return toPage(rows.map(requestView), query);
  }

  /** What would go and what would stay, before anybody asks for it. */
  async get(tx: Tx, staff: Principal, customerId: string): Promise<CustomerErasure> {
    const customer = await this.customers.require(tx, customerId, { allowArchived: true });
    const request = await requests(tx).where('r.customer_id', '=', customerId).orderBy('r.requested_at', 'desc').limit(1).executeTakeFirst();
    const hold = await tx.selectFrom('customer_holds as h')
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'h.tenant_id').onRef('u.id', '=', 'h.placed_by'))
      .select(['h.reason', 'h.placed_at', 'u.name']).where('h.customer_id', '=', customerId).where('h.lifted_at', 'is', null).executeTakeFirst();
    const { rows: [work] } = await sql<{ open_jobs: number; unsettled_invoices: number }>`
      select * from customer_open_work(${staff.tenantId}, ${customerId})`.execute(tx);
    const jobs = sql`(select id from jobs where customer_id = ${customerId})`;
    const { rows: [n] } = await sql<Record<'contacts' | 'locations' | 'files' | 'messages' | 'requests' | 'leads' | 'jobs' | 'quotations' | 'invoices' | 'payments' | 'contracts', number>>`
      select
        (select count(*)::int from customer_contacts where customer_id = ${customerId}) as contacts,
        (select count(*)::int from customer_locations where customer_id = ${customerId}) as locations,
        (select count(*)::int from attachments where job_id in ${jobs})
          + (select count(*)::int from sync_review_files f join sync_reviews r on r.id = f.review_id where r.job_id in ${jobs}) as files,
        (select count(*)::int from messages where customer_id = ${customerId}) as messages,
        (select count(*)::int from service_tickets where customer_id = ${customerId}) as requests,
        (select count(*)::int from leads where customer_id = ${customerId}) as leads,
        (select count(*)::int from jobs where customer_id = ${customerId}) as jobs,
        (select count(*)::int from quotations where customer_id = ${customerId}) as quotations,
        (select count(*)::int from invoices where customer_id = ${customerId}) as invoices,
        (select count(*)::int from payments p join invoices i on i.id = p.invoice_id where i.customer_id = ${customerId}) as payments,
        (select count(*)::int from contracts where customer_id = ${customerId}) as contracts`.execute(tx);
    const same = customer.erased_at || !(customer.phone || customer.email) ? [] : await this.customers.findMatches(tx, customer as never);
    return {
      erased: customer.erased_at !== null,
      request: request ? requestView(request) : null,
      hold: hold ? { reason: hold.reason, placedBy: hold.name, placedAt: hold.placed_at.toISOString() } : null,
      openJobs: work!.open_jobs,
      unsettledInvoices: work!.unsettled_invoices,
      goes: { contacts: n!.contacts, locations: n!.locations, files: n!.files, messages: n!.messages, requests: n!.requests, leads: n!.leads },
      stays: { jobs: n!.jobs, quotations: n!.quotations, invoices: n!.invoices, payments: n!.payments, contracts: n!.contracts },
      sameDetails: same.filter((m) => m.id !== customerId).length,
    };
  }

  /** The database refuses it for a customer on hold or with open work, and sets the date. */
  async request(tx: Tx, staff: Principal, customerId: string, meta: RequestMeta): Promise<CustomerErasure> {
    await this.lock(tx, customerId);
    if (await this.waiting(tx, customerId)) throw new AppError(409, 'ERASURE_REQUESTED', 'Erasing this customer has already been requested.');
    const { id, erase_after } = await tx.insertInto('erasure_requests').values({
      tenant_id: staff.tenantId, customer_id: customerId, requested_by: staff.userId, refusal: null, closed_by: null, closed_at: null, completed_at: null,
    }).returning(['id', 'erase_after']).executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'customer.erasure_requested', 'customer', customerId, meta, { requestId: id, eraseAfter: erase_after.toISOString() });
    return this.get(tx, staff, customerId);
  }

  async cancel(tx: Tx, staff: Principal, customerId: string, meta: RequestMeta): Promise<CustomerErasure> {
    await this.lock(tx, customerId);
    if (!(await this.close(tx, staff, customerId, meta))) throw new AppError(409, 'NO_ERASURE_WAITING', 'There is no request to cancel.');
    return this.get(tx, staff, customerId);
  }

  /** For a customer in a dispute. Also ends a request that is waiting, so that lifting the hold erases nobody. */
  async hold(tx: Tx, staff: Principal, customerId: string, dto: PlaceHoldDto, meta: RequestMeta): Promise<CustomerErasure> {
    await this.lock(tx, customerId);
    const placed = await tx.selectFrom('customer_holds').select('id').where('customer_id', '=', customerId).where('lifted_at', 'is', null).executeTakeFirst();
    if (placed) throw new AppError(409, 'ALREADY_ON_HOLD', 'This customer is on hold already.');
    await this.close(tx, staff, customerId, meta);
    await tx.insertInto('customer_holds').values({
      tenant_id: staff.tenantId, customer_id: customerId, reason: dto.reason.trim(), placed_by: staff.userId, lifted_by: null, lifted_at: null,
    }).execute();
    await this.audit.byStaff(tx, staff, 'customer.hold_placed', 'customer', customerId, meta);
    return this.get(tx, staff, customerId);
  }

  async lift(tx: Tx, staff: Principal, customerId: string, meta: RequestMeta): Promise<CustomerErasure> {
    await this.lock(tx, customerId);
    const lifted = await tx.updateTable('customer_holds').set({ lifted_by: staff.userId, lifted_at: new Date() })
      .where('customer_id', '=', customerId).where('lifted_at', 'is', null).returning('id').executeTakeFirst();
    if (!lifted) throw new AppError(409, 'NOT_ON_HOLD', 'This customer is not on hold.');
    await this.audit.byStaff(tx, staff, 'customer.hold_lifted', 'customer', customerId, meta);
    return this.get(tx, staff, customerId);
  }

  /** Orders these steps against each other and against the worker, which takes the request first. */
  private async lock(tx: Tx, customerId: string): Promise<void> {
    await tx.selectFrom('erasure_requests').select('id').where('customer_id', '=', customerId).where('status', '=', 'waiting').forUpdate().execute();
    await this.customers.require(tx, customerId, { allowArchived: true });
    const { erased_at } = await tx.selectFrom('customers').select('erased_at').where('id', '=', customerId).forNoKeyUpdate().executeTakeFirstOrThrow();
    if (erased_at) throw erased();
  }

  private waiting(tx: Tx, customerId: string) {
    return tx.selectFrom('erasure_requests').select('id').where('customer_id', '=', customerId).where('status', '=', 'waiting').executeTakeFirst();
  }

  private async close(tx: Tx, staff: Principal, customerId: string, meta: RequestMeta): Promise<boolean> {
    const closed = await tx.updateTable('erasure_requests').set({ status: 'cancelled', closed_by: staff.userId, closed_at: new Date() })
      .where('customer_id', '=', customerId).where('status', '=', 'waiting').returning('id').executeTakeFirst();
    if (closed) await this.audit.byStaff(tx, staff, 'customer.erasure_cancelled', 'customer', customerId, meta, { requestId: closed.id });
    return closed !== undefined;
  }
}

const requests = (tx: Tx) => tx.selectFrom('erasure_requests as r')
  .innerJoin('customers as c', (join) => join.onRef('c.tenant_id', '=', 'r.tenant_id').onRef('c.id', '=', 'r.customer_id'))
  .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'r.tenant_id').onRef('u.id', '=', 'r.requested_by'))
  .leftJoin('users as k', (join) => join.onRef('k.tenant_id', '=', 'r.tenant_id').onRef('k.id', '=', 'r.closed_by'))
  .selectAll('r').select(['c.name as customer', 'u.name as requester', 'k.name as closer']);

type Row = Awaited<ReturnType<ReturnType<typeof requests>['executeTakeFirstOrThrow']>>;
const requestView = (r: Row): ErasureRequest => ({
  id: r.id, customerId: r.customer_id, customerName: r.customer, status: r.status, requestedBy: r.requester,
  requestedAt: r.requested_at.toISOString(), eraseAfter: r.erase_after.toISOString(), refusal: r.refusal, closedBy: r.closer,
  closedAt: r.closed_at?.toISOString() ?? null, erasedAt: r.erased_at?.toISOString() ?? null, completedAt: r.completed_at?.toISOString() ?? null,
});
