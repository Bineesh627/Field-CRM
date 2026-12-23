/** One company, or a stranger, must not be able to stop the service for the others (SA-01, SA-02, SA-05). */
import { randomUUID } from 'node:crypto';
import { type ClientRequest, type IncomingMessage, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CSRF_HEADER, IDEMPOTENCY_HEADER, MAX_UPLOAD_BYTES } from '@core-field/validation';
import { sql } from 'kysely';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { API_LIMITS, Database } from '../../apps/backend/src/kernel/database/database.js';
import { AuditService } from '../../apps/backend/src/modules/audit/audit.service.js';
import { LeadRecords } from '../../apps/backend/src/modules/crm/lead-records.js';
import { CustomersService } from '../../apps/backend/src/modules/customers/customers.service.js';
import { ImportProcessor } from '../../apps/backend/src/modules/imports/import.processor.js';
import { digest, FILES, fieldHelpers } from '../support/field.js';
import { BASE_DOMAIN, connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp({
    // The HTTPS proxy and the web server's nginx.
    TRUST_PROXY_HOPS: '2',
    WHATSAPP_APP_SECRET: 'test-only-app-secret-0123456789', WHATSAPP_VERIFY_TOKEN: 'test-only-verify-token',
    CREDENTIALS_KEY: 'test-only-credentials-key-0123456789abcdef',
  });
  a = await t.createTenant('busy');
  b = await t.createTenant('calm');
  f = fieldHelpers(t, a);
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

const seconds = async (work: () => Promise<unknown>) => {
  const start = performance.now();
  await work();
  return (performance.now() - start) / 1000;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const me = (tenant: TestTenant) => t.as(tenant.host, tenant.adminToken).get('/api/v1/me').expect(200);
const queueImport = async (rows: string[], kind = 'customers') =>
  (await f.ok<{ id: string }>(f.api().post(`/api/v1/imports/${kind}`).set('Content-Type', 'text/csv')
    .set(IDEMPOTENCY_HEADER, randomUUID()).send(['name,phone', ...rows].join('\n')), 202)).id;

describe('a busy company', () => {
  it('goes on adding customers during a large import, and others notice nothing', async () => {
    const id = await queueImport(Array.from({ length: 2000 }, (_, n) => `Import ${n},+97150${String(n).padStart(7, '0')}`));
    let running = true;
    const importing = t.deliverOutbox().finally(() => (running = false));
    await pause(300);
    const creates = Promise.all(Array.from({ length: 10 }, (_, n) =>
      f.api().create('/api/v1/customers').send({ name: `By hand ${n}`, phone: `+97152000000${n}` })));

    let slowest = 0;
    while (running) {
      slowest = Math.max(slowest, await seconds(() => me(b)));
      await pause(50);
    }
    await importing;
    expect((await creates).map((response) => response.status)).toEqual(Array(10).fill(201));
    expect(slowest).toBeLessThan(1);
    expect(await f.ok(f.api().get(`/api/v1/imports/customers/${id}`)))
      .toMatchObject({ status: 'completed', totalRows: 2000, createdRows: 2000, duplicateRows: 0, failedRows: 0 });
  }, 90_000);

  it('gets an answer when a lock is never released, and others notice nothing', async () => {
    const customer = await f.customer({ name: 'Locked' });
    await admin.query('BEGIN');
    try {
      await admin.query('SELECT 1 FROM customers WHERE id = $1 FOR UPDATE', [customer.id]);
      const edits = Promise.all(Array.from({ length: 12 }, () =>
        f.api().patch(`/api/v1/customers/${customer.id}`).send({ version: 1, name: 'Changed' })));
      await pause(500);
      expect(await seconds(() => me(b))).toBeLessThan(1);
      expect(await seconds(() => t.http().get('/health/ready').expect(200))).toBeLessThan(1);
      const took = await seconds(async () => {
        for (const response of await edits) expect(response.body.error).toMatchObject({ code: 'BUSY' });
      });
      expect(took).toBeLessThan((2 * API_LIMITS.lockMs) / 1000 + 2);
    } finally {
      await admin.query('ROLLBACK');
    }
    await me(a);
  });
});

describe('database limits', () => {
  const limits = { statementMs: 300, lockMs: 300, idleInTransactionMs: 300, connectionMs: 300 };
  const withLimits = async (max: number, work: (db: Database) => Promise<void>) => {
    const db = new Database({ ...t.config, DATABASE_POOL_MAX: max }, limits);
    await work(db).finally(() => db.onModuleDestroy());
  };

  it('end a statement that runs too long', () => withLimits(2, async (db) => {
    await expect(db.withTenant(a.id, (tx) => sql`select pg_sleep(5)`.execute(tx))).rejects.toMatchObject({ code: '57014' });
    await db.ping();
  }));

  it('end a transaction in which nothing happens, without ending the process', () => withLimits(2, async (db) => {
    await expect(db.withTenant(a.id, async (tx) => {
      await pause(900);
      await sql`select 1`.execute(tx);
    })).rejects.toThrow();
    await db.withTenant(a.id, (tx) => sql`select 1`.execute(tx));
  }));

  it('say that the service is busy when no connection is free', () => withLimits(2, async (db) => {
    const hold = (tenant: string) => db.withTenant(tenant, (tx) => sql`select pg_sleep(0.25)`.execute(tx).then(() => sql`select pg_sleep(0.25)`.execute(tx)));
    const held = [hold(a.id), hold(b.id)];
    await pause(50);
    await expect(db.ping()).rejects.toMatchObject({ status: 503, code: 'BUSY' });
    await expect(db.withTenant(a.id, () => Promise.resolve())).resolves.toBeUndefined();
    await Promise.all(held);
  }));
});

describe('an import that is interrupted', () => {
  /** Fails like a lost connection after so many new customers. */
  class Failing extends CustomersService {
    constructor(private left: number) {
      super(new AuditService());
    }
    override insert(...args: Parameters<CustomersService['insert']>): Promise<string> {
      return this.left-- > 0 ? super.insert(...args) : Promise.reject(new Error('connection lost'));
    }
  }
  const processor = (customers = new CustomersService(new AuditService())) =>
    new ImportProcessor(customers, new LeadRecords(), new AuditService());
  const rows = (mark: string) => Array.from({ length: 130 }, (_, n) => (n === 10 ? ',bad' : `${mark} ${n},`));
  const named = async (mark: string) => (await admin.query(
    'SELECT count(*)::int AS n, count(DISTINCT name)::int AS names FROM customers WHERE tenant_id = $1 AND name LIKE $2', [a.id, `${mark} %`])).rows[0];
  const report = (id: string) => f.ok(f.api().get(`/api/v1/imports/customers/${id}`));

  it('goes on where it stopped and creates nothing twice', async () => {
    const id = await queueImport(rows('Resumed'));
    await expect(processor(new Failing(110)).run(t.workerDb, a.id, id)).rejects.toThrow('connection lost');
    expect(await report(id)).toMatchObject({ status: 'queued', createdRows: 99, failedRows: 1 });
    // The queue may also deliver it twice at the same time.
    await Promise.all([processor().run(t.workerDb, a.id, id), processor().run(t.workerDb, a.id, id)]);
    expect(await report(id)).toMatchObject({ status: 'completed', createdRows: 129, duplicateRows: 0, failedRows: 1 });
    expect(await named('Resumed')).toEqual({ n: 129, names: 129 });
  });

  it('says how far it came when it is given up, and the file can be sent again', async () => {
    const id = await queueImport(rows('Stopped'));
    await expect(processor(new Failing(60)).run(t.workerDb, a.id, id)).rejects.toThrow('connection lost');
    await t.workerDb.withTenant(a.id, (tx) => processor().abandon(tx, id));
    const failed = await f.ok<{ status: string; failure: string }>(f.api().get(`/api/v1/imports/customers/${id}`));
    expect(failed.status).toBe('failed');
    expect(failed.failure).toContain('50 of 130');
    const again = await queueImport(rows('Stopped'));
    await processor().run(t.workerDb, a.id, again);
    expect(await report(again)).toMatchObject({ status: 'completed', createdRows: 80, duplicateRows: 49, failedRows: 1 });
    expect(await named('Stopped')).toEqual({ n: 129, names: 129 });
    await t.deliverOutbox();
  });
});

describe('sign-in behind an HTTPS proxy and nginx', () => {
  const login = (tenant: TestTenant, from: string, email: string, password: string) =>
    t.http().post('/api/v1/auth/login').set('Host', tenant.host).set(CSRF_HEADER, '1')
      .set('X-Forwarded-For', `${from}, 172.18.0.9`).send({ email, password });

  it('counts failures for the visitor, not for the proxy', async () => {
    for (let n = 0; n < 50; n++) await login(a, '203.0.113.7', `nobody-${n}@example.com`, 'wrong-password');
    expect((await login(b, '203.0.113.7', b.adminEmail, 'Correct-horse-battery-9')).status).toBe(429);
    // An address the visitor makes up stands further left and changes nothing.
    expect((await login(b, '198.51.100.1, 203.0.113.7', b.adminEmail, 'Correct-horse-battery-9')).status).toBe(429);
    expect((await login(b, '203.0.113.8', b.adminEmail, 'Correct-horse-battery-9')).status).toBe(200);
  });
});

describe('large bodies', () => {
  const open: ClientRequest[] = [];
  /** Announces a large body and sends only its start. */
  const begin = (method: string, path: string, headers: Record<string, string>, length = MAX_UPLOAD_BYTES) => {
    const call = httpRequest({
      port: (t.app.getHttpServer().address() as AddressInfo).port, method, path, agent: false,
      headers: { 'Content-Length': length, ...headers },
    });
    open.push(call);
    const answer = new Promise<number>((resolve, reject) => {
      call.on('response', (response: IncomingMessage) => {
        response.resume();
        resolve(response.statusCode!);
      });
      call.on('error', reject);
    });
    answer.catch(() => {});
    call.write(Buffer.alloc(1024, 0xff));
    return { call, answer };
  };
  const soon = (answer: Promise<number>) => Promise.race([answer, pause(3000).then(() => 'no answer')]);
  const closeAll = () => open.splice(0).forEach((call) => call.destroy());

  it('are not read from a stranger', async () => {
    const file = { Host: a.host, 'Content-Type': 'image/jpeg' };
    const upload = `/api/v1/attachments/${randomUUID()}/content`;
    const cases: Array<[string, string, Record<string, string>, number]> = [
      ['PUT', upload, file, 401],
      ['PUT', `/api/v1/sync/reviews/${randomUUID()}/files/${randomUUID()}`, file, 401],
      ['POST', '/api/v1/imports/customers', { Host: a.host, 'Content-Type': 'text/csv' }, 401],
      ['PUT', upload, { ...file, Authorization: 'Bearer forged' }, 401],
      // A session of another company, and no company at all.
      ['PUT', upload, { ...file, Authorization: `Bearer ${b.adminToken}` }, 401],
      ['PUT', upload, { ...file, Host: BASE_DOMAIN }, 404],
      ['POST', '/webhooks/whatsapp', { Host: BASE_DOMAIN, 'Content-Type': 'application/json' }, 401],
      ['POST', '/webhooks/whatsapp', { Host: BASE_DOMAIN, 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=short' }, 401],
    ];
    const answers = await Promise.all(cases.map(([method, path, headers]) => soon(begin(method, path, headers).answer)));
    expect(answers).toEqual(cases.map(([, , , status]) => status));
    closeAll();
  });

  it('use no memory when many strangers send them', async () => {
    const chunk = Buffer.alloc(MAX_UPLOAD_BYTES - 1024, 0xff);
    const before = process.memoryUsage().arrayBuffers;
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, process.memoryUsage().arrayBuffers - before)), 10);
    const calls = Array.from({ length: 40 }, () => begin('PUT', `/api/v1/attachments/${randomUUID()}/content`, { Host: a.host, 'Content-Type': 'image/jpeg' }));
    for (const { call } of calls) call.write(chunk);
    expect(await Promise.all(calls.map(({ answer }) => soon(answer)))).toEqual(Array(40).fill(401));
    clearInterval(watch);
    closeAll();
    expect(most).toBeLessThan(100 * 1024 * 1024);
  });

  it('of one company wait for each other, and never block another company', async () => {
    const upload = async (tenant: TestTenant) => {
      const helpers = fieldHelpers(t, tenant);
      const job = await helpers.job();
      const body = FILES['image/jpeg'];
      const id = randomUUID();
      await helpers.ok(helpers.keyed('post', `/api/v1/jobs/${job.id}/attachments`, {
        id, kind: 'before', mimeType: 'image/jpeg', size: body.length, sha256: digest(body), capturedAt: new Date().toISOString(),
      }), 201);
      return helpers.api().put(`/api/v1/attachments/${id}/content`).set('Content-Type', 'image/jpeg').send(body).then((r) => r.status);
    };
    for (let n = 0; n < 5; n++) {
      begin('PUT', `/api/v1/attachments/${randomUUID()}/content`, { Host: a.host, 'Content-Type': 'image/jpeg', Authorization: `Bearer ${a.adminToken}` });
    }
    await pause(300);
    let done = false;
    const waiting = upload(a).finally(() => (done = true));
    expect(await upload(b)).toBe(200);
    await pause(500);
    expect(done).toBe(false);
    // Their senders hang up, which frees the places.
    closeAll();
    expect(await waiting).toBe(200);
  });
});
