/** Second build step: the service worker, with the list of files the first step produced. */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const dist = fileURLToPath(new URL('./dist/', import.meta.url));
const files = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(dist, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  .filter((name) => name !== 'sw.js' && !name.endsWith('.map'))
  .sort();
const hash = createHash('sha256');
for (const name of files) hash.update(name).update(readFileSync(join(dist, name)));

export default defineConfig({
  base: '/field/',
  publicDir: false,
  define: {
    __PRECACHE__: JSON.stringify(files.map((name) => `/field/${name}`)),
    __VERSION__: JSON.stringify(hash.digest('hex').slice(0, 16)),
  },
  build: {
    emptyOutDir: false,
    rollupOptions: { input: 'src/sw.ts', output: { format: 'iife', entryFileNames: 'sw.js' } },
  },
});
