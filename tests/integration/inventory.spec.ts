import { randomUUID } from 'node:crypto';
import type { PurchaseOrderDetail, StockReport } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { sweep } from '../../apps/backend/src/worker/jobs.js';
import { commercialHelpers, day } from '../support/commercial.js';
import { slot } from '../support/field.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let admin: ReturnType<typeof commercialHelpers>;
let worker: { id: string; token: string };
let field: ReturnType<typeof commercialHelpers>;
let keeper: ReturnType<typeof commercialHelpers>;
let api: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('stock');
  admin = commercialHelpers(t, a);
  worker = await t.createSignedInUser(a, ['field_worker']);
  field = commercialHelpers(t, a, worker.token);
  keeper = commercialHelpers(t, a, (await t.createSignedInUser(a, ['storekeeper'])).token);
  api = await connect(inject('database').apiUrl);
});
afterAll(async () => {
  await api.end();
  await t.close();
});

/** The ledger and the running totals must agree at every moment, so every test ends with this. */
async function reconciles(): Promise<void> {
  const report = await admin.ok<StockReport>(admin.api().get(`/api/v1/reports/stock?from=${day(-1)}&to=${day(1)}`));
  expect(report.reconciliation.checks.filter((c) => c.differences !== 0)).toEqual([]);
  expect(report.reconciliation.balanced).toBe(true);
  expect(report.reconciliation.checks.find((c) => c.key === 'balances_equal_movements')!.compared).toBeGreaterThan(0);
}

async function stocked(qty: string) {
  const item = await admin.item();
  const store = await admin.store();
  await admin.adjust(item.id, store.id, qty);
  return { item, store };
}

/** Sends a request while another transaction has locked and changed a record but not yet committed. */
async function during<T>(lock: [string, unknown[]], change: [string, unknown[]], send: () => PromiseLike<T>): Promise<T> {
  const other = await connect(inject('database').apiUrl);
  try {
    await other.query('BEGIN');
    await other.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
    await other.query(...lock);
    await other.query(...change);
    const answer = Promise.resolve(send());
    await new Promise((resolve) => setTimeout(resolve, 500));
    await other.query('COMMIT');
    return await answer;
  } finally {
    await other.end();
  }
}

describe('stock movements', () => {
  it('cannot arrive at a place, or of an item, that is being archived at the same moment', async () => {
    const { item } = await stocked('1');
    const place = await admin.store();
    const unused = await admin.item();
    const store = await admin.store();
    for (const [table, id, itemId, locationId, code] of [
      ['stock_locations', place.id, item.id, place.id, 'LOCATION_ARCHIVED'],
      ['items', unused.id, unused.id, store.id, 'ITEM_ARCHIVED'],
    ] as const) {
      const answer = await during(
        [`SELECT id FROM ${table} WHERE id = $1 FOR UPDATE`, [id]],
        [`UPDATE ${table} SET archived_at = now() WHERE id = $1`, [id]],
        () => admin.keyed('post', '/api/v1/stock/adjust', { itemId, locationId, direction: 'in', qty: '1', note: 'Found' }),
      );
      expect([answer.status, answer.body.error?.code]).toEqual([409, code]);
    }
    await reconciles();
  });

  it('moves stock from the store to a van, onto a job and back', async () => {
    const { item, store } = await stocked('10');
    const van = await admin.van(worker.id);
    const job = await admin.job(slot(3));
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: worker.id }));

    await keeper.post('/api/v1/stock/issue', { itemId: item.id, fromLocationId: store.id, toLocationId: van.id, qty: '4' }, 201);
    expect(await admin.level(item.id, van.id)).toMatchObject({ onHand: '4.000' });
    await field.post('/api/v1/stock/use', { itemId: item.id, locationId: van.id, jobId: job.id, qty: '1.5' }, 201);
    await field.post('/api/v1/stock/return', { itemId: item.id, fromLocationId: van.id, toLocationId: store.id, qty: '2' }, 201);
    expect(await admin.level(item.id, van.id)).toMatchObject({ onHand: '0.500' });
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '8.000' });

    // A worker sees their own van and nothing else.
    const mine = await field.ok<{ items: Array<{ locationId: string }> }>(field.api().get('/api/v1/stock/levels'));
    expect(new Set(mine.items.map((x) => x.locationId))).toEqual(new Set([van.id]));
    const wrong = await field.keyed('post', '/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId: job.id, qty: '1' });
    expect([403, 404]).toContain(wrong.status);
    await reconciles();
  });

  it('never lets stock go below zero, and the refusal changes nothing', async () => {
    const { item, store } = await stocked('2');
    const other = await admin.store();
    const body = { itemId: item.id, fromLocationId: store.id, toLocationId: other.id, qty: '2.001' };
    const refused = await keeper.keyed('post', '/api/v1/stock/issue', body);
    expect([refused.status, refused.body.error.code]).toEqual([409, 'INSUFFICIENT_STOCK']);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '2.000' });
    expect((await admin.keyed('post', '/api/v1/stock/adjust', {
      itemId: item.id, locationId: store.id, qty: '3', direction: 'out', note: 'Lost',
    })).body.error.code).toBe('INSUFFICIENT_STOCK');
    await reconciles();
  });

  it('gives the last stock to exactly as many of many simultaneous requests as there is stock', async () => {
    const { item, store } = await stocked('5');
    const job = await admin.job(slot(4));
    const answers = await Promise.all(Array.from({ length: 12 }, () =>
      admin.keyed('post', '/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId: job.id, qty: '1' })));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(5);
    expect(answers.filter((r) => r.status !== 201).map((r) => r.body.error.code)).toEqual(Array(7).fill('INSUFFICIENT_STOCK'));
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '0.000' });
    await reconciles();
  });

  it('survives opposite transfers at the same moment', async () => {
    const { item, store } = await stocked('20');
    const other = await admin.store();
    await admin.adjust(item.id, other.id, '20');
    const move = (from: string, to: string) =>
      admin.keyed('post', '/api/v1/stock/issue', { itemId: item.id, fromLocationId: from, toLocationId: to, qty: '1' });
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? move(store.id, other.id) : move(other.id, store.id))));
    expect(answers.map((r) => r.status)).toEqual(Array(12).fill(201));
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '20.000' });
    await reconciles();
  });

  it('acts once on a request that is sent twice', async () => {
    const { item, store } = await stocked('3');
    const key = randomUUID();
    const body = { itemId: item.id, locationId: store.id, qty: '1', direction: 'out', note: 'Broken' };
    const first = await admin.keyed('post', '/api/v1/stock/adjust', body, key);
    const again = await admin.keyed('post', '/api/v1/stock/adjust', body, key);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '2.000' });
  });

  it('is a ledger that cannot be rewritten, with totals that only it can change', async () => {
    await stocked('1');
    await inTenant(api, a.id, async () => {
      for (const statement of [
        'UPDATE stock_movements SET qty = 99', 'DELETE FROM stock_movements', 'UPDATE stock_balances SET on_hand = 99',
        'INSERT INTO stock_balances SELECT tenant_id, item_id, gen_random_uuid(), 5, 0 FROM stock_balances LIMIT 1',
        `SELECT change_stock_balance('${a.id}', gen_random_uuid(), gen_random_uuid(), 5, 0)`,
      ]) {
        expect(await sqlState(api, statement), statement).toBe('42501');
      }
    });
    const owner = await connect(inject('database').migratorUrl);
    await inTenant(owner, a.id, async () => {
      expect(await sqlState(owner, 'UPDATE stock_movements SET qty = 99')).toBe('42501');
    });
    await owner.end();
  });

  it('lets only administrators adjust stock', async () => {
    const { item, store } = await stocked('1');
    const body = { itemId: item.id, locationId: store.id, qty: '1', direction: 'in', note: 'Found' };
    expect((await keeper.keyed('post', '/api/v1/stock/adjust', body)).status).toBe(403);
  });
});

describe('reservations', () => {
  const reserve = (itemId: string, locationId: string, jobId: string, qty: string, more: object = {}) =>
    keeper.keyed('post', '/api/v1/stock/reservations', { itemId, locationId, jobId, qty, ...more });

  it('holds stock back for one job until it is released', async () => {
    const { item, store } = await stocked('5');
    const job = await admin.job();
    const other = await admin.job();
    const held = await reserve(item.id, store.id, job.id, '4');
    expect(held.status, JSON.stringify(held.body)).toBe(201);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '5.000', reserved: '4.000', available: '1.000' });

    const use = (jobId: string, qty: string) =>
      admin.keyed('post', '/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId, qty });
    expect((await use(other.id, '2')).body.error.code).toBe('INSUFFICIENT_STOCK');
    expect((await reserve(item.id, store.id, other.id, '2')).body.error.code).toBe('INSUFFICIENT_STOCK');

    const release = () => keeper.keyed('post', `/api/v1/stock/reservations/${held.body.id}/release`, {});
    expect((await release()).body.status).toBe('released');
    expect((await release()).body.error.code).toBe('RESERVATION_ENDED');
    expect((await use(other.id, '2')).status).toBe(201);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '3.000', reserved: '0.000' });
    await reconciles();
  });

  it('is used up by the job it was made for', async () => {
    const { item, store } = await stocked('5');
    const job = await admin.job();
    await reserve(item.id, store.id, job.id, '3');
    await admin.post('/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId: job.id, qty: '2' }, 201);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '3.000', reserved: '1.000' });
    await admin.post('/api/v1/stock/use', { itemId: item.id, locationId: store.id, jobId: job.id, qty: '2' }, 201);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '1.000', reserved: '0.000' });
    await reconciles();
  });

  it('ends with the job, whether cancelled or completed', async () => {
    const { item, store } = await stocked('9');
    const { status } = await admin.setup();
    const cancelled = await admin.job();
    const done = await admin.job(slot(9));
    for (const job of [cancelled, done]) expect((await reserve(item.id, store.id, job.id, '3')).status).toBe(201);
    await admin.ok(admin.move(cancelled.id, cancelled.version, status['cancelled']!.id, { reason: 'Not needed' }));
    expect(await admin.level(item.id, store.id)).toMatchObject({ reserved: '3.000' });
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${done.id}/assign`, { version: done.version, userId: worker.id }));
    await admin.finish(done.id);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '9.000', reserved: '0.000' });
    expect((await reserve(item.id, store.id, done.id, '1')).status).toBe(409);
    await reconciles();
  });

  it('cannot be made for a job that is being ended at the same moment', async () => {
    const { item, store } = await stocked('3');
    const { status } = await admin.setup();
    const job = await admin.job();
    const answer = await during(
      ['SELECT id FROM jobs WHERE id = $1 FOR UPDATE', [job.id]],
      [`UPDATE jobs SET status_id = $2, cancelled_at = now(), cancellation_reason = 'x' WHERE id = $1`, [job.id, status['cancelled']!.id]],
      () => reserve(item.id, store.id, job.id, '2'),
    );
    expect([answer.status, answer.body.error?.code]).toEqual([409, 'JOB_CANCELLED']);
    expect(await admin.level(item.id, store.id)).toMatchObject({ reserved: '0.000' });
    await reconciles();
  });

  it('ends by itself at its date, once', async () => {
    const { item, store } = await stocked('2');
    const job = await admin.job();
    await reserve(item.id, store.id, job.id, '2', { expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    await sweep({ db: t.workerDb });
    expect(await admin.level(item.id, store.id)).toMatchObject({ reserved: '2.000' });
    const later = new Date(Date.now() + 2 * 3_600_000);
    await Promise.all([sweep({ db: t.workerDb }, later), sweep({ db: t.workerDb }, later)]);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '2.000', reserved: '0.000' });
    await reconciles();
  });

  it('gives simultaneous reservations no more than there is', async () => {
    const { item, store } = await stocked('4');
    const job = await admin.job();
    const answers = await Promise.all(Array.from({ length: 8 }, () => reserve(item.id, store.id, job.id, '1')));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(4);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '4.000', reserved: '4.000' });
    await reconciles();
  });
});

describe('stock used offline', () => {
  it('is held when the stock is not there, and taken once the storekeeper has booked it', async () => {
    const item = await admin.item();
    const own = await t.createSignedInUser(a, ['field_worker']);
    const van = await admin.van(own.id);
    const phone = commercialHelpers(t, a, own.token);
    const job = await admin.job(slot(12));
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId: own.id }));
    const body = { itemId: item.id, locationId: van.id, jobId: job.id, qty: '2', offlineId: randomUUID(), usedAt: new Date().toISOString() };
    const held = await phone.keyed('post', '/api/v1/stock/use', body);
    expect([held.status, held.body.held]).toEqual([201, true]);
    // The phone may send it again after losing the answer: another key, the same use.
    expect((await phone.keyed('post', '/api/v1/stock/use', body)).body.held).toBe(true);

    const open = await keeper.ok<{ items: Array<{ id: string }> }>(keeper.api().get('/api/v1/stock/holds?open=true&limit=100'));
    expect(open.items.filter((h) => h.id === body.offlineId)).toHaveLength(1);
    const accept = () => keeper.keyed('post', `/api/v1/stock/holds/${body.offlineId}/resolve`, { decision: 'accept' });
    expect((await accept()).body.error.code).toBe('INSUFFICIENT_STOCK');
    await admin.adjust(item.id, van.id, '5');
    expect((await accept()).body.status).toBe('accepted');
    expect((await accept()).body.error.code).toBe('ALREADY_DECIDED');
    expect(await admin.level(item.id, van.id)).toMatchObject({ onHand: '3.000' });
    await reconciles();
  });
});

describe('a use sent again under another key', () => {
  it('takes the stock once', async () => {
    const { item, store } = await stocked('5');
    const job = await admin.job();
    const body = { itemId: item.id, locationId: store.id, jobId: job.id, qty: '1', offlineId: randomUUID() };
    const answers = await Promise.all([1, 2, 3].map(() => admin.keyed('post', '/api/v1/stock/use', body)));
    expect(answers.map((r) => r.body)).toEqual(Array(3).fill({ held: false, movementId: body.offlineId }));
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '4.000' });
    await reconciles();
  });
});

describe('purchase orders and goods receipts', () => {
  it('receives in parts, never more than was ordered, and books each part once', async () => {
    const item = await admin.item();
    const second = await admin.item();
    const store = await admin.store();
    const order = await admin.order([
      { itemId: item.id, qty: '10', unitCost: '4.5' }, { itemId: second.id, qty: '1', unitCost: '100' },
    ]);
    expect(order).toMatchObject({ status: 'ordered' });
    const [one, two] = order.lines;
    const receive = (lines: object[], key?: string) =>
      keeper.keyed('post', `/api/v1/purchase-orders/${order.id}/receipts`, { locationId: store.id, supplierReference: 'DN-1', lines }, key);

    const key = randomUUID();
    const first = await receive([{ lineId: one!.id, qty: '4' }], key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect((await receive([{ lineId: one!.id, qty: '4' }], key)).headers['idempotent-replay']).toBe('true');
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '4.000' });
    const get = () => keeper.ok<PurchaseOrderDetail>(keeper.api().get(`/api/v1/purchase-orders/${order.id}`));
    expect(await get()).toMatchObject({ status: 'partial' });

    // More than is left is refused, and so is all that came with it.
    expect((await receive([{ lineId: two!.id, qty: '1' }, { lineId: one!.id, qty: '7' }])).status).toBe(409);
    expect(await admin.level(second.id, store.id)).toMatchObject({ onHand: '0.000' });

    // Two people booking in the same delivery at once cannot both succeed.
    const rest = [{ lineId: one!.id, qty: '6' }, { lineId: two!.id, qty: '1' }];
    const answers = await Promise.all([receive(rest), receive(rest)]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
    const final = await get();
    expect(final.status).toBe('received');
    expect(final.lines.map((l) => l.receivedQty)).toEqual(['10.000', '1.000']);
    expect(final.receipts).toHaveLength(2);
    expect(await admin.level(item.id, store.id)).toMatchObject({ onHand: '10.000' });
    await reconciles();
  });

  it('cannot be received after it was cancelled, or cancelled after it was received', async () => {
    const item = await admin.item();
    const store = await admin.store();
    const cancelled = await admin.order([{ itemId: item.id, qty: '1', unitCost: '1' }]);
    await keeper.post(`/api/v1/purchase-orders/${cancelled.id}/cancel`, { version: cancelled.version });
    const receive = (order: PurchaseOrderDetail) => keeper.keyed('post', `/api/v1/purchase-orders/${order.id}/receipts`, {
      locationId: store.id, lines: [{ lineId: order.lines[0]!.id, qty: '1' }],
    });
    expect((await receive(cancelled)).status).toBe(409);
    const received = await admin.order([{ itemId: item.id, qty: '1', unitCost: '1' }]);
    expect((await receive(received)).status).toBe(201);
    const { version } = await keeper.ok<PurchaseOrderDetail>(keeper.api().get(`/api/v1/purchase-orders/${received.id}`));
    expect((await keeper.keyed('post', `/api/v1/purchase-orders/${received.id}/cancel`, { version })).status).toBe(409);
    await reconciles();
  });
});
