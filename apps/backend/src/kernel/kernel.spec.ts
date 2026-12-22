import { PassThrough } from 'node:stream';
import { isValidSlug } from '@core-field/validation';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';
import { canonicalJson } from './idempotency.js';
import { createLogger } from './logger.js';
import { slugFromHost } from './tenant-resolver.js';
import { currencyDecimals } from '../modules/tenants/signup.service.js';

const env = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/db',
  REDIS_URL: 'redis://localhost:6379',
  BASE_DOMAIN: 'corefield.app',
  STAFF_JWT_SECRET: 'x'.repeat(40),
  PORTAL_JWT_SECRET: 'y'.repeat(40),
  SMTP_HOST: 'smtp.example',
  MAIL_FROM: 'no-reply@corefield.app',
};

describe('environment validation', () => {
  it('applies safe defaults', () => {
    expect(loadConfig(env)).toMatchObject({ COOKIE_SECURE: true, PUBLIC_SCHEME: 'https', PORT: 3000 });
  });

  it('names every problem without printing values', () => {
    const attempt = () => loadConfig({ DATABASE_URL: 'mysql://secret-value@x', STAFF_JWT_SECRET: 'short-secret' });
    expect(attempt).toThrow(/DATABASE_URL[\s\S]*|REDIS_URL/);
    try {
      attempt();
    } catch (error) {
      const message = (error as Error).message;
      for (const name of ['DATABASE_URL', 'REDIS_URL', 'BASE_DOMAIN', 'STAFF_JWT_SECRET', 'PORTAL_JWT_SECRET', 'SMTP_HOST']) {
        expect(message).toContain(name);
      }
      expect(message).not.toContain('secret-value');
      expect(message).not.toContain('short-secret');
    }
  });

  it('refuses unsafe production settings', () => {
    const storage = {
      S3_ENDPOINT: 'https://storage.example',
      S3_ACCESS_KEY: 'production-access-key',
      S3_SECRET_KEY: 'production-secret-key',
    };
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow(/S3_ENDPOINT/);
    for (const unsafe of [
      { S3_SECRET_KEY: 'dev-only-storage-secret' },
      { COOKIE_SECURE: 'false' },
      { PUBLIC_SCHEME: 'http' },
      { BASE_DOMAIN: 'localhost' },
      { STAFF_JWT_SECRET: 'change-me'.repeat(5) },
      { PORTAL_JWT_SECRET: 'change-me'.repeat(5) },
    ]) {
      expect(() => loadConfig({ ...env, ...storage, NODE_ENV: 'production', ...unsafe }), JSON.stringify(unsafe)).toThrow();
    }
    expect(() => loadConfig({ ...env, ...storage, NODE_ENV: 'production' })).not.toThrow();
  });

  it('never lets portal sessions share the staff signing key', () => {
    expect(() => loadConfig({ ...env, PORTAL_JWT_SECRET: env.STAFF_JWT_SECRET })).toThrow(/PORTAL_JWT_SECRET/);
  });

  it('keeps idempotency keys for at least 30 days', () => {
    expect(() => loadConfig({ ...env, IDEMPOTENCY_RETENTION_DAYS: '7' })).toThrow();
  });
});

describe('tenant from host', () => {
  it('accepts only one valid label before the base domain', () => {
    expect(slugFromHost('acme.corefield.app', 'corefield.app')).toBe('acme');
    expect(slugFromHost('ACME.corefield.app:8080', 'corefield.app')).toBe('acme');
    for (const host of [
      'corefield.app',
      'a.b.corefield.app',
      'acme.corefield.app.evil.example',
      'acmecorefield.app',
      'acme.other.app',
      '',
      undefined,
    ]) {
      expect(slugFromHost(host, 'corefield.app'), String(host)).toBeNull();
    }
  });

  it('knows which addresses may be registered', () => {
    expect(isValidSlug('acme-hvac')).toBe(true);
    for (const slug of ['ab', 'www', 'api', 'Acme', 'a_b', 'abc-']) expect(isValidSlug(slug), slug).toBe(false);
  });
});

describe('request hashing', () => {
  it('ignores key order but not values', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: '1' }));
    expect(canonicalJson({ a: [1, 2] })).not.toBe(canonicalJson({ a: [2, 1] }));
  });

  it('reduces bytes to a digest instead of listing them', () => {
    const text = canonicalJson({ body: Buffer.alloc(10 * 1024 * 1024, 200) });
    expect(text.length).toBeLessThan(100);
    expect(text).not.toBe(canonicalJson({ body: Buffer.alloc(10 * 1024 * 1024, 201) }));
  });
});

describe('logging', () => {
  it('redacts secrets at any depth used by the app', () => {
    const output = new PassThrough();
    let text = '';
    output.on('data', (chunk: Buffer) => (text += chunk.toString()));
    createLogger({ NODE_ENV: 'test' }, output).info({
      password: 'p1',
      body: { token: 't1', nested: { refreshToken: 'r1' } },
      req: { headers: { authorization: 'Bearer a1', cookie: 'c1' } },
    });
    for (const secret of ['"p1"', '"t1"', '"r1"', 'a1', '"c1"']) expect(text).not.toContain(secret);
    expect(text).toContain('[redacted]');
  });
});

describe('currency decimals', () => {
  it('follows the currency, capped at three', () => {
    expect([currencyDecimals('AED'), currencyDecimals('KWD'), currencyDecimals('JPY')]).toEqual([2, 3, 0]);
  });
});
