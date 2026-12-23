/**
 * The backend and the frontend each carry their own copy of the shared code, so that either folder
 * can be hosted without the other. This fails when the two copies are no longer the same.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const side = (name) => fileURLToPath(new URL(`../${name}/shared/`, import.meta.url));
const files = (root) => readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(root.length).replaceAll('\\', '/'))
  .filter((name) => !/(^|\/)(dist|node_modules)\//.test(name));
const text = (path) => (existsSync(path) ? readFileSync(path, 'utf8').replaceAll('\r\n', '\n') : null);

const [backend, frontend] = [side('backend'), side('frontend')];
const different = [...new Set([...files(backend), ...files(frontend)])]
  .filter((name) => text(join(backend, name)) !== text(join(frontend, name)));

if (different.length) {
  console.error(`backend/shared and frontend/shared differ. Make both the same:\n- ${different.join('\n- ')}`);
  process.exitCode = 1;
} else console.log('backend/shared and frontend/shared are the same');
