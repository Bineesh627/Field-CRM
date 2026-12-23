import { CUSTOMER_SORTS } from '@core-field/validation';
import { Transform } from 'class-transformer';
import { Decimal, Email, Flag, Phone, Text, Version } from '../../kernel/dto.js';
import { SortedQuery } from '../../kernel/sorting.js';

export class CreateCustomerDto {
  @Text(200) name!: string;
  @Phone({ optional: true }) phone?: string;
  @Email({ optional: true }) email?: string;
  @Text(500, { optional: true }) address?: string;
  @Decimal(-90, 90, { optional: true }) lat?: number;
  @Decimal(-180, 180, { optional: true }) lng?: number;
  @Text(4000, { optional: true }) notes?: string;
  /** Create even though the phone or email matches an existing customer. */
  @Flag({ optional: true }) allowDuplicate?: boolean;
}

export class UpdateCustomerDto {
  @Version() version!: number;
  @Text(200, { optional: true }) name?: string;
  @Phone({ optional: true, nullable: true }) phone?: string | null;
  @Email({ optional: true, nullable: true }) email?: string | null;
  @Text(500, { optional: true, nullable: true }) address?: string | null;
  @Decimal(-90, 90, { optional: true, nullable: true }) lat?: number | null;
  @Decimal(-180, 180, { optional: true, nullable: true }) lng?: number | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
}

export class CreateContactDto {
  @Text(200) name!: string;
  @Text(100, { optional: true }) title?: string;
  @Phone({ optional: true }) phone?: string;
  @Email({ optional: true }) email?: string;
  @Flag({ optional: true }) isPrimary?: boolean;
}

export class UpdateContactDto {
  @Version() version!: number;
  @Text(200, { optional: true }) name?: string;
  @Text(100, { optional: true, nullable: true }) title?: string | null;
  @Phone({ optional: true, nullable: true }) phone?: string | null;
  @Email({ optional: true, nullable: true }) email?: string | null;
  @Flag({ optional: true }) isPrimary?: boolean;
  @Flag({ optional: true }) archived?: boolean;
}

export class CreateLocationDto {
  @Text(100) label!: string;
  @Text(500) address!: string;
  @Decimal(-90, 90, { optional: true }) lat?: number;
  @Decimal(-180, 180, { optional: true }) lng?: number;
  @Flag({ optional: true }) isPrimary?: boolean;
}

export class UpdateLocationDto {
  @Version() version!: number;
  @Text(100, { optional: true }) label?: string;
  @Text(500, { optional: true }) address?: string;
  @Decimal(-90, 90, { optional: true, nullable: true }) lat?: number | null;
  @Decimal(-180, 180, { optional: true, nullable: true }) lng?: number | null;
  @Flag({ optional: true }) isPrimary?: boolean;
  @Flag({ optional: true }) archived?: boolean;
}

export class CustomerQuery extends SortedQuery(CUSTOMER_SORTS) {
  @Text(100, { optional: true }) q?: string;

  @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value))
  @Flag({ optional: true })
  includeArchived?: boolean;
}
