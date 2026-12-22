import {
  type HeldOperation,
} from '@core-field/shared-types';
import {
  MAX_REVIEW_OPERATIONS, OPERATION_TYPES, type OperationType, REVIEW_REASONS, REVIEW_STATUSES,
  type ReviewReason, type ReviewStatus,
} from '@core-field/validation';
import { plainToInstance, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsObject, ValidateNested, validateSync,
} from 'class-validator';
import { Choice, field, Instant, PageQuery, Text, Uuid, Version } from '../../kernel/dto.js';
import { invalid } from '../../kernel/errors.js';
import { ExtraWorkDto, ReadingDto, RegisterAttachmentDto, SurveyDto } from '../jobs/dto.js';

class HeldTransitionDto {
  @Uuid() toStatusId!: string;
  @Text(1000, { optional: true }) reason?: string;
  @Instant({ optional: true }) occurredAt?: string;
}

class HeldAnswersDto {
  @field({}, { type: Object }, IsObject())
  answers!: Record<string, unknown>;
}

const PAYLOADS: Record<OperationType, new () => object> = {
  transition: HeldTransitionDto,
  answers: HeldAnswersDto,
  attachment: RegisterAttachmentDto,
  reading: ReadingDto,
  extra_work: ExtraWorkDto,
  survey: SurveyDto,
};

class HeldOperationDto {
  @Uuid() id!: string;
  @Choice(OPERATION_TYPES) type!: OperationType;
  @Instant() capturedAt!: string;
  /** The body the action would have sent. For a file: its declaration, with the bytes sent after. */
  @field({}, { type: Object }, IsObject())
  payload!: Record<string, unknown>;
}

export class SubmitReviewDto {
  /** Generated on the device, so a retry names the same review. */
  @Uuid() id!: string;
  @Uuid() jobId!: string;
  @Choice(REVIEW_REASONS) reason!: ReviewReason;

  @field({}, { type: [HeldOperationDto] }, IsArray(), ArrayMinSize(1), ArrayMaxSize(MAX_REVIEW_OPERATIONS),
    ValidateNested({ each: true }), Type(() => HeldOperationDto))
  operations!: HeldOperationDto[];
}

export class ReviewQuery extends PageQuery {
  @Choice(REVIEW_STATUSES, { optional: true }) status?: ReviewStatus;
  @Uuid({ optional: true }) jobId?: string;
}

export class ResolveReviewDto {
  @Version() version!: number;
  @Choice(['accept', 'reject']) decision!: 'accept' | 'reject';
  /** Required when rejecting: the worker reads it. */
  @Text(1000, { optional: true }) note?: string;
}

/** Each action is held to the same rules as if it had been sent the usual way. */
export function checkOperations(operations: HeldOperation[]): void {
  if (new Set(operations.map((o) => o.id)).size !== operations.length) throw invalid('Each action needs its own ID.');
  for (const operation of operations) {
    const errors = validateSync(plainToInstance(PAYLOADS[operation.type], operation.payload), {
      whitelist: true, forbidNonWhitelisted: true,
    });
    if (errors.length) {
      throw invalid('A captured action is not valid.', {
        operation: operation.id, fields: errors.map((e) => e.property),
      });
    }
  }
  const files = operations.filter((o) => o.type === 'attachment').map((o) => o.payload as { id: string });
  if (new Set(files.map((f) => f.id)).size !== files.length) throw invalid('Each file needs its own ID.');
}
