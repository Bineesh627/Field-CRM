import { MAX_RETENTION_MONTHS, MAX_TAX_COMPONENTS, MIN_RETENTION_MONTHS, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from '@core-field/validation';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

export function isTimeZone(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function IsTimeZoneName(): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isTimeZoneName',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: isTimeZone,
        defaultMessage: () => 'timezone must be an IANA time zone',
      },
    });
}

function IsCurrencyCode(): PropertyDecorator {
  return (target, propertyName) =>
    registerDecorator({
      name: 'isCurrencyCode',
      target: target.constructor,
      propertyName: propertyName as string,
      validator: {
        validate: (value: unknown) => typeof value === 'string' && CURRENCIES.has(value),
        defaultMessage: () => 'currency must be an ISO 4217 code',
      },
    });
}

/** Present fields are validated, including null, which none of them accept. */
const Optional = () => ValidateIf((_, value) => value !== undefined);

export class SignupDto {
  @ApiProperty()
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  company!: string;

  @ApiProperty({ description: 'Becomes the subdomain' })
  @IsString()
  @Length(3, 63)
  slug!: string;

  @ApiProperty()
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  adminName!: string;

  @ApiProperty({ format: 'email' })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ minLength: PASSWORD_MIN_LENGTH, maxLength: PASSWORD_MAX_LENGTH })
  @IsString()
  @Length(PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH)
  password!: string;

  @ApiProperty({ example: 'AED' })
  @IsCurrencyCode()
  currency!: string;

  @ApiProperty({ example: 'Asia/Dubai' })
  @IsTimeZoneName()
  timezone!: string;
}

export class VerifySignupDto {
  @ApiProperty()
  @IsString()
  @Length(20, 100)
  token!: string;
}

export class UpdateSettingsDto {
  @ApiPropertyOptional()
  @Optional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsCurrencyCode()
  currency?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 3 })
  @Optional()
  @IsInt()
  @Min(0)
  @Max(3)
  currencyDecimals?: number;

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  priceIncludesTax?: boolean;

  @ApiPropertyOptional({ enum: ['half_up', 'half_even'] })
  @Optional()
  @IsIn(['half_up', 'half_even'])
  roundingMode?: 'half_up' | 'half_even';

  @ApiPropertyOptional({ enum: ['line', 'document'] })
  @Optional()
  @IsIn(['line', 'document'])
  roundingLevel?: 'line' | 'document';

  @ApiPropertyOptional({ description: 'Decimal string', example: '0.25' })
  @Optional()
  @IsString()
  @Matches(/^\d{1,11}(\.\d{1,3})?$/)
  cashIncrement?: string;

  @ApiPropertyOptional({ enum: ['code', 'symbol'] })
  @Optional()
  @IsIn(['code', 'symbol'])
  currencyDisplay?: 'code' | 'symbol';

  @ApiPropertyOptional()
  @Optional()
  @IsTimeZoneName()
  timezone?: string;

  @ApiPropertyOptional({ example: 'en' })
  @Optional()
  @Matches(/^[a-z]{2}(-[A-Z]{2})?$/)
  locale?: string;

  @ApiPropertyOptional({ nullable: true, description: 'Printed under the company name on quotations and invoices' })
  @ValidateIf((_, value) => value !== undefined && value !== null)
  @IsString()
  @MaxLength(2000)
  documentDetails?: string | null;

  @ApiPropertyOptional({ minimum: MIN_RETENTION_MONTHS, maximum: MAX_RETENTION_MONTHS, description: 'How long texts of messages and AI requests are kept' })
  @Optional()
  @IsInt()
  @Min(MIN_RETENTION_MONTHS)
  @Max(MAX_RETENTION_MONTHS)
  messageRetentionMonths?: number;
}

/** Up to numeric(7,4). Sent as a string so it never passes through floating point. */
const RATE = /^\d{1,3}(\.\d{1,4})?$/;

class TaxComponentDto {
  @ApiProperty()
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: '2.5' })
  @IsString()
  @Matches(RATE)
  ratePercent!: string;
}

export class CreateTaxRateDto {
  @ApiProperty()
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  name!: string;

  @ApiProperty({ example: '5.0000' })
  @IsString()
  @Matches(RATE)
  ratePercent!: string;

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  isDefault?: boolean;

  /** The parts the rate is made of, when each has to be shown. They must add up to it. */
  @ApiPropertyOptional({ type: [TaxComponentDto] })
  @Optional()
  @IsArray()
  @ArrayMaxSize(MAX_TAX_COMPONENTS)
  @ValidateNested({ each: true })
  @Type(() => TaxComponentDto)
  components?: TaxComponentDto[];
}

export class UpdateTaxRateDto {
  @ApiPropertyOptional()
  @Optional()
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsString()
  @Matches(RATE)
  ratePercent?: string;

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  isDefault?: boolean;

  @ApiPropertyOptional()
  @Optional()
  @IsBoolean()
  active?: boolean;
}
