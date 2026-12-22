import { IsArray, ArrayMaxSize, IsObject, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import {
  ALLOWED_UPLOAD_TYPES, ATTACHMENT_KINDS, type AttachmentKind, EXCEPTIONS, JOB_SORTS, MAX_UPLOAD_BYTES, PRIORITIES, type Priority,
} from '@core-field/validation';
import {
  Choice, Decimal, field, Instant, QueryFlag, Text, Uuid, Version, Whole,
} from '../../kernel/dto.js';
import { SortedQuery } from '../../kernel/sorting.js';
import { STATUS_CATEGORIES } from '../workflows/form-fields.js';

export { EXCEPTIONS, PRIORITIES, type Priority };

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
  /** The service contract this visit belongs to. */
  @Uuid({ optional: true }) contractId?: string;
}

export class UpdateJobDto {
  @Version() version!: number;
  @Text(4000, { optional: true, nullable: true }) description?: string | null;
  @Choice(PRIORITIES, { optional: true }) priority?: Priority;
  @Uuid({ optional: true }) jobTypeId?: string;
  @Uuid({ optional: true, nullable: true }) locationId?: string | null;
  @Uuid({ optional: true, nullable: true }) assetId?: string | null;
  @Uuid({ optional: true, nullable: true }) contractId?: string | null;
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

const AMOUNT = /^\d{1,11}(\.\d{1,3})?$/;

class SignedExtraWorkDto {
  @Uuid() id!: string;
  @field({}, { type: String, example: '150.00' }, IsString(), Matches(AMOUNT)) amount!: string;
}

/** The scope the phone showed, exactly as the server sent it. */
export class SignedScopeDto {
  @field({ nullable: true }, { type: String, maxLength: 4000 }, IsString(), MaxLength(4000))
  description!: string | null;
  @Uuid({ nullable: true }) assetId!: string | null;
  @Uuid() jobTypeId!: string;
  @field({}, { type: [SignedExtraWorkDto] }, IsArray(), ArrayMaxSize(200), ValidateNested({ each: true }),
    Type(() => SignedExtraWorkDto))
  extraWork!: SignedExtraWorkDto[];
}

export class RegisterAttachmentDto {
  /** Generated on the device, so a retry names the same file. */
  @Uuid() id!: string;
  @Choice(ATTACHMENT_KINDS) kind!: AttachmentKind;
  @Text(40, { optional: true }) fieldKey?: string;
  @Choice(ALLOWED_UPLOAD_TYPES) mimeType!: string;
  @Whole(1, MAX_UPLOAD_BYTES) size!: number;

  @field({}, { type: String }, IsString(), Matches(/^[0-9a-f]{64}$/))
  sha256!: string;

  @Instant() capturedAt!: string;
  /** For a signature: the job version the customer was shown. */
  @Whole(1, 2_147_483_647, { optional: true }) signedJobVersion?: number;
  /**
   * For a signature taken offline: what the customer was shown. With it, a change that left the
   * scope and price alone does not spoil the signature. Without it the version must be current.
   */
  @field({ optional: true }, { type: SignedScopeDto }, ValidateNested(), Type(() => SignedScopeDto))
  signedScope?: SignedScopeDto;
  @Text(200, { optional: true }) signerName?: string;
}

export class ReadingDto {
  /** Generated on the device, so a retry names the same reading. */
  @Uuid() id!: string;
  @Text(120) name!: string;
  @Decimal(-999_999_999, 999_999_999) value!: number;
  @Text(20, { optional: true }) unit?: string;
  @Instant() capturedAt!: string;
}

export class SurveyDto {
  @Whole(1, 5) rating!: number;
  @Text(2000, { optional: true }) comment?: string;
  @Instant() capturedAt!: string;
}

export class ExtraWorkDto {
  @Text(2000) description!: string;

  @field({}, { type: String, example: '150.00' }, IsString(), Matches(AMOUNT), MaxLength(15))
  amount!: string;
}

export class DecideExtraWorkDto {
  @Version() version!: number;
  @Text(1000, { optional: true }) note?: string;
}
