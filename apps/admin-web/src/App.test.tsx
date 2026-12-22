import { type Me, resolvePermissions, type StaffRole } from '@core-field/shared-types';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { tenantSlug } from './tenant.js';

function meFor(role: StaffRole): Me {
  return {
    user: { id: 'u', name: 'Sam', email: 's@x.example' },
    tenant: {
      id: 't', slug: 'acme', name: 'Acme Cooling',
      timezone: 'Asia/Dubai', locale: 'en-AE', currency: 'AED', currencyDecimals: 2,
    },
    roles: [role],
    permissions: resolvePermissions([role]),
    roleLabels: new Proxy({}, { get: (_, key) => String(key) }) as Me['roleLabels'],
  };
}

function serve(me: Me | null) {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/v1/auth/refresh') {
      return me
        ? new Response(JSON.stringify({ accessToken: 'a', expiresIn: 900 }))
        : new Response('{}', { status: 401 });
    }
    return new Response(JSON.stringify(path === '/api/v1/me' ? me : {}));
  });
}

const open = (tenant: string | null, path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App tenant={tenant} />
    </MemoryRouter>,
  );

const EVERYONE = ['Dashboard', 'Customers', 'Equipment', 'Jobs', 'Calendar', 'Map', 'Team schedule'];
const COMMERCIAL = ['Service times', 'Quotations', 'Contracts', 'Invoices', 'Stock', 'Reports'];
const OFFICE = ['Dashboard', 'Leads', 'Customers', 'Equipment', 'Jobs', 'Customer requests', 'Messages', 'AI suggestions', 'Dispatch', 'Calendar', 'Map', 'Team schedule', 'Staff and roles'];

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('admin app', () => {
  it('offers signup on the root domain', () => {
    open(null);
    expect(screen.getByRole('heading', { name: 'Create your workspace' })).toBeTruthy();
  });

  it('asks a signed-out visitor of a workspace to sign in', async () => {
    serve(null);
    open('acme', '/staff');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it.each([
    ['tenant_admin', [...OFFICE.slice(0, 12), 'Held work', ...COMMERCIAL, 'Configuration', 'Staff and roles', 'Settings', 'Audit history']],
    ['supervisor', [...OFFICE.slice(0, 12), 'Held work', ...COMMERCIAL, 'Staff and roles', 'Audit history']],
    ['dispatcher', [...OFFICE.slice(0, 12), 'Service times', 'Quotations', 'Contracts', 'Stock', 'Reports', 'Staff and roles']],
    ['field_worker', [...EVERYONE, 'Stock', 'Reports']],
    ['accounts', [...EVERYONE, 'Quotations', 'Contracts', 'Invoices', 'Stock', 'Reports']],
    ['storekeeper', ['Dashboard', 'Jobs', 'Calendar', 'Map', 'Team schedule', 'Stock', 'Reports']],
  ] as const)('shows %s only the screens it may use', async (role, links) => {
    serve(meFor(role));
    open('acme');
    await screen.findByRole('heading', { name: 'Welcome, Sam' });
    const menu = screen.getByRole('navigation', { name: 'Main' });
    expect(within(menu).getAllByRole('link').map((link) => link.textContent)).toEqual(links);
  });

  it('refuses a screen the role may not use, even by its address', async () => {
    serve(meFor('dispatcher'));
    open('acme', '/settings');
    expect(await screen.findByRole('heading', { name: 'You do not have access to this page.' })).toBeTruthy();
  });

  it('turns right to left in Arabic', async () => {
    localStorage.setItem('cf-language', 'ar');
    serve(meFor('dispatcher'));
    open('acme');
    await screen.findByRole('heading', { name: 'مرحبًا، Sam' });
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
  });

  it('reads the workspace from the host name', () => {
    expect(tenantSlug('acme.localhost', 'localhost')).toBe('acme');
    expect(tenantSlug('localhost', 'localhost')).toBeNull();
    expect(tenantSlug('a.b.localhost', 'localhost')).toBeNull();
  });
});
