/** How Vercel serves the three apps and reaches the backend. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { proxyHeaders } from '../proxy-headers.js';

interface Route {
  src: string;
  dest?: string;
  status?: number;
  headers?: Record<string, string>;
  continue?: boolean;
  transforms?: Array<{ target: { key: string } }>;
}

describe('vercel.json', () => {
  const { routes } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { routes: Route[] };

  /** Routes run in order; one with `continue` only adds headers. No match means the file itself is served. */
  const route = (path: string) => {
    let headers: Record<string, string> = {};
    for (const r of routes) {
      if (!new RegExp(r.src).test(path)) continue;
      headers = { ...headers, ...r.headers };
      if (r.continue) continue;
      return { to: r.dest ? path.replace(new RegExp(r.src), r.dest) : r.headers?.['Location'], headers, secret: r.transforms?.[0]?.target.key };
    }
    return { to: path, headers, secret: undefined };
  };

  it('forwards API calls to the backend with the secret', () => {
    for (const path of ['/api/v1/me', '/health/ready', '/portal/v1/session', '/webhooks/whatsapp']) {
      expect(route(path)).toMatchObject({ to: `\${BACKEND_URL}${path}`, secret: 'x-corefield-proxy-secret' });
    }
  });

  it('serves each app its own screens and leaves files alone', () => {
    const served = {
      '/': '/index.html', '/jobs/123': '/index.html', '/field': '/field/', '/field/': '/field/index.html',
      '/field/jobs/123': '/field/index.html', '/portal/': '/portal/index.html', '/assets/a.js': '/assets/a.js',
      '/field/sw.js': '/field/sw.js', '/field/assets/a.js': '/field/assets/a.js',
    };
    for (const [path, to] of Object.entries(served)) expect(route(path).to, path).toBe(to);
  });

  it('sets the same security headers as nginx', () => {
    for (const location of ['/', '/field/', '/portal/'] as const) {
      expect(route(location).headers).toEqual(proxyHeaders(location));
    }
  });
});
