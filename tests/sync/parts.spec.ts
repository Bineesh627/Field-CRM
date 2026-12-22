/** Parts taken from the van while there is no connection (P6-07). */
import type { SyncReviewDetail } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commercialHelpers } from '../support/commercial.js';
import { Phone } from '../support/device.js';
import { fieldHelpers, type Setup } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { assignedJob } from '../support/phone.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let setup: Setup;
let hours = 1;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('parts');
  f = fieldHelpers(t, a);
  setup = await f.setup();
});
afterAll(() => t.close());

describe('parts used without a connection', () => {
  async function withVan(qty: string) {
    const c = commercialHelpers(t, a);
    const user = await t.createSignedInUser(a, ['field_worker']);
    const w = { id: user.id, email: user.email, phone: new Phone(t, a) };
    const job = await assignedJob(f, w.id, (hours += 1.5), {});
    const van = await c.van(w.id);
    const item = await c.item({ name: 'Capacitor' });
    if (Number(qty)) await c.adjust(item.id, van.id, qty);
    expect(await w.phone.signIn(w.email)).toBe('ok');
    const use = (amount: string) => w.phone.capture.useStock(job.id, {
      itemId: item.id, locationId: van.id, qty: amount, sku: item.sku, name: item.name, unit: item.unit,
    });
    return { ...w, c, job, van, item, use };
  }

  it('leave the van once, even when the answer is lost', async () => {
    const { phone, job, van, item, use, c } = await withVan('5');
    expect((await phone.store.catalog()).van).toMatchObject({ locationId: van.id });
    expect((await phone.store.catalog()).van!.items[0]).toMatchObject({ id: item.id, onHand: '5.000' });
    phone.online = false;
    await use('2');
    phone.online = true;
    let once = true;
    phone.fault = (method, path) => (method === 'POST' && path.endsWith('/stock/use') && once ? ((once = false), 'lost-answer') : undefined);
    expect(await phone.sync()).toBe('offline');
    await phone.restart();
    expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    expect(await c.level(item.id, van.id)).toMatchObject({ onHand: '3.000' });
    expect((await phone.view(job.id)).job.partsUsed).toMatchObject([{ sku: item.sku, qty: '2.000', held: false }]);
  });

  it('wait for the storekeeper when the books show too few, and never go below zero', async () => {
    const { phone, job, van, item, use, c } = await withVan('1');
    phone.online = false;
    await use('3');
    phone.online = true;
    expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    expect(await c.level(item.id, van.id)).toMatchObject({ onHand: '1.000' });
    expect((await phone.view(job.id)).job.partsUsed).toMatchObject([{ qty: '3.000', held: true }]);
    const { items } = await f.ok<{ items: Array<{ id: string; jobId: string }> }>(f.api().get('/api/v1/stock/holds?open=true'));
    const held = items.find((h) => h.jobId === job.id)!;
    await c.adjust(item.id, van.id, '2');
    await c.post(`/api/v1/stock/holds/${held.id}/resolve`, { decision: 'accept' });
    expect(await c.level(item.id, van.id)).toMatchObject({ onHand: '0.000' });
  });

  it('go to the storekeeper, not into the supervisor\'s parcel, when the job was cancelled', async () => {
    const { phone, job, van, item, use, c } = await withVan('5');
    phone.online = false;
    await phone.capture.addReading(job.id, { name: 'Temperature', value: 8 });
    await use('1');
    await f.ok(f.move(job.id, job.version, setup.status['cancelled']!.id, { reason: 'Customer called' }));
    phone.online = true;
    expect(await phone.sync()).toBe('ok');
    expect(await phone.waiting()).toBe(0);
    const { items } = await f.ok<{ items: Array<{ id: string }> }>(f.api().get(`/api/v1/sync/reviews?jobId=${job.id}`));
    const review = await f.ok<SyncReviewDetail>(f.api().get(`/api/v1/sync/reviews/${items[0]!.id}`));
    expect(review.operations.map((o) => o.type)).toEqual(['reading']);
    const holds = await f.ok<{ items: Array<{ jobId: string; qty: string }> }>(f.api().get('/api/v1/stock/holds?open=true'));
    expect(holds.items.filter((h) => h.jobId === job.id)).toMatchObject([{ qty: '1.000' }]);
    expect(await c.level(item.id, van.id)).toMatchObject({ onHand: '5.000' });
  });

  it('refuse a quantity that is not one', async () => {
    const { use } = await withVan('5');
    for (const qty of ['0', '-1', '1.2345', 'two']) await expect(use(qty)).rejects.toMatchObject({ code: 'QUANTITY' });
  });
});
