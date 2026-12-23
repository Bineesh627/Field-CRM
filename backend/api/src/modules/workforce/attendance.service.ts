import { Injectable } from '@nestjs/common';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { lockPerson } from '../../kernel/database/person-lock.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { AttendanceQuery, CorrectAttendanceDto } from './dto.js';
import { attendanceView } from './views.js';

/** Times only: no location is collected (PO-07). */
@Injectable()
export class AttendanceService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx, staff: Principal, query: AttendanceQuery) {
    const { offset, fetch } = pageBounds(query);
    const only = staff.permissions['staff.attendance.manage'] === 'all' ? query.userId : staff.userId;
    let select = tx.selectFrom('staff_attendance').selectAll()
      .orderBy('check_in_at', 'desc').orderBy('id').offset(offset).limit(fetch);
    if (only) select = select.where('user_id', '=', only);
    return toPage((await select.execute()).map(attendanceView), query);
  }

  async checkIn(tx: Tx, staff: Principal) {
    await lockPerson(tx, staff.tenantId, staff.userId);
    if (await this.open(tx, staff.userId)) {
      throw new AppError(409, 'ALREADY_CHECKED_IN', 'You are already checked in.');
    }
    const row = await tx.insertInto('staff_attendance')
      .values({
        tenant_id: staff.tenantId, user_id: staff.userId, check_in_at: new Date(),
        check_out_at: null, source: 'web',
      })
      .returningAll().executeTakeFirstOrThrow();
    return attendanceView(row);
  }

  async checkOut(tx: Tx, staff: Principal) {
    await lockPerson(tx, staff.tenantId, staff.userId);
    const current = await this.open(tx, staff.userId);
    if (!current) throw new AppError(409, 'NOT_CHECKED_IN', 'You are not checked in.');
    const row = await tx.updateTable('staff_attendance').set({ check_out_at: new Date() })
      .where('id', '=', current.id).returningAll().executeTakeFirstOrThrow();
    return attendanceView(row);
  }

  async correct(tx: Tx, staff: Principal, id: string, dto: CorrectAttendanceDto, meta: RequestMeta) {
    const current = await tx.selectFrom('staff_attendance').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!current) throw notFound();
    if (current.version !== dto.version) throw versionConflict(current.version);
    const checkIn = dto.checkInAt ? new Date(dto.checkInAt) : current.check_in_at;
    const checkOut = dto.checkOutAt ? new Date(dto.checkOutAt) : current.check_out_at;
    const now = Date.now();
    if (checkIn.getTime() > now || (checkOut && checkOut.getTime() > now)) {
      throw invalid('Attendance cannot be in the future.');
    }
    if (checkOut && checkOut < checkIn) throw invalid('The end must be after the start.');
    const row = await tx.updateTable('staff_attendance')
      .set({ check_in_at: checkIn, check_out_at: checkOut })
      .where('id', '=', id).returningAll().executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'attendance.corrected', 'attendance', id, meta, {
      userId: current.user_id,
      from: { checkInAt: current.check_in_at, checkOutAt: current.check_out_at },
      to: { checkInAt: checkIn, checkOutAt: checkOut },
    });
    return attendanceView(row);
  }

  private open(tx: Tx, userId: string) {
    return tx.selectFrom('staff_attendance').select('id')
      .where('user_id', '=', userId).where('check_out_at', 'is', null).executeTakeFirst();
  }
}
