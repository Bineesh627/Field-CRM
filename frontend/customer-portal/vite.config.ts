import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env['API_PROXY_TARGET'] ?? 'http://127.0.0.1:3000';
// The Host header is kept, because the API reads the tenant from it.
const proxy = { '/portal/v1': { target: api, changeOrigin: false } };

export default defineConfig({
  // On the company's own subdomain, beside the staff app, with its own cookie and API.
  base: '/portal/',
  plugins: [react()],
  server: { port: 5175, strictPort: true, proxy },
  preview: { proxy },
});
