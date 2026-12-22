import { randomUUID } from 'node:crypto';
import type { FinanceReport, InvoiceDetail, QuotationDetail } from '@core-field/shared-types';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { type ProviderPayment, SettlementService } from '../../apps/backend/src/modules/billing/settlement.service.js';
import { sweep } from '../../apps/backend/src/worker/jobs.js';
import { commercialHelpers, day } from '../support/commercial.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let admin: ReturnType<typeof commercialHelpers>;
let accounts: ReturnType<typeof commercialHelpers>;
let customerId: string;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('bill');
  admin = commercialHelpers(t, a);
  accounts = commercialHelpers(t, a, (await t.createSignedInUser(a, ['accounts'])).token);
  customerId = (await admin.customer({ name: 'Al Noor', address: 'Street 1', email: `pay@${a.slug}.example` })).id;
});
afterAll(() => t.close());

const settings = (body: object) => admin.ok(admin.api().patch('/api/v1/settings').send(body));
const code = (response: { status: number; body: { error?: { code: string } } }) => [response.status, response.body.error?.code];
const sum = (values: string[]) => values.reduce((s, v) => s + Math.round(Number(v) * 1000), 0);

function addsUp(i: InvoiceDetail): void {
  expect(sum(i.lines.map((l) => l.net))).toBe(sum([i.subtotal]));
  expect(sum(i.lines.map((l) => l.tax))).toBe(sum([i.tax]));
  expect(sum(i.taxes.map((x) => x.amount))).toBe(sum([i.tax]));
  for (const l of i.lines) {
    expect(sum(l.taxes.map((x) => x.amount))).toBe(sum([l.tax]));
    expect(sum([l.net, l.tax])).toBe(sum([l.gross]));
  }
  expect(sum([i.subtotal, i.tax, i.roundingAdjustment])).toBe(sum([i.total]));
}

describe('tax calculation and rounding', () => {
  // UAE and India were chosen as markets; no tax rule of either comes with the product (PO-01).
  it.each(['AED', 'INR'])('starts a company that uses %s without any rate, and adds no tax by itself', async (currency) => {
    const company = commercialHelpers(t, await t.createTenant('notax', currency));
    expect(await company.ok(company.api().get('/api/v1/tax-rates'))).toEqual([]);
    const customer = await company.customer();
    const line = { description: 'Work', quantity: '1', unitPrice: '100' };
    // Leaving the choice out is refused; saying "no tax" is the company's own statement.
    const silent = await company.keyed('post', '/api/v1/invoices', { customerId: customer.id, lines: [line] });
    expect(silent.status).toBe(400);
    const draft = await company.post<InvoiceDetail>('/api/v1/invoices', { customerId: customer.id, lines: [{ ...line, taxRateId: null }] }, 201);
    expect(draft).toMatchObject({ currency, tax: '0.000', total: '100.000', taxes: [] });
  });

  it('splits a rate into its parts and adds up to the last digit', async () => {
    const parts = await admin.taxRate(`Two parts ${randomUUID().slice(0, 4)}`, '18', [
      { name: 'Part A', ratePercent: '9' }, { name: 'Part B', ratePercent: '9' },
    ]);
    expect(parts.components).toHaveLength(2);
    const draft = await accounts.draft(customerId, [
      { quantity: '3', unitPrice: '33.33', taxRateId: parts.id }, { quantity: '1.5', unitPrice: '19.99', discountAmount: '0.99', taxRateId: parts.id },
      { unitPrice: '10' },
    ]);
    addsUp(draft);
    expect(draft).toMatchObject({ subtotal: '138.990', total: '162.210' });
    expect(draft.taxes.map((x) => [x.name, x.amount])).toEqual([['Part A', '11.610'], ['Part B', '11.610']]);
  });

  it('refuses parts that do not add up to the rate', async () => {
    const response = await admin.api().create('/api/v1/tax-rates').send({
      name: 'Wrong', ratePercent: '18', components: [{ name: 'A', ratePercent: '9' }, { name: 'B', ratePercent: '8' }],
    });
    expect(response.status).toBe(400);
  });

  it('follows the company’s own rules', async () => {
    const five = await admin.taxRate(`Five ${randomUUID().slice(0, 4)}`, '5');
    const lines = [{ unitPrice: '0.10', taxRateId: five.id }, { unitPrice: '0.10', taxRateId: five.id }];
    try {
      // 0.005 a line rounds up twice; 0.01 on the document once.
      expect((await accounts.draft(customerId, lines)).tax).toBe('0.020');
      await settings({ roundingLevel: 'document' });
      const once = await accounts.draft(customerId, lines);
      expect(once.tax).toBe('0.010');
      addsUp(once);
      await settings({ roundingLevel: 'line', roundingMode: 'half_even' });
      expect((await accounts.draft(customerId, lines)).tax).toBe('0.000');

      await settings({ roundingMode: 'half_up', priceIncludesTax: true });
      const inclusive = await accounts.draft(customerId, [{ unitPrice: '105', taxRateId: five.id }]);
      expect(inclusive).toMatchObject({ subtotal: '100.000', tax: '5.000', total: '105.000', priceIncludesTax: true });

      await settings({ priceIncludesTax: false, cashIncrement: '0.25' });
      const coins = await accounts.draft(customerId, [{ unitPrice: '10.13' }]);
      expect(coins).toMatchObject({ subtotal: '10.130', roundingAdjustment: '0.120', total: '10.250' });
      addsUp(coins);
    } finally {
      await settings({ roundingLevel: 'line', roundingMode: 'half_up', priceIncludesTax: false, cashIncrement: '0' });
    }
  });

  it('needs a tax choice on every line and a discount within it', async () => {
    const send = (line: object) => accounts.keyed('post', '/api/v1/invoices', { customerId, lines: [{ description: 'x', quantity: '1', unitPrice: '5', ...line }] });
    expect((await send({})).status).toBe(400);
    expect((await send({ taxRateId: null, discountAmount: '5.001' })).status).toBe(400);
    expect((await send({ taxRateId: randomUUID() })).status).toBe(400);
    expect((await send({ taxRateId: null, quantity: '-1' })).status).toBe(400);
    expect((await send({ taxRateId: null, unitPrice: 5 })).status).toBe(400);
  });
});

describe('quotations', () => {
  it('are revised, never rewritten, and only the newest can be approved', async () => {
    const quote = await admin.quotation(customerId, [{ unitPrice: '100' }]);
    const sent = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    expect(sent.status).toBe('sent');
    const edit = await admin.api().patch(`/api/v1/quotations/${quote.id}`).send({ version: sent.version, lines: [admin.line()] });
    expect(code(edit)).toEqual([409, 'QUOTATION_NOT_DRAFT']);

    const revised = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/revise`, { version: sent.version });
    expect(revised).toMatchObject({ revision: 2, status: 'draft' });
    expect(revised.revisions.map((r) => r.status)).toEqual(['draft', 'superseded']);
    const changed = await admin.ok<QuotationDetail>(admin.api().patch(`/api/v1/quotations/${quote.id}`)
      .send({ version: revised.version, validUntil: day(5), lines: [admin.line({ unitPrice: '80' })] }));
    // The first offer is still exactly what was sent.
    expect(changed.revisions.map((r) => r.total)).toEqual(['80.000', '100.000']);
    const again = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: changed.version });

    const stale = await admin.keyed('post', `/api/v1/quotations/${quote.id}/approve`, { version: sent.version });
    expect(code(stale)).toEqual([409, 'VERSION_CONFLICT']);
    const approved = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/approve`, { version: again.version, note: 'By phone' });
    expect(approved.revisions[0]).toMatchObject({ status: 'approved', decidedBy: 'staff', decisionNote: 'By phone' });
    expect(code(await admin.keyed('post', `/api/v1/quotations/${quote.id}/reject`, { version: approved.version }))).toEqual([409, 'ALREADY_DECIDED']);
  });

  it('are not revised into an untaxed one when their rate is no longer used', async () => {
    const rate = await admin.taxRate(`Old ${randomUUID().slice(0, 4)}`, '5');
    const quote = await admin.quotation(customerId, [{ taxRateId: rate.id }]);
    const sent = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    await admin.ok(admin.api().patch(`/api/v1/tax-rates/${rate.id}`).send({ active: false }));
    expect(code(await admin.keyed('post', `/api/v1/quotations/${quote.id}/revise`, { version: sent.version }))).toEqual([409, 'TAX_RATE_NOT_ACTIVE']);
    expect((await admin.ok<QuotationDetail>(admin.api().get(`/api/v1/quotations/${quote.id}`)))).toMatchObject({ revision: 1, status: 'sent' });
  });

  it('are not approved by the person who wrote them', async () => {
    const seller = commercialHelpers(t, a, (await t.createSignedInUser(a, ['sales_support'])).token);
    const quote = await seller.quotation(customerId);
    const sent = await seller.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    const own = await seller.keyed('post', `/api/v1/quotations/${quote.id}/approve`, { version: sent.version });
    expect(own.status).toBe(403);
  });

  it('cannot be sent without a date, or approved after it', async () => {
    const quote = await admin.quotation(customerId, [{}], { validUntil: null });
    expect(code(await admin.keyed('post', `/api/v1/quotations/${quote.id}/send`, { version: quote.version }))).toEqual([409, 'VALIDITY_NEEDED']);
    const past = await admin.quotation(customerId, [{}], { validUntil: day(-1) });
    expect(code(await admin.keyed('post', `/api/v1/quotations/${past.id}/send`, { version: past.version }))).toEqual([409, 'VALIDITY_NEEDED']);
  });

  it('become one invoice with the approved lines, however often it is asked for', async () => {
    const rate = await admin.taxRate(`Quote ${randomUUID().slice(0, 4)}`, '5');
    const quote = await admin.quotation(customerId, [{ quantity: '3', unitPrice: '33.33', taxRateId: rate.id }]);
    const early = await accounts.keyed('post', '/api/v1/invoices', { quotationId: quote.id });
    expect(code(early)).toEqual([409, 'QUOTATION_NOT_APPROVED']);
    const sent = await admin.post<QuotationDetail>(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
    await admin.post(`/api/v1/quotations/${quote.id}/approve`, { version: sent.version });
    // What was agreed counts, not what the settings say later.
    let invoice: InvoiceDetail;
    await settings({ priceIncludesTax: true });
    try {
      const answers = await Promise.all([1, 2, 3].map(() => accounts.keyed('post', '/api/v1/invoices', { quotationId: quote.id, dueOn: day(7) })));
      expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      invoice = answers.find((r) => r.status === 201)!.body as InvoiceDetail;
      expect(invoice).toMatchObject({ total: quote.total, priceIncludesTax: false, quotationId: quote.id });
    } finally {
      await settings({ priceIncludesTax: false });
    }
    // Issued once the settings are again the ones that were approved, and still to the last digit.
    const issued = await accounts.issue(invoice);
    addsUp(issued);
    expect(issued.total).toBe(quote.total);
  });
});

describe('invoices', () => {
  it('get their number when issued, without gaps, and then never change', async () => {
    const draft = await accounts.draft(customerId);
    expect(draft).toMatchObject({ number: null, state: 'draft', seller: null });
    const thrown = await accounts.draft(customerId);
    await accounts.post(`/api/v1/invoices/${thrown.id}/discard`, { version: thrown.version });
    const drafts = await Promise.all([1, 2, 3, 4].map(() => accounts.draft(customerId)));
    const issued = await Promise.all([draft, ...drafts].map((d) => accounts.issue(d)));
    const numbers = issued.map((i) => Number(i.number)).sort((x, y) => x - y);
    expect(new Set(numbers).size).toBe(5);
    expect(numbers.at(-1)! - numbers[0]!).toBe(4);

    const one = issued[0]!;
    expect(one).toMatchObject({ state: 'unpaid', buyer: { name: 'Al Noor' } });
    const edit = await accounts.api().patch(`/api/v1/invoices/${one.id}`).send({ version: one.version, lines: [accounts.line()] });
    expect(code(edit)).toEqual([409, 'INVOICE_NOT_DRAFT']);
    // A new name on the customer does not reach a document that was already given out.
    const customer = await admin.ok<{ version: number }>(admin.api().get(`/api/v1/customers/${customerId}`));
    await admin.ok(admin.api().patch(`/api/v1/customers/${customerId}`).send({ version: customer.version, name: 'Al Noor Trading' }));
    expect((await accounts.getInvoice(one.id)).buyer!.name).toBe('Al Noor');
  });

  it('are fixed in the database itself, and must add up to be issued', async () => {
    const issued = await accounts.invoice(customerId, [{ unitPrice: '50' }]);
    const draft = await accounts.draft(customerId, [{ unitPrice: '50' }]);
    const api = await connect(inject('database').apiUrl);
    await inTenant(api, a.id, async () => {
      const state = (statement: string) => sqlState(api, statement);
      expect(await state(`UPDATE invoices SET total = 1, subtotal = 1 WHERE id = '${issued.id}'`)).toBe('CF003');
      expect(await state(`UPDATE invoice_lines SET net_amount = 1, gross_amount = 1 WHERE invoice_id = '${issued.id}'`)).toMatch(/CF003|42501/);
      expect(await state(`DELETE FROM invoice_lines WHERE invoice_id = '${issued.id}'`)).toBe('CF003');
      expect(await state(`DELETE FROM invoices WHERE id = '${issued.id}'`)).toBe('42501');
      expect(await state(`UPDATE invoices SET subtotal = 60, total = 60, document_status = 'issued', number = 9999, issued_at = now(),
        issued_by = created_by, snapshot = '{}' WHERE id = '${draft.id}'`)).toBe('CF004');
    });
    await api.end();
  });

  it('need a due date, and issuing needs the right to', async () => {
    const draft = await accounts.draft(customerId, [{}], { dueOn: null });
    expect(code(await accounts.keyed('post', `/api/v1/invoices/${draft.id}/issue`, { version: draft.version }))).toEqual([409, 'DUE_DATE_NEEDED']);
    const supervisor = commercialHelpers(t, a, (await t.createSignedInUser(a, ['supervisor'])).token);
    expect((await supervisor.keyed('post', `/api/v1/invoices/${draft.id}/issue`, { version: draft.version })).status).toBe(403);
  });

  it('can be voided by an administrator only while nothing is paid', async () => {
    const invoice = await accounts.invoice(customerId);
    const body = { version: invoice.version, reason: 'Wrong customer' };
    expect((await accounts.keyed('post', `/api/v1/invoices/${invoice.id}/void`, body)).status).toBe(403);
    const voided = await admin.post<InvoiceDetail>(`/api/v1/invoices/${invoice.id}/void`, body);
    expect(voided).toMatchObject({ state: 'void', number: invoice.number, balance: '0.000', voidReason: 'Wrong customer' });
    expect(code(await accounts.pay(invoice.id, '1'))).toEqual([409, 'INVOICE_NOT_ISSUED']);

    const paid = await accounts.invoice(customerId);
    await accounts.ok(accounts.pay(paid.id, '1'), 201);
    expect(code(await admin.keyed('post', `/api/v1/invoices/${paid.id}/void`, { version: paid.version, reason: 'x' }))).toEqual([409, 'INVOICE_SETTLED']);
  });
});

describe('payments', () => {
  it('settle an invoice in parts and never beyond what is owed', async () => {
    const invoice = await accounts.invoice(customerId, [{ unitPrice: '100' }]);
    const first = await accounts.ok<InvoiceDetail>(accounts.pay(invoice.id, '40'), 201);
    expect(first).toMatchObject({ state: 'part_paid', paid: '40.000', balance: '60.000' });
    expect(code(await accounts.pay(invoice.id, '60.01'))).toEqual([409, 'PAYMENT_EXCEEDS_BALANCE']);
    const last = await accounts.ok<InvoiceDetail>(accounts.pay(invoice.id, '60'), 201);
    expect(last).toMatchObject({ state: 'paid', balance: '0.000' });
    expect(last.payments).toHaveLength(2);
    expect(code(await accounts.pay(invoice.id, '0.01'))).toEqual([409, 'PAYMENT_EXCEEDS_BALANCE']);
    expect((await accounts.pay(invoice.id, '0')).status).toBe(400);
    expect((await accounts.pay(invoice.id, '0.001')).status).toBe(400);
  });

  it('are recorded once when a request is retried', async () => {
    const invoice = await accounts.invoice(customerId);
    const key = randomUUID();
    const answers = [await accounts.pay(invoice.id, '30', key), await accounts.pay(invoice.id, '30', key)];
    expect(answers.map((r) => r.status)).toEqual([201, 201]);
    expect(answers[1]!.headers['idempotent-replay']).toBe('true');
    expect(code(await accounts.pay(invoice.id, '31', key))[0]).toBe(422);
    expect(await accounts.getInvoice(invoice.id)).toMatchObject({ paid: '30.000' });
  });

  it('at the same moment take no more than the balance', async () => {
    const invoice = await accounts.invoice(customerId, [{ unitPrice: '100' }]);
    const answers = await Promise.all(Array.from({ length: 8 }, () => accounts.pay(invoice.id, '30')));
    expect(answers.filter((r) => r.status === 201)).toHaveLength(3);
    expect(answers.filter((r) => r.status !== 201).map((r) => code(r)[1])).toEqual(Array(5).fill('PAYMENT_EXCEEDS_BALANCE'));
    expect(await accounts.getInvoice(invoice.id)).toMatchObject({ paid: '90.000', balance: '10.000' });
  });

  it('are stopped by the database even when a service gets it wrong, and stay as they are', async () => {
    const invoice = await accounts.invoice(customerId, [{ unitPrice: '10' }]);
    const paid = await accounts.ok<InvoiceDetail>(accounts.pay(invoice.id, '8'), 201);
    const api = await connect(inject('database').apiUrl);
    await inTenant(api, a.id, async () => {
      const insert = (amount: number) => sqlState(api, `INSERT INTO payments (tenant_id,number,invoice_id,amount,method) VALUES ('${a.id}',999001,'${invoice.id}',${amount},'cash')`);
      expect(await insert(3)).toBe('CF002');
      expect(await sqlState(api, `UPDATE payments SET amount = 1 WHERE id = '${paid.payments[0]!.id}'`)).toBe('42501');
      expect(await sqlState(api, `INSERT INTO refunds (tenant_id,number,invoice_id,payment_id,amount,method,reason,refunded_by)
        VALUES ('${a.id}',999001,'${invoice.id}','${paid.payments[0]!.id}',9,'cash','x','${a.adminId}')`)).toBe('CF006');
    });
    await api.end();
  });
});

describe('messages from a payment provider', () => {
  const service = () => t.app.get(SettlementService, { strict: false });
  const meta = { ip: null, requestId: null } as never;
  const receive = (event: ProviderPayment) => t.workerDb.withTenant(a.id, (tx) => service().receive(tx, a.id, event, meta));
  const event = (invoiceId: string, extra: Partial<ProviderPayment> = {}): ProviderPayment => ({
    provider: 'example', eventKey: randomUUID(), providerPaymentId: randomUUID(), invoiceId, amount: '100.00', currency: 'AED', ...extra,
  });

  it('take effect once, however often and however many at once they arrive', async () => {
    const invoice = await accounts.invoice(customerId);
    const message = event(invoice.id);
    const answers = await Promise.all(Array.from({ length: 6 }, () => receive(message)));
    expect(answers.filter((x) => !x.repeated)).toEqual([{ outcome: 'recorded', repeated: false }]);
    expect(await receive(message)).toEqual({ outcome: 'recorded', repeated: true });
    // The provider reports the same payment again under another event.
    expect(await receive({ ...message, eventKey: randomUUID() })).toEqual({ outcome: 'duplicate', repeated: false });
    const after = await accounts.getInvoice(invoice.id);
    expect(after).toMatchObject({ state: 'paid', paid: '100.000' });
    expect(after.payments).toHaveLength(1);
    expect(after.payments[0]).toMatchObject({ method: 'online', provider: 'example', receivedBy: null });
  });

  it('are kept for a person when they do not fit', async () => {
    const invoice = await accounts.invoice(customerId);
    const draft = await accounts.draft(customerId);
    for (const wrong of [
      event(invoice.id, { amount: '100.01' }), event(invoice.id, { currency: 'INR' }), event(draft.id), event(randomUUID()),
      event(invoice.id, { amount: '0' }),
    ]) {
      expect((await receive(wrong)).outcome).toBe('needs_review');
    }
    expect(await accounts.getInvoice(invoice.id)).toMatchObject({ paid: '0.000', state: 'unpaid' });
  });

  it('have no door from outside until a provider is chosen', async () => {
    for (const path of ['/webhooks/payments', '/api/v1/webhooks/payments', '/api/v1/payment-events']) {
      expect((await t.as(a.host).post(path).send({})).status).toBe(404);
    }
  });
});

describe('credit notes and refunds', () => {
  const credit = (id: string, lines: object[], who = admin, key?: string) =>
    who.keyed('post', `/api/v1/invoices/${id}/credit-notes`, { reason: 'Returned', lines }, key);
  const refund = (id: string, paymentId: string, amount: string, who = admin, key?: string) =>
    who.keyed('post', `/api/v1/invoices/${id}/refunds`, { paymentId, amount, method: 'cash', reason: 'Returned' }, key);

  it('take a line back in pieces and end on exactly what was invoiced', async () => {
    const rate = await admin.taxRate(`Thirds ${randomUUID().slice(0, 4)}`, '18', [
      { name: 'Part A', ratePercent: '9' }, { name: 'Part B', ratePercent: '9' },
    ]);
    await settings({ cashIncrement: '0.25' });
    await admin.approveTax();
    let invoice: InvoiceDetail;
    try {
      invoice = await accounts.invoice(customerId, [{ quantity: '3', unitPrice: '3.337', taxRateId: rate.id }]);
    } finally {
      await settings({ cashIncrement: '0' });
    }
    expect(invoice.roundingAdjustment).not.toBe('0.000');
    const lineId = invoice.lines[0]!.id;
    expect((await credit(invoice.id, [{ lineId, quantity: '1' }], accounts)).status).toBe(403);
    for (const n of [1, 2]) {
      const part = await credit(invoice.id, [{ lineId, quantity: '1' }]);
      expect(part.status, JSON.stringify(part.body)).toBe(201);
      expect(part.body.creditNotes).toHaveLength(n);
      expect(part.body.lines[0].creditedQuantity).toBe(`${n}.000`);
    }
    expect(code(await credit(invoice.id, [{ lineId, quantity: '1.001' }]))).toEqual([409, 'CREDIT_EXCEEDS_INVOICE']);
    const last = await credit(invoice.id, [{ lineId, quantity: '1' }]);
    const done = last.body as InvoiceDetail;
    expect(done).toMatchObject({ state: 'credited', credited: invoice.total, balance: '0.000' });
    for (const [part, whole] of [['subtotal', invoice.subtotal], ['tax', invoice.tax], ['roundingAdjustment', invoice.roundingAdjustment], ['total', invoice.total]] as const) {
      expect(sum(done.creditNotes.map((c) => c[part]))).toBe(sum([whole]));
    }
    expect(code(await credit(invoice.id, [{ lineId, quantity: '0.001' }]))).toEqual([409, 'CREDIT_EXCEEDS_INVOICE']);
  });

  it('give money back once, no more than was paid, and leave the payment as it was', async () => {
    const invoice = await accounts.invoice(customerId, [{ quantity: '2', unitPrice: '50' }]);
    const paid = await accounts.ok<InvoiceDetail>(accounts.pay(invoice.id, '100'), 201);
    const payment = paid.payments[0]!;
    const credited = await admin.ok<InvoiceDetail>(credit(invoice.id, [{ lineId: invoice.lines[0]!.id, quantity: '1' }]), 201);
    // The customer is owed 50 until it is handed back.
    expect(credited).toMatchObject({ balance: '-50.000', credited: '50.000', state: 'paid' });

    expect((await refund(invoice.id, payment.id, '50', accounts)).status).toBe(403);
    const key = randomUUID();
    const back = await admin.ok<InvoiceDetail>(refund(invoice.id, payment.id, '50', admin, key), 201);
    expect((await refund(invoice.id, payment.id, '50', admin, key)).headers['idempotent-replay']).toBe('true');
    expect(back).toMatchObject({ balance: '0.000', refunded: '50.000', paid: '100.000' });
    expect(back.payments[0]).toMatchObject({ amount: '100.000', refunded: '50.000' });
    expect(code(await refund(invoice.id, payment.id, '50.01'))).toEqual([409, 'REFUND_EXCEEDS_PAYMENT']);
    expect((await refund(invoice.id, randomUUID(), '1')).status).toBe(404);

    const both = await Promise.all([refund(invoice.id, payment.id, '30'), refund(invoice.id, payment.id, '30')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('credit the same thing once when asked for twice at the same moment', async () => {
    const invoice = await accounts.invoice(customerId, [{ quantity: '1', unitPrice: '50' }]);
    const lines = [{ lineId: invoice.lines[0]!.id, quantity: '1' }];
    const answers = await Promise.all([credit(invoice.id, lines), credit(invoice.id, lines)]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('payment reminders', () => {
  it('go out once for each rule, and not for what is paid', async () => {
    await admin.ok(admin.api().put('/api/v1/payment-reminder-rules').send({ offsetDays: [-14, 7] }));
    const email = `remind-${randomUUID().slice(0, 6)}@${a.slug}.example`;
    const debtor = await admin.customer({ email });
    const silent = await admin.customer({});
    const open = await accounts.invoice(debtor.id, [{ unitPrice: '75.5' }]);
    const paid = await accounts.invoice(debtor.id, [{ unitPrice: '20' }]);
    await accounts.ok(accounts.pay(paid.id, '20'), 201);
    const noEmail = await accounts.invoice(silent.id);
    const later = await accounts.invoice(debtor.id, [{}], { dueOn: day(40) });

    await Promise.all([sweep({ db: t.workerDb }), sweep({ db: t.workerDb })]);
    await sweep({ db: t.workerDb });
    await t.deliverOutbox();
    const mails = t.mailer.sent.filter((m) => m.to === email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.subject).toContain(`invoice ${open.number} is due`);
    expect(mails[0]!.text).toContain('AED 75.50');
    expect((await accounts.getInvoice(open.id)).reminders).toHaveLength(1);
    expect((await accounts.getInvoice(later.id)).reminders).toHaveLength(0);

    // Someone asks for one by hand, and the customer pays before it is sent.
    await accounts.post(`/api/v1/invoices/${open.id}/reminders`, {}, 201);
    await accounts.ok(accounts.pay(open.id, '75.5'), 201);
    await t.deliverOutbox();
    expect(t.mailer.sent.filter((m) => m.to === email)).toHaveLength(1);
    expect(code(await accounts.keyed('post', `/api/v1/invoices/${open.id}/reminders`, {}))).toEqual([409, 'NOTHING_OWED']);
    expect(code(await accounts.keyed('post', `/api/v1/invoices/${noEmail.id}/reminders`, {}))).toEqual([409, 'CUSTOMER_HAS_NO_EMAIL']);
  });
});

describe('the books after all of this', () => {
  it('reconcile', async () => {
    const report = await accounts.ok<FinanceReport>(accounts.api().get(`/api/v1/reports/finance?from=${day(-1)}&to=${day(1)}`));
    expect(report.reconciliation.checks.filter((c) => c.differences !== 0)).toEqual([]);
    expect(report.reconciliation.balanced).toBe(true);
    for (const key of ['invoice_lines_equal_invoice', 'line_taxes_equal_line_tax', 'credit_lines_equal_credit_note', 'balances_equal_records', 'refunds_within_payments', 'provider_events_equal_payments']) {
      expect(report.reconciliation.checks.find((c) => c.key === key)!.compared, key).toBeGreaterThan(0);
    }
  });
});
