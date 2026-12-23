import { Injectable } from '@nestjs/common';
import { MAX_AVAILABILITY_DAYS } from '@core-field/validation';
import type { Availability } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid } from '../../kernel/errors.js';
import type { AvailabilityQuery } from './dto.js';
import { shiftView } from './views.js';

@Injectable()
export class AvailabilityService {
  /**
   * Refuses time the person cannot be booked for. There is no override.
   *
   * Approved leave and breaks always block. Working shifts limit only the company days on
   * which one starts: a day with none is open (PO-32, decided 2026-12-22).
   * Callers hold the person's lock.
   */
  async assertFree(tx: Tx, tenantId: string, userId: string, start: Date, end: Date): Promise<void> {
    const from = sql`${start.toISOString()}::timestamptz`;
    const to = sql`${end.toISOString()}::timestamptz`;
    const booking = sql`tstzrange(${from}, ${to})`;
    const { rows } = await sql<{ on_leave: boolean; on_break: boolean; off_shift: boolean }>`
      with zone as (select timezone as name from tenants where id = ${tenantId}),
      shifts as (
        select starts_at, ends_at, shift_type from staff_shifts
        where user_id = ${userId} and status <> 'cancelled'
          and starts_at < ${to} + interval '2 days' and ends_at > ${from} - interval '2 days'
      )
      select
        exists (select 1 from staff_leave where user_id = ${userId} and status = 'approved'
                and tstzrange(starts_at, ends_at) && ${booking}) as on_leave,
        exists (select 1 from shifts where shift_type = 'break'
                and tstzrange(starts_at, ends_at) && ${booking}) as on_break,
        exists (
          select 1 from zone,
            generate_series((${from} at time zone zone.name)::date::timestamp,
                            ((${to} - interval '1 microsecond') at time zone zone.name)::date::timestamp,
                            interval '1 day') as day
          where exists (select 1 from shifts where shift_type = 'working'
                        and (starts_at at time zone zone.name)::date = day::date)
            and not (${booking} * tstzrange(day at time zone zone.name,
                                            (day + interval '1 day') at time zone zone.name))
              <@ (select range_agg(tstzrange(starts_at, ends_at)) from shifts where shift_type = 'working')
        ) as off_shift
    `.execute(tx);
    const found = rows[0]!;
    if (found.on_leave) throw new AppError(409, 'ASSIGNEE_ON_LEAVE', 'That person is on leave then.');
    if (found.on_break) throw new AppError(409, 'ASSIGNEE_ON_BREAK', 'That person has a break then.');
    if (found.off_shift) {
      throw new AppError(409, 'ASSIGNEE_OFF_SHIFT', "That time is outside the person's shift.");
    }
  }

  async list(tx: Tx, staff: Principal, query: AvailabilityQuery): Promise<Availability> {
    const from = new Date(query.from);
    const to = new Date(query.to);
    if (to <= from || to.getTime() - from.getTime() > MAX_AVAILABILITY_DAYS * 86_400_000) {
      throw invalid(`Ask for a period of up to ${MAX_AVAILABILITY_DAYS} days.`);
    }
    const only = staff.permissions['schedule.view'] === 'all' ? query.userId : staff.userId;
    let shifts = tx.selectFrom('staff_shifts').selectAll()
      .where('status', '<>', 'cancelled').where('starts_at', '<', to).where('ends_at', '>', from)
      .orderBy('starts_at').orderBy('id');
    let leave = tx.selectFrom('staff_leave').select(['user_id', 'starts_at', 'ends_at'])
      .where('status', '=', 'approved').where('starts_at', '<', to).where('ends_at', '>', from)
      .orderBy('starts_at').orderBy('id');
    if (only) {
      shifts = shifts.where('user_id', '=', only);
      leave = leave.where('user_id', '=', only);
    }
    return {
      shifts: (await shifts.execute()).map(shiftView),
      leave: (await leave.execute()).map((l) => ({
        userId: l.user_id, startsAt: l.starts_at.toISOString(), endsAt: l.ends_at.toISOString(),
      })),
    };
  }
}
