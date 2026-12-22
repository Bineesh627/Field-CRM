/** One company's staff against another company's money, stock, contracts and clocks, over HTTP. */
import { randomUUID } from 'node:crypto';
import type { ExportJob, InvoiceDetail, SlaPolicy } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commercialHelpers, day } from '../support/commercial.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let mine: ReturnType<typeof commercialHelpers>;
let theirs: ReturnType<typeof commercialHelpers>;
let v: Awaited<ReturnType<typeof fill>>;

async function fill(h: ReturnType<typeof commercialHelpers>) {
  const customer = await h.customer({ name: 'VICTIM' });
  const rate = await h.taxRate('VICTIM rate', '5');
  const item = await h.item({ name: 'VICTIM item' });
  const store = await h.store('VICTIM store');
  await h.adjust(item.id, store.id, '5');
  const job = await h.job({ customerId: customer.id });
  const reservation = await h.post<{ id: string }>('/api/v1/stock/reservations', { itemId: item.id, locationId: store.id, jobId: job.id, qty: '1' }, 201);
  const order = await h.order([{ itemId: item.id, qty: '2', unitCost: '1' }]);
  const contract = await h.contract(customer.id, { name: 'VICTIM contract' });
  const quote = await h.quotation(customer.id, [{ description: 'VICTIM offer' }]);
  const draft = await h.draft(customer.id, [{ description: 'VICTIM bill' }]);
  const open = await h.invoice(customer.id, [{ description: 'VICTIM bill' }]);
  const paid = await h.ok<InvoiceDetail>(h.pay(open.id, '10'), 201);
  const policy = await h.post<SlaPolicy>('/api/v1/sla/policies', {
    name: 'VICTIM policy', priority: 'high', responseMinutes: 60, resolutionMinutes: 120, businessHoursOnly: false, rules: [],
  }, 201);
  const file = await h.post<ExportJob>('/api/v1/exports', { kind: 'invoices', from: day(-1), to: day(1) }, 202);
  return { customer, rate, item, store, job, reservation, order, contract, quote, draft, open: paid, policy, file };
}

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('com-a');
  b = await t.createTenant('com-b');
  mine = commercialHelpers(t, a);
  theirs = commercialHelpers(t, b);
  v = await fill(theirs);
  await t.deliverOutbox();
});
afterAll(() => t.close());

describe('another company’s commercial records', () => {
  it('cannot be read or changed by ID', async () => {
    const version = 1;
    const payment = v.open.payments[0]!.id;
    const get = (path: string) => mine.api().get(`/api/v1/${path}`);
    const post = (path: string, body: object = {}) => mine.keyed('post', `/api/v1/${path}`, body);
    const patch = (path: string, body: object = {}) => mine.api().patch(`/api/v1/${path}`).send({ version, ...body });
    const calls: Array<[string, PromiseLike<{ status: number; text: string }>]> = [
      ['item', get(`items/${v.item.id}`)],
      ['order', get(`purchase-orders/${v.order.id}`)],
      ['contract', get(`contracts/${v.contract.id}`)],
      ['quotation', get(`quotations/${v.quote.id}`)],
      ['invoice', get(`invoices/${v.open.id}`)],
      ['clock', get(`sla/jobs/${v.job.id}`)],
      ['file', get(`exports/${v.file.id}/file`)],
      ['edit item', patch(`items/${v.item.id}`, { name: 'x' })],
      ['archive item', post(`items/${v.item.id}/archive`, { version })],
      ['edit place', patch(`stock-locations/${v.store.id}`, { name: 'x' })],
      ['release', post(`stock/reservations/${v.reservation.id}/release`)],
      ['cancel order', post(`purchase-orders/${v.order.id}/cancel`, { version })],
      ['edit contract', patch(`contracts/${v.contract.id}`, { name: 'x' })],
      ['cancel contract', post(`contracts/${v.contract.id}/cancel`, { version, reason: 'x' })],
      ['edit quotation', patch(`quotations/${v.quote.id}`, { lines: [mine.line()] })],
      ['send quotation', post(`quotations/${v.quote.id}/send`, { version })],
      ['approve quotation', post(`quotations/${v.quote.id}/approve`, { version })],
      ['edit invoice', patch(`invoices/${v.draft.id}`, { lines: [mine.line()] })],
      ['discard', post(`invoices/${v.draft.id}/discard`, { version })],
      ['issue', post(`invoices/${v.draft.id}/issue`, { version })],
      ['void', post(`invoices/${v.open.id}/void`, { version: v.open.version, reason: 'x' })],
      ['pay', post(`invoices/${v.open.id}/payments`, { amount: '1', method: 'cash' })],
      ['credit', post(`invoices/${v.open.id}/credit-notes`, { reason: 'x', lines: [{ lineId: v.open.lines[0]!.id, quantity: '1' }] })],
      ['refund', post(`invoices/${v.open.id}/refunds`, { paymentId: payment, amount: '1', method: 'cash', reason: 'x' })],
      ['remind', post(`invoices/${v.open.id}/reminders`)],
      ['edit policy', patch(`sla/policies/${v.policy.id}`, { name: 'x' })],
    ];
    for (const [name, call] of calls) {
      const response = await call;
      expect([name, response.status]).toEqual([name, 404]);
      expect(response.text, name).not.toContain('VICTIM');
    }
  });

  it('cannot be named inside a record of one’s own', async () => {
    const own = { customer: await mine.customer(), item: await mine.item(), store: await mine.store() };
    const job = await mine.job({ customerId: own.customer.id });
    await mine.adjust(own.item.id, own.store.id, '5');
    const invoice = await mine.invoice(own.customer.id);
    const paid = await mine.ok<InvoiceDetail>(mine.pay(invoice.id, '10'), 201);
    const post = (path: string, body: object) => mine.keyed('post', `/api/v1/${path}`, body);
    const { jobTypeId } = await mine.setup();
    const lines = [mine.line()];
    const calls: Array<[string, PromiseLike<{ status: number; text: string }>]> = [
      ['quotation customer', post('quotations', { customerId: v.customer.id, lines })],
      ['quotation job', post('quotations', { customerId: own.customer.id, jobId: v.job.id, lines })],
      ['quotation rate', post('quotations', { customerId: own.customer.id, lines: [mine.line({ taxRateId: v.rate.id })] })],
      ['quotation item', post('quotations', { customerId: own.customer.id, lines: [mine.line({ itemId: v.item.id })] })],
      ['invoice customer', post('invoices', { customerId: v.customer.id, lines })],
      ['invoice rate', post('invoices', { customerId: own.customer.id, lines: [mine.line({ taxRateId: v.rate.id })] })],
      ['invoice quotation', post('invoices', { quotationId: v.quote.id })],
      ['contract customer', post('contracts', { customerId: v.customer.id, name: 'x', startsOn: day(0), endsOn: day(9), visitsTotal: 1 })],
      ['renewal', post('contracts', { customerId: own.customer.id, name: 'x', startsOn: day(0), endsOn: day(9), visitsTotal: 1, renewsContractId: v.contract.id })],
      ['job contract', post('jobs', { customerId: own.customer.id, jobTypeId, contractId: v.contract.id })],
      ['order item', post('purchase-orders', { supplier: 'x', lines: [{ itemId: v.item.id, qty: '1', unitCost: '1' }] })],
      ['take their stock', post('stock/issue', { itemId: v.item.id, fromLocationId: v.store.id, toLocationId: own.store.id, qty: '1' })],
      ['issue from their store', post('stock/issue', { itemId: own.item.id, fromLocationId: v.store.id, toLocationId: own.store.id, qty: '1' })],
      ['use for their job', post('stock/use', { itemId: own.item.id, locationId: own.store.id, jobId: v.job.id, qty: '1' })],
      ['late use for their job', post('stock/use', { itemId: own.item.id, locationId: own.store.id, jobId: v.job.id, qty: '1', offlineId: randomUUID() })],
      ['reserve for their job', post('stock/reservations', { itemId: own.item.id, locationId: own.store.id, jobId: v.job.id, qty: '1' })],
      ['receive their order', post(`purchase-orders/${v.order.id}/receipts`, { locationId: own.store.id, lines: [{ lineId: v.order.lines[0]!.id, qty: '1' }] })],
      ['refund their payment', post(`invoices/${paid.id}/refunds`, { paymentId: v.open.payments[0]!.id, amount: '1', method: 'cash', reason: 'x' })],
      ['credit their line', post(`invoices/${paid.id}/credit-notes`, { reason: 'x', lines: [{ lineId: v.open.lines[0]!.id, quantity: '1' }] })],
      ['item rate', post('items', { sku: 'X1', name: 'x', taxRateId: v.rate.id })],
      ['their person’s van', post('stock-locations', { kind: 'van', name: 'x', userId: b.adminId })],
      ['tell their person', post('sla/policies', {
        name: 'x', priority: 'low', responseMinutes: 1, resolutionMinutes: 2, businessHoursOnly: false,
        rules: [{ target: 'response', thresholdPercent: 50, notifyUserId: b.adminId }],
      })],
      ['tenant in the body', post('invoices', { tenantId: b.id, customerId: own.customer.id, lines })],
    ];
    for (const [name, call] of calls) {
      const response = await call;
      expect([400, 404], `${name}: ${response.status} ${response.text}`).toContain(response.status);
      expect(response.text, name).not.toContain('VICTIM');
    }
    expect((await mine.getJob(job.id)).id).toBe(job.id);
  });

  it('never appear in lists, reports or files', async () => {
    const lists = [
      'items', 'stock-locations', 'stock/levels', 'stock/movements', 'stock/reservations', 'stock/holds', 'purchase-orders', 'contracts',
      'quotations', 'invoices', 'sla/policies', 'sla/jobs', 'exports', 'tax-rates/active',
      ...['operations', 'sales', 'finance', 'stock', 'personal'].map((r) => `reports/${r}?from=${day(-1)}&to=${day(1)}`),
      `stock/movements?itemId=${v.item.id}`, `invoices?customerId=${v.customer.id}`, `contracts?customerId=${v.customer.id}`,
    ];
    const secrets = ['VICTIM', v.customer.id, v.item.id, v.open.id, v.contract.id, v.quote.id, v.job.id, v.policy.id, v.file.id, b.adminId];
    for (const path of lists) {
      const response = await mine.api().get(`/api/v1/${path}`);
      expect(response.status, `${path} ${response.text}`).toBe(200);
      for (const secret of secrets) expect(response.text, path).not.toContain(secret);
    }
    // The same lists do show them to their owner, so the check above can fail.
    expect((await theirs.api().get('/api/v1/invoices')).text).toContain(v.open.id);
    const file = await mine.post<ExportJob>('/api/v1/exports', { kind: 'invoices', from: day(-1), to: day(1) }, 202);
    await t.deliverOutbox();
    const text = await mine.api().get(`/api/v1/exports/${file.id}/file`);
    expect(text.status).toBe(200);
    expect(text.text).not.toContain('VICTIM');
  });

  it('are exactly as they were', async () => {
    expect(await theirs.getInvoice(v.open.id)).toEqual(v.open);
    expect(await theirs.getInvoice(v.draft.id)).toEqual(v.draft);
    expect(await theirs.level(v.item.id, v.store.id)).toMatchObject({ onHand: '5.000', reserved: '1.000' });
    expect(await theirs.getContract(v.contract.id)).toEqual(v.contract);
  });
});
