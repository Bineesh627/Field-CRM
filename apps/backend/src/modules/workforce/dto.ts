import { LEAVE_STATUSES, LEAVE_TYPES, SHIFT_TYPES, type LeaveStatus, type LeaveType, type ShiftType } from '@core-field/validation';
import { Choice, Flag, Instant, PageQuery, Text, Uuid, Version } from '../../kernel/dto.js';

export class AvailabilityQuery {
  @Instant() from!: string;
  @Instant() to!: string;
  @Uuid({ optional: true }) userId?: string;
}

export class CreateShiftDto {
  @Uuid() userId!: string;
  @Instant() startsAt!: string;
  @Instant() endsAt!: string;
  @Choice(SHIFT_TYPES, { optional: true }) type?: ShiftType;
}

export class UpdateShiftDto {
  @Version() version!: number;
  @Instant({ optional: true }) startsAt?: string;
  @Instant({ optional: true }) endsAt?: string;
  @Choice(SHIFT_TYPES, { optional: true }) type?: ShiftType;
  @Flag({ optional: true }) cancelled?: boolean;
}

export class LeaveQuery extends PageQuery {
  @Uuid({ optional: true }) userId?: string;
  @Choice(LEAVE_STATUSES, { optional: true }) status?: LeaveStatus;
}

export class RequestLeaveDto {
  /** Left out: yourself. Recording someone else's leave needs company-wide access. */
  @Uuid({ optional: true }) userId?: string;
  @Instant() startsAt!: string;
  @Instant() endsAt!: string;
  @Choice(LEAVE_TYPES) type!: LeaveType;
  @Text(500, { optional: true }) note?: string;
}

export class LeaveDecisionDto {
  @Version() version!: number;
}

export class AttendanceQuery extends PageQuery {
  @Uuid({ optional: true }) userId?: string;
}

export class CorrectAttendanceDto {
  @Version() version!: number;
  @Instant({ optional: true }) checkInAt?: string;
  @Instant({ optional: true }) checkOutAt?: string;
}
