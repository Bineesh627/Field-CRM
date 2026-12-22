import type { ExportJob, FinanceReport, InvoiceDetail, Metric, OperationsReport, SalesReport } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { cleanup } from '../../apps/backend/src/worker/jobs.js';
import { commercialHelpers, day } from '../support/commercial.js';
import type { Job } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let admin: ReturnType<typeof commercialHelpers>;
let owner: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('rep');
  admin = commercialHelpers(t, a);
  owner = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await owner.end();
  await t.close();
});

const period = `from=${day(-1)}&to=${day(1)}`;
const finance = (query = period) => admin.ok<FinanceReport>(admin.api().get(`/api/v1/reports/finance?${query}`));
const code = (response: { status: number; body: { error?: { code: string } } }) => [response.status, response.body.error?.code];
const metric = (metrics: Metric[], key: string) => metrics.find((m) => m.key === key)!;

describe('the finance report', () => {
  it('gives the figures worked out by hand, and they reconcile', async () => {
    const customer = await admin.customer({ name: '=Formula, "Trading"' });
    const five = await admin.taxRate('Five', '5');
    const split = await admin.taxRate('Eighteen', '18', [{ name: 'A', ratePercent: '9' }, { name: 'B', ratePercent: '9' }]);

    // 1: 200 + 10 = 210, half paid. 2: 100 + 18 = 118, paid, one half credited, 59 refunded.
    // 3: 50, voided. 4: 300, unpaid.
    const one = await admin.invoice(customer.id, [{ quantity: '2', unitPrice: '100', taxRateId: five.id }]);
    await admin.ok(admin.pay(one.id, '105'), 201);
    const two = await admin.invoice(customer.id, [{ quantity: '2', unitPrice: '50', taxRateId: split.id }]);
    const paid = await admin.ok<InvoiceDetail>(admin.pay(two.id, '118'), 201);
    await admin.post(`/api/v1/invoices/${two.id}/credit-notes`, { reason: 'Half back', lines: [{ lineId: two.lines[0]!.id, quantity: '1' }] }, 201);
    await admin.post(`/api/v1/invoices/${two.id}/refunds`, { paymentId: paid.payments[0]!.id, amount: '59', method: 'cash', reason: 'Half back' }, 201);
    const three = await admin.invoice(customer.id, [{ unitPrice: '50' }]);
    await admin.post(`/api/v1/invoices/${three.id}/void`, { version: three.version, reason: 'Mistake' });
    await admin.invoice(customer.id, [{ unitPrice: '300' }]);
    // A draft is no income.
    await admin.draft(customer.id, [{ unitPrice: '9999' }]);

    const report = await finance();
    expect(report.reconciliation.checks.filter((c) => c.differences !== 0)).toEqual([]);
    expect(report.reconciliation.balanced).toBe(true);
    expect(report.currencies).toHaveLength(1);
    expect(report.currencies[0]).toMatchObject({
      currency: 'AED',
      invoiced: { count: 4, subtotal: '650.000', tax: '28.000', rounding: '0.000', total: '678.000' },
      voided: { count: 1, total: '50.000' },
      credited: { count: 1, subtotal: '50.000', tax: '9.000', total: '59.000' },
      net: { count: 3, subtotal: '550.000', tax: '19.000', total: '569.000' },
      received: '223.000', refunded: '59.000', outstanding: '405.000', overdue: '0.000',
      ageing: { notDue: '405.000', days30: '0.000' },
      taxes: [
        { name: 'A', ratePercent: '9.0000', invoiced: '9.000', credited: '4.500', net: '4.500' },
        { name: 'B', ratePercent: '9.0000', invoiced: '9.000', credited: '4.500', net: '4.500' },
        { name: 'Five', ratePercent: '5.0000', invoiced: '10.000', credited: '0.000', net: '10.000' },
      ],
    });
    // Before any of this happened nothing was owed.
    expect((await finance(`from=${day(-20)}&to=${day(-10)}`)).currencies.map((c) => c.outstanding)).toEqual(['0.000']);
  });

  it('puts what is late in its place', async () => {
    const b = await t.createTenant('late');
    const other = commercialHelpers(t, b);
    const customer = await other.customer();
    await other.invoice(customer.id, [{ unitPrice: '10' }], { dueOn: day(0) });
    await other.invoice(customer.id, [{ unitPrice: '20' }], { dueOn: day(9) });
    // Seen from a day by which the first is 40 days late.
    const report = await other.ok<FinanceReport>(other.api().get(`/api/v1/reports/finance?from=${day(0)}&to=${day(40)}`));
    expect(report.currencies[0]).toMatchObject({ outstanding: '30.000', overdue: '30.000', ageing: { notDue: '0.000', days30: '0.000', days60: '30.000' } });
    expect(report.reconciliation.balanced).toBe(true);
  });

  it('says so when stored figures do not agree', async () => {
    const b = await t.createTenant('broken');
    const other = commercialHelpers(t, b);
    const invoice = await other.invoice((await other.customer()).id, [{ unitPrice: '10' }]);
    // Only somebody with full control of the database can do this.
    await owner.query('SET session_replication_role = replica');
    await owner.query('UPDATE invoice_lines SET net_amount = 9, gross_amount = 9 WHERE invoice_id = $1', [invoice.id]);
    await owner.query('SET session_replication_role = DEFAULT');
    const report = await other.ok<FinanceReport>(other.api().get(`/api/v1/reports/finance?${period}`));
    expect(report.reconciliation.balanced).toBe(false);
    expect(report.reconciliation.checks.find((c) => c.key === 'invoice_lines_equal_invoice')).toMatchObject({ differences: 1 });
  });

  it('checks its period', async () => {
    for (const query of [`from=${day(1)}&to=${day(0)}`, 'from=2025-01-01&to=2026-06-01', 'from=yesterday&to=today', '']) {
      expect((await admin.api().get(`/api/v1/reports/finance?${query}`)).status, query).toBe(400);
    }
  });
});

describe('operations and sales', () => {
  it('counts completed work by the written definitions', async () => {
    const worker = await t.createSignedInUser(a, ['field_worker']);
    const mate = await t.createSignedInUser(a, ['field_worker']);
    const customer = await admin.customer();
    let hour = 0;
    const done = async (body: object = {}, people = [worker.id]) => {
      const start = new Date(Date.now() + ++hour * 7_200_000);
      let job = await admin.job({ customerId: customer.id, startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), ...body });
      for (const userId of people) job = await admin.ok<Job>(admin.keyed('post', `/api/v1/jobs/${job.id}/assign`, { version: job.version, userId }));
      return admin.finish(job.id);
    };
    const first = await done({}, [worker.id, mate.id]);
    await done();
    await done();
    await done({ parentJobId: first.id });

    const report = await admin.ok<OperationsReport>(admin.api().get(`/api/v1/reports/operations?${period}`));
    expect(metric(report.metrics, 'jobs_completed').value).toBe('4');
    // Three first visits, one of which was followed by a revisit.
    expect(metric(report.metrics, 'first_time_fix')).toMatchObject({ value: '66.7', outOf: 3, unit: 'percent' });
    expect(metric(report.metrics, 'revisits')).toMatchObject({ value: '25.0', outOf: 4 });
    expect(metric(report.metrics, 'first_time_fix_open').value).toBe('3');
    expect(metric(report.metrics, 'on_time_arrival')).toMatchObject({ value: '100.0', outOf: 4 });
    expect(metric(report.metrics, 'rating')).toMatchObject({ value: null, outOf: 0 });
    // Both people on the first job are credited with it; the total counts it once.
    const people = Object.fromEntries(report.technicians.map((p) => [p.userId, metric(p.metrics, 'jobs_completed').value]));
    expect(people).toEqual({ [worker.id]: '4', [mate.id]: '1' });

    const own = commercialHelpers(t, a, worker.token);
    const mine = await own.ok<{ metrics: Metric[] }>(own.api().get(`/api/v1/reports/personal?${period}`));
    expect(metric(mine.metrics, 'jobs_completed').value).toBe('4');
    expect((await own.api().get(`/api/v1/reports/personal?${period}&userId=${mate.id}`)).status).toBe(403);
    expect((await own.api().get(`/api/v1/reports/operations?${period}`)).status).toBe(403);
    const boss = await admin.ok<{ metrics: Metric[] }>(admin.api().get(`/api/v1/reports/personal?${period}&userId=${mate.id}`));
    expect(metric(boss.metrics, 'jobs_completed').value).toBe('1');
  });

  it('counts quotations that were sent and decided', async () => {
    const customer = await admin.customer();
    for (const decision of ['approve', 'approve', 'reject']) {
      const quote = await admin.quotation(customer.id, [{ unitPrice: '100' }]);
      const sent = await admin.post<{ version: number }>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
      await admin.post(`/api/v1/quotations/${quote.id}/${decision}`, { version: sent.version });
    }
    await admin.quotation(customer.id);
    const report = await admin.ok<SalesReport>(admin.api().get(`/api/v1/reports/sales?${period}`));
    expect(metric(report.metrics, 'quotations_sent').value).toBe('3');
    expect(metric(report.metrics, 'quotation_approval')).toMatchObject({ value: '66.7', outOf: 3 });
    expect(metric(report.metrics, 'quotations_value')).toMatchObject({ value: '200.000', currency: 'AED' });
  });
});

describe('CSV exports', () => {
  const request = (kind: string) => admin.post<ExportJob>('/api/v1/exports', { kind, from: day(-1), to: day(1) }, 202);
  async function file(kind: string): Promise<string[][]> {
    const job = await request(kind);
    expect(job.status).toBe('queued');
    expect(code(await admin.api().get(`/api/v1/exports/${job.id}/file`))).toEqual([409, 'EXPORT_NOT_READY']);
    await t.deliverOutbox();
    const response = await admin.api().get(`/api/v1/exports/${job.id}/file`).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (x: Buffer) => parts.push(x));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/csv');
    expect(response.headers['content-disposition']).toContain(`${kind}_`);
    const text = (response.body as Buffer).toString('utf8');
    expect(text.startsWith('\uFEFF')).toBe(true);
    return parse(text.slice(1));
  }
  /** A reader of its own, so the writer is not checked against itself. */
  function parse(text: string): string[][] {
    const rows: string[][] = [[]];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { rows.at(-1)!.push(cell); cell = ''; }
      else if (c === '\n') { rows.at(-1)!.push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
      else cell += c;
    }
    return rows.slice(0, -1);
  }
  const column = (rows: string[][], name: string) => rows.slice(1).map((r) => r[rows[0]!.indexOf(name)]!);
  const total = (values: string[]) => (values.reduce((s, v) => s + Math.round(Number(v) * 1000), 0) / 1000).toFixed(3);

  it('hold the same totals as the finance report', async () => {
    const { invoiced, received, refunded, credited, outstanding } = (await finance()).currencies[0]!;
    const invoices = await file('invoices');
    expect(total(column(invoices, 'total'))).toBe(invoiced.total);
    expect(total(column(invoices, 'balance'))).toBe(outstanding);
    const lines = await file('invoice_lines');
    expect(total(column(lines, 'net'))).toBe(invoiced.subtotal);
    expect(total(column(lines, 'tax'))).toBe(invoiced.tax);
    const payments = await file('payments');
    expect(total(column(payments, 'amount'))).toBe((Number(received) - Number(refunded)).toFixed(3));
    expect(total(column(await file('credit_notes'), 'total'))).toBe(credited.total);
    // A name that a spreadsheet would run as a formula arrives as text.
    expect(column(invoices, 'customer')).toContain(`'=Formula, "Trading"`);
  });

  it('work for every kind', async () => {
    const item = await admin.item();
    await admin.adjust(item.id, (await admin.store()).id, '3');
    for (const kind of ['quotations', 'jobs', 'stock_movements', 'stock_levels']) {
      const rows = await file(kind);
      expect(rows.length, kind).toBeGreaterThan(1);
      expect(new Set(rows.map((r) => r.length)).size, kind).toBe(1);
    }
  });

  it('are for administrators, are written once and are not kept for ever', async () => {
    for (const role of ['accounts', 'supervisor'] as const) {
      const user = commercialHelpers(t, a, (await t.createSignedInUser(a, [role])).token);
      expect((await user.keyed('post', '/api/v1/exports', { kind: 'invoices', from: day(-1), to: day(1) })).status).toBe(403);
    }
    const job = await request('jobs');
    await t.deliverOutbox();
    await cleanup({ config: t.config, db: t.workerDb }, new Date(Date.now() + 8 * 86_400_000));
    expect(code(await admin.api().get(`/api/v1/exports/${job.id}/file`))).toEqual([410, 'EXPORT_EXPIRED']);
    const list = await admin.ok<{ items: ExportJob[] }>(admin.api().get('/api/v1/exports'));
    expect(list.items.find((e) => e.id === job.id)).toMatchObject({ status: 'expired' });
    expect(JSON.stringify(list)).not.toContain('content');
  });
});
