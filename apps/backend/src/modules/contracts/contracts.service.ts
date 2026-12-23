/**
 * Service contracts and the visits they include (section 2.7). Only a completed job uses a visit
 * (PO-05, decided 2026-12-22): a cancelled job, a no-show or a revisit in between does not.
 */
import { Injectable } from '@nestjs/common';
import type { Contract, ContractDetail, Page } from '@core-field/shared-types';
import type { ContractState } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { patch, trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AssetsService } from '../assets/assets.service.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import type { CancelContractDto, ContractQuery, CreateContractDto, UpdateContractDto } from './dto.js';

const TODAY = sql<string>`(now() at time zone t.timezone)::date`;
/** One definition of a contract's state, for every list and check. */
export const CONTRACT_STATE = sql<ContractState>`case
  when c.cancelled_at is not null then 'cancelled'
  when c.ends_on < ${TODAY} then 'ended'
  when c.visits_used >= c.visits_total then 'used_up'
  when c.starts_on > ${TODAY} then 'upcoming'
  else 'active' end`;

const notUsable = (message: string) => new AppError(409, 'CONTRACT_NOT_USABLE', message);

@Injectable()
export class ContractsService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly assets: AssetsService,
  ) {}

  async list(tx: Tx, query: ContractQuery): Promise<Page<Contract>> {
    const { offset, fetch } = pageBounds(query);
    let select = this.query(tx).offset(offset).limit(fetch);
    select = query.dueBy
      ? select.where('c.next_visit_on', '<=', query.dueBy).where(CONTRACT_STATE, '=', 'active')
          // Nobody can be visited any more, and the contract can no longer be changed.
          .where('k.erased_at', 'is', null)
          // A visit that already has an open job is planned, and must not be offered again.
          .where((eb) => eb.not(eb.exists(eb.selectFrom('jobs as j')
            .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
            .select('j.id').whereRef('j.tenant_id', '=', 'c.tenant_id').whereRef('j.contract_id', '=', 'c.id')
            .where('s.category', 'not in', ['done', 'cancelled']))))
          .orderBy('c.next_visit_on').orderBy('c.id')
      : select.orderBy('c.number', 'desc');
    if (query.customerId) select = select.where('c.customer_id', '=', query.customerId);
    if (query.state) select = select.where(CONTRACT_STATE, '=', query.state);
    if (query.usable) select = select.where(CONTRACT_STATE, 'in', ['active', 'upcoming']);
    if (query.q) {
      const term = query.q.trim();
      select = select.where((eb) => eb.or([
        eb('c.name', 'ilike', contains(term)), eb('k.name', 'ilike', contains(term)),
        eb(sql<string>`c.number::text`, '=', term.replace(/^#/, '')),
      ]));
    }
    return toPage((await select.execute()).map(contractView), query);
  }

  async get(tx: Tx, id: string): Promise<ContractDetail> {
    const row = await this.query(tx).where('c.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const assets = await tx.selectFrom('contract_assets as x')
      .innerJoin('assets as a', (join) => join.onRef('a.tenant_id', '=', 'x.tenant_id').onRef('a.id', '=', 'x.asset_id'))
      .select(['a.id', 'a.code', 'a.name']).where('x.contract_id', '=', id).orderBy('a.name').execute();
    const jobs = await tx.selectFrom('jobs as j')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
      .leftJoin('contract_visits as v', (join) => join.onRef('v.tenant_id', '=', 'j.tenant_id').onRef('v.job_id', '=', 'j.id')
        .on('v.released_at', 'is', null))
      .select(['j.id', 'j.number', 's.label', 'j.starts_at', 'v.visit_on'])
      .where('j.contract_id', '=', id).orderBy('j.created_at', 'desc').orderBy('j.id').limit(100).execute();
    return {
      ...contractView(row),
      assets: assets.map((a) => ({ id: a.id, code: a.code, name: a.name })),
      jobs: jobs.map((j) => ({
        id: j.id, number: String(j.number), statusLabel: j.label, startsAt: j.starts_at?.toISOString() ?? null, visitUsedOn: j.visit_on,
      })),
    };
  }

  async create(tx: Tx, staff: Principal, dto: CreateContractDto, meta: RequestMeta): Promise<ContractDetail> {
    await this.customers.require(tx, dto.customerId);
    if (dto.endsOn < dto.startsOn) throw invalid('The end must not be before the start.');
    this.assertNextVisit(dto.nextVisitOn ?? null, dto.startsOn, dto.endsOn);
    if (dto.jobTypeId) await this.assertJobType(tx, dto.jobTypeId);
    if (dto.renewsContractId) {
      const old = await tx.selectFrom('contracts').select('id').where('id', '=', dto.renewsContractId)
        .where('customer_id', '=', dto.customerId).executeTakeFirst();
      if (!old) throw invalid('The earlier contract must belong to the same customer.');
    }
    const tenant = await tx.selectFrom('tenants').select('currency').where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    const number = await nextNumber(tx, staff.tenantId, 'contract');
    const { id } = await tx.insertInto('contracts').values({
      tenant_id: staff.tenantId, number, customer_id: dto.customerId, name: dto.name.trim(), job_type_id: dto.jobTypeId ?? null,
      starts_on: dto.startsOn, ends_on: dto.endsOn, visits_total: dto.visitsTotal, next_visit_on: dto.nextVisitOn ?? null,
      visit_interval_days: dto.visitIntervalDays ?? null, price: dto.price ?? null, currency: tenant.currency,
      notes: trimmed(dto.notes), renews_contract_id: dto.renewsContractId ?? null, created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.setAssets(tx, staff.tenantId, id, dto.customerId, dto.assetIds ?? []);
    await this.audit.byStaff(tx, staff, 'contract.created', 'contract', id, meta, { number, customerId: dto.customerId });
    return this.get(tx, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateContractDto, meta: RequestMeta): Promise<ContractDetail> {
    const contract = await this.lock(tx, id, dto.version);
    const endsOn = dto.endsOn ?? contract.ends_on;
    if (endsOn < contract.starts_on) throw invalid('The end must not be before the start.');
    if (dto.visitsTotal !== undefined && dto.visitsTotal < contract.visits_used) {
      throw new AppError(409, 'VISITS_ALREADY_USED', 'More visits than that have already been used.');
    }
    if (dto.nextVisitOn) this.assertNextVisit(dto.nextVisitOn, contract.starts_on, endsOn);
    if (dto.jobTypeId) await this.assertJobType(tx, dto.jobTypeId);
    const changes = patch(dto, {
      name: 'name', jobTypeId: 'job_type_id', endsOn: 'ends_on', visitsTotal: 'visits_total', nextVisitOn: 'next_visit_on',
      visitIntervalDays: 'visit_interval_days', price: 'price', notes: 'notes',
    });
    // Also moves the version when only the equipment changed.
    await tx.updateTable('contracts').set({ ...changes, visits_total: dto.visitsTotal ?? contract.visits_total })
      .where('id', '=', id).execute();
    if (dto.assetIds) await this.setAssets(tx, staff.tenantId, id, contract.customer_id, dto.assetIds);
    await this.audit.byStaff(tx, staff, 'contract.updated', 'contract', id, meta, {
      ...changes, ...(dto.assetIds ? { assetIds: dto.assetIds } : {}),
    });
    return this.get(tx, id);
  }

  async cancel(tx: Tx, staff: Principal, id: string, dto: CancelContractDto, meta: RequestMeta): Promise<ContractDetail> {
    await this.lock(tx, id, dto.version);
    await tx.updateTable('contracts').set({ cancelled_at: new Date(), cancellation_reason: dto.reason.trim() }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'contract.cancelled', 'contract', id, meta, { reason: dto.reason.trim() });
    return this.get(tx, id);
  }

  /**
   * Checked when a job is put under a contract, so that nobody travels for a visit that the
   * contract no longer covers. Jobs already under way count against what is left.
   */
  async assertCovers(tx: Tx, id: string, customerId: string, visitAt: Date | null, exceptJobId?: string): Promise<void> {
    const c = await tx.selectFrom('contracts as c').innerJoin('tenants as t', 't.id', 'c.tenant_id')
      .select([
        'c.starts_on', 'c.ends_on', 'c.cancelled_at', 'c.visits_total', 'c.visits_used',
        sql<string>`(${visitAt ?? new Date()}::timestamptz at time zone t.timezone)::date::text`.as('visit_on'),
      ])
      .where('c.id', '=', id).where('c.customer_id', '=', customerId)
      // Two jobs created at once must not both take the last visit.
      .forUpdate('c').executeTakeFirst();
    if (!c) throw invalid('The contract must belong to the same customer.');
    if (c.cancelled_at) throw notUsable('This contract is cancelled.');
    if (c.visit_on < c.starts_on || c.visit_on > c.ends_on) throw notUsable('The visit falls outside the dates of the contract.');
    const open = await tx.selectFrom('jobs as j')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
      .select(sql<number>`count(*)::int`.as('n'))
      .where('j.contract_id', '=', id).where('s.category', 'not in', ['done', 'cancelled'])
      .$if(exceptJobId !== undefined, (q) => q.where('j.id', '<>', exceptJobId!))
      .executeTakeFirstOrThrow();
    if (c.visits_used + open.n >= c.visits_total) {
      throw notUsable('Every visit of this contract is used or already planned.');
    }
  }

  /**
   * A job under a contract was completed. One guarded update and one entry per job, in the same
   * transaction: a retry finds the entry, and parallel jobs cannot use more visits than there are.
   */
  async useVisit(
    tx: Tx, staff: Principal, job: { id: string; contract_id: string | null; customer_id: string }, at: Date, meta: RequestMeta,
  ): Promise<void> {
    if (!job.contract_id) return;
    const { rows } = await sql<{ visit_on: string }>`
      update contracts c set visits_used = c.visits_used + 1,
        next_visit_on = case
          when c.visits_used + 1 >= c.visits_total then null
          when c.visit_interval_days is null then case when c.next_visit_on > d.day then c.next_visit_on end
          when greatest(c.next_visit_on, d.day) + c.visit_interval_days <= c.ends_on
            then greatest(c.next_visit_on, d.day) + c.visit_interval_days
        end
      from (select (${at}::timestamptz at time zone timezone)::date as day from tenants where id = ${staff.tenantId}) d
      where c.tenant_id = ${staff.tenantId} and c.id = ${job.contract_id} and c.cancelled_at is null
        and c.visits_used < c.visits_total and d.day between c.starts_on and c.ends_on
      returning d.day::text as visit_on`.execute(tx);
    if (rows.length !== 1) {
      throw notUsable('The contract no longer covers this visit. Take the job off the contract, or renew it, and try again.');
    }
    await tx.insertInto('contract_visits').values({
      tenant_id: staff.tenantId, contract_id: job.contract_id, customer_id: job.customer_id, job_id: job.id, visit_on: rows[0]!.visit_on,
    }).execute();
    await this.audit.byStaff(tx, staff, 'contract.visit_used', 'contract', job.contract_id, meta, { jobId: job.id });
  }

  /** The job was reopened, so its visit has not been given after all. The entry is kept. */
  async returnVisit(tx: Tx, staff: Principal, jobId: string, meta: RequestMeta): Promise<void> {
    const visit = await tx.updateTable('contract_visits').set({ released_at: new Date() })
      .where('job_id', '=', jobId).where('released_at', 'is', null).returning('contract_id').executeTakeFirst();
    if (!visit) return;
    await tx.updateTable('contracts').set((eb) => ({ visits_used: eb('visits_used', '-', 1) }))
      .where('id', '=', visit.contract_id).execute();
    await this.audit.byStaff(tx, staff, 'contract.visit_returned', 'contract', visit.contract_id, meta, { jobId });
  }

  private query(tx: Tx) {
    return tx.selectFrom('contracts as c')
      .innerJoin('tenants as t', 't.id', 'c.tenant_id')
      .innerJoin('customers as k', (join) => join.onRef('k.tenant_id', '=', 'c.tenant_id').onRef('k.id', '=', 'c.customer_id'))
      .selectAll('c').select(['k.name as customer_name', CONTRACT_STATE.as('state')]);
  }

  private async lock(tx: Tx, id: string, version: number) {
    const row = await tx.selectFrom('contracts').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.version !== version) throw versionConflict(row.version);
    if (row.cancelled_at) throw notUsable('This contract is cancelled.');
    return row;
  }

  private assertNextVisit(day: string | null, startsOn: string, endsOn: string): void {
    if (day && (day < startsOn || day > endsOn)) throw invalid('The next visit must fall within the contract.');
  }

  private async assertJobType(tx: Tx, id: string): Promise<void> {
    const type = await tx.selectFrom('job_types').select('active').where('id', '=', id).executeTakeFirst();
    if (!type?.active) throw invalid('Choose a job type that is in use.');
  }

  private async setAssets(tx: Tx, tenantId: string, id: string, customerId: string, assetIds: string[]): Promise<void> {
    const unique = [...new Set(assetIds)];
    for (const assetId of unique) await this.assets.requireForCustomer(tx, customerId, assetId);
    await tx.deleteFrom('contract_assets').where('contract_id', '=', id).execute();
    if (unique.length) {
      await tx.insertInto('contract_assets')
        .values(unique.map((asset_id) => ({ tenant_id: tenantId, contract_id: id, customer_id: customerId, asset_id }))).execute();
    }
  }
}

const contractView = (
  c: Awaited<ReturnType<ReturnType<ContractsService['query']>['executeTakeFirstOrThrow']>>,
): Contract => ({
  id: c.id, number: String(c.number), customerId: c.customer_id, customerName: c.customer_name, name: c.name,
  jobTypeId: c.job_type_id, startsOn: c.starts_on, endsOn: c.ends_on, visitsTotal: c.visits_total, visitsUsed: c.visits_used,
  nextVisitOn: c.next_visit_on, visitIntervalDays: c.visit_interval_days, price: c.price, currency: c.currency, notes: c.notes,
  state: c.state, renewsContractId: c.renews_contract_id, cancellationReason: c.cancellation_reason, version: c.version,
  createdAt: c.created_at.toISOString(),
});
