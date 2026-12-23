/** Puts the three built apps into one folder for Vercel: admin app at /, field app at /field, portal at /portal. */
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A missing setting would only show after the deployment, as a site that cannot reach its backend.
if (process.env.VERCEL) {
  const missing = ['VITE_BASE_DOMAIN', 'BACKEND_URL', 'FRONTEND_PROXY_SECRET'].filter((name) => !process.env[name]);
  if (missing.length) throw new Error(`Set in the Vercel project's environment variables: ${missing.join(', ')}`);
  if (!/^https:\/\/[^/]+$/.test(process.env.BACKEND_URL)) {
    throw new Error('BACKEND_URL must look like https://backend.example.net, without a path or closing /');
  }
}

const root = new URL('../', import.meta.url);
const path = (relative) => fileURLToPath(new URL(relative, root));

rmSync(path('dist/web'), { recursive: true, force: true });
for (const [app, folder] of [['admin-web', ''], ['field-pwa', 'field'], ['customer-portal', 'portal']]) {
  cpSync(path(`${app}/dist`), path(`dist/web/${folder}`), { recursive: true });
}
