/**
 * The stock ledger. Nothing here writes a quantity on hand: a movement or a reservation is added,
 * and the database moves the balance under its row lock (migration 012). Two people taking the
 * last part are put in line there, and the second is refused with INSUFFICIENT_STOCK.
 */
import { Injectable } from '@nestjs/common';
import type { Page, Permission, StockLevel, StockMovement, StockReservation, StockUseHold, StockUseResult } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedJobIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, forbidden, invalid, notFound } from '../../kernel/errors.js';
import { fromUnits, toUnits } from '../../kernel/money.js';
import { type PageRequest, pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type {
  AdjustStockDto, LevelQuery, MovementQuery, ReservationQuery, ReserveStockDto, ResolveHoldDto, TransferDto, UseStockDto,
} from './dto.js';
import { ItemsService, ownVans } from './items.service.js';

interface Movement {
  id?: string | undefined;
  itemId: string;
  from: string | null;
  to: string | null;
  qty: string;
  reason: 'grn' | 'issue' | 'use' | 'return' | 'adjust';
  note?: string | null;
  jobId?: string | null;
  receiptId?: string | null;
}

@Injectable()
export class StockService {
  constructor(
    private readonly audit: AuditService,
    private readonly items: ItemsService,
  ) {}

  async levels(tx: Tx, staff: Principal, query: LevelQuery): Promise<Page<StockLevel>> {
    const own = limitedTo(staff, 'inventory.view');
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('stock_balances as b')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'b.tenant_id').onRef('i.id', '=', 'b.item_id'))
      .innerJoin('stock_locations as l', (join) => join.onRef('l.tenant_id', '=', 'b.tenant_id').onRef('l.id', '=', 'b.location_id'))
      .select(['b.item_id', 'i.sku', 'i.name', 'i.unit', 'b.location_id', 'l.name as location_name', 'b.on_hand', 'b.reserved'])
      .where('b.on_hand', '>', '0')
      .orderBy('i.name').orderBy('l.name').orderBy('b.item_id').orderBy('b.location_id')
      .offset(offset).limit(fetch);
    if (own) select = select.where('b.location_id', 'in', ownVans(tx, own));
    if (query.itemId) select = select.where('b.item_id', '=', query.itemId);
    if (query.locationId) select = select.where('b.location_id', '=', query.locationId);
    return toPage((await select.execute()).map((r) => ({
      itemId: r.item_id, sku: r.sku, itemName: r.name, unit: r.unit, locationId: r.location_id, locationName: r.location_name,
      onHand: r.on_hand, reserved: r.reserved, available: fromUnits(toUnits(r.on_hand) - toUnits(r.reserved)),
    })), query);
  }

  async movements(tx: Tx, staff: Principal, query: MovementQuery): Promise<Page<StockMovement>> {
    const own = limitedTo(staff, 'inventory.view');
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('stock_movements as m')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'm.tenant_id').onRef('i.id', '=', 'm.item_id'))
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'm.tenant_id').onRef('u.id', '=', 'm.actor_id'))
      .leftJoin('stock_locations as f', (join) => join.onRef('f.tenant_id', '=', 'm.tenant_id').onRef('f.id', '=', 'm.from_location'))
      .leftJoin('stock_locations as t', (join) => join.onRef('t.tenant_id', '=', 'm.tenant_id').onRef('t.id', '=', 'm.to_location'))
      .leftJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'm.tenant_id').onRef('j.id', '=', 'm.job_id'))
      .leftJoin('goods_receipts as g', (join) => join.onRef('g.tenant_id', '=', 'm.tenant_id').onRef('g.id', '=', 'm.goods_receipt_id'))
      .select([
        'm.id', 'm.item_id', 'i.sku', 'i.name', 'i.unit', 'f.name as from_name', 't.name as to_name', 'm.qty', 'm.reason',
        'm.note', 'm.job_id', 'j.number as job_number', 'g.number as receipt_number', 'u.name as actor_name', 'm.at',
      ])
      .orderBy('m.at', 'desc').orderBy('m.id').offset(offset).limit(fetch);
    if (own) {
      select = select.where((eb) => eb.or([
        eb('m.from_location', 'in', ownVans(tx, own)), eb('m.to_location', 'in', ownVans(tx, own)),
      ]));
    }
    if (query.itemId) select = select.where('m.item_id', '=', query.itemId);
    if (query.jobId) select = select.where('m.job_id', '=', query.jobId);
    if (query.reason) select = select.where('m.reason', '=', query.reason);
    if (query.locationId) {
      const at = query.locationId;
      select = select.where((eb) => eb.or([eb('m.from_location', '=', at), eb('m.to_location', '=', at)]));
    }
    return toPage((await select.execute()).map((r) => ({
      id: r.id, itemId: r.item_id, sku: r.sku, itemName: r.name, unit: r.unit, fromName: r.from_name, toName: r.to_name,
      qty: r.qty, reason: r.reason, note: r.note, jobId: r.job_id, jobNumber: r.job_number, receiptNumber: r.receipt_number,
      actorName: r.actor_name, at: r.at.toISOString(),
    })), query);
  }

  /** Moves stock between two places: out to a van, or between stores. */
  async issue(tx: Tx, staff: Principal, dto: TransferDto, meta: RequestMeta) {
    return this.transfer(tx, staff, 'issue', dto, meta);
  }

  /** Brings stock back. A worker may only empty their own van, and only into a store. */
  async returnStock(tx: Tx, staff: Principal, dto: TransferDto, meta: RequestMeta) {
    const own = limitedTo(staff, 'inventory.return');
    if (own) {
      await this.assertOwnVan(tx, own, dto.fromLocationId);
      const to = await this.items.requireLocation(tx, dto.toLocationId);
      if (to.kind !== 'head_office') throw invalid('Return stock to a store.');
    }
    return this.transfer(tx, staff, 'return', dto, meta);
  }

  async adjust(tx: Tx, staff: Principal, dto: AdjustStockDto, meta: RequestMeta) {
    await this.items.requireItem(tx, dto.itemId);
    await this.items.requireLocation(tx, dto.locationId);
    const id = await this.record(tx, staff, {
      itemId: dto.itemId, qty: dto.qty, reason: 'adjust', note: dto.note.trim(),
      from: dto.direction === 'out' ? dto.locationId : null, to: dto.direction === 'in' ? dto.locationId : null,
    });
    await this.audit.byStaff(tx, staff, 'stock.adjusted', 'stock_movement', id, meta, { ...dto });
    return { movementId: id };
  }

  /**
   * Parts fitted on a job. What was reserved for the job is used first. A use that happened
   * offline cannot be undone by refusing it, so if the stock is missing it waits for a decision.
   */
  async use(tx: Tx, staff: Principal, dto: UseStockDto, meta: RequestMeta): Promise<StockUseResult> {
    const own = limitedTo(staff, 'inventory.use');
    await this.items.requireItem(tx, dto.itemId);
    await this.items.requireLocation(tx, dto.locationId);
    if (own) await this.assertOwnVan(tx, own, dto.locationId);
    const known = dto.offlineId ? await this.knownUse(tx, staff, dto.offlineId) : null;
    if (known) return known;
    const movementId = dto.offlineId
      ? await this.consumeLate(tx, staff, dto)
      : await this.requireJob(tx, staff, dto.jobId, 'inventory.use').then(() => this.consume(tx, staff, dto));
    if (!movementId) return this.hold(tx, staff, dto, dto.offlineId!, meta);
    await this.audit.byStaff(tx, staff, 'stock.used', 'stock_movement', movementId, meta, { ...dto });
    return { held: false, movementId };
  }

  async holds(tx: Tx, query: PageRequest & { open?: boolean }): Promise<Page<StockUseHold>> {
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('stock_use_holds as h')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'h.tenant_id').onRef('i.id', '=', 'h.item_id'))
      .innerJoin('stock_locations as l', (join) => join.onRef('l.tenant_id', '=', 'h.tenant_id').onRef('l.id', '=', 'h.location_id'))
      .innerJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'h.tenant_id').onRef('j.id', '=', 'h.job_id'))
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'h.tenant_id').onRef('u.id', '=', 'h.used_by'))
      .selectAll('h')
      .select(['i.sku', 'i.name as item_name', 'i.unit', 'l.name as location_name', 'j.number', 'u.name as used_by_name'])
      .orderBy('h.created_at', 'desc').orderBy('h.id').offset(offset).limit(fetch);
    if (query.open) select = select.where('h.status', '=', 'held');
    return toPage((await select.execute()).map((r) => ({
      id: r.id, itemId: r.item_id, sku: r.sku, itemName: r.item_name, unit: r.unit, locationName: r.location_name,
      jobId: r.job_id, jobNumber: String(r.number), qty: r.qty, usedBy: r.used_by_name, usedAt: r.used_at.toISOString(),
      status: r.status, note: r.note,
    })), query);
  }

  /** Accepting takes the stock now, so it is refused until the missing stock has been booked. */
  async resolveHold(tx: Tx, staff: Principal, id: string, dto: ResolveHoldDto, meta: RequestMeta) {
    const hold = await tx.selectFrom('stock_use_holds').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!hold) throw notFound();
    if (hold.status !== 'held') throw new AppError(409, 'ALREADY_DECIDED', 'This has already been decided.');
    const decided = { decided_by: staff.userId, decided_at: new Date(), note: trimmed(dto.note) };
    if (dto.decision === 'accept') {
      await this.lockJob(tx, hold.job_id);
      const movementId = await this.consume(tx, { tenantId: staff.tenantId, userId: hold.used_by }, {
        itemId: hold.item_id, locationId: hold.location_id, jobId: hold.job_id, qty: hold.qty,
      });
      await tx.updateTable('stock_use_holds').set({ ...decided, status: 'accepted', movement_id: movementId })
        .where('id', '=', id).execute();
    } else {
      if (!decided.note) throw invalid('Say why it is rejected.');
      await tx.updateTable('stock_use_holds').set({ ...decided, status: 'rejected' }).where('id', '=', id).execute();
    }
    await this.audit.byStaff(tx, staff, dto.decision === 'accept' ? 'stock_use.accepted' : 'stock_use.rejected',
      'stock_use', id, meta, { jobId: hold.job_id, itemId: hold.item_id, qty: hold.qty, note: decided.note });
    return { id, status: dto.decision === 'accept' ? 'accepted' as const : 'rejected' as const };
  }

  async reservations(tx: Tx, query: ReservationQuery): Promise<Page<StockReservation>> {
    const { offset, fetch } = pageBounds(query);
    let select = this.reservationQuery(tx).orderBy('r.created_at', 'desc').orderBy('r.id').offset(offset).limit(fetch);
    if (query.jobId) select = select.where('r.job_id', '=', query.jobId);
    if (query.itemId) select = select.where('r.item_id', '=', query.itemId);
    if (query.active) select = select.where('r.status', '=', 'reserved');
    return toPage((await select.execute()).map(reservationView), query);
  }

  async reserve(tx: Tx, staff: Principal, dto: ReserveStockDto, meta: RequestMeta): Promise<StockReservation> {
    await this.items.requireItem(tx, dto.itemId);
    await this.items.requireLocation(tx, dto.locationId);
    await this.requireJob(tx, staff, dto.jobId, 'inventory.reserve');
    if (dto.expiresAt && Date.parse(dto.expiresAt) <= Date.now()) throw invalid('The end must be in the future.');
    const { id } = await tx.insertInto('stock_reservations').values({
      tenant_id: staff.tenantId, item_id: dto.itemId, stock_location_id: dto.locationId, job_id: dto.jobId,
      qty: dto.qty, expires_at: dto.expiresAt ?? null, created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'stock.reserved', 'stock_reservation', id, meta, { ...dto });
    return reservationView(await this.reservationQuery(tx).where('r.id', '=', id).executeTakeFirstOrThrow());
  }

  async release(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<StockReservation> {
    const row = await tx.selectFrom('stock_reservations').select('status').where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.status !== 'reserved') throw new AppError(409, 'RESERVATION_ENDED', 'This reservation has already ended.');
    await tx.updateTable('stock_reservations').set({ status: 'released' }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'stock.released', 'stock_reservation', id, meta);
    return reservationView(await this.reservationQuery(tx).where('r.id', '=', id).executeTakeFirstOrThrow());
  }

  /** A finished or cancelled job no longer holds stock back. Called by the jobs module. */
  async releaseForJob(tx: Tx, jobId: string): Promise<void> {
    // The same lock order as every other writer: reservations by ID, then their balances.
    const rows = await tx.selectFrom('stock_reservations').select('id').where('job_id', '=', jobId)
      .where('status', '=', 'reserved').orderBy('item_id').orderBy('stock_location_id').orderBy('id').forUpdate().execute();
    for (const { id } of rows) {
      await tx.updateTable('stock_reservations').set({ status: 'released' }).where('id', '=', id).execute();
    }
  }

  /** Frees what was held back past its time. Run by the worker. */
  async expireReservations(tx: Tx, now: Date): Promise<number> {
    const rows = await tx.selectFrom('stock_reservations').select('id').where('status', '=', 'reserved')
      .where('expires_at', '<=', now).orderBy('item_id').orderBy('stock_location_id').orderBy('id')
      .limit(500).forUpdate().skipLocked().execute();
    for (const { id } of rows) {
      await tx.updateTable('stock_reservations').set({ status: 'expired' }).where('id', '=', id).execute();
    }
    return rows.length;
  }

  /** The one place a movement is written. The database refuses one that would go below zero. */
  async record(tx: Tx, staff: Pick<Principal, 'tenantId' | 'userId'>, movement: Movement): Promise<string> {
    const { id } = await tx.insertInto('stock_movements').values({
      ...(movement.id ? { id: movement.id } : {}),
      tenant_id: staff.tenantId,
      item_id: movement.itemId,
      from_location: movement.from,
      to_location: movement.to,
      qty: movement.qty,
      reason: movement.reason,
      note: movement.note ?? null,
      goods_receipt_id: movement.receiptId ?? null,
      job_id: movement.jobId ?? null,
      actor_id: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    return id;
  }

  private async transfer(tx: Tx, staff: Principal, reason: 'issue' | 'return', dto: TransferDto, meta: RequestMeta) {
    if (dto.fromLocationId === dto.toLocationId) throw invalid('Choose two different places.');
    await this.items.requireItem(tx, dto.itemId);
    await this.items.requireLocation(tx, dto.fromLocationId);
    await this.items.requireLocation(tx, dto.toLocationId);
    const id = await this.record(tx, staff, {
      itemId: dto.itemId, from: dto.fromLocationId, to: dto.toLocationId, qty: dto.qty, reason, note: trimmed(dto.note),
    });
    await this.audit.byStaff(tx, staff, reason === 'issue' ? 'stock.issued' : 'stock.returned', 'stock_movement', id, meta, { ...dto });
    return { movementId: id };
  }

  /** Uses the job's own reservations first, then free stock. */
  private async consume(
    tx: Tx, staff: Pick<Principal, 'tenantId' | 'userId'>,
    use: { itemId: string; locationId: string; jobId: string; qty: string; note?: string | undefined; offlineId?: string | undefined },
  ): Promise<string> {
    const reserved = await tx.selectFrom('stock_reservations').selectAll()
      .where('job_id', '=', use.jobId).where('item_id', '=', use.itemId).where('stock_location_id', '=', use.locationId)
      .where('status', '=', 'reserved').orderBy('id').forUpdate().execute();
    let left = toUnits(use.qty);
    for (const r of reserved) {
      if (left === 0n) break;
      const held = toUnits(r.qty);
      if (held <= left) {
        await tx.updateTable('stock_reservations').set({ status: 'consumed' }).where('id', '=', r.id).execute();
        left -= held;
      } else {
        // Part of it was used: that part becomes a record of its own and the rest stays reserved.
        await tx.updateTable('stock_reservations').set({ qty: fromUnits(held - left) }).where('id', '=', r.id).execute();
        await tx.insertInto('stock_reservations').values({
          tenant_id: r.tenant_id, item_id: r.item_id, stock_location_id: r.stock_location_id, job_id: r.job_id,
          qty: fromUnits(left), status: 'consumed', expires_at: r.expires_at, created_by: r.created_by,
        }).execute();
        left = 0n;
      }
    }
    return this.record(tx, staff, {
      id: use.offlineId, itemId: use.itemId, from: use.locationId, to: null, qty: use.qty, reason: 'use', jobId: use.jobId, note: trimmed(use.note),
    });
  }

  /**
   * A phone that lost the answer sends the same use again, perhaps under another request key. The
   * use has its own ID, which becomes the movement's or the hold's, so it can only count once.
   */
  private async knownUse(tx: Tx, staff: Principal, id: string): Promise<StockUseResult | null> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`stock-use:${staff.tenantId}:${id}`}, 0))`.execute(tx);
    const movement = await tx.selectFrom('stock_movements').select('actor_id').where('id', '=', id).executeTakeFirst();
    const hold = movement ? null : await tx.selectFrom('stock_use_holds').select(['used_by', 'movement_id']).where('id', '=', id).executeTakeFirst();
    if (!movement && !hold) return null;
    if ((movement?.actor_id ?? hold!.used_by) !== staff.userId) throw notFound();
    const movementId = movement ? id : hold!.movement_id;
    return movementId ? { held: false, movementId } : { held: true, holdId: id };
  }

  /** Null when the use has to wait: the stock is missing, or the job has moved on meanwhile. */
  private async consumeLate(tx: Tx, staff: Principal, dto: UseStockDto): Promise<string | null> {
    const limited = limitedTo(staff, 'inventory.use');
    await this.lockJob(tx, dto.jobId);
    const job = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'jobs.tenant_id').onRef('s.id', '=', 'jobs.status_id'))
      .select([
        's.category',
        sql<boolean>`exists (select 1 from job_assignments a where a.tenant_id = jobs.tenant_id
          and a.job_id = jobs.id and a.user_id = ${staff.userId})`.as('was_mine'),
      ])
      .where('jobs.id', '=', dto.jobId).executeTakeFirst();
    // Somebody who never had the job learns nothing about it.
    if (!job || (limited && !job.was_mine)) throw notFound();
    if (job.category === 'cancelled') return null;
    await sql`savepoint late_use`.execute(tx);
    try {
      return await this.consume(tx, staff, dto);
    } catch (error) {
      if ((error as { code?: string }).code !== 'CF001') throw error;
      await sql`rollback to savepoint late_use`.execute(tx);
      return null;
    }
  }

  private async hold(tx: Tx, staff: Principal, dto: UseStockDto, id: string, meta: RequestMeta): Promise<StockUseResult> {
    await tx.insertInto('stock_use_holds').values({
      id, tenant_id: staff.tenantId, item_id: dto.itemId, location_id: dto.locationId, job_id: dto.jobId, qty: dto.qty,
      used_by: staff.userId, used_at: dto.usedAt ?? new Date(), note: trimmed(dto.note),
    }).execute();
    await this.audit.byStaff(tx, staff, 'stock_use.held', 'stock_use', id, meta, { ...dto });
    return { held: true, holdId: id };
  }

  /**
   * Waits for a change to the job that is still under way, and makes the next one wait. Taken
   * before the status is read and before any reservation is locked: ending a job locks in the same
   * order, and it could otherwise miss a reservation made at the same moment.
   */
  private async lockJob(tx: Tx, id: string): Promise<void> {
    await tx.selectFrom('jobs').select('id').where('id', '=', id).forKeyShare().execute();
  }

  /** The job must exist, be within reach and still be open. */
  private async requireJob(tx: Tx, staff: Principal, id: string, permission: Permission): Promise<void> {
    const limited = limitedTo(staff, permission);
    await this.lockJob(tx, id);
    const job = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'jobs.tenant_id').onRef('s.id', '=', 'jobs.status_id'))
      .select('s.category').where('jobs.id', '=', id)
      .$if(limited !== null, (q) => q.where('jobs.id', 'in', assignedJobIds(tx, limited!)))
      .executeTakeFirst();
    if (!job) throw notFound();
    if (job.category === 'cancelled') throw new AppError(409, 'JOB_CANCELLED', 'This job is cancelled.');
    if (job.category === 'done') {
      throw new AppError(409, 'JOB_FINISHED', 'This job is finished. Reopen it to make changes.');
    }
  }

  private async assertOwnVan(tx: Tx, userId: string, locationId: string): Promise<void> {
    const own = await ownVans(tx, userId).where('stock_locations.id', '=', locationId).executeTakeFirst();
    if (!own) throw forbidden();
  }

  private reservationQuery(tx: Tx) {
    return tx.selectFrom('stock_reservations as r')
      .innerJoin('items as i', (join) => join.onRef('i.tenant_id', '=', 'r.tenant_id').onRef('i.id', '=', 'r.item_id'))
      .innerJoin('stock_locations as l', (join) => join.onRef('l.tenant_id', '=', 'r.tenant_id').onRef('l.id', '=', 'r.stock_location_id'))
      .innerJoin('jobs as j', (join) => join.onRef('j.tenant_id', '=', 'r.tenant_id').onRef('j.id', '=', 'r.job_id'))
      .selectAll('r')
      .select(['i.sku', 'i.name as item_name', 'i.unit', 'l.name as location_name', 'j.number']);
  }
}

const reservationView = (
  r: Awaited<ReturnType<ReturnType<StockService['reservationQuery']>['executeTakeFirstOrThrow']>>,
): StockReservation => ({
  id: r.id, itemId: r.item_id, sku: r.sku, itemName: r.item_name, unit: r.unit, locationId: r.stock_location_id,
  locationName: r.location_name, jobId: r.job_id, jobNumber: String(r.number), qty: r.qty, status: r.status,
  expiresAt: r.expires_at?.toISOString() ?? null, createdAt: r.created_at.toISOString(),
});
