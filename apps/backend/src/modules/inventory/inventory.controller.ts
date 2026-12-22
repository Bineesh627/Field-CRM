import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentStaff, Meta, Requires } from '../../kernel/auth/access.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database } from '../../kernel/database/database.js';
import { VersionDto } from '../../kernel/dto.js';
import { Idempotency } from '../../kernel/idempotency.js';
import type { AppRequest, RequestMeta } from '../../kernel/request.js';
import {
  AdjustStockDto, CreateItemDto, CreateLocationDto, CreatePurchaseOrderDto, HoldQuery, ItemQuery, LevelQuery, MovementQuery,
  PurchaseOrderQuery, ReceiveGoodsDto, ReservationQuery, ReserveStockDto, ResolveHoldDto, TransferDto, UpdateItemDto,
  UpdateLocationDto, UseStockDto,
} from './dto.js';
import { ItemsService } from './items.service.js';
import { PurchasingService } from './purchasing.service.js';
import { StockService } from './stock.service.js';

const KEY = { name: 'Idempotency-Key', required: true };

@ApiTags('inventory')
@ApiBearerAuth()
@Controller('api/v1')
export class InventoryController {
  constructor(
    private readonly db: Database,
    private readonly idempotency: Idempotency,
    private readonly items: ItemsService,
    private readonly stock: StockService,
    private readonly purchasing: PurchasingService,
  ) {}

  @Get('items')
  @Requires('inventory.view')
  listItems(@CurrentStaff() staff: Principal, @Query() query: ItemQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.items.list(tx, staff, query));
  }

  @Get('items/:id')
  @Requires('inventory.view')
  getItem(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.items.get(tx, staff, id));
  }

  @Post('items')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  createItem(
    @Body() body: CreateItemDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.items.create(tx, staff, body, meta));
  }

  @Patch('items/:id')
  @Requires('inventory.edit')
  updateItem(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateItemDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.items.update(tx, staff, id, body, meta));
  }

  @Post('items/:id/archive')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  archiveItem(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.items.setArchived(tx, staff, id, body.version, true, meta));
  }

  @Post('items/:id/restore')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  restoreItem(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.items.setArchived(tx, staff, id, body.version, false, meta));
  }

  @Get('stock-locations')
  @Requires('inventory.view')
  locations(@CurrentStaff() staff: Principal) {
    return this.db.withTenant(staff.tenantId, (tx) => this.items.locations(tx, staff));
  }

  @Post('stock-locations')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  createLocation(
    @Body() body: CreateLocationDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.items.createLocation(tx, staff, body, meta));
  }

  @Patch('stock-locations/:id')
  @Requires('inventory.edit')
  updateLocation(
    @CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string, @Body() body: UpdateLocationDto, @Meta() meta: RequestMeta,
  ) {
    return this.db.withTenant(staff.tenantId, (tx) => this.items.updateLocation(tx, staff, id, body, meta));
  }

  @Get('stock/levels')
  @Requires('inventory.view')
  levels(@CurrentStaff() staff: Principal, @Query() query: LevelQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.stock.levels(tx, staff, query));
  }

  @Get('stock/movements')
  @Requires('inventory.view')
  movements(@CurrentStaff() staff: Principal, @Query() query: MovementQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.stock.movements(tx, staff, query));
  }

  @Post('stock/issue')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  issue(
    @Body() body: TransferDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.stock.issue(tx, staff, body, meta));
  }

  @Post('stock/use')
  @Requires('inventory.use')
  @ApiHeader(KEY)
  use(
    @Body() body: UseStockDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.stock.use(tx, staff, body, meta));
  }

  @Post('stock/return')
  @Requires('inventory.return')
  @ApiHeader(KEY)
  returnStock(
    @Body() body: TransferDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.stock.returnStock(tx, staff, body, meta));
  }

  @Post('stock/adjust')
  @Requires('inventory.adjust')
  @ApiHeader(KEY)
  adjust(
    @Body() body: AdjustStockDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.stock.adjust(tx, staff, body, meta));
  }

  @Get('stock/reservations')
  @Requires('inventory.reserve')
  reservations(@CurrentStaff() staff: Principal, @Query() query: ReservationQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.stock.reservations(tx, query));
  }

  @Post('stock/reservations')
  @Requires('inventory.reserve')
  @ApiHeader(KEY)
  reserve(
    @Body() body: ReserveStockDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.stock.reserve(tx, staff, body, meta));
  }

  @Post('stock/reservations/:id/release')
  @Requires('inventory.reserve')
  @ApiHeader(KEY)
  release(
    @Param('id', ParseUUIDPipe) id: string, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.stock.release(tx, staff, id, meta));
  }

  @Get('stock/holds')
  @Requires('inventory.edit')
  holds(@CurrentStaff() staff: Principal, @Query() query: HoldQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.stock.holds(tx, query));
  }

  @Post('stock/holds/:id/resolve')
  @Requires('inventory.edit')
  @ApiHeader(KEY)
  resolveHold(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: ResolveHoldDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.stock.resolveHold(tx, staff, id, body, meta));
  }

  @Get('purchase-orders')
  @Requires('purchase_order.manage')
  purchaseOrders(@CurrentStaff() staff: Principal, @Query() query: PurchaseOrderQuery) {
    return this.db.withTenant(staff.tenantId, (tx) => this.purchasing.list(tx, query));
  }

  @Get('purchase-orders/:id')
  @Requires('purchase_order.manage')
  purchaseOrder(@CurrentStaff() staff: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(staff.tenantId, (tx) => this.purchasing.get(tx, id));
  }

  @Post('purchase-orders')
  @Requires('purchase_order.manage')
  @ApiHeader(KEY)
  createPurchaseOrder(
    @Body() body: CreatePurchaseOrderDto, @Req() request: AppRequest, @Res({ passthrough: true }) response: Response,
    @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.purchasing.create(tx, staff, body, meta));
  }

  @Post('purchase-orders/:id/cancel')
  @Requires('purchase_order.manage')
  @ApiHeader(KEY)
  cancelPurchaseOrder(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: VersionDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 200, (tx) => this.purchasing.cancel(tx, staff, id, body.version, meta));
  }

  @Post('purchase-orders/:id/receipts')
  @Requires('purchase_order.manage')
  @ApiHeader(KEY)
  receive(
    @Param('id', ParseUUIDPipe) id: string, @Body() body: ReceiveGoodsDto, @Req() request: AppRequest,
    @Res({ passthrough: true }) response: Response, @CurrentStaff() staff: Principal, @Meta() meta: RequestMeta,
  ) {
    return this.idempotency.respond(request, response, 201, (tx) => this.purchasing.receive(tx, staff, id, body, meta));
  }
}
