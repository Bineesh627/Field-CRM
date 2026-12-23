import { Injectable } from '@nestjs/common';
import type { Job as Job_, Page, Permission } from '@core-field/shared-types';
import type { StatusCategory } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedJobIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, invalid, notFound } from '../../kernel/errors.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AssetsService } from '../assets/assets.service.js';
import { AuditService } from '../audit/audit.service.js';
import { AvailabilityService } from '../workforce/availability.service.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { StockService } from '../inventory/stock.service.js';
import { SlaService } from '../sla/sla.service.js';
import { CatalogService } from '../workflows/catalog.service.js';
import { FINISHED } from '../workflows/form-fields.js';
import type {
  CreateJobDto, JobQuery, RaiseExceptionDto, ReopenJobDto, ResolveExceptionDto, TransitionJobDto,
  UpdateJobDto,
} from './dto.js';
import {
  activeAssignments, assertOpen, clockFlag, findJob, type Job, type JobEventKind, lockJob, lockPerson,
  missingFormFields, recordEvent, supersedeSignature, timeRange,
} from './job-core.js';

const JOB_SORT_COLUMNS = {
  createdAt: 'jobs.created_at',
  startsAt: 'jobs.starts_at',
  number: 'jobs.number',
  // By urgency, not by spelling.
  priority: sql<number>`array_position(array['low','normal','high','urgent'], jobs.priority)`,
} as const;

/** History that needs its own permission: seeing a job does not include these details. */
const RESTRICTED_EVENTS: Array<[Permission, JobEventKind[]]> = [
  ['extra_work.view', ['extra_work_requested', 'extra_work_decided']],
  ['exception.view', ['exception_raised', 'exception_resolved']],
];

@Injectable()
export class JobsService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly assets: AssetsService,
    private readonly catalog: CatalogService,
    private readonly availability: AvailabilityService,
    private readonly contracts: ContractsService,
    private readonly stock: StockService,
    private readonly sla: SlaService,
  ) {}

  async list(tx: Tx, staff: Principal, query: JobQuery): Promise<Page<Job_>> {
    const limited = limitedTo(staff, 'job.view');
    const { offset, fetch } = pageBounds(query);
    const direction = query.order ?? (query.sort === 'startsAt' ? 'asc' : 'desc');
    const column = JOB_SORT_COLUMNS[query.sort ?? 'createdAt'];
    let select = tx.selectFrom('jobs')
      .innerJoin('workflow_statuses', 'workflow_statuses.id', 'jobs.status_id')
      .selectAll('jobs')
      .select(['workflow_statuses.label as status_label', 'workflow_statuses.category as status_category'])
      // The column comes from the fixed list above, never from the request.
      .orderBy(column, sql`${sql.raw(direction)} nulls last`)
      .orderBy('jobs.id')
      .offset(offset).limit(fetch);
    if (limited) select = select.where('jobs.id', 'in', assignedJobIds(tx, limited));
    if (query.assignedTo) select = select.where('jobs.id', 'in', assignedJobIds(tx, query.assignedTo));
    if (query.customerId) select = select.where('jobs.customer_id', '=', query.customerId);
    if (query.assetId) select = select.where('jobs.asset_id', '=', query.assetId);
    if (query.statusId) select = select.where('jobs.status_id', '=', query.statusId);
    if (query.priority) select = select.where('jobs.priority', '=', query.priority);
    // Grouping uses the fixed category, never the company's own label.
    if (query.category) select = select.where('workflow_statuses.category', '=', query.category);
    if (query.open) select = select.where('workflow_statuses.category', 'not in', ['done', 'cancelled']);
    if (query.unassigned) {
      select = select.where('jobs.id', 'not in',
        tx.selectFrom('job_assignments').select('job_id').where('active', '=', true));
    }
    if (query.from) select = select.where('jobs.starts_at', '>=', new Date(query.from));
    if (query.to) select = select.where('jobs.starts_at', '<', new Date(query.to));
    if (query.q) {
      const term = query.q.trim();
      // Searching by customer name would reveal it, so it needs the right to see customers.
      const names = staff.permissions['customer.view'] === 'all';
      select = select.where((eb) => eb.or([
        eb(sql<string>`jobs.number::text`, '=', term.replace(/^#/, '')),
        ...(names
          ? [eb('jobs.customer_id', 'in', eb.selectFrom('customers').select('id').where('name', 'ilike', contains(term)))]
          : []),
      ]));
    }
    const rows = await select.execute();
    const views = rows.map((r) =>
      view({ ...r, status: { id: r.status_id, label: r.status_label, category: r.status_category } }, staff));
    return toPage(await this.decorate(tx, staff, views), query);
  }

  /** Adds what a schedule needs: who is booked, and who and where the job is for. */
  private async decorate(tx: Tx, staff: Principal, jobs: Array<ReturnType<typeof view>>): Promise<Job_[]> {
    if (!jobs.length) return [];
    const bookings = await tx.selectFrom('job_assignments')
      .select(['job_id', 'user_id', sql<Date>`lower(during)`.as('starts_at'), sql<Date>`upper(during)`.as('ends_at')])
      .where('job_id', 'in', jobs.map((j) => j.id))
      .where('active', '=', true)
      .orderBy('user_id')
      .execute();
    // An assigned-scope caller loses the customer record when the job ends, so gets none here.
    const sites = staff.permissions['customer.view'] === 'all' ? await this.sites(tx, jobs) : null;
    return jobs.map((job) => ({
      ...job,
      ...sites?.get(job.id),
      assignments: bookings.filter((b) => b.job_id === job.id).map((b) => ({
        userId: b.user_id, startsAt: b.starts_at.toISOString(), endsAt: b.ends_at.toISOString(),
      })),
    }));
  }

  private async sites(tx: Tx, jobs: Array<{ id: string }>) {
    const rows = await tx.selectFrom('jobs')
      .innerJoin('customers', 'customers.id', 'jobs.customer_id')
      .leftJoin('customer_locations', 'customer_locations.id', 'jobs.location_id')
      .select([
        'jobs.id', 'customers.name', 'customers.address', 'customers.lat', 'customers.lng',
        'customer_locations.address as location_address',
        'customer_locations.lat as location_lat', 'customer_locations.lng as location_lng',
      ])
      .where('jobs.id', 'in', jobs.map((j) => j.id))
      .execute();
    const num = (value: string | null) => (value === null ? null : Number(value));
    return new Map(rows.map((r) => {
      // A job with its own location never borrows the customer's position.
      const own = r.location_address !== null;
      return [r.id, {
        customerName: r.name,
        site: {
          address: own ? r.location_address : r.address,
          lat: num(own ? r.location_lat : r.lat),
          lng: num(own ? r.location_lng : r.lng),
        },
      }];
    }));
  }

  async get(tx: Tx, staff: Principal, id: string) {
    return this.detail(tx, staff, await findJob(tx, staff, id, 'job.view'));
  }

  /** The job with its current assignments. Callers have already checked access. */
  async detail(tx: Tx, staff: Principal, job: Job) {
    const [decorated] = await this.decorate(tx, staff, [view(job, staff)]);
    return decorated!;
  }

  /** After a write: the access check already happened under the row lock. */
  async reload(tx: Tx, staff: Principal, id: string) {
    const job = await tx.selectFrom('jobs').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    const status = await tx.selectFrom('workflow_statuses').select(['id', 'label', 'category'])
      .where('id', '=', job.status_id).executeTakeFirstOrThrow();
    return this.detail(tx, staff, { ...job, status });
  }

  async create(tx: Tx, staff: Principal, dto: CreateJobDto, meta: RequestMeta) {
    await this.customers.require(tx, dto.customerId);
    const type = await this.catalog.requireJobType(tx, dto.jobTypeId);
    if (!type.active) throw new AppError(409, 'JOB_TYPE_INACTIVE', 'This job type is no longer used.');
    if (dto.locationId) await this.assertLocation(tx, dto.customerId, dto.locationId);
    if (dto.assetId) await this.assets.requireForCustomer(tx, dto.customerId, dto.assetId);
    if (dto.parentJobId) {
      const parent = await tx.selectFrom('jobs').select('id').where('id', '=', dto.parentJobId)
        .where('customer_id', '=', dto.customerId).executeTakeFirst();
      if (!parent) throw invalid('The earlier job must belong to the same customer.');
    }
    const schedule = scheduleOf(dto.startsAt ?? null, dto.endsAt ?? null);
    if (dto.contractId) await this.contracts.assertCovers(tx, dto.contractId, dto.customerId, schedule.start);
    const status = await this.firstStatus(tx, type.workflow_id);
    const number = await nextNumber(tx, staff.tenantId, 'job');

    const { id } = await tx.insertInto('jobs')
      .values({
        tenant_id: staff.tenantId,
        number,
        customer_id: dto.customerId,
        location_id: dto.locationId ?? null,
        asset_id: dto.assetId ?? null,
        contract_id: dto.contractId ?? null,
        job_type_id: type.id,
        workflow_id: type.workflow_id,
        status_id: status,
        form_template_id: type.form_template_id,
        description: trimmed(dto.description),
        ...(dto.priority ? { priority: dto.priority } : {}),
        starts_at: schedule.start,
        ends_at: schedule.end,
        exception: null,
        exception_reason: null,
        parent_job_id: dto.parentJobId ?? null,
        actual_started_at: null,
        actual_completed_at: null,
        cancelled_at: null,
        cancellation_reason: null,
        created_by: staff.userId,
        updated_by: staff.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await recordEvent(tx, staff, id, 'created', { number });
    await this.sla.sync(tx, staff.tenantId, id, { start: true });
    await this.audit.byStaff(tx, staff, 'job.created', 'job', id, meta, {
      customerId: dto.customerId, ...(dto.contractId ? { contractId: dto.contractId } : {}),
    });
    return this.reload(tx, staff, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateJobDto) {
    const job = await lockJob(tx, staff, id, 'job.edit', dto.version);
    assertOpen(job);
    const changes: Record<string, unknown> = { updated_by: staff.userId };

    if (dto.description !== undefined) changes['description'] = trimmed(dto.description);
    if (dto.priority !== undefined) changes['priority'] = dto.priority;
    if (dto.locationId !== undefined) {
      if (dto.locationId) await this.assertLocation(tx, job.customer_id, dto.locationId);
      changes['location_id'] = dto.locationId;
    }
    if (dto.assetId !== undefined) {
      if (dto.assetId) await this.assets.requireForCustomer(tx, job.customer_id, dto.assetId);
      changes['asset_id'] = dto.assetId;
    }
    if (dto.jobTypeId && dto.jobTypeId !== job.job_type_id) {
      Object.assign(changes, await this.typeChange(tx, job, dto.jobTypeId));
    }

    const rescheduled = dto.startsAt !== undefined || dto.endsAt !== undefined;
    if (rescheduled) {
      const schedule = scheduleOf(
        dto.startsAt === undefined ? iso(job.starts_at) : dto.startsAt,
        dto.endsAt === undefined ? iso(job.ends_at) : dto.endsAt,
      );
      await this.moveAssignments(tx, job, schedule);
      changes['starts_at'] = schedule.start;
      changes['ends_at'] = schedule.end;
    }
    const contractId = dto.contractId === undefined ? job.contract_id : dto.contractId;
    if (contractId && (dto.contractId || rescheduled)) {
      const start = rescheduled ? (changes['starts_at'] as Date | null) : job.starts_at;
      await this.contracts.assertCovers(tx, contractId, job.customer_id, start, id);
    }
    if (dto.contractId !== undefined) changes['contract_id'] = dto.contractId;

    await tx.updateTable('jobs').set(changes).where('id', '=', id).execute();
    const fields = Object.keys(changes).filter((f) => f !== 'updated_by');
    // Another time or priority leaves the agreed work as it was. These change what was signed for.
    const material = (['description', 'asset_id', 'job_type_id'] as const)
      .some((column) => column in changes && changes[column] !== job[column]);
    const signatureEnded = material && (await supersedeSignature(tx, id));
    await recordEvent(tx, staff, id, rescheduled ? 'rescheduled' : 'updated', {
      fields, ...(signatureEnded ? { signatureSuperseded: true } : {}),
    });
    if (dto.priority && dto.priority !== job.priority) await this.sla.sync(tx, staff.tenantId, id, { start: true });
    return this.reload(tx, staff, id);
  }

  /** A new type must keep the workflow, and the form only changes while nothing was filled in. */
  private async typeChange(tx: Tx, job: Job, jobTypeId: string) {
    const type = await this.catalog.requireJobType(tx, jobTypeId);
    if (!type.active) throw new AppError(409, 'JOB_TYPE_INACTIVE', 'This job type is no longer used.');
    if (type.workflow_id !== job.workflow_id) {
      throw new AppError(409, 'WORKFLOW_MISMATCH',
        'That job type uses another workflow, where the current status does not exist.');
    }
    if (type.form_template_id === job.form_template_id) return { job_type_id: type.id };
    const answered = await tx.selectFrom('job_form_responses').select('job_id').where('job_id', '=', job.id).executeTakeFirst();
    const attached = await tx.selectFrom('attachments').select('id').where('job_id', '=', job.id).limit(1).executeTakeFirst();
    if (answered || attached) {
      throw new AppError(409, 'FORM_IN_USE', 'This job already has answers or files for its current form.');
    }
    return { job_type_id: type.id, form_template_id: type.form_template_id };
  }

  /** Bookings follow the job: an exact match takes the new time, others shift with it. */
  private async moveAssignments(tx: Tx, job: Job, schedule: { start: Date | null; end: Date | null }) {
    const assignments = await activeAssignments(tx, job.id);
    if (!assignments.length) return;
    if (!schedule.start || !schedule.end) {
      throw new AppError(409, 'JOB_HAS_ASSIGNMENTS', 'Unassign everyone before clearing the schedule.');
    }
    if (!job.starts_at || !job.ends_at) return;
    const shift = schedule.start.getTime() - job.starts_at.getTime();
    for (const a of assignments) {
      const whole = a.starts_at.getTime() === job.starts_at.getTime() && a.ends_at.getTime() === job.ends_at.getTime();
      const start = whole ? schedule.start : new Date(a.starts_at.getTime() + shift);
      const end = whole ? schedule.end : new Date(a.ends_at.getTime() + shift);
      await lockPerson(tx, job.tenant_id, a.user_id);
      await this.availability.assertFree(tx, job.tenant_id, a.user_id, start, end);
      await tx.updateTable('job_assignments').set({ during: timeRange(start, end) }).where('id', '=', a.id).execute();
    }
  }

  /** The only way a status changes, apart from reopening. */
  async transition(tx: Tx, staff: Principal, id: string, dto: TransitionJobDto, meta: RequestMeta) {
    const job = await lockJob(tx, staff, id, 'job.transition', dto.version);
    if (job.status.category === 'cancelled') {
      throw new AppError(409, 'JOB_CANCELLED', 'This job is cancelled.');
    }
    const rule = await tx.selectFrom('workflow_transitions')
      .innerJoin('workflow_statuses', 'workflow_statuses.id', 'workflow_transitions.to_status_id')
      .select([
        'workflow_transitions.permission', 'workflow_transitions.requires_reason',
        'workflow_transitions.required_fields', 'workflow_statuses.category',
      ])
      .where('workflow_transitions.workflow_id', '=', job.workflow_id)
      .where('workflow_transitions.from_status_id', '=', job.status_id)
      .where('workflow_transitions.to_status_id', '=', dto.toStatusId)
      .where('workflow_transitions.active', '=', true)
      .where('workflow_statuses.active', '=', true)
      .executeTakeFirst();
    if (!rule) {
      throw new AppError(409, 'TRANSITION_NOT_ALLOWED', 'This job cannot move to that status from here.');
    }
    // job.edit does not imply every transition: each one names its own permission.
    if (!staff.permissions[rule.permission as keyof Principal['permissions']]) throw forbidden();
    const target = rule.category;
    if (job.exception && target !== 'cancelled') {
      throw new AppError(409, 'JOB_ON_EXCEPTION', 'Resolve the exception before moving this job.');
    }

    const missing: string[] = [];
    if ((rule.requires_reason || target === 'cancelled') && !dto.reason) missing.push('reason');
    missing.push(...(await this.missingFields(tx, job, rule.required_fields)));
    if (missing.length) {
      throw new AppError(409, 'TRANSITION_REQUIREMENTS_MISSING', 'Something is still needed for this move.', {
        missing,
      });
    }

    const now = new Date();
    await tx.updateTable('jobs')
      .set({
        status_id: dto.toStatusId,
        updated_by: staff.userId,
        ...(target === 'in_progress' && !job.actual_started_at ? { actual_started_at: now } : {}),
        ...(target === 'done' ? { actual_completed_at: now, exception: null, exception_reason: null } : {}),
        ...(target === 'cancelled'
          ? { cancelled_at: now, cancellation_reason: dto.reason!.trim(), exception: null, exception_reason: null }
          : {}),
      })
      .where('id', '=', id)
      .execute();
    // A cancelled job must not keep anyone's time booked.
    if (target === 'cancelled') {
      await tx.updateTable('job_assignments').set({ active: false }).where('job_id', '=', id).where('active', '=', true).execute();
    }
    const data = {
      from: { statusId: job.status_id, category: job.status.category },
      to: { statusId: dto.toStatusId, category: target },
      ...(dto.reason ? { reason: dto.reason.trim() } : {}),
      ...clockFlag(dto.occurredAt),
    };
    await recordEvent(tx, staff, id, 'status_changed', data, dto.occurredAt);
    if (target === 'done') await this.contracts.useVisit(tx, staff, job, now, meta);
    // What was held back for this job and not used is free again.
    if (FINISHED.has(target)) await this.stock.releaseForJob(tx, id);
    await this.sla.sync(tx, staff.tenantId, id);
    await this.audit.byStaff(tx, staff, target === 'cancelled' ? 'job.cancelled' : 'job.status_changed',
      'job', id, meta, data);
    return this.reload(tx, staff, id);
  }

  private async missingFields(tx: Tx, job: Job, required: string[]): Promise<string[]> {
    const missing: string[] = [];
    for (const name of required) {
      if (name === 'form_complete') {
        missing.push(...(await missingFormFields(tx, job)).map((key) => `form:${key}`));
      } else if (name === 'assignment') {
        if (!(await activeAssignments(tx, job.id)).length) missing.push(name);
      } else if (name === 'schedule') {
        if (!job.starts_at) missing.push(name);
      } else if (name === 'description') {
        if (!job.description) missing.push(name);
      } else if (name === 'signature') {
        const signed = await tx.selectFrom('attachments').select('id').where('job_id', '=', job.id)
          .where('kind', '=', 'signature').where('upload_state', '=', 'stored')
          .where('superseded_at', 'is', null).executeTakeFirst();
        if (!signed) missing.push(name);
      } else {
        missing.push(name);
      }
    }
    return missing;
  }

  async reopen(tx: Tx, staff: Principal, id: string, dto: ReopenJobDto, meta: RequestMeta) {
    const job = await lockJob(tx, staff, id, 'job.reopen', dto.version);
    if (!FINISHED.has(job.status.category)) {
      throw new AppError(409, 'JOB_NOT_FINISHED', 'Only a completed or cancelled job can be reopened.');
    }
    const target = dto.toStatusId ?? (await this.firstStatus(tx, job.workflow_id));
    const status = await tx.selectFrom('workflow_statuses').select('category')
      .where('id', '=', target).where('workflow_id', '=', job.workflow_id)
      .where('active', '=', true).executeTakeFirst();
    if (!status || FINISHED.has(status.category)) {
      throw new AppError(409, 'TRANSITION_NOT_ALLOWED', 'Reopen into an unfinished status of this workflow.');
    }
    await tx.updateTable('jobs')
      .set({
        status_id: target,
        actual_completed_at: null,
        cancelled_at: null,
        cancellation_reason: null,
        updated_by: staff.userId,
      })
      .where('id', '=', id)
      .execute();
    // The customer signed for the job as it was, so a new signature is needed.
    await supersedeSignature(tx, id);
    const data = { reason: dto.reason.trim(), from: job.status.category, to: status.category };
    await recordEvent(tx, staff, id, 'reopened', data);
    if (job.status.category === 'done') await this.contracts.returnVisit(tx, staff, id, meta);
    await this.sla.sync(tx, staff.tenantId, id);
    await this.audit.byStaff(tx, staff, 'job.reopened', 'job', id, meta, data);
    return this.reload(tx, staff, id);
  }

  async raiseException(tx: Tx, staff: Principal, id: string, dto: RaiseExceptionDto) {
    const job = await lockJob(tx, staff, id, 'exception.raise', dto.version);
    assertOpen(job);
    if (job.exception) {
      throw new AppError(409, 'EXCEPTION_ALREADY_RAISED', 'This job already has an open exception.');
    }
    await tx.updateTable('jobs')
      .set({ exception: dto.exception, exception_reason: dto.reason.trim(), updated_by: staff.userId })
      .where('id', '=', id).execute();
    await recordEvent(tx, staff, id, 'exception_raised', { exception: dto.exception, reason: dto.reason.trim() });
    await this.sla.sync(tx, staff.tenantId, id);
    return this.reload(tx, staff, id);
  }

  async resolveException(tx: Tx, staff: Principal, id: string, dto: ResolveExceptionDto) {
    const job = await lockJob(tx, staff, id, 'exception.approve', dto.version);
    if (!job.exception) {
      throw new AppError(409, 'NO_EXCEPTION', 'This job has no open exception.');
    }
    await tx.updateTable('jobs')
      .set({ exception: null, exception_reason: null, updated_by: staff.userId })
      .where('id', '=', id).execute();
    await recordEvent(tx, staff, id, 'exception_resolved', {
      exception: job.exception, ...(dto.note ? { note: dto.note.trim() } : {}),
    });
    await this.sla.sync(tx, staff.tenantId, id);
    return this.reload(tx, staff, id);
  }

  async events(tx: Tx, staff: Principal, id: string, query: { limit?: number; cursor?: string }) {
    await findJob(tx, staff, id, 'job.view');
    const { offset, fetch } = pageBounds(query);
    const hidden = RESTRICTED_EVENTS.flatMap(([permission, kinds]) => (staff.permissions[permission] ? [] : kinds));
    let select = tx.selectFrom('job_events')
      .select(['id', 'kind', 'data', 'actor_id', 'occurred_at', 'at'])
      .where('job_id', '=', id)
      // Events written by one command share a timestamp; the ID keeps the order stable.
      .orderBy(sql`at desc, id`)
      .offset(offset).limit(fetch);
    if (hidden.length) select = select.where('kind', 'not in', hidden);
    const rows = await select.execute();
    return toPage(
      rows.map((r) => ({
        id: r.id, kind: r.kind, data: r.data, actorId: r.actor_id,
        occurredAt: r.occurred_at.toISOString(), at: r.at.toISOString(),
      })),
      query,
    );
  }

  /** New and reopened jobs start in the first active pending status of the workflow. */
  private async firstStatus(tx: Tx, workflowId: string): Promise<string> {
    const status = await tx.selectFrom('workflow_statuses').select('id')
      .where('workflow_id', '=', workflowId).where('category', '=', 'pending')
      .where('active', '=', true).orderBy('position').limit(1).executeTakeFirst();
    if (!status) throw new AppError(409, 'WORKFLOW_INCOMPLETE', 'This workflow has no starting status.');
    return status.id;
  }

  private async assertLocation(tx: Tx, customerId: string, locationId: string): Promise<void> {
    const location = await tx.selectFrom('customer_locations').select('id')
      .where('id', '=', locationId).where('customer_id', '=', customerId)
      .where('archived_at', 'is', null).executeTakeFirst();
    if (!location) throw notFound();
  }
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

function scheduleOf(startsAt: string | null, endsAt: string | null) {
  if (!startsAt !== !endsAt) throw invalid('Give both a start and an end, or neither.');
  const start = startsAt ? new Date(startsAt) : null;
  const end = endsAt ? new Date(endsAt) : null;
  if (start && end && end <= start) throw invalid('The end must be after the start.');
  return { start, end };
}

function view(job: Omit<Job, 'tenant_id'>, staff: Principal) {
  return {
    id: job.id,
    number: String(job.number),
    customerId: job.customer_id,
    locationId: job.location_id,
    assetId: job.asset_id,
    contractId: job.contract_id,
    jobTypeId: job.job_type_id,
    workflowId: job.workflow_id,
    status: { id: job.status.id, label: job.status.label, category: job.status.category as StatusCategory },
    formTemplateId: job.form_template_id,
    description: job.description,
    priority: job.priority,
    startsAt: iso(job.starts_at),
    endsAt: iso(job.ends_at),
    // Left out, not null: null would claim that there is no exception.
    ...(staff.permissions['exception.view']
      ? { exception: job.exception, exceptionReason: job.exception_reason }
      : {}),
    parentJobId: job.parent_job_id,
    actualStartedAt: iso(job.actual_started_at),
    actualCompletedAt: iso(job.actual_completed_at),
    cancelledAt: iso(job.cancelled_at),
    cancellationReason: job.cancellation_reason,
    version: job.version,
    createdAt: job.created_at.toISOString(),
  };
}
