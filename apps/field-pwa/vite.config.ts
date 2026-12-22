import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env['API_PROXY_TARGET'] ?? 'http://127.0.0.1:3000';
// The Host header is kept, because the API reads the tenant from it.
const proxy = { '/api': { target: api, changeOrigin: false } };

export default defineConfig({
  // Same host as the admin app, so sessions stay on the company's own subdomain.
  base: '/field/',
  plugins: [react()],
  server: { port: 5174, strictPort: true, proxy },
  preview: { proxy },
});
