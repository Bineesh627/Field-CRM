/** `vite preview` behaving like the production proxy, so the journeys run under its policy. */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig, type Plugin } from 'vite';
import app from '../apps/admin-web/vite.config.js';
import { proxyHeaders } from './support/proxy-headers.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
};

/** A built app beside the admin app on the same host, as nginx serves it. */
const beside = (prefix: '/field' | '/portal', workspace: string): Plugin => ({
  name: workspace,
  configurePreviewServer(server) {
    const dist = fileURLToPath(new URL(`../apps/${workspace}/dist/`, import.meta.url));
    const headers = Object.entries(proxyHeaders(`${prefix}/`));
    server.middlewares.use(prefix, (request, response, next) => {
      // The portal's API shares its prefix and goes to the proxy.
      if (request.url?.startsWith('/v1/')) return next();
      const wanted = path.join(dist, path.normalize(new URL(request.url ?? '/', 'http://x').pathname));
      const file = wanted.startsWith(dist) && path.extname(wanted) && existsSync(wanted) ? wanted : path.join(dist, 'index.html');
      headers.forEach(([name, value]) => response.setHeader(name, value));
      response.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
      response.end(readFileSync(file));
    });
  },
});

export default mergeConfig(app, defineConfig({
  plugins: [beside('/field', 'field-pwa'), beside('/portal', 'customer-portal')],
  // Added to the admin app's own proxy, which `vite preview` also uses.
  server: {
    proxy: { '/portal/v1': { target: process.env['API_PROXY_TARGET'] ?? 'http://127.0.0.1:3000', changeOrigin: false } },
  },
  preview: { headers: proxyHeaders('/') },
}));
