/** Gathers what the model is told, through the AI login, which can read nothing else. */
import type { SourceRef } from '@core-field/shared-types';
import type { RequestableKind } from '@core-field/validation';
import { sql } from 'kysely';
import type { Tx } from '../../kernel/database/database.js';
import { type KnownDetails, redact } from './redact.js';

export interface ContextItem extends SourceRef {
  /** The short name the model uses for it. */
  ref: string;
  data: Record<string, unknown>;
}

export interface Context {
  today: string;
  items: ContextItem[];
  targetVersion: number | null;
}

const MAX_TEXT = 1500;
const day = (value: Date | null) => value?.toISOString().slice(0, 10) ?? null;

export async function gather(tx: Tx, kind: RequestableKind, targetId: string, known: KnownDetails): Promise<Context | null> {
  const { today } = await tx.selectFrom('tenants').select(sql<string>`(now() at time zone timezone)::date::text`.as('today')).executeTakeFirstOrThrow();
  const items: ContextItem[] = [];
  const add = (entity: SourceRef['entity'], id: string, label: string, data: Record<string, unknown>) => {
    const ref = `${entity}:${items.filter((i) => i.entity === entity).length + 1}`;
    items.push({ ref, entity, id, label, data });
  };
  const text = (value: string | null | undefined) => (value ? redact(value.slice(0, MAX_TEXT), known) : null);
  /** Only plain values under known names; anything else in a stored record stays here. */
  const details = (value: unknown, keys: string[]) => Object.fromEntries(Object.entries((value ?? {}) as Record<string, unknown>)
    .filter(([key, v]) => keys.includes(key) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
    .map(([key, v]) => [key, typeof v === 'string' ? text(v) : v]));

  const jobs = (filter: { customerId?: string; jobId?: string }, limit: number) => {
    let query = tx.selectFrom('jobs as j')
      .innerJoin('job_types as t', (join) => join.onRef('t.tenant_id', '=', 'j.tenant_id').onRef('t.id', '=', 'j.job_type_id'))
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
      .select([
        'j.id', 'j.number', 'j.customer_id', 'j.asset_id', 'j.description', 'j.priority', 'j.starts_at', 'j.actual_started_at', 'j.actual_completed_at',
        'j.exception', 'j.exception_reason', 'j.version', 'j.created_at', 't.name as type', 's.category',
      ]).orderBy('j.created_at', 'desc').limit(limit);
    if (filter.customerId) query = query.where('j.customer_id', '=', filter.customerId);
    if (filter.jobId) query = query.where('j.id', '=', filter.jobId);
    return query.execute();
  };
  const addJob = (j: Awaited<ReturnType<typeof jobs>>[number]) => add('job', j.id, `#${j.number}`, {
    type: j.type, status: j.category, priority: j.priority, description: text(j.description), createdOn: day(j.created_at), plannedFor: day(j.starts_at),
    startedAt: j.actual_started_at?.toISOString() ?? null, completedAt: j.actual_completed_at?.toISOString() ?? null,
    exception: j.exception, exceptionReason: text(j.exception_reason),
  });
  const addAssets = async (filter: { customerId?: string; assetId?: string }) => {
    let query = tx.selectFrom('assets').select(['id', 'name', 'installed_on']).where('archived_at', 'is', null).orderBy('installed_on').limit(20);
    if (filter.customerId) query = query.where('customer_id', '=', filter.customerId);
    if (filter.assetId) query = query.where('id', '=', filter.assetId);
    for (const a of await query.execute()) add('asset', a.id, text(a.name) ?? '', { name: text(a.name), installedOn: a.installed_on });
  };
  const addMessages = async (customerId: string) => {
    const rows = await tx.selectFrom('messages').select(['id', 'direction', 'body', 'at']).where('customer_id', '=', customerId)
      .where('throttled', '=', false).where('body', 'is not', null).orderBy('at', 'desc').limit(20).execute();
    for (const m of rows.reverse()) {
      add('message', m.id, m.at.toISOString(), { from: m.direction === 'in' ? 'customer' : 'company', at: m.at.toISOString(), text: text(m.body) });
    }
  };

  if (kind === 'lead_score' || kind === 'lead_summary' || kind === 'follow_up') {
    const lead = await tx.selectFrom('leads')
      .select(['id', 'service', 'notes', 'source', 'status', 'next_follow_up_at', 'version', 'created_at']).where('id', '=', targetId).executeTakeFirst();
    if (!lead) return null;
    add('lead', lead.id, text(lead.service) ?? 'lead', {
      service: text(lead.service), notes: text(lead.notes), cameFrom: text(lead.source), status: lead.status, createdOn: day(lead.created_at),
      nextFollowUpOn: day(lead.next_follow_up_at),
    });
    const activities = await tx.selectFrom('lead_activities').select(['id', 'activity_type', 'details', 'occurred_at']).where('lead_id', '=', targetId)
      .orderBy('occurred_at', 'desc').limit(30).execute();
    for (const a of activities.reverse()) {
      add('lead_activity', a.id, a.activity_type, { type: a.activity_type, at: a.occurred_at.toISOString(), ...details(a.details, ['note', 'reason', 'at', 'from', 'to']) });
    }
    return { today, items, targetVersion: lead.version };
  }

  if (kind === 'job_summary') {
    const [job] = await jobs({ jobId: targetId }, 1);
    if (!job) return null;
    addJob(job);
    const events = await tx.selectFrom('job_events').select(['id', 'kind', 'data', 'occurred_at']).where('job_id', '=', targetId)
      .orderBy('occurred_at', 'desc').limit(40).execute();
    for (const e of events.reverse()) {
      add('job_event', e.id, e.kind, { type: e.kind, at: e.occurred_at.toISOString(), ...details(e.data, ['note', 'reason', 'exception', 'from', 'to', 'category']) });
    }
    if (job.asset_id) await addAssets({ assetId: job.asset_id });
    return { today, items, targetVersion: job.version };
  }

  if (kind === 'message_draft' || kind === 'service_recommendation') {
    const customer = await tx.selectFrom('customers').select(['id', 'version', 'created_at']).where('id', '=', targetId)
      .where('archived_at', 'is', null).executeTakeFirst();
    if (!customer) return null;
    add('customer', customer.id, 'customer', { since: day(customer.created_at) });
    for (const j of await jobs({ customerId: targetId }, kind === 'message_draft' ? 5 : 20)) addJob(j);
    if (kind === 'message_draft') await addMessages(targetId);
    else {
      await addAssets({ customerId: targetId });
      const contracts = await tx.selectFrom('contracts').select(['id', 'starts_on', 'ends_on', 'visits_total']).where('customer_id', '=', targetId)
        .orderBy('ends_on', 'desc').limit(5).execute();
      for (const c of contracts) add('contract', c.id, c.ends_on, { startsOn: c.starts_on, endsOn: c.ends_on, visits: c.visits_total });
    }
    return { today, items, targetVersion: customer.version };
  }

  // Figures only: no record of any one customer.
  const { rows } = await sql<{ type: string; period: string; created: string; completed: string; cancelled: string; exceptions: string; late: string }>`
    with p as (select 'last 28 days' as period, now() - interval '28 days' as start, now() as finish
      union all select 'the 28 days before', now() - interval '56 days', now() - interval '28 days')
    select t.name as type, p.period, count(*) filter (where j.created_at >= p.start and j.created_at < p.finish) as created,
      count(*) filter (where j.actual_completed_at >= p.start and j.actual_completed_at < p.finish) as completed,
      count(*) filter (where j.cancelled_at >= p.start and j.cancelled_at < p.finish) as cancelled,
      count(*) filter (where j.exception is not null and j.created_at >= p.start and j.created_at < p.finish) as exceptions,
      count(*) filter (where (s.response_breached_at >= p.start and s.response_breached_at < p.finish)
        or (s.resolution_breached_at >= p.start and s.resolution_breached_at < p.finish)) as late
    from p cross join job_types t join jobs j on j.tenant_id = t.tenant_id and j.job_type_id = t.id
    left join job_sla_instances s on s.tenant_id = j.tenant_id and s.job_id = j.id
    group by t.id, t.name, p.period, p.start order by p.start desc, t.name limit 40`.execute(tx);
  for (const r of rows) {
    add('metric', targetId, `${r.type}, ${r.period}`, {
      jobType: r.type, period: r.period, jobsCreated: Number(r.created), jobsCompleted: Number(r.completed), jobsCancelled: Number(r.cancelled),
      jobsWithException: Number(r.exceptions), jobsLateBySla: Number(r.late),
    });
  }
  return items.length ? { today, items, targetVersion: null } : null;
}
