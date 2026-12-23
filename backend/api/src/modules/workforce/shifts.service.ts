import { Injectable } from '@nestjs/common';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { lockPerson } from '../../kernel/database/person-lock.js';
import { invalid, notFound, versionConflict } from '../../kernel/errors.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { UsersService } from '../users/users.service.js';
import type { CreateShiftDto, UpdateShiftDto } from './dto.js';
import { shiftView } from './views.js';

/**
 * Rosters. A shift added or changed later does not move bookings already made; the dispatch
 * board shows where they disagree.
 */
@Injectable()
export class ShiftsService {
  constructor(
    private readonly audit: AuditService,
    private readonly users: UsersService,
  ) {}

  async create(tx: Tx, staff: Principal, dto: CreateShiftDto, meta: RequestMeta) {
    await this.users.requireWithPermission(tx, dto.userId, 'staff.attendance.record');
    const { start, end } = period(new Date(dto.startsAt), new Date(dto.endsAt));
    await lockPerson(tx, staff.tenantId, dto.userId);
    const row = await tx.insertInto('staff_shifts')
      .values({
        tenant_id: staff.tenantId, user_id: dto.userId, starts_at: start, ends_at: end,
        shift_type: dto.type ?? 'working', created_by: staff.userId,
      })
      .returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'shift.created', 'shift', row.id, meta, { userId: dto.userId });
    return shiftView(row);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateShiftDto, meta: RequestMeta) {
    const current = await tx.selectFrom('staff_shifts').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    const { start, end } = period(
      dto.startsAt ? new Date(dto.startsAt) : current.starts_at,
      dto.endsAt ? new Date(dto.endsAt) : current.ends_at,
    );
    await lockPerson(tx, staff.tenantId, current.user_id);
    const row = await tx.updateTable('staff_shifts')
      .set({
        starts_at: start,
        ends_at: end,
        ...(dto.type ? { shift_type: dto.type } : {}),
        ...(dto.cancelled === undefined ? {} : { status: dto.cancelled ? 'cancelled' as const : 'planned' as const }),
      })
      .where('id', '=', id)
      .returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'shift.updated', 'shift', id, meta, {
      userId: current.user_id, ...(dto.cancelled ? { cancelled: true } : {}),
    });
    return shiftView(row);
  }
}

function period(start: Date, end: Date) {
  if (end <= start) throw invalid('The end must be after the start.');
  if (end.getTime() - start.getTime() > 86_400_000) throw invalid('A shift lasts at most 24 hours.');
  return { start, end };
}
