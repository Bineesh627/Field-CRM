import type { PortalExtraWork, PortalMe } from '@core-field/shared-types';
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
