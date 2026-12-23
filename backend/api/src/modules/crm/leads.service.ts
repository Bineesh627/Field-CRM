import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { patch } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService, duplicateCustomer } from '../customers/customers.service.js';
import { JobsService } from '../jobs/jobs.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  AssignLeadDto, ConvertLeadDto, CreateLeadDto, FollowUpDto, LeadActivityDto, LeadQuery, UpdateLeadDto,
} from './dto.js';
import { LeadRecords } from './lead-records.js';

const SORT_COLUMNS = {
  createdAt: 'created_at', name: 'name', nextFollowUpAt: 'next_follow_up_at', status: 'status',
} as const;

@Injectable()
export class LeadsService {
  constructor(
    private readonly records: LeadRecords,
    private readonly audit: AuditService,
    private readonly users: UsersService,
    private readonly customers: CustomersService,
    private readonly jobs: JobsService,
  ) {}

  async list(tx: Tx, query: LeadQuery) {
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('leads').selectAll()
      .orderBy(SORT_COLUMNS[query.sort ?? 'createdAt'],
        sql`${sql.raw(query.order ?? (query.sort && query.sort !== 'createdAt' ? 'asc' : 'desc'))} nulls last`)
      .orderBy('id').offset(offset).limit(fetch);
    if (query.status) select = select.where('status', '=', query.status);
    if (query.assignedTo) select = select.where('assigned_to', '=', query.assignedTo);
    if (query.followUpBefore) select = select.where('next_follow_up_at', '<', new Date(query.followUpBefore));
    if (query.q) {
      const term = contains(query.q.trim());
      select = select.where((eb) =>
        eb.or([eb('name', 'ilike', term), eb('phone', 'ilike', term), eb(sql<string>`email::text`, 'ilike', term)]),
      );
    }
    return toPage((await select.execute()).map(view), query);
  }

  async get(tx: Tx, id: string) {
    const row = await tx.selectFrom('leads').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return view(row);
  }

  async create(tx: Tx, staff: Principal, dto: CreateLeadDto) {
    if (dto.assignedTo) await this.users.requireWithPermission(tx, dto.assignedTo, 'lead.view');
    return this.get(tx, await this.records.insert(tx, staff, dto));
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateLeadDto) {
    const lead = await this.lock(tx, id, dto.version);
    const changes = patch(dto, {
      name: 'name', phone: 'phone', email: 'email', service: 'service', notes: 'notes', source: 'source',
    });
    const status = dto.status && dto.status !== lead.status ? dto.status : undefined;
    if (status === 'lost' && !dto.lostReason) throw invalid('Say why the lead was lost.', { fields: ['lostReason'] });
    if (status) {
      changes['status'] = status;
      changes['lost_reason'] = status === 'lost' ? dto.lostReason!.trim() : null;
      if (status === 'lost') changes['next_follow_up_at'] = null;
    }
    if (Object.keys(changes).length) {
      await tx.updateTable('leads').set(changes).where('id', '=', id).execute();
    }
    if (status === 'lost') {
      await this.records.activity(tx, staff, id, 'marked_lost', { reason: dto.lostReason!.trim() });
    } else if (status) {
      await this.records.activity(tx, staff, id, 'status_changed', { from: lead.status, to: status });
    }
    return this.get(tx, id);
  }

  async assign(tx: Tx, staff: Principal, id: string, dto: AssignLeadDto) {
    const lead = await this.lock(tx, id, dto.version);
    if (dto.userId) await this.users.requireWithPermission(tx, dto.userId, 'lead.view');
    await tx.updateTable('leads').set({ assigned_to: dto.userId }).where('id', '=', id).execute();
    await this.records.activity(tx, staff, id, 'assigned', { from: lead.assigned_to, to: dto.userId });
    return this.get(tx, id);
  }

  async followUp(tx: Tx, staff: Principal, id: string, dto: FollowUpDto) {
    const lead = await this.lock(tx, id, dto.version);
    if (lead.status === 'lost') throw new AppError(409, 'LEAD_LOST', 'This lead is marked as lost.');
    await tx.updateTable('leads')
      .set({ next_follow_up_at: dto.at, ...(dto.at ? { status: 'follow_up' as const } : {}) })
      .where('id', '=', id).execute();
    await this.records.activity(tx, staff, id, 'follow_up_scheduled', { at: dto.at });
    return this.get(tx, id);
  }

  /** Set only when a person accepts a suggested score. */
  async setScore(tx: Tx, staff: Principal, id: string, version: number, score: number, note: string) {
    await this.lock(tx, id, version);
    await tx.updateTable('leads').set({ score, scored_at: new Date() }).where('id', '=', id).execute();
    await this.records.activity(tx, staff, id, 'note_added', { note: `${score}/100. ${note}` });
  }

  /** Appends to the timeline. A first call also moves a new lead on. */
  async addActivity(tx: Tx, staff: Principal, id: string, dto: LeadActivityDto) {
    const lead = await tx.selectFrom('leads').select('status').where('id', '=', id).forUpdate().executeTakeFirst();
    if (!lead) throw notFound();
    const activityId = await this.records.activity(tx, staff, id, dto.type,
      dto.note ? { note: dto.note.trim() } : {});
    if (dto.type === 'called' && lead.status === 'new') {
      await tx.updateTable('leads').set({ status: 'called' }).where('id', '=', id).execute();
    }
    return { id: activityId, lead: await this.get(tx, id) };
  }

  async activities(tx: Tx, id: string, query: { limit?: number; cursor?: string }) {
    await this.get(tx, id);
    const { offset, fetch } = pageBounds(query);
    const rows = await tx.selectFrom('lead_activities').selectAll().where('lead_id', '=', id)
      .orderBy(sql`occurred_at desc, id`).offset(offset).limit(fetch).execute();
    return toPage(
      rows.map((r) => ({
        id: r.id, type: r.activity_type, details: r.details, actorId: r.actor_id,
        occurredAt: r.occurred_at.toISOString(),
      })),
      query,
    );
  }

  /**
   * One transaction: the lead row is locked, so of any number of attempts exactly one creates
   * the customer and job. Repeats with the same key replay its response.
   */
  async convert(tx: Tx, staff: Principal, id: string, dto: ConvertLeadDto, meta: RequestMeta) {
    const lead = await tx.selectFrom('leads').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!lead) throw notFound();
    if (lead.status === 'converted') {
      throw new AppError(409, 'LEAD_ALREADY_CONVERTED', 'This lead has already been converted.', {
        customer_id: lead.customer_id,
        job_id: lead.converted_job_id,
      });
    }
    if (lead.version !== dto.version) throw versionConflict(lead.version);
    if (lead.status === 'lost') throw new AppError(409, 'LEAD_LOST', 'This lead is marked as lost.');
    if (dto.job && !staff.permissions['job.create']) throw forbidden();
    if (dto.customerId && (dto.createNew || dto.customer)) {
      throw invalid('Either reuse a customer or describe a new one.');
    }

    let customerId: string;
    if (dto.customerId) {
      customerId = (await this.customers.require(tx, dto.customerId)).id;
    } else {
      const input = {
        name: dto.customer?.name ?? lead.name,
        phone: dto.customer?.phone ?? lead.phone,
        email: dto.customer?.email ?? lead.email,
        address: dto.customer?.address ?? null,
      };
      await this.customers.lockForDuplicateCheck(tx, staff.tenantId);
      if (!dto.createNew) {
        const matches = await this.customers.findMatches(tx, input);
        if (matches.length) throw duplicateCustomer(matches);
      }
      customerId = await this.customers.insert(tx, staff, input);
      await this.audit.byStaff(tx, staff, 'customer.created', 'customer', customerId, meta, { fromLead: id });
    }

    const job = dto.job ? await this.jobs.create(tx, staff, { ...dto.job, customerId }, meta) : null;
    await tx.updateTable('leads')
      .set({
        status: 'converted',
        customer_id: customerId,
        converted_job_id: job?.id ?? null,
        converted_at: new Date(),
        converted_by: staff.userId,
        conversion_source: dto.customerId ? 'existing_customer' : 'new_customer',
        next_follow_up_at: null,
      })
      .where('id', '=', id).execute();
    const result = { customerId, jobId: job?.id ?? null };
    await this.records.activity(tx, staff, id, 'converted', result);
    await this.audit.byStaff(tx, staff, 'lead.converted', 'lead', id, meta, result);
    return { ...result, lead: await this.get(tx, id) };
  }

  /** A converted lead never changes; the rest change only from a current copy. */
  private async lock(tx: Tx, id: string, version: number) {
    const lead = await tx.selectFrom('leads').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!lead) throw notFound();
    if (lead.status === 'converted') {
      throw new AppError(409, 'LEAD_ALREADY_CONVERTED', 'This lead has already been converted.');
    }
    if (lead.version !== version) throw versionConflict(lead.version);
    return lead;
  }
}

function view(row: {
  id: string; name: string; phone: string | null; email: string | null; service: string | null;
  notes: string | null; source: string | null; status: string; next_follow_up_at: Date | null;
  assigned_to: string | null; customer_id: string | null; converted_job_id: string | null;
  converted_at: Date | null; lost_reason: string | null; score: number | null; version: number; created_at: Date;
}) {
  return {
    id: row.id, name: row.name, phone: row.phone, email: row.email, service: row.service,
    notes: row.notes, source: row.source, status: row.status,
    nextFollowUpAt: row.next_follow_up_at?.toISOString() ?? null,
    assignedTo: row.assigned_to, customerId: row.customer_id, jobId: row.converted_job_id,
    convertedAt: row.converted_at?.toISOString() ?? null, lostReason: row.lost_reason, score: row.score,
    version: row.version, createdAt: row.created_at.toISOString(),
  };
}
