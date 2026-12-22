import { randomUUID } from 'node:crypto';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { abandonOutboxJob, handleOutboxJob } from '../../apps/backend/src/worker/jobs.js';
import { fieldHelpers } from '../support/field.js';
import { connect, startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let admin: pg.Client;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('csv');
  f = fieldHelpers(t, a);
  admin = await connect(inject('database').adminUrl);
});
afterAll(async () => {
  await admin.end();
  await t.close();
});

interface Report {
  id: string;
  status: string;
  totalRows: number;
  createdRows: number;
  duplicateRows: number;
  failedRows: number;
  rows: Array<{ row: number; outcome: string; message: string; matchedId: string | null }>;
}

const send = (kind: 'leads' | 'customers', csv: string, key: string = randomUUID()) =>
  f.api().post(`/api/v1/imports/${kind}`).set('Content-Type', 'text/csv').set(IDEMPOTENCY_HEADER, key).send(csv);

async function run(kind: 'leads' | 'customers', csv: string): Promise<Report> {
  const queued = await f.ok<{ id: string; status: string }>(send(kind, csv), 202);
  expect(queued.status).toBe('queued');
  await t.deliverOutbox();
  return f.ok<Report>(f.api().get(`/api/v1/imports/${kind}/${queued.id}`));
}

const count = async (table: string) =>
  (await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id = $1`, [a.id])).rows[0].n as number;

describe('CSV import', () => {
  it('imports good rows, reports bad ones and never overwrites a duplicate', async () => {
    const existing = await f.customer({ name: 'Already Here', phone: '+971500000001' });
    const before = await count('customers');
    const report = await run('customers', [
      'name,phone,email,address',
      'Fatima,+971500000002,fatima@example.com,"Villa 2, Street 5"',
      'New Name,+971 50 000 0001,,',
      'Fatima Copy,,FATIMA@example.com,',
      ',+971500000003,,',
      'Bad Phone,abc,,',
      'Bad Mail,,not-an-email,',
      'Short,row',
    ].join('\r\n'));

    expect(report).toMatchObject({ status: 'completed', totalRows: 7, createdRows: 1, duplicateRows: 2, failedRows: 4 });
    expect(report.rows.map((r) => [r.row, r.outcome])).toEqual([
      [3, 'duplicate'], [4, 'duplicate'], [5, 'error'], [6, 'error'], [7, 'error'], [8, 'error'],
    ]);
    expect(report.rows[0]!.matchedId).toBe(existing.id);
    expect(await count('customers')).toBe(before + 1);
    const kept = await f.ok<{ name: string }>(f.api().get(`/api/v1/customers/${existing.id}`));
    expect(kept.name).toBe('Already Here');
    const stored = await admin.query('SELECT content FROM import_jobs WHERE id = $1', [report.id]);
    expect(stored.rows[0].content).toBeNull();
  });

  it('creates nothing twice when the file, the request or the job is repeated', async () => {
    const csv = 'name,phone,service\nYusuf,+971500000010,AC repair\nNo Contact,,Installation';
    const first = await run('leads', csv);
    expect(first).toMatchObject({ createdRows: 2, duplicateRows: 0 });
    const leads = await count('leads');

    expect(await run('leads', csv)).toMatchObject({ createdRows: 0, duplicateRows: 2 });
    const key = randomUUID();
    const one = await f.ok<{ id: string }>(send('leads', csv, key), 202);
    const two = await f.ok<{ id: string }>(send('leads', csv, key), 202);
    expect(two.id).toBe(one.id);

    // The queue may deliver a job again after it has finished.
    const event = await admin.query(
      `SELECT id FROM outbox WHERE tenant_id = $1 AND topic = 'import.requested' AND payload->>'importId' = $2`,
      [a.id, first.id],
    );
    await handleOutboxJob(
      { config: t.config, db: t.workerDb, mailer: t.mailer },
      { tenantId: a.id, outboxId: event.rows[0].id },
    );
    expect(await count('leads')).toBe(leads);
  });

  it('skips a row repeated within one file', async () => {
    const report = await run('leads', 'name,email\nTwice,twice@example.com\nTwice Again,Twice@example.com');
    expect(report).toMatchObject({ createdRows: 1, duplicateRows: 1 });
  });

  it('reports an import as failed once every attempt is used up', async () => {
    const queued = await f.ok<{ id: string }>(send('leads', 'name\nNever Processed'), 202);
    const event = await admin.query(
      `SELECT id FROM outbox WHERE tenant_id = $1 AND payload->>'importId' = $2`,
      [a.id, queued.id],
    );
    const deps = { config: t.config, db: t.workerDb, mailer: t.mailer };
    await abandonOutboxJob(deps, { tenantId: a.id, outboxId: event.rows[0].id });
    await t.deliverOutbox();

    const report = await f.ok<Report & { failure: string }>(f.api().get(`/api/v1/imports/leads/${queued.id}`));
    expect(report).toMatchObject({ status: 'failed', createdRows: 0 });
    expect(report.failure).toContain('Nothing was imported');
  });

  it.each([
    ['an unknown column', 'name,salary\nA,1'],
    ['no name column', 'phone\n+971500000000'],
    ['no rows', 'name,phone'],
    ['an empty file', ''],
    ['an unclosed quote', 'name\n"broken'],
    ['binary content', 'name\nA\u0000B'],
    ['too many rows', `name\n${'x\n'.repeat(2001)}`],
  ])('refuses a file with %s', async (_label, csv) => {
    const before = await count('import_jobs');
    expect((await send('customers', csv)).status).toBe(400);
    expect(await count('import_jobs')).toBe(before);
  });

  it('refuses a body that is not CSV or is too large', async () => {
    await f.ok(f.api().create('/api/v1/imports/leads').send({ name: 'json' }), 415);
    await f.ok(send('leads', `name\n${'y'.repeat(3 * 1024 * 1024)}`), 413);
  });

  it('refuses a large file of another type without reading it', async () => {
    for (const kind of ['leads', 'customers']) {
      const response = await f.api().post(`/api/v1/imports/${kind}`).set('Content-Type', 'image/png')
        // Otherwise the server hangs up on the unread body before the client sees the answer.
        .set('Connection', 'keep-alive').set(IDEMPOTENCY_HEADER, randomUUID()).send(Buffer.alloc(10 * 1024 * 1024, 200));
      expect(response.status).toBe(415);
    }
  });

  it('keeps bulk customer import from someone limited to their own jobs', async () => {
    const surveyor = await t.createSignedInUser(a, ['surveyor']);
    const response = await t.as(a.host, surveyor.token).post('/api/v1/imports/customers')
      .set('Content-Type', 'text/csv').set(IDEMPOTENCY_HEADER, randomUUID()).send('name\nX');
    expect(response.status).toBe(403);
  });
});
