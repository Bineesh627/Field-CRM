/** Proposals from fixed rules. No model and no data leaves the server, so they need no agreement. */
import { sql } from 'kysely';
import type { Tx } from '../../kernel/database/database.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { type ClockTerms, usedPercent } from '../sla/clock.js';
import { KINDS } from './kinds.js';

export const RULE_VERSION = '2026-12-23.1';
export const SLA_RISK_PERCENT = 75;
export const QUIET_LEAD_DAYS = 3;
const REPEAT_AFTER_DAYS = 7;
const LIMIT = 100;
const SYSTEM: RequestMeta = { requestId: 'worker', ip: null, userAgent: null };

const until = (now: Date, hours: number) => new Date(now.getTime() + hours * 3_600_000);

/** Jobs that have used most of the time promised for them and have not been met yet. */
export async function proposeSlaRisks(tx: Tx, tenantId: string, now: Date): Promise<number> {
  const running = await tx.selectFrom('job_sla_instances as c')
    .innerJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'c.tenant_id').onRef('j.id', '=', 'c.job_id'))
    .select(['c.id', 'c.job_id', 'c.snapshot', 'c.started_at', 'c.response_due_at', 'c.resolution_due_at', 'c.first_response_at', 'j.number', 'j.version'])
    .where('c.status', '=', 'active').where('c.resolution_due_at', '>', now)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('ai_suggestions as a').select('a.id').whereRef('a.target_id', '=', 'c.job_id')
      .where('a.kind', '=', 'sla_risk').where('a.status', '=', 'proposed'))))
    .orderBy('c.resolution_due_at').limit(LIMIT).execute();
  let made = 0;
  for (const c of running) {
    const terms = c.snapshot as ClockTerms;
    const target = c.first_response_at || c.response_due_at <= now ? 'resolution' as const : 'response' as const;
    const dueAt = target === 'response' ? c.response_due_at : c.resolution_due_at;
    const minutes = target === 'response' ? terms.responseMinutes : terms.resolutionMinutes;
    const used = Math.floor(usedPercent(c.started_at, dueAt, minutes, now, terms.calendar));
    if (used < SLA_RISK_PERCENT) continue;
    // Said once for each target and due time, whatever became of it.
    const said = await tx.selectFrom('ai_suggestions').select('id').where('kind', '=', 'sla_risk').where('target_id', '=', c.job_id)
      .where(sql<string>`payload->>'target'`, '=', target).where(sql<string>`payload->>'dueAt'`, '=', dueAt.toISOString()).executeTakeFirst();
    if (said) continue;
    const expires = Math.min(until(now, KINDS.sla_risk.hours).getTime(), dueAt.getTime());
    made += await propose(tx, {
      tenant_id: tenantId, kind: 'sla_risk', payload: JSON.stringify({ target, dueAt: dueAt.toISOString(), usedPercent: used }),
      // How sure the rule is of a miss is how much of the time has gone.
      confidence: Math.min(used, 99) / 100, source_refs: JSON.stringify([{ entity: 'sla', id: c.id, label: `#${c.number}` }]),
      target_entity: 'job', target_id: c.job_id, target_version: c.version, expires_at: new Date(expires),
    });
  }
  return made;
}

/** Open leads with no follow-up planned that nobody has touched for days. */
export async function proposeFollowUps(tx: Tx, tenantId: string, now: Date): Promise<number> {
  const quietSince = new Date(now.getTime() - QUIET_LEAD_DAYS * 86_400_000);
  const { today } = await tx.selectFrom('tenants').select(sql<string>`(${now}::timestamptz at time zone timezone)::date::text`.as('today'))
    .where('id', '=', tenantId).executeTakeFirstOrThrow();
  const leads = await tx.selectFrom('leads as l').select(['l.id', 'l.version', 'l.service'])
    .where('l.status', 'in', ['new', 'called', 'follow_up']).where('l.next_follow_up_at', 'is', null).where('l.created_at', '<', quietSince)
    .where((eb) => eb.not(eb.exists(eb.selectFrom('lead_activities as a').select('a.id').whereRef('a.lead_id', '=', 'l.id').where('a.occurred_at', '>=', quietSince))))
    .where((eb) => eb.not(eb.exists(eb.selectFrom('ai_suggestions as s').select('s.id').whereRef('s.target_id', '=', 'l.id').where('s.kind', '=', 'follow_up')
      .where('s.created_at', '>', new Date(now.getTime() - REPEAT_AFTER_DAYS * 86_400_000)))))
    .orderBy('l.created_at').limit(LIMIT).execute();
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  let made = 0;
  for (const lead of leads) {
    made += await propose(tx, {
      tenant_id: tenantId, kind: 'follow_up',
      payload: JSON.stringify({ on: tomorrow, reason: `No contact for ${QUIET_LEAD_DAYS} days and no follow-up planned.` }),
      confidence: 1, source_refs: JSON.stringify([{ entity: 'lead', id: lead.id, label: lead.service ?? '' }]),
      target_entity: 'lead', target_id: lead.id, target_version: lead.version, expires_at: until(now, KINDS.follow_up.hours),
    });
  }
  return made;
}

/** Proposals nobody decided on in time. They can no longer be accepted even before this runs. */
export async function expireSuggestions(tx: Tx, tenantId: string, now: Date): Promise<number> {
  const rows = await tx.updateTable('ai_suggestions').set({ status: 'expired' }).where('status', '=', 'proposed').where('expires_at', '<=', now)
    .returning(['id', 'kind']).execute();
  const audit = new AuditService();
  for (const row of rows) {
    await audit.record(tx, tenantId, {
      actor: { type: 'system' }, action: 'ai_suggestion.expired', entity: 'ai_suggestion', entityId: row.id, changes: { kind: row.kind },
    }, SYSTEM);
  }
  return rows.length;
}

async function propose(tx: Tx, values: {
  tenant_id: string; kind: 'sla_risk' | 'follow_up'; payload: string; confidence: number; source_refs: string; target_entity: 'job' | 'lead';
  target_id: string; target_version: number; expires_at: Date;
}): Promise<number> {
  const row = await tx.insertInto('ai_suggestions').values({ ...values, source_type: 'rules', prompt_version: RULE_VERSION })
    .onConflict((oc) => oc.columns(['tenant_id', 'kind', 'target_id']).where('status', '=', 'proposed').where('source_type', '=', 'rules').doNothing())
    .returning('id').executeTakeFirst();
  return row ? 1 : 0;
}
