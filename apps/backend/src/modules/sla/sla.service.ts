/**
 * SLA policies, clocks and escalations (PO-25, decided 2026-12-22). A job gets a clock when it is
 * created, if its priority has a policy. The clock is always worked out afresh from the job's own
 * history, so it cannot drift from it; what has been missed is kept.
 */
import { Injectable } from '@nestjs/common';
import type { BusinessCalendar, JobSla, Page, SlaPolicy } from '@core-field/shared-types';
import type { Priority } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { afterWorkingTime, type WorkingCalendar } from './calendar.js';
import { type ClockEvent, type ClockTerms, readClock, usedPercent } from './clock.js';
import type { CalendarDto, CreatePolicyDto, SlaQuery, SlaRuleDto, UpdatePolicyDto } from './dto.js';

interface Snapshot extends ClockTerms {
  policyName: string;
  priority: Priority;
}

@Injectable()
export class SlaService {
  constructor(private readonly audit: AuditService) {}

  // --- What the company sets ---

  async policies(tx: Tx): Promise<SlaPolicy[]> {
    const rows = await tx.selectFrom('sla_policies').selectAll()
      .orderBy('active', 'desc').orderBy(sql`array_position(array['urgent','high','normal','low'], priority)`).orderBy('created_at', 'desc')
      .execute();
    const rules = await tx.selectFrom('sla_escalation_rules').selectAll().where('active', '=', true)
      .orderBy('target').orderBy('threshold_percent').orderBy('id').execute();
    return rows.map((p) => ({
      id: p.id, name: p.name, priority: p.priority, responseMinutes: p.response_minutes, resolutionMinutes: p.resolution_minutes,
      businessHoursOnly: p.business_hours_only, active: p.active, version: p.version,
      rules: rules.filter((r) => r.sla_policy_id === p.id).map((r) => ({
        id: r.id, target: r.target, thresholdPercent: r.threshold_percent, notifyRole: r.notify_role,
        notifyUserId: r.notify_user_id, active: r.active,
      })),
    }));
  }

  async createPolicy(tx: Tx, staff: Principal, dto: CreatePolicyDto, meta: RequestMeta): Promise<SlaPolicy> {
    await this.assertReachable(tx, staff.tenantId, dto);
    await this.assertOnlyOne(tx, dto.priority);
    const { id } = await tx.insertInto('sla_policies').values({
      tenant_id: staff.tenantId, name: dto.name.trim(), priority: dto.priority, response_minutes: dto.responseMinutes,
      resolution_minutes: dto.resolutionMinutes, business_hours_only: dto.businessHoursOnly,
    }).returning('id').executeTakeFirstOrThrow();
    await this.setRules(tx, staff.tenantId, id, dto.rules);
    await this.audit.byStaff(tx, staff, 'sla_policy.created', 'sla_policy', id, meta, { ...dto });
    return this.policy(tx, id);
  }

  /** Clocks that already run keep the times they started with. */
  async updatePolicy(tx: Tx, staff: Principal, id: string, dto: UpdatePolicyDto, meta: RequestMeta): Promise<SlaPolicy> {
    const row = await tx.selectFrom('sla_policies').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.version !== dto.version) throw versionConflict(row.version);
    const active = dto.active ?? row.active;
    if (active) {
      await this.assertReachable(tx, staff.tenantId, {
        responseMinutes: dto.responseMinutes ?? row.response_minutes, resolutionMinutes: dto.resolutionMinutes ?? row.resolution_minutes,
        businessHoursOnly: dto.businessHoursOnly ?? row.business_hours_only,
      });
      if (!row.active) await this.assertOnlyOne(tx, row.priority);
    }
    await tx.updateTable('sla_policies').set({
      active, name: dto.name?.trim() ?? row.name, response_minutes: dto.responseMinutes ?? row.response_minutes,
      resolution_minutes: dto.resolutionMinutes ?? row.resolution_minutes,
      business_hours_only: dto.businessHoursOnly ?? row.business_hours_only,
    }).where('id', '=', id).execute();
    if (dto.rules) await this.setRules(tx, staff.tenantId, id, dto.rules);
    const { version: _, ...changes } = dto;
    await this.audit.byStaff(tx, staff, 'sla_policy.updated', 'sla_policy', id, meta, changes);
    return this.policy(tx, id);
  }

  async calendar(tx: Tx, tenantId: string): Promise<BusinessCalendar> {
    const { timezone } = await tx.selectFrom('tenants').select('timezone').where('id', '=', tenantId).executeTakeFirstOrThrow();
    const hours = await tx.selectFrom('business_hours').selectAll().orderBy('weekday').execute();
    const holidays = await tx.selectFrom('holidays').select(['day', 'name']).orderBy('day').execute();
    return {
      timezone,
      hours: hours.map((h) => ({ weekday: h.weekday, opensMinute: h.opens_minute, closesMinute: h.closes_minute })),
      holidays,
    };
  }

  async setCalendar(tx: Tx, staff: Principal, dto: CalendarDto, meta: RequestMeta): Promise<BusinessCalendar> {
    if (new Set(dto.hours.map((h) => h.weekday)).size !== dto.hours.length) throw invalid('Give each weekday once.');
    if (dto.hours.some((h) => h.closesMinute <= h.opensMinute)) throw invalid('Closing time must be after opening time.');
    if (new Set(dto.holidays.map((h) => h.day)).size !== dto.holidays.length) throw invalid('Give each holiday once.');
    await tx.deleteFrom('business_hours').execute();
    await tx.deleteFrom('holidays').execute();
    if (dto.hours.length) {
      await tx.insertInto('business_hours').values(dto.hours.map((h) => ({
        tenant_id: staff.tenantId, weekday: h.weekday, opens_minute: h.opensMinute, closes_minute: h.closesMinute,
      }))).execute();
    }
    if (dto.holidays.length) {
      await tx.insertInto('holidays').values(dto.holidays.map((h) => ({ tenant_id: staff.tenantId, day: h.day, name: h.name.trim() }))).execute();
    }
    // The policies in use must still be possible with the new hours.
    for (const policy of (await this.policies(tx)).filter((p) => p.active)) await this.assertReachable(tx, staff.tenantId, policy);
    await this.audit.byStaff(tx, staff, 'sla_calendar.updated', 'sla_calendar', staff.tenantId, meta, { ...dto });
    return this.calendar(tx, staff.tenantId);
  }

  // --- The clocks ---

  /**
   * Called after every change that can matter to the clock, in the same transaction. A job without
   * a clock only gets one when it is created or its priority changes.
   */
  async sync(tx: Tx, tenantId: string, jobId: string, options: { start?: boolean } = {}): Promise<void> {
    const row = await tx.selectFrom('job_sla_instances').selectAll().where('job_id', '=', jobId).forUpdate().executeTakeFirst();
    if (!row && !options.start) return;
    const job = await tx.selectFrom('jobs as j')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
      .select(['j.priority', 'j.created_at', 'j.actual_started_at', 'j.actual_completed_at', 'j.cancelled_at', 's.category'])
      .where('j.id', '=', jobId).executeTakeFirstOrThrow();

    let policyId = row?.sla_policy_id;
    let terms = row?.snapshot as Snapshot | undefined;
    if (!terms || terms.priority !== job.priority) {
      const policy = await tx.selectFrom('sla_policies').selectAll().where('priority', '=', job.priority)
        .where('active', '=', true).executeTakeFirst();
      if (!policy) {
        // No promise is made for this priority. What was missed before stays on record.
        if (row && row.resolved_at === null) {
          await tx.updateTable('job_sla_instances').set({ status: 'cancelled', paused_at: null }).where('id', '=', row.id).execute();
        }
        return;
      }
      policyId = policy.id;
      terms = {
        policyName: policy.name, priority: policy.priority, responseMinutes: policy.response_minutes,
        resolutionMinutes: policy.resolution_minutes,
        calendar: policy.business_hours_only ? await this.workingCalendar(tx, tenantId) : null,
      };
    }
    const clock = readClock({
      terms,
      startedAt: job.created_at,
      events: await clockEvents(tx, jobId),
      respondedAt: job.actual_started_at,
      completedAt: job.category === 'done' ? job.actual_completed_at : null,
      cancelledAt: job.category === 'cancelled' ? job.cancelled_at : null,
      now: new Date(),
      missed: { response: row?.response_breached_at ?? null, resolution: row?.resolution_breached_at ?? null },
    });
    const values = {
      sla_policy_id: policyId!, snapshot: JSON.stringify(terms), started_at: job.created_at,
      response_due_at: clock.responseDueAt, resolution_due_at: clock.resolutionDueAt,
      first_response_at: clock.firstResponseAt, resolved_at: clock.resolvedAt,
      response_breached_at: clock.responseBreachedAt, resolution_breached_at: clock.resolutionBreachedAt,
      paused_at: clock.pausedAt, paused_minutes: clock.pausedMinutes, status: clock.status,
    };
    if (row) await tx.updateTable('job_sla_instances').set(values).where('id', '=', row.id).execute();
    else await tx.insertInto('job_sla_instances').values({ tenant_id: tenantId, job_id: jobId, ...values }).execute();
  }

  /** Run by the worker for one company: marks what has been missed and speaks up, once for each rule. */
  async sweep(tx: Tx, tenantId: string, now = new Date()): Promise<number> {
    await sql`
      update job_sla_instances set
        response_breached_at = case when first_response_at is null and response_due_at < ${now}
          then coalesce(response_breached_at, response_due_at) else response_breached_at end,
        resolution_breached_at = case when resolution_due_at < ${now}
          then coalesce(resolution_breached_at, resolution_due_at) else resolution_breached_at end
      where tenant_id = ${tenantId} and status = 'active'
        and ((first_response_at is null and response_breached_at is null and response_due_at < ${now})
          or (resolution_breached_at is null and resolution_due_at < ${now}))`.execute(tx);

    const waiting = await tx.selectFrom('job_sla_instances as c')
      .innerJoin('sla_escalation_rules as r', (join) => join.onRef('r.tenant_id', '=', 'c.tenant_id').onRef('r.sla_policy_id', '=', 'c.sla_policy_id'))
      .select([
        'c.id', 'c.job_id', 'c.snapshot', 'c.started_at', 'c.response_due_at', 'c.resolution_due_at',
        'r.id as rule_id', 'r.target', 'r.threshold_percent', 'r.notify_role', 'r.notify_user_id',
      ])
      .where('c.status', '=', 'active').where('r.active', '=', true)
      .where((eb) => eb.or([eb('r.target', '=', 'resolution'), eb('c.first_response_at', 'is', null)]))
      .where((eb) => eb.not(eb.exists(eb.selectFrom('sla_escalations as e').select('e.id')
        .whereRef('e.sla_instance_id', '=', 'c.id').whereRef('e.rule_id', '=', 'r.id'))))
      .execute();
    let fired = 0;
    for (const w of waiting) {
      const terms = w.snapshot as Snapshot;
      const [due, minutes] = w.target === 'response'
        ? [w.response_due_at, terms.responseMinutes] : [w.resolution_due_at, terms.resolutionMinutes];
      if (usedPercent(w.started_at, due, minutes, now, terms.calendar) < w.threshold_percent) continue;
      const escalation = await tx.insertInto('sla_escalations').values({
        tenant_id: tenantId, sla_instance_id: w.id, job_id: w.job_id, rule_id: w.rule_id, target: w.target,
        threshold_percent: w.threshold_percent,
      }).onConflict((oc) => oc.columns(['tenant_id', 'sla_instance_id', 'rule_id']).doNothing()).returning('id').executeTakeFirst();
      if (!escalation) continue;
      fired += 1;
      let people = tx.selectFrom('users as u').select('u.id').where('u.active', '=', true);
      people = w.notify_user_id
        ? people.where('u.id', '=', w.notify_user_id)
        : people.where('u.id', 'in', tx.selectFrom('user_roles').select('user_id').where('role', '=', w.notify_role!));
      for (const { id } of await people.execute()) {
        await addToOutbox(tx, tenantId, 'sla.escalated', { escalationId: escalation.id, userId: id });
      }
    }
    return fired;
  }

  /** Null for a job that has no clock. */
  async forJob(tx: Tx, jobId: string): Promise<JobSla | null> {
    if (!(await tx.selectFrom('jobs').select('id').where('id', '=', jobId).executeTakeFirst())) throw notFound();
    const row = await this.clocks(tx).where('c.job_id', '=', jobId).executeTakeFirst();
    return row ? (await this.views(tx, [row]))[0]! : null;
  }

  async list(tx: Tx, query: SlaQuery): Promise<Page<JobSla>> {
    const { offset, fetch } = pageBounds(query);
    let select = this.clocks(tx).orderBy('c.resolution_due_at').orderBy('c.id').offset(offset).limit(fetch);
    select = query.status ? select.where('c.status', '=', query.status) : select.where('c.status', 'in', ['active', 'paused']);
    if (query.breached) {
      select = select.where((eb) => eb.or([eb('c.response_breached_at', 'is not', null), eb('c.resolution_breached_at', 'is not', null)]));
    }
    return toPage(await this.views(tx, await select.execute()), query);
  }

  /** What an escalation email says. Null once the job is finished: there is nothing left to do. */
  async mailFor(tx: Tx, escalationId: string, userId: string) {
    const row = await tx.selectFrom('sla_escalations as e')
      .innerJoin('job_sla_instances as c', (join) => join.onRef('c.tenant_id', '=', 'e.tenant_id').onRef('c.id', '=', 'e.sla_instance_id'))
      .innerJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'e.tenant_id').onRef('j.id', '=', 'e.job_id'))
      .innerJoin('tenants as t', 't.id', 'e.tenant_id')
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'e.tenant_id').on('u.id', '=', userId))
      .select([
        'u.email', 'u.active', 'j.id as job_id', 'j.number', 'e.target', 'e.threshold_percent', 'c.response_due_at',
        'c.resolution_due_at', 't.timezone', 't.slug',
      ])
      .where('e.id', '=', escalationId).where('c.status', 'in', ['active', 'paused']).executeTakeFirst();
    if (!row?.email || !row.active) return null;
    return {
      to: row.email, slug: row.slug, jobId: row.job_id, number: String(row.number), target: row.target,
      percent: row.threshold_percent, timezone: row.timezone,
      dueAt: row.target === 'response' ? row.response_due_at : row.resolution_due_at,
    };
  }

  private clocks(tx: Tx) {
    return tx.selectFrom('job_sla_instances as c')
      .innerJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'c.tenant_id').onRef('j.id', '=', 'c.job_id'))
      .selectAll('c').select(['j.number', 'j.priority']);
  }

  private async views(
    tx: Tx, rows: Array<Awaited<ReturnType<ReturnType<SlaService['clocks']>['executeTakeFirstOrThrow']>>>,
  ): Promise<JobSla[]> {
    if (!rows.length) return [];
    const escalations = await tx.selectFrom('sla_escalations').selectAll()
      .where('sla_instance_id', 'in', rows.map((r) => r.id)).orderBy('escalated_at').orderBy('id').execute();
    const iso = (value: Date | null) => value?.toISOString() ?? null;
    return rows.map((r) => ({
      jobId: r.job_id, jobNumber: String(r.number), priority: r.priority, policyName: (r.snapshot as Snapshot).policyName,
      status: r.status, startedAt: r.started_at.toISOString(), responseDueAt: r.response_due_at.toISOString(),
      resolutionDueAt: r.resolution_due_at.toISOString(), firstResponseAt: iso(r.first_response_at), resolvedAt: iso(r.resolved_at),
      responseBreachedAt: iso(r.response_breached_at), resolutionBreachedAt: iso(r.resolution_breached_at),
      pausedAt: iso(r.paused_at), pausedMinutes: r.paused_minutes,
      escalations: escalations.filter((e) => e.sla_instance_id === r.id)
        .map((e) => ({ target: e.target, thresholdPercent: e.threshold_percent, at: e.escalated_at.toISOString() })),
    }));
  }

  private async policy(tx: Tx, id: string): Promise<SlaPolicy> {
    return (await this.policies(tx)).find((p) => p.id === id)!;
  }

  private async workingCalendar(tx: Tx, tenantId: string): Promise<WorkingCalendar> {
    const { timezone, hours, holidays } = await this.calendar(tx, tenantId);
    return { timezone, hours, holidays: holidays.map((h) => h.day) };
  }

  private async assertReachable(
    tx: Tx, tenantId: string, policy: { responseMinutes: number; resolutionMinutes: number; businessHoursOnly: boolean },
  ): Promise<void> {
    if (policy.resolutionMinutes < policy.responseMinutes) throw invalid('The time to finish must not be shorter than the time to respond.');
    if (!policy.businessHoursOnly) return;
    const calendar = await this.workingCalendar(tx, tenantId);
    if (!calendar.hours.length) {
      throw new AppError(409, 'WORKING_HOURS_NEEDED', 'Set your working hours first, or count every hour of the day.');
    }
    if (!afterWorkingTime(new Date(), policy.resolutionMinutes * 60_000, calendar)) {
      throw new AppError(409, 'WORKING_HOURS_NEEDED', 'That time cannot be reached with these working hours.');
    }
  }

  private async assertOnlyOne(tx: Tx, priority: Priority): Promise<void> {
    const other = await tx.selectFrom('sla_policies').select('id').where('priority', '=', priority).where('active', '=', true).executeTakeFirst();
    if (other) throw new AppError(409, 'POLICY_EXISTS', 'This priority already has a policy in use.');
  }

  /** Rules that stay keep their ID, so nobody is told the same thing twice after an edit. */
  private async setRules(tx: Tx, tenantId: string, policyId: string, rules: SlaRuleDto[]): Promise<void> {
    const key = (r: { target: string; threshold: number; role: string | null; user: string | null }) =>
      `${r.target}|${r.threshold}|${r.role ?? ''}|${r.user ?? ''}`;
    const wanted = new Map(rules.map((r) => {
      if (!r.notifyRole === !r.notifyUserId) throw invalid('Each escalation goes to a role or to one person.');
      return [key({ target: r.target, threshold: r.thresholdPercent, role: r.notifyRole ?? null, user: r.notifyUserId ?? null }), r];
    }));
    const people = [...new Set(rules.flatMap((r) => r.notifyUserId ?? []))];
    if (people.length) {
      const found = await tx.selectFrom('users').select('id').where('id', 'in', people).where('active', '=', true).execute();
      if (found.length !== people.length) throw invalid('Choose people who can sign in.');
    }
    const existing = await tx.selectFrom('sla_escalation_rules').selectAll().where('sla_policy_id', '=', policyId).execute();
    for (const rule of existing) {
      const k = key({ target: rule.target, threshold: rule.threshold_percent, role: rule.notify_role, user: rule.notify_user_id });
      const keep = wanted.has(k);
      if (keep !== rule.active) await tx.updateTable('sla_escalation_rules').set({ active: keep }).where('id', '=', rule.id).execute();
      wanted.delete(k);
    }
    if (wanted.size) {
      await tx.insertInto('sla_escalation_rules').values([...wanted.values()].map((r) => ({
        tenant_id: tenantId, sla_policy_id: policyId, target: r.target, threshold_percent: r.thresholdPercent,
        notify_role: r.notifyRole ?? null, notify_user_id: r.notifyUserId ?? null,
      }))).execute();
    }
  }
}

async function clockEvents(tx: Tx, jobId: string): Promise<ClockEvent[]> {
  const rows = await tx.selectFrom('job_events').select(['kind', 'data', 'at']).where('job_id', '=', jobId)
    .where('kind', 'in', ['exception_raised', 'exception_resolved', 'status_changed', 'reopened'])
    .orderBy('at').orderBy('id').execute();
  return rows.map((r) => {
    const data = r.data as { exception?: string; to?: { category?: string } };
    return {
      kind: r.kind as ClockEvent['kind'], at: r.at,
      ...(data.exception ? { exception: data.exception } : {}),
      ...(r.kind === 'status_changed' && data.to?.category ? { category: data.to.category } : {}),
    };
  });
}
