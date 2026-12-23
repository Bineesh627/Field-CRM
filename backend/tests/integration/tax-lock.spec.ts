/**
 * The second condition on which Phase 6 was accepted: no tax invoice is issued before an accountant
 * has approved the tax configuration. Invoices without tax and everything already issued go on.
 */
import { randomUUID } from 'node:crypto';
import type { AuditEntry, FinanceReport, InvoiceDetail, Page, TaxApproval, TaxRate } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { commercialHelpers, day } from '../support/commercial.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let api: pg.Client;

beforeAll(async () => {
  t = await startApp();
  api = await connect(inject('database').apiUrl);
});
afterAll(async () => {
  await api.end();
  await t.close();
});

const code = (r: { status: number; body: { error?: { code: string; details?: Record<string, unknown> } } }) => [r.status, r.body.error?.code];

/** A company with one rate, nothing approved. */
async function company(prefix = 'lock') {
  // More companies than one address may sign up in an hour.
  for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    for (const limit of ['signup:ip', 'signup-verify:ip', 'login:ip', 'set-password:ip']) await t.worker.redis.reset(`${limit}:${ip}`);
  }
  const tenant: TestTenant = await t.createTenant(prefix);
  const admin = commercialHelpers(t, tenant);
  const accounts = commercialHelpers(t, tenant, (await t.createSignedInUser(tenant, ['accounts'])).token);
  const customerId = (await admin.customer()).id;
  const newRate = (body: object = {}) => admin.ok<TaxRate>(admin.api().create('/api/v1/tax-rates').send({ name: `Rate ${randomUUID().slice(0, 4)}`, ratePercent: '5', ...body }), 201);
  const rate = await newRate();
  const state = (f = admin) => f.ok<TaxApproval>(f.api().get('/api/v1/tax-approval'));
  const approve = async (body: object = {}, f = admin) =>
    f.keyed('post', '/api/v1/tax-approval', { accountantName: 'A. Accountant', country: 'AE', approvedOn: day(0), configurationId: (await state()).configurationId, ...body });
  const draft = (taxRateId: string | null = rate.id) => accounts.draft(customerId, [{ unitPrice: '100', taxRateId }]);
  const issue = (invoice: { id: string; version: number }) => accounts.keyed('post', `/api/v1/invoices/${invoice.id}/issue`, { version: invoice.version });
  const settings = (body: object) => admin.ok(admin.api().patch('/api/v1/settings').send(body));
  return { tenant, admin, accounts, customerId, rate, newRate, state, approve, draft, issue, settings };
}

describe('before anybody has approved the tax configuration', () => {
  it('no invoice with tax is issued, by anybody, and the refusal uses up no number', async () => {
    const c = await company();
    expect(await c.state(c.accounts)).toMatchObject({ state: 'never_approved', approval: null });
    const taxed = await c.draft();
    expect(code(await c.issue(taxed))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    expect(code(await c.admin.keyed('post', `/api/v1/invoices/${taxed.id}/issue`, { version: taxed.version }))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    expect(await c.accounts.getInvoice(taxed.id)).toMatchObject({ state: 'draft', number: null });

    // Without tax it goes on as before, and gets the first number.
    expect((await c.issue(await c.draft(null))).body).toMatchObject({ state: 'unpaid', number: '1' });
    // A rate of zero is a statement about tax as well.
    const zero = await c.newRate({ ratePercent: '0' });
    expect(code(await c.issue(await c.draft(zero.id)))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    // One taxed line among others is enough.
    const mixed = await c.accounts.draft(c.customerId, [{}, { taxRateId: c.rate.id }]);
    expect(code(await c.issue(mixed))).toEqual([409, 'TAX_INVOICING_LOCKED']);
  });

  it('the database itself refuses it, whatever a service does', async () => {
    const c = await company();
    const taxed = await c.draft();
    const plain = await c.draft(null);
    await inTenant(api, c.tenant.id, async () => {
      const issue = (id: string) => sqlState(api, `UPDATE invoices SET document_status = 'issued', number = 900, issued_at = now(), issued_by = $2, snapshot = '{}' WHERE id = $1`, [id, c.tenant.adminId]);
      expect(await issue(taxed.id)).toBe('CF007');
      expect(await issue(plain.id)).toBeNull();
    });
  });

  it('a quotation with tax can still be sent, approved and drafted as an invoice', async () => {
    const c = await company();
    const quote = await c.admin.quotation(c.customerId, [{ taxRateId: c.rate.id }]);
    const sent = await c.admin.post<{ version: number }>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    await c.admin.post(`/api/v1/quotations/${quote.id}/approve`, { version: sent.version });
    const draft = await c.accounts.post<InvoiceDetail>('/api/v1/invoices', { quotationId: quote.id, dueOn: day(5) }, 201);
    expect(code(await c.issue(draft))).toEqual([409, 'TAX_INVOICING_LOCKED']);
  });
});

describe('an approval', () => {
  it('opens tax invoicing and records who approved what', async () => {
    const c = await company();
    const taxed = await c.draft();
    expect((await c.approve({ note: 'Letter of 1 December' })).status).toBe(201);
    expect(await c.state(c.accounts)).toMatchObject({
      state: 'open', approval: { accountantName: 'A. Accountant', country: 'AE', approvedOn: day(0), note: 'Letter of 1 December', recordedBy: 'Admin' },
    });
    expect((await c.issue(taxed)).body).toMatchObject({ state: 'unpaid', number: '1', tax: '5.000', total: '105.000' });
    const { items } = await c.admin.ok<Page<AuditEntry>>(c.admin.api().get('/api/v1/audit-log?entity=tax_approval'));
    expect(items).toMatchObject([{ action: 'tax_approval.recorded', userId: c.tenant.adminId, changes: { accountantName: 'A. Accountant', country: 'AE' } }]);
    expect(JSON.stringify(items[0]!.changes)).toContain(c.rate.id);
  });

  it('is given only by an administrator, completely, for the configuration they saw', async () => {
    const c = await company();
    expect((await c.approve({}, c.accounts)).status).toBe(403);
    for (const wrong of [{ accountantName: ' ' }, { country: 'XX' }, { country: 'Dubai' }, { approvedOn: day(2) }, { approvedOn: 'today' }, { configurationId: undefined }]) {
      expect((await c.approve(wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    const { configurationId } = await c.state();
    await c.newRate();
    expect(code(await c.approve({ configurationId }))).toEqual([409, 'TAX_CONFIGURATION_CHANGED']);
    expect(await c.state()).toMatchObject({ state: 'never_approved' });
    const empty = commercialHelpers(t, await t.createTenant('norate'));
    const now = await empty.ok<TaxApproval>(empty.api().get('/api/v1/tax-approval'));
    expect(code(await empty.keyed('post', '/api/v1/tax-approval', { accountantName: 'A', country: 'IN', approvedOn: day(0), configurationId: now.configurationId })))
      .toEqual([409, 'NO_TAX_RATES']);
  });

  it.each<[string, (c: Awaited<ReturnType<typeof company>>) => Promise<unknown>]>([
    ['a percentage', (c) => c.admin.ok(c.admin.api().patch(`/api/v1/tax-rates/${c.rate.id}`).send({ ratePercent: '6' }))],
    ['a name', (c) => c.admin.ok(c.admin.api().patch(`/api/v1/tax-rates/${c.rate.id}`).send({ name: 'Other' }))],
    ['a new rate', (c) => c.newRate()],
    ['a new rate with parts', (c) => c.newRate({ ratePercent: '18', components: [{ name: 'A', ratePercent: '9' }, { name: 'B', ratePercent: '9' }] })],
    ['a rate taken out of use', async (c) => c.admin.ok(c.admin.api().patch(`/api/v1/tax-rates/${(await c.admin.ok<TaxRate[]>(c.admin.api().get('/api/v1/tax-rates'))).find((r) => r.id !== c.rate.id)!.id}`).send({ active: false }))],
    ['the rounding', (c) => c.settings({ roundingMode: 'half_even' })],
    ['rounding by document', (c) => c.settings({ roundingLevel: 'document' })],
    ['the smallest coin', (c) => c.settings({ cashIncrement: '0.25' })],
    ['prices with tax inside', (c) => c.settings({ priceIncludesTax: true })],
    ['the decimals', (c) => c.settings({ currencyDecimals: 3 })],
    ['the currency', (c) => c.settings({ currency: 'INR' })],
  ])('ends when somebody changes %s', async (_, change) => {
    const c = await company();
    await c.newRate();
    await c.admin.ok(c.approve(), 201);
    await change(c);
    expect(await c.state()).toMatchObject({ state: 'changed', approval: { accountantName: 'A. Accountant' } });
    expect(code(await c.issue(await c.draft()))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    await c.admin.ok(c.approve(), 201);
    expect((await c.issue(await c.draft())).status).toBe(200);
  });

  it('does not end over what has nothing to do with tax', async () => {
    const c = await company();
    await c.admin.ok(c.approve(), 201);
    await c.settings({ name: 'New name', locale: 'ar', timezone: 'Asia/Kolkata', documentDetails: 'Street 5', currencyDisplay: 'symbol' });
    await c.admin.ok(c.admin.api().patch(`/api/v1/tax-rates/${c.rate.id}`).send({ isDefault: true }));
    expect(await c.state()).toMatchObject({ state: 'open' });
  });

  it('can be withdrawn, and neither it nor the withdrawal can be altered or removed', async () => {
    const c = await company();
    await c.admin.ok(c.approve(), 201);
    expect((await c.accounts.keyed('post', '/api/v1/tax-approval/withdraw', {})).status).toBe(403);
    expect(await c.admin.ok(c.admin.keyed('post', '/api/v1/tax-approval/withdraw', { note: 'Accountant changed' }))).toMatchObject({ state: 'withdrawn' });
    expect((await c.admin.keyed('post', '/api/v1/tax-approval/withdraw', {})).status).toBe(409);
    expect(code(await c.issue(await c.draft()))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    await inTenant(api, c.tenant.id, async () => {
      for (const statement of [`UPDATE tax_approvals SET decision = 'approved'`, `UPDATE tax_approvals SET configuration = '{}'`, 'DELETE FROM tax_approvals']) {
        expect(await sqlState(api, statement), statement).toBe('42501');
      }
      // What was approved is written down by the database, not by whoever inserts it.
      await api.query(
        `INSERT INTO tax_approvals (tenant_id,decision,country,accountant_name,approved_on,configuration,recorded_by) VALUES ($1,'approved','AE','x','2026-01-01','{"forged":true}',$2)`,
        [c.tenant.id, c.tenant.adminId]);
      expect((await api.query('SELECT configuration = tax_configuration(tenant_id) AS real FROM tax_approvals ORDER BY seq DESC LIMIT 1')).rows).toEqual([{ real: true }]);
    });
  });

  it('is of one company only', async () => {
    const [mine, theirs] = [await company(), await company('other')];
    await mine.admin.ok(mine.approve(), 201);
    expect(await theirs.state()).toMatchObject({ state: 'never_approved', approval: null });
    expect(code(await theirs.issue(await theirs.draft()))).toEqual([409, 'TAX_INVOICING_LOCKED']);
  });
});

describe('a draft from before', () => {
  it('cannot carry a rate that was changed after it was written past a new approval', async () => {
    const c = await company();
    const old = await c.draft();
    await c.admin.ok(c.admin.api().patch(`/api/v1/tax-rates/${c.rate.id}`).send({ ratePercent: '7' }));
    await c.admin.ok(c.approve(), 201);
    expect(code(await c.issue(old))).toEqual([409, 'TAX_LINES_OUTDATED']);
    await inTenant(api, c.tenant.id, async () => {
      expect(await sqlState(api, `UPDATE invoices SET document_status = 'issued', number = 900, issued_at = now(), issued_by = $2, snapshot = '{}' WHERE id = $1`, [old.id, c.tenant.adminId])).toBe('CF008');
    });
    // Saved again, it is worked out with the approved rate.
    const lines = [{ description: 'Service', quantity: '1', unitPrice: '100', taxRateId: c.rate.id }];
    const saved = await c.accounts.ok<InvoiceDetail>(c.accounts.keyed('patch', `/api/v1/invoices/${old.id}`, { version: old.version, lines }));
    expect((await c.issue(saved)).body).toMatchObject({ tax: '7.000', total: '107.000' });
  });

  it('cannot carry rounding that was changed after it was written past a new approval', async () => {
    const c = await company();
    await c.settings({ cashIncrement: '1' });
    const old = await c.accounts.draft(c.customerId, [{ unitPrice: '9.99', taxRateId: c.rate.id }]);
    expect(old.total).toBe('10.000');
    await c.settings({ cashIncrement: '0' });
    await c.admin.ok(c.approve(), 201);
    expect(code(await c.issue(old))).toEqual([409, 'TAX_LINES_OUTDATED']);
  });
});

describe('an agreed quotation', () => {
  it('is never invoiced at other amounts than agreed, nor with settings that nobody approved', async () => {
    const c = await company();
    await c.admin.ok(c.approve(), 201);
    const quote = await c.admin.quotation(c.customerId, [{ quantity: '3', unitPrice: '33.33', taxRateId: c.rate.id }]);
    const sent = await c.admin.post<{ version: number }>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    await c.admin.post(`/api/v1/quotations/${quote.id}/approve`, { version: sent.version });
    await c.settings({ priceIncludesTax: true });
    const draft = await c.accounts.post<InvoiceDetail>('/api/v1/invoices', { quotationId: quote.id, dueOn: day(5) }, 201);
    expect(draft.total).toBe(quote.total);
    expect(code(await c.issue(draft))).toEqual([409, 'TAX_INVOICING_LOCKED']);
    // Approving the new settings does not cover amounts worked out with the old ones: a person decides.
    await c.admin.ok(c.approve(), 201);
    expect(code(await c.issue(draft))).toEqual([409, 'TAX_LINES_OUTDATED']);
    expect(await c.accounts.getInvoice(draft.id)).toMatchObject({ state: 'draft', total: quote.total });
    await c.settings({ priceIncludesTax: false });
    await c.admin.ok(c.approve(), 201);
    expect((await c.issue(draft)).body).toMatchObject({ state: 'unpaid', total: quote.total });
  });
});

describe('what was issued before the lock closed', () => {
  it('is paid, credited, refunded and reported as ever, and the books agree', async () => {
    const c = await company();
    await c.admin.ok(c.approve(), 201);
    const invoice = (await c.issue(await c.draft())).body as InvoiceDetail;
    const second = (await c.issue(await c.draft())).body as InvoiceDetail;
    await c.newRate();
    expect(await c.state()).toMatchObject({ state: 'changed' });
    await c.admin.ok(c.admin.pay(invoice.id, '105'), 201);
    const credited = await c.admin.post<InvoiceDetail>(`/api/v1/invoices/${invoice.id}/credit-notes`, { reason: 'Back', lines: [{ lineId: invoice.lines[0]!.id, quantity: '1' }] }, 201);
    expect(credited.creditNotes[0]).toMatchObject({ total: '105.000' });
    await c.admin.post(`/api/v1/invoices/${invoice.id}/refunds`, { paymentId: credited.payments[0]!.id, amount: '105', method: 'cash', reason: 'Back' }, 201);
    await c.admin.post(`/api/v1/invoices/${second.id}/void`, { version: second.version, reason: 'Mistake' });
    const report = await c.admin.ok<FinanceReport>(c.admin.api().get(`/api/v1/reports/finance?from=${day(-1)}&to=${day(1)}`));
    expect(report.reconciliation).toMatchObject({ balanced: true });
    expect(report.reconciliation.checks.filter((check) => check.differences !== 0)).toEqual([]);
    expect(report.currencies[0]).toMatchObject({ outstanding: '0.000', received: '105.000', refunded: '105.000' });
  });
});
