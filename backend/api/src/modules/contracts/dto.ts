import { IsArray, IsUUID, ArrayMaxSize } from 'class-validator';
import { CONTRACT_STATES, type ContractState } from '@core-field/validation';
import { Choice, Day, field, Money, PageQuery, QueryFlag, Text, Uuid, Version, Whole } from '../../kernel/dto.js';

const AssetIds = () =>
  field({ optional: true }, { type: [String], format: 'uuid' }, IsArray(), ArrayMaxSize(200), IsUUID(undefined, { each: true }));

export class CreateContractDto {
  @Uuid() customerId!: string;
  @Text(200) name!: string;
  @Uuid({ optional: true, nullable: true }) jobTypeId?: string | null;
  @Day() startsOn!: string;
  @Day() endsOn!: string;
  @Whole(1, 10_000) visitsTotal!: number;
  @Day({ optional: true, nullable: true }) nextVisitOn?: string | null;
  @Whole(1, 3660, { optional: true, nullable: true }) visitIntervalDays?: number | null;
  @Money({ optional: true, nullable: true }) price?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @AssetIds() assetIds?: string[];
  /** The contract this one follows. */
  @Uuid({ optional: true }) renewsContractId?: string;
}

export class UpdateContractDto {
  @Version() version!: number;
  @Text(200, { optional: true }) name?: string;
  @Uuid({ optional: true, nullable: true }) jobTypeId?: string | null;
  @Day({ optional: true }) endsOn?: string;
  @Whole(1, 10_000, { optional: true }) visitsTotal?: number;
  @Day({ optional: true, nullable: true }) nextVisitOn?: string | null;
  @Whole(1, 3660, { optional: true, nullable: true }) visitIntervalDays?: number | null;
  @Money({ optional: true, nullable: true }) price?: string | null;
  @Text(4000, { optional: true, nullable: true }) notes?: string | null;
  @AssetIds() assetIds?: string[];
}

export class CancelContractDto {
  @Version() version!: number;
  @Text(1000) reason!: string;
}

export class ContractQuery extends PageQuery {
  /** Number, contract name or customer name. */
  @Text(100, { optional: true }) q?: string;
  @Uuid({ optional: true }) customerId?: string;
  @Choice(CONTRACT_STATES, { optional: true }) state?: ContractState;
  /** Running contracts whose next visit falls on or before this day and has no open job yet. */
  @Day({ optional: true }) dueBy?: string;
  @QueryFlag() usable?: boolean;
}
