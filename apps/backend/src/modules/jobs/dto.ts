import { IsObject, IsString, Matches, MaxLength } from 'class-validator';
import {
  ALLOWED_UPLOAD_TYPES, EXCEPTIONS, JOB_SORTS, MAX_UPLOAD_BYTES, PRIORITIES, type Priority,
} from '@core-field/validation';
import {
  Choice, field, Instant, QueryFlag, Text, Uuid, Version, Whole,
} from '../../kernel/dto.js';
import { SortedQuery } from '../../kernel/sorting.js';
import { STATUS_CATEGORIES } from '../workflows/form-fields.js';

export { EXCEPTIONS, PRIORITIES, type Priority };
export const ATTACHMENT_KINDS = ['before', 'after', 'form', 'signature'] as const;

export class CreateJobDto {
  @Uuid() customerId!: string;
  @Uuid() jobTypeId!: string;
  @Uuid({ optional: true }) locationId?: string;
  @Uuid({ optional: true }) assetId?: string;
  @Text(4000, { optional: true }) description?: string;
  @Choice(PRIORITIES, { optional: true }) priority?: Priority;
  @Instant({ optional: true }) startsAt?: string;
  @Instant({ optional: true }) endsAt?: string;
  /** The job this one revisits. */
  @Uuid({ optional: true }) parentJobId?: string;
}

export class UpdateJobDto {
  @Version() version!: number;
  @Text(4000, { optional: true, nullable: true }) description?: string | null;
  @Choice(PRIORITIES, { optional: true }) priority?: Priority;
  @Uuid({ optional: true }) jobTypeId?: string;
  @Uuid({ optional: true, nullable: true }) locationId?: string | null;
  @Uuid({ optional: true, nullable: true }) assetId?: string | null;
  @Instant({ optional: true, nullable: true }) startsAt?: string | null;
  @Instant({ optional: true, nullable: true }) endsAt?: string | null;
}

export class TransitionJobDto {
  @Version() version!: number;
  @Uuid() toStatusId!: string;
  @Text(1000, { optional: true }) reason?: string;
  /** When the move happened by the device's clock. The server time is recorded too. */
  @Instant({ optional: true }) occurredAt?: string;
}

export class ReopenJobDto {
  @Version() version!: number;
  @Text(1000) reason!: string;
  @Uuid({ optional: true }) toStatusId?: string;
}

export class RaiseExceptionDto {
  @Version() version!: number;
  @Choice(EXCEPTIONS) exception!: (typeof EXCEPTIONS)[number];
  @Text(1000) reason!: string;
}

export class ResolveExceptionDto {
  @Version() version!: number;
  @Text(1000, { optional: true }) note?: string;
}

export class AssignJobDto {
  @Version() version!: number;
  @Uuid() userId!: string;
  /** Left out: the job's scheduled time. */
  @Instant({ optional: true }) startsAt?: string;
  @Instant({ optional: true }) endsAt?: string;
}

export class UnassignJobDto {
  @Version() version!: number;
  @Uuid() userId!: string;
}

export class JobQuery extends SortedQuery(JOB_SORTS) {
  /** Job number or customer name. */
  @Text(100, { optional: true }) q?: string;
  @Choice(PRIORITIES, { optional: true }) priority?: Priority;
  /** Not done and not cancelled. */
  @QueryFlag() open?: boolean;
  /** Nobody is booked. */
  @QueryFlag() unassigned?: boolean;
  @Uuid({ optional: true }) customerId?: string;
  @Uuid({ optional: true }) assetId?: string;
  @Uuid({ optional: true }) statusId?: string;
  @Choice(STATUS_CATEGORIES, { optional: true }) category?: string;
  @Uuid({ optional: true }) assignedTo?: string;
  @Instant({ optional: true }) from?: string;
  @Instant({ optional: true }) to?: string;
}

export class SaveFormResponseDto {
  /** 0 when nothing has been saved yet. */
  @Whole(0, 2_147_483_647) version!: number;

  @field({}, { type: Object }, IsObject())
  answers!: Record<string, unknown>;
}

export class RegisterAttachmentDto {
  /** Generated on the device, so a retry names the same file. */
  @Uuid() id!: string;
  @Choice(ATTACHMENT_KINDS) kind!: (typeof ATTACHMENT_KINDS)[number];
  @Text(40, { optional: true }) fieldKey?: string;
  @Choice(ALLOWED_UPLOAD_TYPES) mimeType!: string;
  @Whole(1, MAX_UPLOAD_BYTES) size!: number;

  @field({}, { type: String }, IsString(), Matches(/^[0-9a-f]{64}$/))
  sha256!: string;

  @Instant() capturedAt!: string;
  /** For a signature: the job version the customer was shown. */
  @Whole(1, 2_147_483_647, { optional: true }) signedJobVersion?: number;
}

export class ExtraWorkDto {
  @Text(2000) description!: string;

  @field({}, { type: String, example: '150.00' }, IsString(), Matches(/^\d{1,11}(\.\d{1,3})?$/), MaxLength(15))
  amount!: string;
}

export class DecideExtraWorkDto {
  @Version() version!: number;
  @Text(1000, { optional: true }) note?: string;
}
