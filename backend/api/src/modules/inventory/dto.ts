import { MAX_DOCUMENT_LINES, MOVEMENT_REASONS, type MovementReason, PURCHASE_ORDER_STATUSES, STOCK_LOCATION_KINDS, type StockLocationKind } from '@core-field/validation';
import { Choice, Day, Flag, Instant, ListOf, Money, PageQuery, Quantity, QueryFlag, Text, Uuid, Version } from '../../kernel/dto.js';

export class CreateItemDto {
  @Text(60) sku!: string;
  @Text(200) name!: string;
  @Text(20, { optional: true }) unit?: string;
  /** Below this much on hand the item counts as low. */
  @Quantity({ optional: true, zero: true }) minQty?: string;
  @Money({ optional: true, nullable: true }) salePrice?: string | null;
  @Uuid({ optional: true, nullable: true }) taxRateId?: string | null;
}

export class UpdateItemDto {
  @Version() version!: number;
  @Text(60, { optional: true }) sku?: string;
  @Text(200, { optional: true }) name?: string;
  @Text(20, { optional: true }) unit?: string;
  @Quantity({ optional: true, zero: true }) minQty?: string;
  @Money({ optional: true, nullable: true }) salePrice?: string | null;
  @Uuid({ optional: true, nullable: true }) taxRateId?: string | null;
}

export class ItemQuery extends PageQuery {
  /** SKU or name. */
  @Text(100, { optional: true }) q?: string;
  @QueryFlag() archived?: boolean;
  /** Only items below their minimum. */
  @QueryFlag() low?: boolean;
}

export class CreateLocationDto {
  @Choice(STOCK_LOCATION_KINDS) kind!: StockLocationKind;
  @Text(200) name!: string;
  /** Whose van it is. */
  @Uuid({ optional: true, nullable: true }) userId?: string | null;
}

export class UpdateLocationDto {
  @Version() version!: number;
  @Text(200, { optional: true }) name?: string;
  @Uuid({ optional: true, nullable: true }) userId?: string | null;
  @Flag({ optional: true }) archived?: boolean;
}

export class LevelQuery extends PageQuery {
  @Uuid({ optional: true }) itemId?: string;
  @Uuid({ optional: true }) locationId?: string;
}

export class MovementQuery extends PageQuery {
  @Uuid({ optional: true }) itemId?: string;
  @Uuid({ optional: true }) locationId?: string;
  @Uuid({ optional: true }) jobId?: string;
  @Choice(MOVEMENT_REASONS, { optional: true }) reason?: MovementReason;
}

export class TransferDto {
  @Uuid() itemId!: string;
  @Uuid() fromLocationId!: string;
  @Uuid() toLocationId!: string;
  @Quantity() qty!: string;
  @Text(500, { optional: true }) note?: string;
}

export class UseStockDto {
  @Uuid() itemId!: string;
  @Uuid() locationId!: string;
  @Uuid() jobId!: string;
  @Quantity() qty!: string;
  @Text(500, { optional: true }) note?: string;
  /**
   * Sent by a phone that recorded the use without a connection. If the stock is not there, the
   * use is then held for the storekeeper under this ID instead of being refused.
   */
  @Uuid({ optional: true }) offlineId?: string;
  @Instant({ optional: true }) usedAt?: string;
}

export class AdjustStockDto {
  @Uuid() itemId!: string;
  @Uuid() locationId!: string;
  @Choice(['in', 'out']) direction!: 'in' | 'out';
  @Quantity() qty!: string;
  @Text(500) note!: string;
}

export class ReserveStockDto {
  @Uuid() itemId!: string;
  @Uuid() locationId!: string;
  @Uuid() jobId!: string;
  @Quantity() qty!: string;
  /** Left out: until it is used, released or the job ends. */
  @Instant({ optional: true }) expiresAt?: string;
}

export class ReservationQuery extends PageQuery {
  @Uuid({ optional: true }) jobId?: string;
  @Uuid({ optional: true }) itemId?: string;
  @QueryFlag() active?: boolean;
}

export class HoldQuery extends PageQuery {
  @QueryFlag() open?: boolean;
}

export class ResolveHoldDto {
  @Choice(['accept', 'reject']) decision!: 'accept' | 'reject';
  @Text(500, { optional: true }) note?: string;
}

export class PurchaseOrderLineDto {
  @Uuid() itemId!: string;
  @Quantity() qty!: string;
  @Money() unitCost!: string;
}

export class CreatePurchaseOrderDto {
  @Text(200) supplier!: string;
  @Day({ optional: true }) expectedOn?: string;
  @Text(2000, { optional: true }) notes?: string;
  @ListOf(() => PurchaseOrderLineDto, 1, MAX_DOCUMENT_LINES) lines!: PurchaseOrderLineDto[];
}

export class PurchaseOrderQuery extends PageQuery {
  @Text(100, { optional: true }) q?: string;
  @Choice(PURCHASE_ORDER_STATUSES, { optional: true }) status?: (typeof PURCHASE_ORDER_STATUSES)[number];
}

export class ReceiptLineDto {
  @Uuid() lineId!: string;
  @Quantity() qty!: string;
}

export class ReceiveGoodsDto {
  @Uuid() locationId!: string;
  /** The supplier's own delivery note number. */
  @Text(200, { optional: true }) supplierReference?: string;
  @ListOf(() => ReceiptLineDto, 1, MAX_DOCUMENT_LINES) lines!: ReceiptLineDto[];
}
