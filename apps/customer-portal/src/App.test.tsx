import type { PortalExtraWork, PortalInvoiceDetail, PortalMe, PortalQuotationDetail } from '@core-field/shared-types';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPortal } from './api.js';
import { App } from './App.js';
import { MESSAGES } from './messages.js';

const ME: PortalMe = {
  customerName: 'Amira', companyName: 'Acme Cooling', currency: 'AED', timezone: 'Asia/Dubai', locale: 'en-AE',
  sessionExpiresAt: '2027-01-01T00:00:00.000Z',
};
const WAITING: PortalExtraWork = {
  id: 'e1', jobId: 'j1', jobNumber: '7', description: 'Replace capacitor', amount: '175.500', status: 'pending',
  requestedAt: '2027-01-01T00:00:00.000Z', decidedAt: null, decidedByYou: false, canDecide: true, version: 3,
};

interface Sent {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}
let sent: Sent[];

/** Answers by "METHOD /path" without its query; anything unlisted is an empty page. */
function serve(answers: Record<string, () => [number, unknown]>) {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const call = {
      method: init.method!, path, headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) as unknown : undefined,
    };
    sent.push(call);
    const key = `${call.method} ${path.replace('/portal/v1', '').split('?')[0]}`;
    const [status, body] = answers[key]?.() ?? [200, { items: [], nextCursor: null }];
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
}

const refusal = (status: number, code: string) => (): [number, unknown] => [status, { error: { code, message: code } }];
const signedIn = {
  'POST /session': (): [number, unknown] => [200, { expiresAt: ME.sessionExpiresAt }],
  'GET /session': (): [number, unknown] => [200, ME],
  'GET /extra-work': (): [number, unknown] => [200, [WAITING]],
};

function open(address: string) {
  window.history.pushState(null, '', address);
  return render(<App start={openPortal()} />);
}

beforeEach(() => {
  sent = [];
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('customer portal', () => {
  it('exchanges the link once and takes its token out of the address', async () => {
    serve(signedIn);
    open('/portal/#token=secret-link-token-123456');
    await screen.findByRole('heading', { name: 'Hello, Amira' });
    expect(window.location.hash).toBe('');
    expect(sent.filter((s) => s.method === 'POST')).toMatchObject([
      { path: '/portal/v1/session', body: { token: 'secret-link-token-123456' } },
    ]);
    expect(sent.every((s) => s.headers['x-corefield-csrf'] === '1')).toBe(true);
  });

  it('asks for the price to be confirmed, then sends only the version', async () => {
    serve({ ...signedIn, 'POST /extra-work/e1/approve': () => [200, {}] });
    open('/portal/#token=secret-link-token-123456');
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve this work?' });
    expect(dialog.textContent).toContain('175.50');
    expect(sent.some((s) => s.path.endsWith('/approve'))).toBe(false);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, approve' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const approval = sent.find((s) => s.path.endsWith('/approve'))!;
    expect(approval.body).toEqual({ version: 3 });
    expect(approval.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    // The browser never says who it is: the server knows from the session.
    expect(JSON.stringify(sent)).not.toMatch(/customerId|tenantId|customer_id|tenant_id/);
  });

  const line = {
    description: 'Compressor', quantity: '2.000', unitPrice: '100.000', discountAmount: '0.000', taxName: 'Rate A', net: '200.000', tax: '10.000', gross: '210.000',
  };

  it('shows the lines of a quotation and approves the revision that was read', async () => {
    const quotation: PortalQuotationDetail = {
      id: 'q1', number: '12', revision: 2, jobId: null, status: 'sent', expired: false, currency: 'AED', total: '210.000', validUntil: '2027-02-01',
      sentAt: '2027-01-01T00:00:00.000Z', decidedAt: null, decidedByYou: false, canDecide: true, version: 5,
      subtotal: '200.000', tax: '10.000', roundingAdjustment: '0.000', priceIncludesTax: false, notes: null, lines: [line],
    };
    serve({
      ...signedIn, 'GET /quotations': () => [200, { items: [quotation], nextCursor: null }], 'GET /quotations/q1': () => [200, quotation],
      'POST /quotations/q1/approve': () => [200, {}],
    });
    open('/portal/#token=secret-link-token-123456');
    fireEvent.click(await screen.findByRole('link', { name: 'Quotation 12' }));
    expect((await screen.findByRole('region', { name: 'Items' })).textContent).toContain('210.00');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    const dialog = screen.getByRole('dialog', { name: 'Approve this quotation?' });
    expect(dialog.textContent).toContain('210.00');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, approve' }));
    await waitFor(() => expect(sent.find((s) => s.path.endsWith('/quotations/q1/approve'))?.body).toEqual({ version: 5 }));
    expect(JSON.stringify(sent)).not.toMatch(/customerId|tenantId/);
  });

  it('shows an invoice with each tax, its credit notes and refunds', async () => {
    const invoice: PortalInvoiceDetail = {
      id: 'v1', number: '31', jobId: null, currency: 'AED', total: '236.000', paid: '100.000', refunded: '20.000', credited: '36.000', balance: '120.000',
      state: 'part_paid', dueOn: '2027-02-01', issuedAt: '2027-01-01T00:00:00.000Z', seller: { name: 'Acme Cooling', details: 'Reg. 1' },
      buyer: { name: 'Amira', details: null }, notes: null, lines: [line], subtotal: '200.000', tax: '36.000', roundingAdjustment: '0.000', priceIncludesTax: false,
      taxes: [{ name: 'Part one', ratePercent: '9.0000', amount: '18.000' }, { name: 'Part two', ratePercent: '9.0000', amount: '18.000' }],
      payments: [{ amount: '100.000', method: 'bank_transfer', paidAt: '2027-01-02T00:00:00.000Z' }],
      refunds: [{ amount: '20.000', method: 'cash', refundedAt: '2027-01-03T00:00:00.000Z' }],
      creditNotes: [{ number: '4', total: '36.000', issuedAt: '2027-01-03T00:00:00.000Z' }],
    };
    serve({ ...signedIn, 'GET /invoices/v1': () => [200, invoice] });
    open('/portal/invoices/v1');
    const items = await screen.findByRole('region', { name: 'Items' });
    expect(items.textContent).toMatch(/Part one 9%.*18\.00.*Part two 9%.*18\.00.*Total.*236\.00/);
    expect(screen.getByRole('region', { name: 'Credit notes' }).textContent).toContain('36.00');
    expect(screen.getByRole('region', { name: 'Refunds' }).textContent).toContain('20.00');
    expect(screen.getByText('Bank transfer', { exact: false })).toBeTruthy();
    expect(screen.getByText('Reg. 1')).toBeTruthy();
  });

  it('takes the customer’s own choice about WhatsApp, in the words they read', async () => {
    let service = 'missing';
    const state = (): [number, unknown] => [200, { inUse: true, phone: '971501234567', service, marketing: 'missing' }];
    serve({ ...signedIn, 'GET /whatsapp-consent': state, 'POST /whatsapp-consent': () => { service = 'granted'; return state(); } });
    open('/portal/');
    const card = await screen.findByRole('region', { name: 'WhatsApp messages' });
    expect(card.textContent).toContain('I agree that Acme Cooling may send me WhatsApp messages about my requests');
    expect(sent.some((s) => s.method === 'POST' && s.path.endsWith('/whatsapp-consent')), 'nothing is agreed by looking').toBe(false);
    fireEvent.click(within(card).getByRole('button', { name: 'Agree to service messages' }));
    await within(card).findByText('You agreed');
    expect(sent.find((s) => s.method === 'POST' && s.path.endsWith('/whatsapp-consent'))?.body).toEqual({ purpose: 'service', agreed: true, language: 'en' });
    expect(within(card).getByRole('button', { name: 'Agree to offers and news' })).toBeTruthy();
  });

  it('shows no WhatsApp choice for a company that does not use it', async () => {
    serve({ ...signedIn, 'GET /whatsapp-consent': () => [200, { inUse: false, phone: null, service: 'missing', marketing: 'missing' }] });
    open('/portal/');
    await screen.findByRole('region', { name: 'Current work' });
    await waitFor(() => expect(sent.some((s) => s.path.endsWith('/whatsapp-consent'))).toBe(true));
    expect(screen.queryByRole('region', { name: 'WhatsApp messages' })).toBeNull();
  });

  it('says so when the link no longer works', async () => {
    serve({ 'POST /session': refusal(401, 'PORTAL_LINK_INVALID') });
    open('/portal/#token=old-link-token-1234567890');
    await screen.findByRole('heading', { name: 'This link no longer works' });
  });

  it('asks for the link when there is neither one nor a session', async () => {
    serve({ 'GET /session': refusal(401, 'UNAUTHENTICATED') });
    open('/portal/');
    await screen.findByRole('heading', { name: 'Open your link' });
  });

  it('closes when the session ends while in use', async () => {
    serve({ ...signedIn, 'GET /extra-work': refusal(401, 'UNAUTHENTICATED') });
    open('/portal/#token=secret-link-token-123456');
    await screen.findByRole('heading', { name: 'Your visit has ended' });
  });

  it('turns right to left in Arabic', async () => {
    localStorage.setItem('cf-portal-language', 'ar');
    serve(signedIn);
    open('/portal/#token=secret-link-token-123456');
    await screen.findByRole('heading', { name: 'مرحبًا، Amira' });
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
  });

  it('gives every message in both languages with the same placeholders', () => {
    const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
    const broken = Object.entries(MESSAGES).filter(
      ([, [en, ar]]) => !en.trim() || !ar.trim() || placeholders(en) !== placeholders(ar),
    );
    expect(broken.map(([key]) => key)).toEqual([]);
  });
});
