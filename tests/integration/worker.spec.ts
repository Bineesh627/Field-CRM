import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { nextNumber } from '../../apps/backend/src/kernel/number-sequence.js';
import { Database } from '../../apps/backend/src/kernel/database/database.js';
import { cleanup, handleOutboxJob, type OutboxJob, relayOutbox } from '../../apps/backend/src/worker/jobs.js';
import { connect, PASSWORD, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('work-a');
  b = await t.createTenant('work-b');
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

describe('outbox through BullMQ', () => {
  it('delivers an invitation that can be accepted', async () => {
    const connection = new Redis(inject('redisUrl'), { maxRetriesPerRequest: null });
    const options = { connection, prefix: t.config.QUEUE_PREFIX };
    const queue = new Queue('background', options);
    const deps = t.worker;
    const worker = new Worker('background', (job) => handleOutboxJob(deps, job.data as OutboxJob), options);
    const failures: string[] = [];
    worker.on('failed', (_job, error) => failures.push(error.message));
    try {
      // Other test files share this database, so start from an empty outbox.
      await t.deliverOutbox();
      const user = await t.createUser(a, ['dispatcher']);
      expect(await relayOutbox(t.workerDb, queue)).toBe(1);
      expect(await relayOutbox(t.workerDb, queue)).toBe(0);
      await vi.waitFor(() => t.mailer.tokenFor(user.email), { timeout: 20_000 });
      expect(failures).toEqual([]);
      const accepted = await t
        .as(a.host)
        .post('/api/v1/auth/invitation/accept')
        .send({ token: t.mailer.tokenFor(user.email), password: PASSWORD });
      expect(accepted.status).toBe(204);
      const link = t.mailer.sent.at(-1)!.text;
      expect(link).toContain(`http://${a.host}/accept-invitation#token=`);
    } finally {
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
    }
  });

  it('keeps the event when enqueueing fails', async () => {
    await t.createUser(a, ['surveyor']);
    const broken = { add: () => Promise.reject(new Error('redis is down')) };
    await expect(relayOutbox(t.workerDb, broken)).rejects.toThrow('redis is down');
    const { rows } = await admin.query('SELECT count(*)::int AS n FROM outbox WHERE published_at IS NULL');
    expect(rows[0].n).toBe(1);
    await t.deliverOutbox();
  });

  it('cannot reach another tenant through a forged job', async () => {
    const user = await t.createUser(a, ['surveyor']);
    const { rows } = await admin.query(`SELECT id FROM outbox WHERE payload->>'userId' = $1`, [user.id]);
    const before = t.mailer.sent.length;
    await handleOutboxJob(
      t.worker,
      { tenantId: b.id, outboxId: rows[0].id },
    );
    expect(t.mailer.sent.length).toBe(before);
  });
});

describe('cleanup', () => {
  it('removes only what has expired', async () => {
    const insert = (age: string) =>
      admin.query(
        `INSERT INTO idempotency_keys (tenant_id,principal_id,key,request_hash,created_at)
         VALUES ($1,$2,$3,$4, now() - $5::interval)`,
        [a.id, a.adminId, randomUUID(), age, age],
      );
    await insert('31 days');
    await insert('29 days');
    await cleanup({ config: t.config, db: t.workerDb });
    const { rows } = await admin.query(
      `SELECT request_hash FROM idempotency_keys WHERE request_hash IN ('31 days','29 days')`,
    );
    expect(rows).toEqual([{ request_hash: '29 days' }]);
  });
});

describe('a company whose work fails', () => {
  /** Fails in the first company of the list; whether a or b comes after it, somebody does. */
  const failing = (tenantId: string) => new Proxy(t.workerDb, {
    get: (db, name) => name === 'withTenant'
      ? (id: string, work: Parameters<Database['withTenant']>[1]) => (id === tenantId ? Promise.reject(new Error('broken company')) : db.withTenant(id, work))
      : Reflect.get(db, name, db),
  });

  it('does not stop the relay for the others', async () => {
    await t.deliverOutbox();
    for (const [broken, healthy] of [[a, b], [b, a]] as const) {
      await t.createUser(healthy, ['dispatcher']);
      const relayed: OutboxJob[] = [];
      const queue = { add: (_: string, data: OutboxJob) => Promise.resolve(relayed.push(data)) };
      await expect(relayOutbox(failing(broken.id), queue as never)).rejects.toThrow('relay failed: broken company');
      expect(relayed.map((job) => job.tenantId)).toEqual([healthy.id]);
    }
  });

  it('does not stop the clean-up for the others', async () => {
    for (const [broken, healthy] of [[a, b], [b, a]] as const) {
      const key = randomUUID();
      await admin.query(
        `INSERT INTO idempotency_keys (tenant_id,principal_id,key,request_hash,created_at) VALUES ($1,$2,$3,'old', now() - interval '31 days')`,
        [healthy.id, healthy.adminId, key],
      );
      await expect(cleanup({ config: t.config, db: failing(broken.id) })).rejects.toThrow('cleanup failed: broken company');
      expect((await admin.query('SELECT 1 FROM idempotency_keys WHERE key = $1', [key])).rowCount).toBe(0);
    }
  });
});

describe('document numbers', () => {
  it('are unique and gapless per tenant under parallel use', async () => {
    const db = new Database(t.config);
    const take = (tenantId: string) => db.withTenant(tenantId, (tx) => nextNumber(tx, tenantId, 'job'));
    const forA = await Promise.all(Array.from({ length: 25 }, () => take(a.id)));
    expect(forA.map(Number).sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(await take(b.id)).toBe('1');

    await expect(
      db.withTenant(a.id, async (tx) => {
        await nextNumber(tx, a.id, 'job');
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect(await take(a.id)).toBe('26');
    await db.onModuleDestroy();
  });
});

describe('startup safety', () => {
  it('refuses a superuser or table-owner login', async () => {
    for (const url of [inject('database').adminUrl, inject('database').migratorUrl]) {
      const db = new Database({ ...t.config, DATABASE_URL: url });
      await expect(db.assertSafeLogin()).rejects.toThrow('Refusing to start');
      await db.onModuleDestroy();
    }
    for (const url of [inject('database').apiUrl, inject('database').workerUrl]) {
      const db = new Database({ ...t.config, DATABASE_URL: url });
      await expect(db.assertSafeLogin()).resolves.toBeUndefined();
      await db.onModuleDestroy();
    }
  });
});
