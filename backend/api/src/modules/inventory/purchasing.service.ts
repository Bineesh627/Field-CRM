/** Purchase orders and what arrives against them. Costs are recorded; no stock value is claimed. */
import { Injectable } from '@nestjs/common';
import type { GoodsReceipt, Page, PurchaseOrder, PurchaseOrderDetail } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { compareMoney, fromUnits, toUnits } from '../../kernel/money.js';
import { nextNumber } from '../../kernel/number-sequence.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreatePurchaseOrderDto, PurchaseOrderQuery, ReceiveGoodsDto } from './dto.js';
import { ItemsService } from './items.service.js';
import { StockService } from './stock.service.js';

@Injectable()
export class PurchasingService {
  constructor(
    private readonly audit: AuditService,
    private readonly items: ItemsService,
    private readonly stock: StockService,
  ) {}

  async list(tx: Tx, query: PurchaseOrderQuery): Promise<Page<PurchaseOrder>> {
    const { offset, fetch } = pageBounds(query);
    let select = this.query(tx).orderBy('p.number', 'desc').offset(offset).limit(fetch);
    if (query.status) select = select.where('p.status', '=', query.status);
    if (query.q) {
      const term = query.q.trim();
      select = select.where((eb) => eb.or([
        eb('p.supplier', 'ilike', contains(term)), eb(sql<string>`p.number::text`, '=', term.replace(/^#/, '')),
      ]));
    }
    return toPage((await select.execute()).map(orderView), query);
  }

  async get(tx: Tx, id: string): Promise<PurchaseOrderDetail> {
    const order = await this.query(tx).where('p.id', '=', id).executeTakeFirst();
    if (!order) throw notFound();
    const lines = await tx.selectFrom('purchase_order_lines as l')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'l.tenant_id').onRef('i.id', '=', 'l.item_id'))
      .selectAll('l').select(['i.sku', 'i.name', 'i.unit'])
      .where('l.purchase_order_id', '=', id).orderBy('l.line_number').execute();
    return {
      ...orderView(order),
      lines: lines.map((l) => ({
        id: l.id, itemId: l.item_id, sku: l.sku, itemName: l.name, unit: l.unit, qty: l.qty, unitCost: l.unit_cost,
        receivedQty: l.received_qty,
      })),
      receipts: await this.receipts(tx, id),
    };
  }

  async create(tx: Tx, staff: Principal, dto: CreatePurchaseOrderDto, meta: RequestMeta): Promise<PurchaseOrderDetail> {
    for (const itemId of new Set(dto.lines.map((l) => l.itemId))) await this.items.requireItem(tx, itemId);
    const tenant = await tx.selectFrom('tenants').select('currency').where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    const number = await nextNumber(tx, staff.tenantId, 'purchase_order');
    const { id } = await tx.insertInto('purchase_orders').values({
      tenant_id: staff.tenantId, number, supplier: dto.supplier.trim(), currency: tenant.currency,
      expected_on: dto.expectedOn ?? null, notes: trimmed(dto.notes), created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await tx.insertInto('purchase_order_lines').values(dto.lines.map((l, i) => ({
      tenant_id: staff.tenantId, purchase_order_id: id, line_number: i + 1, item_id: l.itemId, qty: l.qty, unit_cost: l.unitCost,
    }))).execute();
    await this.audit.byStaff(tx, staff, 'purchase_order.created', 'purchase_order', id, meta, { number, supplier: dto.supplier.trim() });
    return this.get(tx, id);
  }

  /** Nothing more will arrive. What already did stays in stock and on the order. */
  async cancel(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<PurchaseOrderDetail> {
    const order = await this.lock(tx, id);
    if (order.version !== version) throw versionConflict(order.version);
    this.assertOpen(order.status);
    await tx.updateTable('purchase_orders').set({ status: 'cancelled', cancelled_at: new Date() }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'purchase_order.cancelled', 'purchase_order', id, meta, { from: order.status });
    return this.get(tx, id);
  }

  /**
   * Books a delivery: one receipt, one movement for each line, and the order's own count, all in
   * one transaction. The order's row lock puts two deliveries at once in line, and no line can
   * receive more than was ordered.
   */
  async receive(tx: Tx, staff: Principal, id: string, dto: ReceiveGoodsDto, meta: RequestMeta): Promise<PurchaseOrderDetail> {
    const order = await this.lock(tx, id);
    this.assertOpen(order.status);
    await this.items.requireLocation(tx, dto.locationId);
    if (new Set(dto.lines.map((l) => l.lineId)).size !== dto.lines.length) throw invalid('Give each line once.');
    const lines = await tx.selectFrom('purchase_order_lines').selectAll().where('purchase_order_id', '=', id)
      .orderBy('item_id').orderBy('id').execute();

    const number = await nextNumber(tx, staff.tenantId, 'goods_receipt');
    const receipt = await tx.insertInto('goods_receipts').values({
      tenant_id: staff.tenantId, number, purchase_order_id: id, location_id: dto.locationId,
      supplier_reference: trimmed(dto.supplierReference), received_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();

    let open = false;
    let matched = 0;
    // In item order, so two receipts at once take the stock locks the same way round.
    for (const line of lines) {
      const arrived = dto.lines.find((l) => l.lineId === line.id);
      const received = fromUnits(toUnits(line.received_qty) + toUnits(arrived?.qty ?? '0'));
      if (arrived) {
        matched++;
        if (compareMoney(received, line.qty) > 0) {
          throw new AppError(409, 'MORE_THAN_ORDERED', 'That is more than was ordered.', { line_id: line.id });
        }
        await tx.updateTable('purchase_order_lines').set({ received_qty: received }).where('id', '=', line.id).execute();
        await tx.insertInto('goods_receipt_lines').values({
          tenant_id: staff.tenantId, goods_receipt_id: receipt.id, purchase_order_id: id, purchase_order_line_id: line.id,
          item_id: line.item_id, qty: arrived.qty,
        }).execute();
        await this.stock.record(tx, staff, {
          itemId: line.item_id, from: null, to: dto.locationId, qty: arrived.qty, reason: 'grn', receiptId: receipt.id,
        });
      }
      if (compareMoney(received, line.qty) < 0) open = true;
    }
    if (matched !== dto.lines.length) throw notFound();
    await tx.updateTable('purchase_orders').set({ status: open ? 'partial' : 'received' }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'goods_receipt.created', 'goods_receipt', receipt.id, meta, {
      number, purchaseOrderId: id, lines: dto.lines.map((l) => ({ ...l })),
    });
    return this.get(tx, id);
  }

  private async receipts(tx: Tx, orderId: string): Promise<GoodsReceipt[]> {
    const rows = await tx.selectFrom('goods_receipts as g')
      .innerJoin('stock_locations as l', (join) => join.onRef('l.tenant_id', '=', 'g.tenant_id').onRef('l.id', '=', 'g.location_id'))
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'g.tenant_id').onRef('u.id', '=', 'g.received_by'))
      .selectAll('g').select(['l.name as location_name', 'u.name as received_by_name'])
      .where('g.purchase_order_id', '=', orderId).orderBy('g.number', 'desc').execute();
    const lines = await tx.selectFrom('goods_receipt_lines as r')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'r.tenant_id').onRef('i.id', '=', 'r.item_id'))
      .select(['r.goods_receipt_id', 'r.purchase_order_line_id', 'r.qty', 'i.sku', 'i.name'])
      .where('r.purchase_order_id', '=', orderId).orderBy('i.name').execute();
    return rows.map((g) => ({
      id: g.id, number: String(g.number), locationName: g.location_name, supplierReference: g.supplier_reference,
      receivedBy: g.received_by_name, receivedAt: g.received_at.toISOString(),
      lines: lines.filter((l) => l.goods_receipt_id === g.id)
        .map((l) => ({ lineId: l.purchase_order_line_id, sku: l.sku, itemName: l.name, qty: l.qty })),
    }));
  }

  private query(tx: Tx) {
    return tx.selectFrom('purchase_orders as p').selectAll('p')
      .select(sql<string>`(select coalesce(sum(l.qty * l.unit_cost), 0) from purchase_order_lines l
        where l.tenant_id = p.tenant_id and l.purchase_order_id = p.id)::numeric(20,3)`.as('total'));
  }

  private async lock(tx: Tx, id: string) {
    const order = await tx.selectFrom('purchase_orders').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!order) throw notFound();
    return order;
  }

  private assertOpen(status: string): void {
    if (status === 'received' || status === 'cancelled') {
      throw new AppError(409, 'PURCHASE_ORDER_CLOSED', 'This purchase order is closed.');
    }
  }
}

const orderView = (
  p: Awaited<ReturnType<ReturnType<PurchasingService['query']>['executeTakeFirstOrThrow']>>,
): PurchaseOrder => ({
  id: p.id, number: String(p.number), supplier: p.supplier, currency: p.currency, status: p.status, expectedOn: p.expected_on,
  notes: p.notes, total: p.total, createdAt: p.created_at.toISOString(), version: p.version,
});
