import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { lockPerson } from '../../kernel/database/person-lock.js';
import { AppError, forbidden, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { UsersService } from '../users/users.service.js';
import type { LeaveDecisionDto, LeaveQuery, RequestLeaveDto } from './dto.js';
import { leaveView } from './views.js';

@Injectable()
export class LeaveService {
  constructor(
    private readonly audit: AuditService,
    private readonly users: UsersService,
  ) {}

  /** Approvers see everyone's; others see their own. */
  async list(tx: Tx, staff: Principal, query: LeaveQuery) {
    const { offset, fetch } = pageBounds(query);
    const only = staff.permissions['staff.leave.approve'] === 'all' ? query.userId : staff.userId;
    let select = tx.selectFrom('staff_leave').selectAll()
      .orderBy('starts_at', 'desc').orderBy('id').offset(offset).limit(fetch);
    if (only) select = select.where('user_id', '=', only);
    if (query.status) select = select.where('status', '=', query.status);
    return toPage((await select.execute()).map(leaveView), query);
  }

  async request(tx: Tx, staff: Principal, dto: RequestLeaveDto, meta: RequestMeta) {
    const userId = dto.userId ?? staff.userId;
    if (userId !== staff.userId) {
      if (staff.permissions['staff.leave.request'] !== 'all') throw forbidden();
      await this.users.requireWithPermission(tx, userId, 'staff.leave.request');
    }
    const start = new Date(dto.startsAt);
    const end = new Date(dto.endsAt);
    if (end <= start) throw invalid('The end must be after the start.');
    const row = await tx.insertInto('staff_leave')
      .values({
        tenant_id: staff.tenantId, user_id: userId, starts_at: start, ends_at: end,
        leave_type: dto.type, note: dto.note?.trim() ?? null, approved_by: null, decided_at: null,
      })
      .returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'leave.requested', 'leave', row.id, meta, { userId });
    return leaveView(row);
  }

  async decide(
    tx: Tx, staff: Principal, id: string, decision: 'approved' | 'rejected', dto: LeaveDecisionDto, meta: RequestMeta,
  ) {
    const current = await this.lock(tx, id, dto.version);
    if (current.status !== 'pending') {
      throw new AppError(409, 'ALREADY_DECIDED', 'This request has already been decided.');
    }
    // As with extra work: nobody approves their own request, except an administrator.
    const own = current.user_id === staff.userId;
    if (decision === 'approved' && own && !staff.roles.includes('tenant_admin')) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Someone else has to approve your request.');
    }
    if (decision === 'approved') {
      await lockPerson(tx, staff.tenantId, current.user_id);
      await this.assertNotBooked(tx, current.user_id, current.starts_at, current.ends_at);
    }
    return this.close(tx, staff, id, decision, meta, own && decision === 'approved' ? { selfApproval: true } : {});
  }

  /** The person withdraws a request still waiting; an approver may also cancel approved leave. */
  async cancel(tx: Tx, staff: Principal, id: string, dto: LeaveDecisionDto, meta: RequestMeta) {
    const current = await this.lock(tx, id, dto.version);
    const approver = staff.permissions['staff.leave.approve'] === 'all';
    if (!approver && current.user_id !== staff.userId) throw notFound();
    if (current.status !== 'pending' && !(approver && current.status === 'approved')) {
      throw new AppError(409, 'ALREADY_DECIDED', 'This request has already been decided.');
    }
    return this.close(tx, staff, id, 'cancelled', meta, {});
  }

  private async lock(tx: Tx, id: string, version: number) {
    const row = await tx.selectFrom('staff_leave').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.version !== version) throw versionConflict(row.version);
    return row;
  }

  private async close(
    tx: Tx, staff: Principal, id: string, status: 'approved' | 'rejected' | 'cancelled', meta: RequestMeta,
    changes: Record<string, unknown>,
  ) {
    const row = await tx.updateTable('staff_leave')
      .set({
        status,
        // A cancellation keeps who approved it; the audit log says who cancelled.
        ...(status === 'cancelled' ? {} : { approved_by: staff.userId, decided_at: new Date() }),
      })
      .where('id', '=', id)
      .returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, `leave.${status}`, 'leave', id, meta, { userId: row.user_id, ...changes });
    return leaveView(row);
  }

  /** Leave is not approved over work still to be done: those jobs are reassigned first. */
  private async assertNotBooked(tx: Tx, userId: string, start: Date, end: Date): Promise<void> {
    const booked = await tx.selectFrom('job_assignments as a')
      .innerJoin('jobs as j', 'j.id', 'a.job_id')
      .innerJoin('workflow_statuses as s', 's.id', 'j.status_id')
      .select(['j.id', 'j.number', sql<Date>`lower(a.during)`.as('starts_at')])
      .where('a.user_id', '=', userId).where('a.active', '=', true)
      .where('s.category', 'not in', ['done', 'cancelled'])
      .where(sql<boolean>`a.during && tstzrange(${start.toISOString()}::timestamptz, ${end.toISOString()}::timestamptz)`)
      .orderBy(sql`lower(a.during)`)
      .execute();
    if (booked.length) {
      throw new AppError(409, 'LEAVE_HAS_BOOKINGS', 'Reassign the jobs booked in this period first.', {
        jobs: booked.map((b) => ({ id: b.id, number: String(b.number), startsAt: b.starts_at.toISOString() })),
      });
    }
  }
}
