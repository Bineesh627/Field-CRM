import type { Attendance, Leave, Shift } from '@core-field/shared-types';
import type { LeaveStatus, LeaveType } from '@core-field/validation';

export function shiftView(row: {
  id: string; user_id: string; starts_at: Date; ends_at: Date; shift_type: string; status: string; version: number;
}): Shift {
  return {
    id: row.id, userId: row.user_id, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
    type: row.shift_type === 'break' ? 'break' : 'working', cancelled: row.status === 'cancelled',
    version: row.version,
  };
}

export function leaveView(row: {
  id: string; user_id: string; starts_at: Date; ends_at: Date; leave_type: LeaveType; status: LeaveStatus;
  note: string | null; approved_by: string | null; decided_at: Date | null; version: number;
}): Leave {
  return {
    id: row.id, userId: row.user_id, startsAt: row.starts_at.toISOString(), endsAt: row.ends_at.toISOString(),
    type: row.leave_type, status: row.status, note: row.note, decidedBy: row.approved_by,
    decidedAt: row.decided_at?.toISOString() ?? null, version: row.version,
  };
}

export function attendanceView(row: {
  id: string; user_id: string; check_in_at: Date; check_out_at: Date | null;
  source: Attendance['source']; version: number;
}): Attendance {
  return {
    id: row.id, userId: row.user_id, checkInAt: row.check_in_at.toISOString(),
    checkOutAt: row.check_out_at?.toISOString() ?? null, source: row.source, version: row.version,
  };
}
