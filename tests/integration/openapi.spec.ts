import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { buildOpenApi } from '../../apps/backend/src/app.setup.js';
import { startApp, type TestApp } from '../support/harness.js';

const SNAPSHOT = new URL('../../docs/openapi.json', import.meta.url);
let t: TestApp;

beforeAll(async () => {
  t = await startApp();
});
afterAll(() => t.close());

/** Set UPDATE_OPENAPI=1 to accept an intended change, then review the diff. */
it('matches the committed OpenAPI contract', () => {
  const generated = `${JSON.stringify(buildOpenApi(t.app), null, 2)}\n`;
  if (process.env['UPDATE_OPENAPI']) writeFileSync(SNAPSHOT, generated);
  expect(generated).toBe(readFileSync(SNAPSHOT, 'utf8').replace(/\r\n/g, '\n'));
});
