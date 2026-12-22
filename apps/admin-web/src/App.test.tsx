import { type Me, resolvePermissions, type StaffRole } from '@core-field/shared-types';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { tenantSlug } from './tenant.js';

function meFor(role: StaffRole): Me {
  return {
    user: { id: 'u', name: 'Sam', email: 's@x.example' },
    tenant: { id: 't', slug: 'acme', name: 'Acme Cooling' },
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
    return new Response(JSON.stringify(me));
  });
}

const open = (tenant: string | null, path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App tenant={tenant} />
    </MemoryRouter>,
  );

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('admin app', () => {
  it('offers signup on the root domain', () => {
    open(null);
    expect(screen.getByRole('heading', { name: 'Create your workspace' })).toBeTruthy();
  });

  it('asks a signed-out visitor of a workspace to sign in', async () => {
    serve(null);
    open('acme', '/users');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it.each([
    ['tenant_admin', ['Home', 'Users', 'Settings', 'Role labels', 'Audit log']],
    ['supervisor', ['Home', 'Users', 'Audit log']],
    ['dispatcher', ['Home', 'Users']],
    ['field_worker', ['Home']],
  ] as const)('shows %s only the screens it may use', async (role, links) => {
    serve(meFor(role));
    open('acme');
    await screen.findByRole('heading', { name: 'Welcome, Sam' });
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(links);
  });

  it('reads the workspace from the host name', () => {
    expect(tenantSlug('acme.localhost', 'localhost')).toBe('acme');
    expect(tenantSlug('localhost', 'localhost')).toBeNull();
    expect(tenantSlug('a.b.localhost', 'localhost')).toBeNull();
  });
});
