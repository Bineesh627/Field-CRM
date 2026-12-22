import { Type } from 'class-transformer';
import { IsObject, ValidateNested } from 'class-validator';
import { Choice, Email, field, Flag, Instant, PageQuery, Phone, Text, Uuid, Version } from '../../kernel/dto.js';
import { PRIORITIES, type Priority } from '../jobs/dto.js';

export const LEAD_STATUSES = ['new', 'called', 'follow_up', 'converted', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** Statuses a person may set directly. "converted" happens only through conversion. */
export const SETTABLE_STATUSES = ['new', 'called', 'follow_up', 'lost'] as const;
export const LOGGABLE_ACTIVITIES = ['called', 'email_sent', 'message_sent', 'note_added'] as const;

export class CreateLeadDto {
  @Text(200) name!: string;
  @Phone({ optional: true }) phone?: string;
  @Email({ optional: true }) email?: string;
  @Text(200, { optional: true }) service?: string;
  @Text(4000, { optional: true }) notes?: string;
  @Text(100, { optional: true }) source?: string;
  @Uuid({ optional: true }) assignedTo?: string;
}

export class UpdateLeadDto {
  @Version() version!: number;
  @Text(200, { optional: true }) name?: string;
  @Phone({ optional: true, nullable: true }) phone?: string | null;
  @Email({ optional: true, nullable: true }) email?: string | null;
  @Text(200, { optional: true, nullable: true }) service?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @Text(100, { optional: true, nullable: true }) source?: string | null;
  @Choice(SETTABLE_STATUSES, { optional: true }) status?: (typeof SETTABLE_STATUSES)[number];
  /** Required when the status becomes lost. */
  @Text(1000, { optional: true }) lostReason?: string;
}

export class AssignLeadDto {
  @Version() version!: number;
  /** null leaves the lead unassigned. */
  @Uuid({ nullable: true }) userId!: string | null;
}

export class FollowUpDto {
  @Version() version!: number;
  /** null clears the follow-up. */
  @Instant({ nullable: true }) at!: string | null;
}

export class LeadActivityDto {
  @Choice(LOGGABLE_ACTIVITIES) type!: (typeof LOGGABLE_ACTIVITIES)[number];
  @Text(2000, { optional: true }) note?: string;
}

export class ConversionCustomerDto {
  @Text(200, { optional: true }) name?: string;
  @Phone({ optional: true }) phone?: string;
  @Email({ optional: true }) email?: string;
  @Text(500, { optional: true }) address?: string;
}

export class ConversionJobDto {
  @Uuid() jobTypeId!: string;
  @Text(4000, { optional: true }) description?: string;
  @Choice(PRIORITIES, { optional: true }) priority?: Priority;
  @Instant({ optional: true }) startsAt?: string;
  @Instant({ optional: true }) endsAt?: string;
}

export class ConvertLeadDto {
  @Version() version!: number;
  /** Use this existing customer. */
  @Uuid({ optional: true }) customerId?: string;
  /** Create a new customer even though one already matches. */
  @Flag({ optional: true }) createNew?: boolean;

  @field({ optional: true }, { type: ConversionCustomerDto }, IsObject(), ValidateNested(), Type(() => ConversionCustomerDto))
  customer?: ConversionCustomerDto;

  @field({ optional: true }, { type: ConversionJobDto }, IsObject(), ValidateNested(), Type(() => ConversionJobDto))
  job?: ConversionJobDto;
}

export class LeadQuery extends PageQuery {
  @Choice(LEAD_STATUSES, { optional: true }) status?: LeadStatus;
  @Uuid({ optional: true }) assignedTo?: string;
  @Instant({ optional: true }) followUpBefore?: string;
  @Text(100, { optional: true }) q?: string;
}
