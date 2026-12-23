import { STAFF_ROLES, type StaffRole } from '@core-field/shared-types';
import { PRIORITIES, type Priority, SLA_TARGETS, type SlaStatus, type SlaTarget } from '@core-field/validation';
import { Choice, Day, Flag, ListOf, PageQuery, QueryFlag, Text, Uuid, Version, Whole } from '../../kernel/dto.js';

export class SlaRuleDto {
  @Choice(SLA_TARGETS) target!: SlaTarget;
  @Whole(1, 100) thresholdPercent!: number;
  @Choice(STAFF_ROLES, { optional: true, nullable: true }) notifyRole?: StaffRole | null;
  @Uuid({ optional: true, nullable: true }) notifyUserId?: string | null;
}

export class CreatePolicyDto {
  @Text(100) name!: string;
  @Choice(PRIORITIES) priority!: Priority;
  @Whole(1, 525_600) responseMinutes!: number;
  @Whole(1, 525_600) resolutionMinutes!: number;
  @Flag() businessHoursOnly!: boolean;
  @ListOf(() => SlaRuleDto, 0, 20) rules!: SlaRuleDto[];
}

export class UpdatePolicyDto {
  @Version() version!: number;
  @Text(100, { optional: true }) name?: string;
  @Whole(1, 525_600, { optional: true }) responseMinutes?: number;
  @Whole(1, 525_600, { optional: true }) resolutionMinutes?: number;
  @Flag({ optional: true }) businessHoursOnly?: boolean;
  @Flag({ optional: true }) active?: boolean;
  @ListOf(() => SlaRuleDto, 0, 20, { optional: true }) rules?: SlaRuleDto[];
}

export class HoursDto {
  /** 0 is Sunday. */
  @Whole(0, 6) weekday!: number;
  @Whole(0, 1439) opensMinute!: number;
  @Whole(1, 1440) closesMinute!: number;
}

export class HolidayDto {
  @Day() day!: string;
  @Text(100) name!: string;
}

export class CalendarDto {
  @ListOf(() => HoursDto, 0, 7) hours!: HoursDto[];
  @ListOf(() => HolidayDto, 0, 200) holidays!: HolidayDto[];
}

export class SlaQuery extends PageQuery {
  /** Left out: the clocks that are running or paused. */
  @Choice(['active', 'paused', 'met', 'breached', 'cancelled'] as const, { optional: true }) status?: SlaStatus;
  /** Those that have missed at least one target. */
  @QueryFlag() breached?: boolean;
}
