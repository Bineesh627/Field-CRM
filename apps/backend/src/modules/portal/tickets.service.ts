/** Service and renewal requests: sent by customers, answered by the office. */
import { Injectable } from '@nestjs/common';
import type { Page, PortalTicket, ServiceRequest } from '@core-field/shared-types';
import { TICKET_MOVES } from '@core-field/validation';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound, versionConflict } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { type PageRequest, pageBounds, toPage } from '../../kernel/paging.js';
import { RedisService } from '../../kernel/redis.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateTicketDto, TicketQuery, UpdateTicketDto } from './dto.js';
import { ownJob } from './portal-records.service.js';

@Injectable()
export class TicketsService {
  constructor(
    private readonly redis: RedisService,
    private readonly audit: AuditService,
  ) {}

  async mine(tx: Tx, who: PortalPrincipal, query: PageRequest): Promise<Page<PortalTicket>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await ticketQuery(tx, who.tenantId)
      .where('t.customer_id', '=', who.customerId)
      .orderBy('t.opened_at', 'desc').orderBy('t.id').offset(offset).limit(fetch).execute();
    return toPage(rows.map(portalView), query);
  }

  /** Also called for a customer who asks by WhatsApp. */
  async create(tx: Tx, who: Pick<PortalPrincipal, 'tenantId' | 'customerId'>, dto: CreateTicketDto, meta: RequestMeta): Promise<PortalTicket> {
    // Counted inside the write, so a retried request is not counted twice.
    await this.redis.consume(`portal-ticket:${who.tenantId}:${who.customerId}`, 10, 3600);
    // What the request points at has to be the customer's own.
    if (dto.jobId) await ownJob(tx, who, dto.jobId);
    if (dto.assetId) {
      const asset = await tx.selectFrom('assets').select('id')
        .where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId)
        .where('id', '=', dto.assetId).where('archived_at', 'is', null).executeTakeFirst();
      if (!asset) throw notFound();
    }
    const number = await nextNumber(tx, who.tenantId, 'ticket');
    const { id } = await tx.insertInto('service_tickets')
      .values({
        tenant_id: who.tenantId,
        number,
        customer_id: who.customerId,
        job_id: dto.jobId ?? null,
        asset_id: dto.assetId ?? null,
        category: dto.category,
        subject: dto.subject.trim(),
        description: dto.description.trim(),
        preferred_on: dto.preferredOn ?? null,
        assigned_to: null,
        resolved_at: null,
        closed_at: null,
        resolution_summary: null,
        created_by: null,
      })
      .returning('id').executeTakeFirstOrThrow();
    await this.audit.record(tx, who.tenantId, {
      actor: { type: 'customer', customerId: who.customerId },
      action: 'service_ticket.created', entity: 'service_ticket', entityId: id,
      changes: { category: dto.category, number },
    }, meta);
    const row = await ticketQuery(tx, who.tenantId)
      .where('t.customer_id', '=', who.customerId).where('t.id', '=', id).executeTakeFirstOrThrow();
    return portalView(row);
  }

  /** The office's list. Newest first. */
  async list(tx: Tx, staff: Principal, query: TicketQuery): Promise<Page<ServiceRequest>> {
    const { offset, fetch } = pageBounds(query);
    let select = ticketQuery(tx, staff.tenantId)
      .orderBy('t.opened_at', 'desc').orderBy('t.id').offset(offset).limit(fetch);
    if (query.status) select = select.where('t.status', '=', query.status);
    return toPage((await select.execute()).map(staffView), query);
  }

  async update(
    tx: Tx, staff: Principal, id: string, dto: UpdateTicketDto, meta: RequestMeta,
  ): Promise<ServiceRequest> {
    const current = await tx.selectFrom('service_tickets').select(['status', 'version', 'resolved_at'])
      .where('tenant_id', '=', staff.tenantId).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    // The same status again changes only the reply, while the request is not closed.
    const allowed = dto.status === current.status
      ? current.status !== 'closed'
      : TICKET_MOVES[current.status].includes(dto.status);
    if (!allowed) {
      throw new AppError(409, 'REQUEST_TRANSITION_NOT_ALLOWED', 'This request cannot move to that status from here.');
    }
    const now = new Date();
    const moved = dto.status !== current.status;
    await tx.updateTable('service_tickets')
      .set({
        status: dto.status,
        ...(dto.response ? { resolution_summary: dto.response.trim() } : {}),
        ...(moved && dto.status === 'resolved' ? { resolved_at: now } : {}),
        ...(moved && dto.status === 'in_progress' ? { resolved_at: null } : {}),
        ...(moved && dto.status === 'closed' ? { closed_at: now } : {}),
      })
      .where('tenant_id', '=', staff.tenantId).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'service_ticket.updated', 'service_ticket', id, meta, {
      from: current.status, to: dto.status,
    });
    return staffView(await ticketQuery(tx, staff.tenantId).where('t.id', '=', id).executeTakeFirstOrThrow());
  }
}

function ticketQuery(tx: Tx, tenantId: string) {
  return tx.selectFrom('service_tickets as t')
    .innerJoin('customers as c', (join) => join.onRef('c.tenant_id', '=', 't.tenant_id').onRef('c.id', '=', 't.customer_id'))
    .leftJoin('assets as a', (join) => join.onRef('a.tenant_id', '=', 't.tenant_id').onRef('a.id', '=', 't.asset_id'))
    .select([
      't.id', 't.number', 't.category', 't.subject', 't.description', 't.preferred_on', 't.status',
      't.resolution_summary', 't.job_id', 't.asset_id', 't.opened_at', 't.resolved_at', 't.version',
      't.customer_id', 'c.name as customer_name', 'a.name as asset_name',
    ])
    .where('t.tenant_id', '=', tenantId);
}

type TicketRow = Awaited<ReturnType<ReturnType<typeof ticketQuery>['executeTakeFirstOrThrow']>>;

function portalView(row: TicketRow): PortalTicket {
  return {
    id: row.id,
    number: String(row.number),
    category: row.category,
    subject: row.subject,
    description: row.description,
    preferredOn: row.preferred_on,
    status: row.status,
    response: row.resolution_summary,
    jobId: row.job_id,
    assetName: row.asset_name,
    openedAt: row.opened_at.toISOString(),
    resolvedAt: row.resolved_at?.toISOString() ?? null,
  };
}

function staffView(row: TicketRow): ServiceRequest {
  return { ...portalView(row), customerId: row.customer_id, customerName: row.customer_name, version: row.version };
}
