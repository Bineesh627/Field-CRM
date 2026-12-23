import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'web', environment: 'jsdom', include: ['admin-web/src/**/*.test.tsx'] } },
      { test: { name: 'field', environment: 'jsdom', include: ['field-pwa/src/**/*.test.{ts,tsx}'] } },
      { test: { name: 'portal', environment: 'jsdom', include: ['customer-portal/src/**/*.test.tsx'] } },
      { test: { name: 'hosting', environment: 'node', include: ['tests/**/*.test.ts'] } },
    ],
  },
});
