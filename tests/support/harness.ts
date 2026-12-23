import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { StaffRole } from '@core-field/shared-types';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import pg from 'pg';
import request from 'supertest';
import { expect, inject } from 'vitest';
import { AppModule } from '../../apps/backend/src/app.module.js';
import { configureApp } from '../../apps/backend/src/app.setup.js';
import { type Config, loadConfig } from '../../apps/backend/src/kernel/config.js';
import { Database, WORKER_LIMITS } from '../../apps/backend/src/kernel/database/database.js';
import { RedisService } from '../../apps/backend/src/kernel/redis.js';
import { Storage } from '../../apps/backend/src/kernel/storage.js';
import type { AiModel } from '../../apps/backend/src/modules/ai/model.js';
import { MetaProvider } from '../../apps/backend/src/modules/whatsapp/meta.provider.js';
import { type Mail, MAILER, type Mailer } from '../../apps/backend/src/modules/notifications/mailer.js';
import { abandonOutboxJob, deliverMessages, handleOutboxJob, type OutboxJob, relayOutbox, type WorkerDeps } from '../../apps/backend/src/worker/jobs.js';

export const BASE_DOMAIN = 'cf.test';
export const PASSWORD = 'Correct-horse-battery-9';

export class CaptureMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail): Promise<void> {
    this.sent.push(mail);
  }
  /** The token in the newest email to this address. */
  tokenFor(email: string): string {
    const mail = [...this.sent].reverse().find((m) => m.to === email);
    const token = mail?.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    if (!token) throw new Error(`no token was emailed to ${email}`);
    return token;
  }
}

export interface TestTenant {
  id: string;
  slug: string;
  host: string;
  adminEmail: string;
  adminToken: string;
  adminId: string;
}

export interface Session {
  token: string;
  cookie: string;
}

export type TestApp = Awaited<ReturnType<typeof startApp>>;

export async function startApp(overrides: Record<string, string> = {}) {
  const database = inject('database');
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: database.apiUrl,
    REDIS_URL: inject('redisUrl'),
    // A prefix per app keeps rate limits and queues of test files apart.
    QUEUE_PREFIX: `test-${randomUUID()}`,
    BASE_DOMAIN,
    PUBLIC_SCHEME: 'http',
    STAFF_JWT_SECRET: 'test-only-staff-signing-secret-0123456789',
    PORTAL_JWT_SECRET: 'test-only-portal-signing-secret-987654321',
    SMTP_HOST: 'unused.invalid',
    MAIL_FROM: 'no-reply@cf.test',
    S3_ENDPOINT: process.env['TEST_S3_ENDPOINT'] ?? 'http://127.0.0.1:58333',
    S3_BUCKET: 'core-field-test',
    S3_ACCESS_KEY: 'core-field-test',
    S3_SECRET_KEY: 'test-only-storage-secret',
    ...overrides,
  };
  const config: Config = loadConfig(env);
  const mailer = new CaptureMailer();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.register(config)] })
    .overrideProvider(MAILER)
    .useValue(mailer)
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app, config);
  await app.init();
  await app.listen(0);

  const workerDb = new Database({ ...config, DATABASE_URL: database.workerUrl }, WORKER_LIMITS);
  const aiDb = new Database({ ...config, DATABASE_URL: database.aiUrl }, WORKER_LIMITS);
  /** What the worker process works with. A test puts its own model in. */
  const worker: WorkerDeps = {
    config, db: workerDb, mailer, storage: app.get(Storage), redis: app.get(RedisService), whatsapp: new MetaProvider(config), aiDb, model: null as AiModel | null,
  };
  const http = () => request(app.getHttpServer());

  /** A request on a tenant subdomain, as a signed-in user when a token is given. */
  const as = (host: string, token?: string) => {
    const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => {
      const call = http()[method](path).set('Host', host);
      return token ? call.set('Authorization', `Bearer ${token}`) : call;
    };
    return {
      get: (path: string) => send('get', path),
      post: (path: string) => send('post', path),
      put: (path: string) => send('put', path),
      patch: (path: string) => send('patch', path),
      delete: (path: string) => send('delete', path),
      /** A create with a fresh idempotency key. */
      create: (path: string, key: string = randomUUID()) =>
        send('post', path).set(IDEMPOTENCY_HEADER, key),
    };
  };

  async function login(host: string, email: string, password = PASSWORD): Promise<Session> {
    const response = await http()
      .post('/api/v1/auth/login')
      .set('Host', host)
      .set(CSRF_HEADER, '1')
      .send({ email, password });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return {
      token: response.body.accessToken,
      cookie: (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!,
    };
  }

  function refresh(host: string, cookie: string) {
    return http().post('/api/v1/auth/refresh').set('Host', host).set(CSRF_HEADER, '1').set('Cookie', cookie);
  }

  async function createTenant(prefix = 't', currency = 'AED'): Promise<TestTenant> {
    const slug = `${prefix}-${randomUUID().slice(0, 8)}`;
    const email = `admin@${slug}.example`;
    const root = http().post('/api/v1/signup').set('Host', BASE_DOMAIN);
    const requested = await root.send({
      company: `${slug} company`,
      slug,
      adminName: 'Admin',
      email,
      password: PASSWORD,
      currency,
      timezone: 'Asia/Dubai',
    });
    expect(requested.status, JSON.stringify(requested.body)).toBe(202);
    const verified = await http()
      .post('/api/v1/signup/verify')
      .set('Host', BASE_DOMAIN)
      .send({ token: mailer.tokenFor(email) });
    expect(verified.status, JSON.stringify(verified.body)).toBe(201);

    const host = `${slug}.${BASE_DOMAIN}`;
    const { token } = await login(host, email);
    const me = await as(host, token).get('/api/v1/me');
    return { id: me.body.tenant.id, slug, host, adminEmail: email, adminToken: token, adminId: me.body.user.id };
  }

  /** Runs the worker's two steps for everything waiting in the outbox. Returns what failed. */
  async function deliverOutbox({ giveUp = false } = {}): Promise<Error[]> {
    const failures: Error[] = [];
    const jobs: OutboxJob[] = [];
    await relayOutbox(workerDb, {
      add: async (_name: string, data: OutboxJob) => {
        jobs.push(data);
        return {} as never;
      },
    } as never);
    for (const job of jobs) {
      if (!giveUp) await handleOutboxJob(worker, job);
      else {
        await handleOutboxJob(worker, job).catch(async (error: Error) => {
          failures.push(error);
          await abandonOutboxJob(worker, job, error);
        });
      }
    }
    return failures;
  }

  async function createUser(tenant: TestTenant, roles: StaffRole[], name = roles.join('-')) {
    const email = `${name}-${randomUUID().slice(0, 6)}@${tenant.slug}.example`;
    const response = await as(tenant.host, tenant.adminToken)
      .create('/api/v1/users')
      .send({ name, email, roles });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return { id: response.body.id as string, email };
  }

  /** Invites a user, accepts the invitation and signs them in. */
  async function createSignedInUser(tenant: TestTenant, roles: StaffRole[]) {
    const user = await createUser(tenant, roles);
    await deliverOutbox();
    const accepted = await as(tenant.host)
      .post('/api/v1/auth/invitation/accept')
      .send({ token: mailer.tokenFor(user.email), password: PASSWORD });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(204);
    return { ...user, ...(await login(tenant.host, user.email)) };
  }

  async function close(): Promise<void> {
    await workerDb.onModuleDestroy();
    await aiDb.onModuleDestroy();
    await app.close();
  }

  return {
    app,
    config,
    mailer,
    workerDb,
    aiDb,
    worker,
    deliverMessages: (now?: Date) => deliverMessages(worker, now),
    http,
    as,
    login,
    refresh,
    createTenant,
    createUser,
    createSignedInUser,
    deliverOutbox,
    close,
  };
}

/** A direct connection, to inspect the database as a given role. */
export async function connect(url: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return client;
}

/** Runs work as a runtime login under one tenant's context, then rolls back. */
export async function inTenant<T>(
  client: pg.Client,
  tenantId: string | null,
  work: () => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    return await work();
  } finally {
    await client.query('ROLLBACK');
  }
}

/** The PostgreSQL error code of a statement, or null if it succeeded. Uses a savepoint. */
export async function sqlState(client: pg.Client, text: string, values: unknown[] = []) {
  await client.query('SAVEPOINT probe');
  try {
    await client.query(text, values);
    await client.query('RELEASE SAVEPOINT probe');
    return null;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT probe');
    return (error as { code: string }).code;
  }
}
