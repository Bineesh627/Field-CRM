/** Field rules shared by the request DTOs: validation plus the OpenAPI property. */
import { applyDecorators } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { MONEY_PATTERN, QUANTITY_PATTERN, RATE_PATTERN } from '@core-field/validation';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export interface Field {
  /** May be left out. */
  optional?: boolean;
  /** May be sent as null, which clears the value. */
  nullable?: boolean;
}

const PHONE = /^\+?[0-9 ()-]{6,25}$/;
/** A date and time with an explicit offset, so no time depends on the server's zone. */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

export function field(options: Field, api: Record<string, unknown>, ...rules: PropertyDecorator[]) {
  const optional = options.optional === true;
  const nullable = options.nullable === true;
  return applyDecorators(
    ApiProperty({ ...api, required: !optional, ...(nullable ? { nullable: true } : {}) }),
    ...(optional || nullable
      ? [
          ValidateIf(
            (_: unknown, value: unknown) =>
              !(optional && value === undefined) && !(nullable && value === null),
          ),
        ]
      : []),
    ...rules,
  );
}

/** Text that is not blank. */
export const Text = (max: number, options: Field = {}) =>
  field(options, { type: String, maxLength: max }, IsString(), Matches(/\S/), MaxLength(max));

export const Uuid = (options: Field = {}) =>
  field(options, { type: String, format: 'uuid' }, IsUUID());

export const Whole = (min: number, max: number, options: Field = {}) =>
  field(options, { type: Number, minimum: min, maximum: max }, IsInt(), Min(min), Max(max));

export const Decimal = (min: number, max: number, options: Field = {}) =>
  field(options, { type: Number, minimum: min, maximum: max }, IsNumber(), Min(min), Max(max));

/** The version the caller loaded, checked before anything is written. */
export const Version = () => Whole(1, 2_147_483_647);

export const Flag = (options: Field = {}) => field(options, { type: Boolean }, IsBoolean());

/** A true or false in a query string. */
export const QueryFlag = () =>
  applyDecorators(
    Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value)),
    Flag({ optional: true }),
  );

export const Email = (options: Field = {}) =>
  field(options, { type: String, format: 'email' }, IsEmail(), MaxLength(254));

export const Phone = (options: Field = {}) =>
  field(options, { type: String }, IsString(), Matches(PHONE));

export const Instant = (options: Field = {}) =>
  field(options, { type: String, format: 'date-time' }, IsISO8601({ strict: true }), Matches(INSTANT));

export const Day = (options: Field = {}) =>
  field(options, { type: String, format: 'date' }, IsISO8601({ strict: true }), Matches(/^\d{4}-\d{2}-\d{2}$/));

export const Choice = (values: readonly string[], options: Field = {}) =>
  field(options, { enum: [...values] }, IsIn([...values]));

const decimalText = (pattern: RegExp, example: string, positive: boolean, options: Field) =>
  field(options, { type: String, example }, IsString(), Matches(pattern), ...(positive ? [Matches(/[1-9]/)] : []));

/** Decimal strings, so no amount passes through floating point. */
export const Money = (options: Field & { positive?: boolean } = {}) =>
  decimalText(MONEY_PATTERN, '150.00', options.positive ?? false, options);
export const Quantity = (options: Field & { zero?: boolean } = {}) =>
  decimalText(QUANTITY_PATTERN, '2.5', !options.zero, options);
export const RatePercent = (options: Field = {}) => decimalText(RATE_PATTERN, '5', false, options);

/** A list of nested objects, each validated by its own class. */
export const ListOf = (type: () => new () => object, min: number, max: number, options: Field = {}) =>
  applyDecorators(
    field(options, { type: [type()] }, IsArray(), ArrayMinSize(min), ArrayMaxSize(max), ValidateNested({ each: true })),
    Type(type),
  );

/** Query strings arrive as text. */
export class PageQuery {
  @Type(() => Number)
  @Whole(1, 100, { optional: true })
  limit?: number;

  @field({ optional: true }, { type: String }, Matches(/^\d{1,6}$/))
  cursor?: string;
}

export class VersionDto {
  @Version()
  version!: number;
}
