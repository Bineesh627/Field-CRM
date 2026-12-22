/**
 * Asking for suggestions and deciding on them. Accepting is one transaction by a signed-in person:
 * the proposal is locked, must still be open, in time and about the record as it is now, the
 * person needs the right to do the same by hand, and the change goes through the ordinary service.
 */
import { Injectable } from '@nestjs/common';
import type { AiRun, AiSettings, Page, SourceRef, Suggestion, SuggestionPayloads } from '@core-field/shared-types';
import { type RequestableKind, type SuggestionKind, type SuggestionTarget, TARGET_OF } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, invalid, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { LeadsService } from '../crm/leads.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { MessagesService } from '../whatsapp/messages.service.js';
import type { AcceptDto, AiRequestDto, AiSettingsDto, RejectDto, RunQuery, SuggestionQuery } from './dto.js';
import { mayAccept, mayReview, reviewable } from './kinds.js';

type Row = Awaited<ReturnType<SuggestionsService['lock']>>;

/** Thrown to undo everything, then written down on its own: the proposal can no longer be accepted. */
class TooLate extends AppError {
  constructor(readonly becomes: 'stale' | 'expired') {
    super(409, becomes === 'stale' ? 'SUGGESTION_STALE' : 'SUGGESTION_EXPIRED',
      becomes === 'stale' ? 'The record has changed since this was suggested.' : 'This suggestion is too old to accept.');
  }
}

@Injectable()
export class SuggestionsService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly leads: LeadsService,
    private readonly customers: CustomersService,
    private readonly messages: MessagesService,
  ) {}

  async settings(tx: Tx, tenantId: string): Promise<AiSettings> {
    const row = await tx.selectFrom('ai_settings as s')
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 's.tenant_id').onRef('u.id', '=', 's.changed_by'))
      .select(['s.enabled', 's.daily_limit', 's.changed_at', 'u.name']).executeTakeFirst();
    return {
      enabled: row?.enabled ?? false, dailyLimit: row?.daily_limit ?? 100, usedToday: await this.usedToday(tx, tenantId),
      changedBy: row?.name ?? null, changedAt: row?.changed_at.toISOString() ?? null,
    };
  }

  /** Turning it on is the company's agreement to send redacted text to the model. */
  async configure(tx: Tx, staff: Principal, dto: AiSettingsDto, meta: RequestMeta): Promise<AiSettings> {
    const values = { enabled: dto.enabled, daily_limit: dto.dailyLimit, changed_by: staff.userId, changed_at: new Date() };
    await tx.insertInto('ai_settings').values({ tenant_id: staff.tenantId, ...values })
      .onConflict((oc) => oc.column('tenant_id').doUpdateSet(values)).execute();
    await this.audit.byStaff(tx, staff, 'ai_settings.updated', 'ai_settings', staff.tenantId, meta, { ...dto });
    return this.settings(tx, staff.tenantId);
  }

  async request(tx: Tx, staff: Principal, dto: AiRequestDto, meta: RequestMeta): Promise<AiRun> {
    if (!mayReview(staff, dto.kind)) throw forbidden();
    const entity = TARGET_OF[dto.kind];
    if ((entity === 'tenant') === (dto.targetId !== undefined)) throw invalid('Name the record this is about.', { fields: ['targetId'] });
    const targetId = dto.targetId ?? staff.tenantId;
    // The lock makes requests at the same moment count one after another.
    const settings = await tx.selectFrom('ai_settings').selectAll().forUpdate().executeTakeFirst();
    if (!settings?.enabled) throw new AppError(409, 'AI_DISABLED', 'An administrator has not turned AI suggestions on.');
    if (await this.usedToday(tx, staff.tenantId) >= settings.daily_limit) {
      throw new AppError(429, 'AI_LIMIT_REACHED', 'Today’s limit for AI requests has been reached.');
    }
    await this.requireTarget(tx, dto.kind, entity, targetId);
    const row = await tx.insertInto('ai_runs').values({
      tenant_id: staff.tenantId, kind: dto.kind, target_entity: entity, target_id: targetId, instructions: dto.instructions?.trim() ?? null,
      requested_by: staff.userId,
    }).onConflict((oc) => oc.columns(['tenant_id', 'kind', 'target_id']).where('status', '=', 'queued').doNothing()).returning('id').executeTakeFirst();
    if (!row) throw new AppError(409, 'ALREADY_ASKED', 'This has been asked for already and is being prepared.');
    await addToOutbox(tx, staff.tenantId, 'ai.requested', { runId: row.id });
    await this.audit.byStaff(tx, staff, 'ai.requested', 'ai_run', row.id, meta, { kind: dto.kind, targetId });
    return (await this.runs(tx, staff, { limit: 1 }, row.id)).items[0]!;
  }

  async runs(tx: Tx, staff: Principal, query: RunQuery, only?: string): Promise<Page<AiRun>> {
    const kinds = reviewable(staff).filter((k): k is RequestableKind => k !== 'sla_risk');
    if (!kinds.length) throw forbidden();
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('ai_runs as r')
      .leftJoin('ai_suggestions as s', (join) => join.onRef('s.tenant_id', '=', 'r.tenant_id').onRef('s.run_id', '=', 'r.id'))
      .select(['r.id', 'r.kind', 'r.status', 'r.error_code', 'r.created_at', 's.id as suggestion_id'])
      .where('r.kind', 'in', kinds).orderBy('r.created_at', 'desc').orderBy('r.id').offset(offset).limit(fetch);
    if (query.targetId) select = select.where('r.target_id', '=', query.targetId);
    if (only) select = select.where('r.id', '=', only);
    return toPage((await select.execute()).map((r) => ({
      id: r.id, kind: r.kind, status: r.status, errorCode: r.error_code, suggestionId: r.suggestion_id, createdAt: r.created_at.toISOString(),
    })), query);
  }

  async list(tx: Tx, staff: Principal, query: SuggestionQuery): Promise<Page<Suggestion>> {
    const kinds = reviewable(staff);
    if (!kinds.length) throw forbidden();
    const { offset, fetch } = pageBounds(query);
    let select = this.query(tx).where('s.kind', 'in', kinds).offset(offset).limit(fetch);
    select = query.status === 'proposed'
      ? select.where('s.expires_at', '>', new Date()).orderBy('s.confidence', 'desc').orderBy('s.id')
      : select.orderBy('s.created_at', 'desc').orderBy('s.id');
    if (query.status) select = select.where('s.status', '=', query.status);
    if (query.kind) select = select.where('s.kind', '=', query.kind);
    if (query.targetId) select = select.where('s.target_id', '=', query.targetId);
    return toPage((await select.execute()).map((r) => view(r, staff)), query);
  }

  async accept(tx: Tx, staff: Principal, id: string, dto: AcceptDto, meta: RequestMeta): Promise<Suggestion> {
    const row = await this.lock(tx, id);
    if (!mayReview(staff, row.kind)) throw notFound();
    if (!mayAccept(staff, row.kind)) throw forbidden();
    this.assertOpen(row);
    if (row.expires_at <= new Date()) throw new TooLate('expired');
    if (dto.body !== undefined && row.kind !== 'message_draft') throw invalid('Only a message can be changed before it is accepted.');
    if (row.target_version !== null && await this.currentVersion(tx, row.target_entity, row.target_id) !== row.target_version) throw new TooLate('stale');

    const source = { kind: row.kind, source: row.source_type, model: row.model, version: row.prompt_version, confidence: row.confidence, targetId: row.target_id };
    await this.audit.byStaff(tx, staff, 'ai_suggestion.approved', 'ai_suggestion', id, meta, { ...source, edited: dto.body !== undefined });
    const result = await this.apply(tx, staff, row, dto, meta);
    const now = new Date();
    await tx.updateTable('ai_suggestions')
      .set({ status: 'accepted', reviewed_by: staff.userId, reviewed_at: now, applied_at: now, result: JSON.stringify(result) }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'ai_suggestion.executed', 'ai_suggestion', id, meta, { kind: row.kind, result });
    return this.get(tx, staff, id);
  }

  async reject(tx: Tx, staff: Principal, id: string, dto: RejectDto, meta: RequestMeta): Promise<Suggestion> {
    const row = await this.lock(tx, id);
    if (!mayReview(staff, row.kind)) throw notFound();
    this.assertOpen(row);
    await tx.updateTable('ai_suggestions').set({ status: 'rejected', reviewed_by: staff.userId, reviewed_at: new Date(), review_note: dto.note?.trim() ?? null })
      .where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'ai_suggestion.rejected', 'ai_suggestion', id, meta, { kind: row.kind, targetId: row.target_id, note: dto.note?.trim() ?? null });
    return this.get(tx, staff, id);
  }

  /** Runs a decision; if it came too late, that is kept although the decision itself is undone. */
  async settle<T>(staff: Principal, id: string, meta: RequestMeta, decision: () => Promise<T>): Promise<T> {
    try {
      return await decision();
    } catch (error) {
      if (error instanceof TooLate) {
        await this.db.withTenant(staff.tenantId, async (tx) => {
          const row = await this.lock(tx, id);
          if (row.status !== 'proposed') return;
          await tx.updateTable('ai_suggestions').set({ status: error.becomes }).where('id', '=', id).execute();
          await this.audit.byStaff(tx, staff, `ai_suggestion.${error.becomes}`, 'ai_suggestion', id, meta, { kind: row.kind, targetId: row.target_id });
        });
      }
      throw error;
    }
  }

  /** The complete list of effects. Each is something the person could have done by hand. */
  private async apply(tx: Tx, staff: Principal, row: Row, dto: AcceptDto, meta: RequestMeta): Promise<Record<string, unknown>> {
    const as = <K extends SuggestionKind>() => row.payload as SuggestionPayloads[K];
    const version = row.target_version!;
    switch (row.kind) {
      case 'lead_score': {
        const { score, reasons } = as<'lead_score'>();
        await this.leads.setScore(tx, staff, row.target_id, version, score, reasons.join(' '));
        return { leadId: row.target_id, score };
      }
      case 'lead_summary': {
        const { id } = await this.leads.addActivity(tx, staff, row.target_id, { type: 'note_added', note: as<'lead_summary'>().summary });
        return { leadId: row.target_id, activityId: id };
      }
      case 'follow_up': {
        const { on } = as<'follow_up'>();
        const { at } = (await sql<{ at: Date }>`select (${on}::date + time '09:00') at time zone timezone as at from tenants where id = ${staff.tenantId}`.execute(tx)).rows[0]!;
        if (at <= new Date()) throw new TooLate('expired');
        await this.leads.followUp(tx, staff, row.target_id, { version, at: at.toISOString() });
        return { leadId: row.target_id, followUpAt: at.toISOString() };
      }
      case 'service_recommendation': {
        const { service, reason } = as<'service_recommendation'>();
        const customer = await this.customers.require(tx, row.target_id);
        const lead = await this.leads.create(tx, staff, {
          name: customer.name, ...(customer.phone ? { phone: customer.phone } : {}), ...(customer.email ? { email: customer.email } : {}),
          service, notes: reason, source: 'AI suggestion',
        });
        return { leadId: lead.id };
      }
      case 'message_draft': {
        const sent = await this.messages.send(tx, staff, { customerId: row.target_id, text: dto.body?.trim() ?? as<'message_draft'>().body }, meta, { suggestionId: row.id });
        return { messageId: sent.id };
      }
      // Read and agreed to. Nothing on the job or in the company changes.
      case 'job_summary': case 'sla_risk': case 'operational_insight':
        return { acknowledged: true };
    }
  }

  private assertOpen(row: Row): void {
    if (row.status !== 'proposed') throw new AppError(409, 'ALREADY_DECIDED', 'This has already been decided.', { status: row.status });
  }

  /** Locks the record as well, so it cannot change between this look and the change. */
  private async currentVersion(tx: Tx, entity: SuggestionTarget, id: string): Promise<number | null> {
    const table = { lead: 'leads', job: 'jobs', customer: 'customers' } as const;
    if (entity === 'tenant') return null;
    return (await tx.selectFrom(table[entity]).select('version').where('id', '=', id).forUpdate().executeTakeFirst())?.version ?? null;
  }

  private async requireTarget(tx: Tx, kind: RequestableKind, entity: SuggestionTarget, id: string): Promise<void> {
    if (entity === 'customer') await this.customers.require(tx, id);
    if (entity === 'job' && !(await tx.selectFrom('jobs').select('id').where('id', '=', id).executeTakeFirst())) throw notFound();
    if (entity === 'lead') {
      const lead = await this.leads.get(tx, id);
      if (lead.status === 'converted' || (lead.status === 'lost' && kind !== 'lead_summary')) {
        throw new AppError(409, 'LEAD_CLOSED', 'This lead is already closed.');
      }
    }
  }

  private async usedToday(tx: Tx, tenantId: string): Promise<number> {
    const row = await tx.selectFrom('ai_runs as r').innerJoin('tenants as t', 't.id', 'r.tenant_id').select((eb) => eb.fn.countAll<string>().as('n'))
      .where('t.id', '=', tenantId)
      .where(sql<boolean>`r.created_at >= date_trunc('day', now() at time zone t.timezone) at time zone t.timezone`).executeTakeFirstOrThrow();
    return Number(row.n);
  }

  private async get(tx: Tx, staff: Principal, id: string): Promise<Suggestion> {
    return view(await this.query(tx).where('s.id', '=', id).executeTakeFirstOrThrow(), staff);
  }

  private query(tx: Tx) {
    return tx.selectFrom('ai_suggestions as s')
      .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 's.tenant_id').onRef('u.id', '=', 's.reviewed_by'))
      .selectAll('s').select('u.name as reviewer')
      .select(sql<string | null>`case s.target_entity
        when 'lead' then (select l.name from leads l where l.tenant_id = s.tenant_id and l.id = s.target_id)
        when 'customer' then (select c.name from customers c where c.tenant_id = s.tenant_id and c.id = s.target_id)
        when 'job' then (select '#' || j.number || ' ' || c.name from jobs j join customers c on c.tenant_id = j.tenant_id and c.id = j.customer_id
          where j.tenant_id = s.tenant_id and j.id = s.target_id) end`.as('target_name'));
  }

  private async lock(tx: Tx, id: string) {
    const row = await tx.selectFrom('ai_suggestions').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }
}

const view = (r: Awaited<ReturnType<ReturnType<SuggestionsService['query']>['executeTakeFirstOrThrow']>>, staff: Principal): Suggestion => ({
  id: r.id, kind: r.kind, payload: r.payload, confidence: Number(r.confidence), source: r.source_type, model: r.model, promptVersion: r.prompt_version,
  sourceRefs: r.source_refs as SourceRef[], targetEntity: r.target_entity, targetId: r.target_id, targetName: r.target_name,
  // Too old is too old, even in the minutes before the worker says so.
  status: r.status === 'proposed' && r.expires_at <= new Date() ? 'expired' : r.status,
  reviewedBy: r.reviewer, reviewedAt: r.reviewed_at?.toISOString() ?? null, reviewNote: r.review_note, result: r.result as Record<string, unknown> | null,
  expiresAt: r.expires_at.toISOString(), createdAt: r.created_at.toISOString(),
  canAccept: r.status === 'proposed' && r.expires_at > new Date() && mayAccept(staff, r.kind),
}) as Suggestion;
