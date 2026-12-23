import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateWorkflowDto, StatusDto, TransitionDto, UpdateWorkflowDto } from './dto.js';

@Injectable()
export class WorkflowsService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx) {
    const workflows = await tx.selectFrom('workflows').select(['id', 'name', 'version']).orderBy('name').execute();
    return Promise.all(workflows.map((workflow) => this.describe(tx, workflow)));
  }

  async get(tx: Tx, id: string) {
    const workflow = await tx.selectFrom('workflows').select(['id', 'name', 'version'])
      .where('id', '=', id).executeTakeFirst();
    if (!workflow) throw notFound();
    return this.describe(tx, workflow);
  }

  private async describe(tx: Tx, workflow: { id: string; name: string; version: number }) {
    const statuses = await tx.selectFrom('workflow_statuses')
      .select(['id', 'label', 'category', 'position', 'active'])
      .where('workflow_id', '=', workflow.id).orderBy('position').execute();
    const transitions = await tx.selectFrom('workflow_transitions')
      .select(['from_status_id', 'to_status_id', 'permission', 'requires_reason', 'required_fields'])
      .where('workflow_id', '=', workflow.id).where('active', '=', true)
      .orderBy('from_status_id').orderBy('to_status_id').execute();
    return {
      ...workflow,
      statuses,
      transitions: transitions.map((t) => ({
        fromStatusId: t.from_status_id,
        toStatusId: t.to_status_id,
        permission: t.permission,
        requiresReason: t.requires_reason,
        requiredFields: t.required_fields,
      })),
    };
  }

  async create(tx: Tx, staff: Principal, dto: CreateWorkflowDto, meta: RequestMeta) {
    check(dto.statuses, dto.transitions);
    if (dto.statuses.some((s) => s.id)) throw invalid('A new workflow cannot reuse existing statuses.');
    const { id } = await tx.insertInto('workflows')
      .values({ tenant_id: staff.tenantId, name: dto.name.trim() })
      .returning('id').executeTakeFirstOrThrow();
    const ids = await this.writeStatuses(tx, staff.tenantId, id, dto.statuses);
    if (dto.transitions) await this.writeTransitions(tx, staff.tenantId, id, dto.statuses, ids, dto.transitions);
    else await sql`select seed_default_transitions(${id}::uuid)`.execute(tx);
    await this.audit.byStaff(tx, staff, 'workflow.created', 'workflow', id, meta);
    return this.get(tx, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateWorkflowDto, meta: RequestMeta) {
    check(dto.statuses, dto.transitions);
    const current = await tx.selectFrom('workflows').select('version').where('id', '=', id)
      .forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);

    const existing = await tx.selectFrom('workflow_statuses').select(['id', 'category', 'active'])
      .where('workflow_id', '=', id).execute();
    const given = new Map(dto.statuses.filter((s) => s.id).map((s) => [s.id!, s]));
    if (existing.some((s) => !given.has(s.id)) || given.size !== existing.length) {
      throw invalid('List every existing status once. Retire one with active: false.');
    }
    for (const status of existing) {
      const next = given.get(status.id)!;
      if (next.category !== status.category) {
        throw new AppError(409, 'STATUS_CATEGORY_FIXED', 'A status category cannot change.');
      }
      if (status.active && next.active === false) await this.assertUnused(tx, status.id);
    }

    await tx.updateTable('workflows').set({ name: dto.name.trim() }).where('id', '=', id).execute();
    const ids = await this.writeStatuses(tx, staff.tenantId, id, dto.statuses);
    if (dto.transitions) {
      await this.writeTransitions(tx, staff.tenantId, id, dto.statuses, ids, dto.transitions);
    }
    await this.audit.byStaff(tx, staff, 'workflow.updated', 'workflow', id, meta);
    return this.get(tx, id);
  }

  /** A status still holding an unfinished job cannot be retired. */
  private async assertUnused(tx: Tx, statusId: string): Promise<void> {
    const job = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses', 'workflow_statuses.id', 'jobs.status_id')
      .select('jobs.id')
      .where('jobs.status_id', '=', statusId)
      .where('workflow_statuses.category', 'not in', ['done', 'cancelled'])
      .limit(1).executeTakeFirst();
    if (job) throw new AppError(409, 'STATUS_IN_USE', 'Unfinished jobs are in this status.');
  }

  private async writeStatuses(tx: Tx, tenantId: string, workflowId: string, statuses: StatusDto[]) {
    const ids = new Map<string, string>();
    // Positions are checked at commit, so reordering cannot collide halfway.
    for (const [index, status] of statuses.entries()) {
      const values = { label: status.label.trim(), position: index + 1, active: status.active ?? true };
      if (status.id) {
        await tx.updateTable('workflow_statuses').set(values).where('id', '=', status.id).execute();
        ids.set(status.ref, status.id);
      } else {
        const row = await tx.insertInto('workflow_statuses')
          .values({ tenant_id: tenantId, workflow_id: workflowId, category: status.category, ...values })
          .returning('id').executeTakeFirstOrThrow();
        ids.set(status.ref, row.id);
      }
    }
    return ids;
  }

  private async writeTransitions(
    tx: Tx, tenantId: string, workflowId: string, statuses: StatusDto[], ids: Map<string, string>,
    transitions: TransitionDto[],
  ): Promise<void> {
    await tx.updateTable('workflow_transitions').set({ active: false })
      .where('workflow_id', '=', workflowId).execute();
    const category = new Map(statuses.map((s) => [s.ref, s.category]));
    for (const transition of transitions) {
      const cancels = category.get(transition.to) === 'cancelled';
      const values = {
        permission: transition.permission ?? (cancels ? 'job.edit' : 'job.transition'),
        // A cancelled job must always say why.
        requires_reason: cancels || (transition.requiresReason ?? false),
        required_fields: transition.requiredFields ?? [],
        active: true,
      };
      await tx.insertInto('workflow_transitions')
        .values({
          tenant_id: tenantId,
          workflow_id: workflowId,
          from_status_id: ids.get(transition.from)!,
          to_status_id: ids.get(transition.to)!,
          ...values,
        })
        .onConflict((oc) =>
          oc.columns(['tenant_id', 'workflow_id', 'from_status_id', 'to_status_id']).doUpdateSet(values),
        )
        .execute();
    }
  }
}

/** Rules a workflow must satisfy before anything is written. */
function check(statuses: StatusDto[], transitions: TransitionDto[] | undefined): void {
  const refs = new Map(statuses.map((s) => [s.ref, s]));
  if (refs.size !== statuses.length) throw invalid('Each status needs its own ref.');
  const labels = new Set(statuses.map((s) => s.label.trim().toLowerCase()));
  if (labels.size !== statuses.length) throw invalid('Status labels must be different.');
  for (const category of ['pending', 'done', 'cancelled']) {
    if (!statuses.some((s) => s.category === category && s.active !== false)) {
      throw invalid(`A workflow needs an active ${category} status.`);
    }
  }
  const pairs = new Set<string>();
  for (const { from, to } of transitions ?? []) {
    const source = refs.get(from);
    const target = refs.get(to);
    if (!source || !target || from === to) throw invalid('A transition points to an unknown status.');
    if (source.active === false || target.active === false) {
      throw invalid('A transition cannot use a retired status.');
    }
    if (source.category === 'done' || source.category === 'cancelled') {
      throw invalid('A finished job moves only by being reopened.');
    }
    if (pairs.has(`${from}>${to}`)) throw invalid('A transition is listed twice.');
    pairs.add(`${from}>${to}`);
  }
}
