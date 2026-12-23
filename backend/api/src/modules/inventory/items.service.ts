/** Items and the places they are kept. */
import { Injectable } from '@nestjs/common';
import type { Item, Page, StockLocation } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { patch } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateItemDto, CreateLocationDto, ItemQuery, UpdateItemDto, UpdateLocationDto } from './dto.js';

/** The vans of a worker, whose stock is all that an "own" scope reaches. */
export const ownVans = (tx: Tx, userId: string) =>
  tx.selectFrom('stock_locations').select('stock_locations.id').where('stock_locations.user_id', '=', userId);

@Injectable()
export class ItemsService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx, staff: Principal, query: ItemQuery): Promise<Page<Item>> {
    const own = limitedTo(staff, 'inventory.view');
    const { offset, fetch } = pageBounds(query);
    let select = this.query(tx, own)
      .where('i.archived_at', query.archived ? 'is not' : 'is', null)
      .orderBy('i.name').orderBy('i.id').offset(offset).limit(fetch);
    if (query.q) {
      const term = contains(query.q.trim());
      select = select.where((eb) => eb.or([eb('i.name', 'ilike', term), eb('i.sku', 'ilike', term)]));
    }
    if (query.low) select = select.where(sql<boolean>`coalesce(s.on_hand, 0) < i.min_qty`);
    if (own) select = select.where('s.on_hand', '>', '0');
    return toPage((await select.execute()).map(itemView), query);
  }

  async get(tx: Tx, staff: Principal, id: string): Promise<Item> {
    const row = await this.query(tx, limitedTo(staff, 'inventory.view')).where('i.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return itemView(row);
  }

  async create(tx: Tx, staff: Principal, dto: CreateItemDto, meta: RequestMeta): Promise<Item> {
    if (dto.taxRateId) await this.assertTaxRate(tx, dto.taxRateId);
    const { id } = await tx.insertInto('items').values({
      tenant_id: staff.tenantId,
      sku: dto.sku.trim(),
      name: dto.name.trim(),
      ...(dto.unit ? { unit: dto.unit.trim() } : {}),
      ...(dto.minQty ? { min_qty: dto.minQty } : {}),
      sale_price: dto.salePrice ?? null,
      tax_rate_id: dto.taxRateId ?? null,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'item.created', 'item', id, meta, { sku: dto.sku.trim(), name: dto.name.trim() });
    return this.get(tx, staff, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateItemDto, meta: RequestMeta): Promise<Item> {
    await this.lock(tx, id, dto.version);
    if (dto.taxRateId) await this.assertTaxRate(tx, dto.taxRateId);
    const changes = patch(dto, {
      sku: 'sku', name: 'name', unit: 'unit', minQty: 'min_qty', salePrice: 'sale_price', taxRateId: 'tax_rate_id',
    });
    if (Object.keys(changes).length) {
      await tx.updateTable('items').set(changes).where('id', '=', id).execute();
      await this.audit.byStaff(tx, staff, 'item.updated', 'item', id, meta, changes);
    }
    return this.get(tx, staff, id);
  }

  async setArchived(tx: Tx, staff: Principal, id: string, version: number, archived: boolean, meta: RequestMeta) {
    const item = await this.lock(tx, id, version);
    if ((item.archived_at !== null) !== archived) {
      if (archived) await this.assertEmpty(tx, 'item_id', id);
      await tx.updateTable('items').set({ archived_at: archived ? new Date() : null }).where('id', '=', id).execute();
      await this.audit.byStaff(tx, staff, archived ? 'item.archived' : 'item.restored', 'item', id, meta);
    }
    return this.get(tx, staff, id);
  }

  async locations(tx: Tx, staff: Principal): Promise<StockLocation[]> {
    const own = limitedTo(staff, 'inventory.view');
    let select = this.locationQuery(tx).orderBy('l.kind').orderBy('l.name').orderBy('l.id');
    // A worker also needs the names of the stores they return parts to.
    if (own) select = select.where((eb) => eb.or([eb('l.user_id', '=', own), eb('l.kind', '=', 'head_office')]));
    return (await select.execute()).map(locationView);
  }

  async createLocation(tx: Tx, staff: Principal, dto: CreateLocationDto, meta: RequestMeta): Promise<StockLocation> {
    await this.assertKeeper(tx, dto.kind, dto.userId ?? null);
    const { id } = await tx.insertInto('stock_locations').values({
      tenant_id: staff.tenantId, kind: dto.kind, name: dto.name.trim(), user_id: dto.userId ?? null,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'stock_location.created', 'stock_location', id, meta, { ...dto });
    return this.location(tx, id);
  }

  async updateLocation(tx: Tx, staff: Principal, id: string, dto: UpdateLocationDto, meta: RequestMeta): Promise<StockLocation> {
    const row = await tx.selectFrom('stock_locations').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.version !== dto.version) throw versionConflict(row.version);
    if (dto.userId !== undefined) await this.assertKeeper(tx, row.kind, dto.userId);
    if (dto.archived && !row.archived_at) await this.assertEmpty(tx, 'location_id', id);
    const changes = {
      ...patch(dto, { name: 'name', userId: 'user_id' }),
      ...(dto.archived !== undefined && dto.archived !== (row.archived_at !== null)
        ? { archived_at: dto.archived ? new Date() : null } : {}),
    };
    if (Object.keys(changes).length) {
      await tx.updateTable('stock_locations').set(changes).where('id', '=', id).execute();
      await this.audit.byStaff(tx, staff, 'stock_location.updated', 'stock_location', id, meta, changes);
    }
    return this.location(tx, id);
  }

  /**
   * An item that may still be bought, moved or sold. The shared lock makes this wait for somebody
   * archiving it, and them for this, so stock never arrives where nobody looks any more.
   */
  async requireItem(tx: Tx, id: string) {
    const item = await tx.selectFrom('items').select(['id', 'name', 'archived_at']).where('id', '=', id).forKeyShare().executeTakeFirst();
    if (!item) throw notFound();
    if (item.archived_at) throw new AppError(409, 'ITEM_ARCHIVED', 'This item is archived.');
    return item;
  }

  /** Locked like the item above. */
  async requireLocation(tx: Tx, id: string) {
    const location = await tx.selectFrom('stock_locations').selectAll().where('id', '=', id).forKeyShare().executeTakeFirst();
    if (!location) throw notFound();
    if (location.archived_at) throw new AppError(409, 'LOCATION_ARCHIVED', 'This stock location is archived.');
    return location;
  }

  private query(tx: Tx, own: string | null) {
    const stock = tx.selectFrom('stock_balances')
      .select(['item_id', sql<string>`sum(on_hand)`.as('on_hand'), sql<string>`sum(reserved)`.as('reserved')])
      .$if(own !== null, (q) => q.where('location_id', 'in', ownVans(tx, own!)))
      .groupBy('item_id');
    return tx.selectFrom('items as i').leftJoin(stock.as('s'), 's.item_id', 'i.id')
      .selectAll('i')
      .select([
        sql<string>`coalesce(s.on_hand, 0)::numeric(14,3)`.as('on_hand'),
        sql<string>`coalesce(s.reserved, 0)::numeric(14,3)`.as('reserved'),
        sql<string>`(coalesce(s.on_hand, 0) - coalesce(s.reserved, 0))::numeric(14,3)`.as('available'),
      ]);
  }

  private locationQuery(tx: Tx) {
    return tx.selectFrom('stock_locations as l')
      .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'l.tenant_id').onRef('u.id', '=', 'l.user_id'))
      .selectAll('l').select('u.name as user_name');
  }

  private async location(tx: Tx, id: string): Promise<StockLocation> {
    return locationView(await this.locationQuery(tx).where('l.id', '=', id).executeTakeFirstOrThrow());
  }

  private async lock(tx: Tx, id: string, version: number) {
    const item = await tx.selectFrom('items').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!item) throw notFound();
    if (item.version !== version) throw versionConflict(item.version);
    return item;
  }

  private async assertEmpty(tx: Tx, column: 'item_id' | 'location_id', id: string): Promise<void> {
    const left = await tx.selectFrom('stock_balances').select('item_id').where(column, '=', id)
      .where('on_hand', '>', '0').limit(1).executeTakeFirst();
    if (left) throw new AppError(409, 'STOCK_REMAINS', 'There is still stock here. Move or adjust it first.');
  }

  private async assertTaxRate(tx: Tx, id: string): Promise<void> {
    const rate = await tx.selectFrom('tax_rates').select('active').where('id', '=', id).executeTakeFirst();
    if (!rate?.active) throw invalid('Choose a tax rate that is in use.');
  }

  private async assertKeeper(tx: Tx, kind: string, userId: string | null): Promise<void> {
    if (!userId) return;
    if (kind !== 'van') throw invalid('Only a van belongs to a person.');
    const user = await tx.selectFrom('users').select('active').where('id', '=', userId).executeTakeFirst();
    if (!user?.active) throw invalid('Choose an active member of staff.');
  }
}

type ItemRow = Awaited<ReturnType<ReturnType<ItemsService['query']>['executeTakeFirstOrThrow']>>;
type LocationRow = Awaited<ReturnType<ReturnType<ItemsService['locationQuery']>['executeTakeFirstOrThrow']>>;

const itemView = (row: ItemRow): Item => ({
  id: row.id, sku: row.sku, name: row.name, unit: row.unit, minQty: row.min_qty, salePrice: row.sale_price,
  taxRateId: row.tax_rate_id, onHand: row.on_hand, reserved: row.reserved, available: row.available,
  archivedAt: row.archived_at?.toISOString() ?? null, version: row.version,
});

const locationView = (row: LocationRow): StockLocation => ({
  id: row.id, kind: row.kind, name: row.name, userId: row.user_id, userName: row.user_name,
  archivedAt: row.archived_at?.toISOString() ?? null, version: row.version,
});
