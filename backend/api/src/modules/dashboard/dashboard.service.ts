import { Injectable } from '@nestjs/common';
import type { DashboardSummary } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';

/**
 * Counts for the home screen. A caller who sees only assigned records gets no section for
 * them: a company-wide number would tell them about records they may not open.
 */
@Injectable()
export class DashboardService {
  async summary(tx: Tx, staff: Principal): Promise<DashboardSummary> {
    const sees = (permission: keyof Principal['permissions']) => staff.permissions[permission] === 'all';
    const tenant = await tx.selectFrom('tenants').select('timezone')
      .where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    const result: DashboardSummary = {};
    if (sees('job.view')) result.jobs = await this.jobs(tx, tenant.timezone, sees('exception.view'));
    if (sees('lead.view')) result.leads = await this.leads(tx);
    if (sees('customer.view')) result.customers = { active: await this.active(tx, 'customers') };
    if (sees('asset.view')) result.assets = { active: await this.active(tx, 'assets') };
    return result;
  }

  /** "Today" and "this week" are the company's, not the server's. */
  private async jobs(tx: Tx, zone: string, exceptions: boolean) {
    const open = sql<boolean>`s.category not in ('done', 'cancelled')`;
    const today = sql`date_trunc('day', now() at time zone ${zone})`;
    const week = sql`date_trunc('week', now() at time zone ${zone})`;
    const row = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses as s', 's.id', 'jobs.status_id')
      .select([
        sql<string>`count(*) filter (where s.category <> 'cancelled'
          and jobs.starts_at >= ${today} at time zone ${zone}
          and jobs.starts_at < (${today} + interval '1 day') at time zone ${zone})`.as('today'),
        sql<string>`count(*) filter (where ${open})`.as('open'),
        sql<string>`count(*) filter (where ${open} and not exists (
          select 1 from job_assignments a where a.job_id = jobs.id and a.active))`.as('unassigned'),
        sql<string>`count(*) filter (where ${open} and jobs.ends_at < now())`.as('overdue'),
        sql<string>`count(*) filter (where s.category = 'done'
          and jobs.actual_completed_at >= ${week} at time zone ${zone})`.as('completed'),
        sql<string>`count(*) filter (where ${open} and jobs.exception is not null)`.as('exceptions'),
      ])
      .executeTakeFirstOrThrow();
    const categories = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses as s', 's.id', 'jobs.status_id')
      .select(['s.category', sql<string>`count(*)`.as('count')])
      .groupBy('s.category')
      .execute();
    return {
      today: Number(row.today),
      open: Number(row.open),
      unassigned: Number(row.unassigned),
      overdue: Number(row.overdue),
      completedThisWeek: Number(row.completed),
      ...(exceptions ? { exceptions: Number(row.exceptions) } : {}),
      byCategory: Object.fromEntries(categories.map((c) => [c.category, Number(c.count)])),
    };
  }

  private async leads(tx: Tx) {
    const statuses = await tx.selectFrom('leads')
      .select(['status', sql<string>`count(*)`.as('count')])
      .groupBy('status')
      .execute();
    const due = await tx.selectFrom('leads')
      .select(sql<string>`count(*)`.as('count'))
      .where('status', 'not in', ['converted', 'lost'])
      .where('next_follow_up_at', '<=', new Date())
      .executeTakeFirstOrThrow();
    return {
      followUpsDue: Number(due.count),
      byStatus: Object.fromEntries(statuses.map((s) => [s.status, Number(s.count)])),
    };
  }

  private async active(tx: Tx, table: 'customers' | 'assets'): Promise<number> {
    const row = await tx.selectFrom(table).select(sql<string>`count(*)`.as('count'))
      .where('archived_at', 'is', null).executeTakeFirstOrThrow();
    return Number(row.count);
  }
}
