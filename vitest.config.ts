import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** NestJS dependency injection needs decorator metadata, which SWC emits. */
const decorators = swc.vite({
  module: { type: 'es6' },
  jsc: {
    target: 'es2023',
    parser: { syntax: 'typescript', decorators: true },
    transform: { legacyDecorator: true, decoratorMetadata: true },
  },
});

const database = {
  environment: 'node' as const,
  globalSetup: ['tests/support/global-setup.ts'],
  fileParallelism: false,
  testTimeout: 30_000,
  hookTimeout: 60_000,
};

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [decorators],
        test: { name: 'unit', environment: 'node', include: ['apps/backend/src/**/*.spec.ts'] },
      },
      {
        test: { name: 'web', environment: 'jsdom', include: ['apps/admin-web/src/**/*.test.tsx'] },
      },
      {
        test: { name: 'field', environment: 'jsdom', include: ['apps/field-pwa/src/**/*.test.{ts,tsx}'] },
      },
      {
        test: { name: 'portal', environment: 'jsdom', include: ['apps/customer-portal/src/**/*.test.tsx'] },
      },
      {
        plugins: [decorators],
        test: { ...database, name: 'integration', include: ['tests/integration/**/*.spec.ts'] },
      },
      {
        plugins: [decorators],
        test: { ...database, name: 'security', include: ['tests/security/**/*.spec.ts'] },
      },
      {
        // The field app's own engine against the real API, with the network failing on purpose.
        plugins: [decorators],
        test: { ...database, name: 'sync', include: ['tests/sync/**/*.spec.ts'] },
      },
    ],
  },
});
