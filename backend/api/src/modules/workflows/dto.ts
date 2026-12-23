import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsIn, IsString, Matches, ValidateNested } from 'class-validator';
import { Choice, field, Flag, PageQuery, Text, Uuid, Version, Whole } from '../../kernel/dto.js';
import {
  FIELD_TYPES, type FieldType, REQUIRED_FIELDS, STATUS_CATEGORIES, type StatusCategory,
  TRANSITION_PERMISSIONS,
} from './form-fields.js';

const KEY = /^[a-z][a-z0-9_]{0,39}$/;

const nested = (type: () => unknown, max: number, options: { optional?: boolean } = {}) =>
  field(options, { type: 'array', items: { type: 'object' } }, IsArray(), ArrayMinSize(1), ArrayMaxSize(max),
    ValidateNested({ each: true }), Type(type as () => never));

export class FormFieldDto {
  @field({}, { type: String }, IsString(), Matches(KEY)) key!: string;
  @Choice(FIELD_TYPES) type!: FieldType;
  @Text(120) label!: string;
  @Flag() required!: boolean;

  @field({ optional: true }, { type: [String] }, IsArray(), ArrayMinSize(1), ArrayMaxSize(50),
    ArrayUnique(), IsString({ each: true }), Matches(/\S/, { each: true }))
  options?: string[];
}

export class CreateFormTemplateDto {
  @Text(120) name!: string;
  @nested(() => FormFieldDto, 100) fields!: FormFieldDto[];
}

export class NewFormVersionDto {
  /** The version being replaced. A newer one means someone else edited the form. */
  @Whole(1, 100_000) baseVersion!: number;
  @nested(() => FormFieldDto, 100) fields!: FormFieldDto[];
}

export class StatusDto {
  /** A name for this status within the request, used by the transitions. */
  @Text(40) ref!: string;
  /** Present for a status that already exists. */
  @Uuid({ optional: true }) id?: string;
  @Text(60) label!: string;
  @Choice(STATUS_CATEGORIES) category!: StatusCategory;
  @Flag({ optional: true }) active?: boolean;
}

export class TransitionDto {
  @Text(40) from!: string;
  @Text(40) to!: string;
  @Choice(TRANSITION_PERMISSIONS, { optional: true }) permission?: string;
  @Flag({ optional: true }) requiresReason?: boolean;

  @field({ optional: true }, { enum: [...REQUIRED_FIELDS], isArray: true }, IsArray(), ArrayUnique(),
    IsIn([...REQUIRED_FIELDS], { each: true }))
  requiredFields?: string[];
}

export class CreateWorkflowDto {
  @Text(120) name!: string;
  @nested(() => StatusDto, 40) statuses!: StatusDto[];
  /** Left out: a forward path in the given order, plus cancelling. */
  @nested(() => TransitionDto, 200, { optional: true }) transitions?: TransitionDto[];
}

export class UpdateWorkflowDto {
  @Version() version!: number;
  @Text(120) name!: string;
  /** Every existing status must be listed. Retire one with active: false. */
  @nested(() => StatusDto, 40) statuses!: StatusDto[];
  /** When given, replaces the whole set of allowed moves. */
  @nested(() => TransitionDto, 200, { optional: true }) transitions?: TransitionDto[];
}

export class CreateJobTypeDto {
  @Text(120) name!: string;
  @Uuid() workflowId!: string;
  @Uuid({ optional: true }) formTemplateId?: string;
  @Whole(1, 10_080, { optional: true }) defaultMinutes?: number;
}

export class UpdateJobTypeDto {
  @Version() version!: number;
  @Text(120, { optional: true }) name?: string;
  @Uuid({ optional: true, nullable: true }) formTemplateId?: string | null;
  @Whole(1, 10_080, { optional: true }) defaultMinutes?: number;
  @Flag({ optional: true }) active?: boolean;
}

export class ApplyTemplateDto {
  @Choice(['ac_hvac']) template!: 'ac_hvac';
}

export class TemplateQuery extends PageQuery {}
