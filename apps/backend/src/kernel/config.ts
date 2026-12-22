import { z } from 'zod';

const integer = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: integer(0, 65535, 3000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    DATABASE_POOL_MAX: integer(1, 100, 10),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    QUEUE_PREFIX: z.string().min(1).default('cf'),
    BASE_DOMAIN: z.string().regex(/^[a-z0-9.-]+$/, 'must be a lower-case domain name'),
    PUBLIC_SCHEME: z.enum(['http', 'https']).default('https'),
    PUBLIC_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    STAFF_JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    // Signs customer portal sessions. Never the same key as the staff one.
    PORTAL_JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    PORTAL_SESSION_TTL_MINUTES: integer(5, 240, 60),
    ACCESS_TOKEN_TTL_SECONDS: integer(60, 3600, 900),
    REFRESH_TOKEN_TTL_DAYS: integer(1, 90, 14),
    SESSION_ABSOLUTE_TTL_DAYS: integer(1, 365, 60),
    COOKIE_SECURE: z.stringbool().default(true),
    TRUST_PROXY_HOPS: integer(0, 5, 0),
    SMTP_HOST: z.string().min(1),
    SMTP_PORT: integer(1, 65535, 587),
    SMTP_SECURE: z.stringbool().default(false),
    SMTP_USER: z.string().optional(),
    SMTP_PASSWORD: z.string().optional(),
    MAIL_FROM: z.string().min(3),
    IDEMPOTENCY_RETENTION_DAYS: integer(30, 365, 30),
    // How long the field app may work without a connection (PO-06).
    OFFLINE_WINDOW_DAYS: integer(1, 21, 7),
    OUTBOX_POLL_MS: integer(100, 60_000, 2000),
    // Object storage for attachments. Without it, upload routes answer 503.
    S3_ENDPOINT: z.url({ protocol: /^https?$/ }).optional(),
    S3_REGION: z.string().min(1).default('us-east-1'),
    S3_BUCKET: z.string().min(3).default('core-field'),
    S3_ACCESS_KEY: z.string().min(1).optional(),
    S3_SECRET_KEY: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    // A phone back from its longest absence must still find the keys of what it sent before.
    if (env.IDEMPOTENCY_RETENTION_DAYS < env.OFFLINE_WINDOW_DAYS + 7) {
      ctx.addIssue({
        code: 'custom', path: ['IDEMPOTENCY_RETENTION_DAYS'],
        message: 'must exceed OFFLINE_WINDOW_DAYS by at least 7 days',
      });
    }
    if (env.PORTAL_JWT_SECRET === env.STAFF_JWT_SECRET) {
      ctx.addIssue({
        code: 'custom', path: ['PORTAL_JWT_SECRET'],
        message: 'must differ from STAFF_JWT_SECRET',
      });
    }
    if (env.NODE_ENV !== 'production') return;
    const fail = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (!env.COOKIE_SECURE) fail('COOKIE_SECURE', 'must be true in production');
    if (env.PUBLIC_SCHEME !== 'https') fail('PUBLIC_SCHEME', 'must be https in production');
    if (env.BASE_DOMAIN === 'localhost') fail('BASE_DOMAIN', 'cannot be localhost in production');
    for (const name of ['STAFF_JWT_SECRET', 'PORTAL_JWT_SECRET'] as const) {
      if (/change[-_]?me/i.test(env[name])) fail(name, 'is a placeholder');
    }
    for (const name of ['S3_ENDPOINT', 'S3_ACCESS_KEY', 'S3_SECRET_KEY'] as const) {
      if (!env[name]) fail(name, 'is required in production');
    }
    if (/change[-_]?me|dev[-_]only/i.test(env.S3_SECRET_KEY ?? '')) {
      fail('S3_SECRET_KEY', 'is a placeholder');
    }
  });

export type Config = z.infer<typeof schema>;

export const CONFIG = Symbol('CONFIG');

/** Validates the environment. Error messages name variables but never show their values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const result = schema.safeParse(present);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Base URL of the web app, optionally on a tenant subdomain. */
export function webUrl(config: Config, slug?: string): string {
  const host = slug ? `${slug}.${config.BASE_DOMAIN}` : config.BASE_DOMAIN;
  const port = config.PUBLIC_PORT ? `:${config.PUBLIC_PORT}` : '';
  return `${config.PUBLIC_SCHEME}://${host}${port}`;
}

/** A customer's magic link. The token is in the fragment, which browsers do not send to servers. */
export function portalUrl(config: Config, slug: string, token: string): string {
  return `${webUrl(config, slug)}/portal/#token=${token}`;
}
