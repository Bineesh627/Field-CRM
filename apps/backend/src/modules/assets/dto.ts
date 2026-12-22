import { ASSET_SORTS } from '@core-field/validation';
import { Transform } from 'class-transformer';
import { IsObject } from 'class-validator';
import { Day, field, Flag, Text, Uuid, Version } from '../../kernel/dto.js';
import { SortedQuery } from '../../kernel/sorting.js';

export class CreateAssetDto {
  @Uuid() customerId!: string;
  @Uuid({ optional: true }) locationId?: string;
  /** Unique per company. Generated when left out. */
  @Text(60, { optional: true }) code?: string;
  @Text(200) name!: string;

  @field({ optional: true }, { type: Object }, IsObject())
  attributes?: Record<string, unknown>;

  @Day({ optional: true }) installedOn?: string;
}

export class UpdateAssetDto {
  @Version() version!: number;
  @Uuid({ optional: true, nullable: true }) locationId?: string | null;
  @Text(60, { optional: true }) code?: string;
  @Text(200, { optional: true }) name?: string;

  @field({ optional: true }, { type: Object }, IsObject())
  attributes?: Record<string, unknown>;

  @Day({ optional: true, nullable: true }) installedOn?: string | null;
}

export class AssetQuery extends SortedQuery(ASSET_SORTS) {
  @Uuid({ optional: true }) customerId?: string;
  @Text(100, { optional: true }) q?: string;

  @Transform(({ value }: { value: unknown }) => (value === 'true' ? true : value === 'false' ? false : value))
  @Flag({ optional: true })
  includeArchived?: boolean;
}
