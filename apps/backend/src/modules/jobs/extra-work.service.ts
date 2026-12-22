import { Injectable } from '@nestjs/common';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedJobIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { DecideExtraWorkDto, ExtraWorkDto } from './dto.js';
import { assertOpen, findJob, recordEvent, supersedeSignature, touchJob } from './job-core.js';

@Injectable()
export class ExtraWorkService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx, staff: Principal, jobId: string) {
    await findJob(tx, staff, jobId, 'extra_work.view');
    const rows = await tx.selectFrom('extra_work').selectAll().where('job_id', '=', jobId)
      .orderBy('created_at').orderBy('id').execute();
    return rows.map(view);
  }

  async request(tx: Tx, staff: Principal, jobId: string, dto: ExtraWorkDto) {
    const job = await findJob(tx, staff, jobId, 'extra_work.request', true);
    assertOpen(job);
    return this.add(tx, staff, jobId, dto);
  }

  /** Callers hold the job's row lock and have checked that it may still take requests. */
  async add(tx: Tx, staff: Pick<Principal, 'tenantId' | 'userId'>, jobId: string, dto: ExtraWorkDto) {
    const tenant = await tx.selectFrom('tenants').select('currency_decimals')
      .where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    if ((dto.amount.split('.')[1]?.length ?? 0) > tenant.currency_decimals) {
      throw invalid(`This currency has ${tenant.currency_decimals} decimal places.`);
    }
    const row = await tx.insertInto('extra_work')
      .values({
        tenant_id: staff.tenantId,
        job_id: jobId,
        description: dto.description.trim(),
        amount: dto.amount,
        requested_by: staff.userId,
        decided_by: null,
        decided_at: null,
        decided_via: null,
        decision_note: null,
      })
      .returningAll().executeTakeFirstOrThrow();
    await recordEvent(tx, staff, jobId, 'extra_work_requested', { extraWorkId: row.id, amount: row.amount });
    return view(row);
  }

  async decide(
    tx: Tx, staff: Principal, id: string, decision: 'approved' | 'rejected', dto: DecideExtraWorkDto,
    meta: RequestMeta,
  ) {
    const limited = limitedTo(staff, 'extra_work.approve');
    let query = tx.selectFrom('extra_work').selectAll().where('id', '=', id);
    if (limited) query = query.where('job_id', 'in', assignedJobIds(tx, limited));
    const current = await query.forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    if (current.status !== 'pending') {
      throw new AppError(409, 'ALREADY_DECIDED', 'This request has already been decided.');
    }
    // Nobody approves their own request, except an administrator, and that is recorded.
    const own = current.requested_by === staff.userId;
    if (decision === 'approved' && own && !staff.roles.includes('tenant_admin')) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Someone else has to approve your request.');
    }
    const row = await tx.updateTable('extra_work')
      .set({
        status: decision,
        decided_by: staff.userId,
        decided_at: new Date(),
        decided_via: 'staff',
        decided_by_customer: null,
        decision_note: dto.note?.trim() ?? null,
      })
      .where('id', '=', id)
      .returningAll().executeTakeFirstOrThrow();
    let signatureEnded = false;
    if (decision === 'approved') {
      // The price changed: a new job version, so a phone still showing the old one cannot sign it.
      await touchJob(tx, staff, row.job_id);
      signatureEnded = await supersedeSignature(tx, row.job_id);
    }
    await recordEvent(tx, staff, row.job_id, 'extra_work_decided', {
      extraWorkId: id, decision, ...(signatureEnded ? { signatureSuperseded: true } : {}),
    });
    await this.audit.byStaff(tx, staff, `extra_work.${decision}`, 'extra_work', id, meta,
      own ? { selfApproval: true } : {});
    return view(row);
  }

  /**
   * The customer's own decision, through the portal, on extra work for one of their own jobs.
   * Staff may decide the same request; whoever is first wins. Every query names the tenant and
   * the customer of the session, so another customer's request is simply not found.
   */
  async decideAsCustomer(
    tx: Tx,
    who: { tenantId: string; customerId: string; linkId: string },
    id: string,
    decision: 'approved' | 'rejected',
    dto: DecideExtraWorkDto,
    meta: RequestMeta,
  ) {
    const current = await tx.selectFrom('extra_work')
      .innerJoin('jobs', (join) => join
        .onRef('jobs.tenant_id', '=', 'extra_work.tenant_id')
        .onRef('jobs.id', '=', 'extra_work.job_id'))
      .innerJoin('workflow_statuses', (join) => join
        .onRef('workflow_statuses.tenant_id', '=', 'jobs.tenant_id')
        .onRef('workflow_statuses.id', '=', 'jobs.status_id'))
      .select(['extra_work.status', 'extra_work.version', 'extra_work.job_id', 'workflow_statuses.category'])
      .where('extra_work.tenant_id', '=', who.tenantId)
      .where('jobs.customer_id', '=', who.customerId)
      .where('extra_work.id', '=', id)
      .forUpdate(['extra_work', 'jobs'])
      .executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    if (current.status !== 'pending') {
      throw new AppError(409, 'ALREADY_DECIDED', 'This request has already been decided.');
    }
    if (current.category === 'cancelled') {
      throw new AppError(409, 'JOB_CANCELLED', 'This job is cancelled.');
    }
    const row = await tx.updateTable('extra_work')
      .set({
        status: decision,
        decided_by: null,
        decided_by_customer: who.customerId,
        decided_at: new Date(),
        decided_via: 'portal',
        decision_note: dto.note?.trim() ?? null,
      })
      .where('tenant_id', '=', who.tenantId)
      .where('id', '=', id)
      .returningAll().executeTakeFirstOrThrow();
    let signatureEnded = false;
    if (decision === 'approved') {
      // As for a staff approval: a new job version, so the old price cannot still be signed.
      await tx.updateTable('jobs').set({ updated_by: null })
        .where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId)
        .where('id', '=', row.job_id).execute();
      signatureEnded = await supersedeSignature(tx, row.job_id);
    }
    await recordEvent(tx, { tenantId: who.tenantId, userId: null }, row.job_id, 'extra_work_decided', {
      extraWorkId: id, decision, by: 'customer', ...(signatureEnded ? { signatureSuperseded: true } : {}),
    });
    // The amount is kept with the decision: it is what the customer agreed to.
    await this.audit.record(tx, who.tenantId, {
      actor: { type: 'customer', customerId: who.customerId },
      action: `extra_work.${decision}`,
      entity: 'extra_work',
      entityId: id,
      changes: { amount: row.amount, jobId: row.job_id, linkId: who.linkId },
    }, meta);
    return view(row);
  }
}

function view(row: {
  id: string; job_id: string; description: string; amount: string; status: string;
  requested_by: string; decided_by: string | null; decided_at: Date | null;
  decided_via: string | null; decision_note: string | null; version: number;
}) {
  return {
    id: row.id, jobId: row.job_id, description: row.description, amount: row.amount,
    status: row.status, requestedBy: row.requested_by, decidedBy: row.decided_by, decidedVia: row.decided_via,
    decidedAt: row.decided_at?.toISOString() ?? null, decisionNote: row.decision_note,
    version: row.version,
  };
}
