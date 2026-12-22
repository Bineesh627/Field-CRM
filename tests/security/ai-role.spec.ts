/**
 * The AI's own database login (SEC-42). Whatever the model answers and whatever a mistake in the
 * code asks for, this login can propose and nothing else.
 */
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { assertAiLogin } from '../../apps/backend/src/modules/ai/generator.js';
import { commercialHelpers } from '../support/commercial.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

const DENIED = '42501';
let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let ai: pg.Client;
let api: pg.Client;
let owner: pg.Client;
let tables: string[];
let lead: string;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('aia');
  b = await t.createTenant('aib');
  ai = await connect(inject('database').aiUrl);
  api = await connect(inject('database').apiUrl);
  owner = await connect(inject('database').adminUrl);
  tables = (await owner.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`)).rows.map((r) => r.relname);
  const f = commercialHelpers(t, a);
  lead = (await f.ok<{ id: string }>(f.api().create('/api/v1/leads').send({ name: 'Secret Name', phone: '+971501234567', service: 'AC' }), 201)).id;
  const customer = await f.customer();
  await f.job({ customerId: customer.id });
  await f.invoice(customer.id, [{ unitPrice: '10' }]);
});
afterAll(async () => {
  for (const client of [ai, api, owner]) await client.end();
  await t.close();
});

const suggestion = (changes: Record<string, unknown> = {}) => {
  const row: Record<string, unknown> = {
    tenant_id: a.id, kind: 'follow_up', payload: '{"on":"2027-01-01","reason":"x"}', confidence: 0.5, source_type: 'rules', prompt_version: 'x',
    source_refs: '[{"entity":"lead","id":"x","label":"x"}]', target_entity: 'lead', target_id: lead, expires_at: new Date(Date.now() + 86_400_000), ...changes,
  };
  const names = Object.keys(row);
  return [`INSERT INTO ai_suggestions (${names.join(',')}) VALUES (${names.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row)] as const;
};

describe('the AI login', () => {
  it('cannot change, add or delete a row in any table but its proposals', async () => {
    expect(tables.length).toBeGreaterThan(75);
    await inTenant(ai, a.id, async () => {
      for (const table of tables) {
        const { rows } = await owner.query(`SELECT attname FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped
          AND attidentity = '' AND attgenerated = '' LIMIT 1`, [table]);
        const column = rows[0].attname as string;
        expect(await sqlState(ai, `UPDATE ${table} SET ${column} = ${column}`), `update ${table}`).toBe(DENIED);
        expect(await sqlState(ai, `DELETE FROM ${table}`), `delete ${table}`).toBe(DENIED);
        expect(await sqlState(ai, `TRUNCATE ${table}`), `truncate ${table}`).not.toBeNull();
        if (table !== 'ai_suggestions') expect(await sqlState(ai, `INSERT INTO ${table} DEFAULT VALUES`), `insert ${table}`).toBe(DENIED);
      }
    });
  });

  it('cannot do what was forbidden by name: approve, move, issue, pay or take stock', async () => {
    await inTenant(ai, a.id, async () => {
      for (const statement of [
        `UPDATE quotations SET status = 'approved'`, `UPDATE jobs SET status_id = status_id`, `UPDATE invoices SET document_status = 'issued'`,
        `INSERT INTO payments (tenant_id,invoice_id,amount,method) VALUES ('${a.id}',gen_random_uuid(),1,'cash')`,
        `INSERT INTO stock_movements (tenant_id,item_id,qty,reason,actor_id) VALUES ('${a.id}',gen_random_uuid(),1,'use','${a.adminId}')`,
        `UPDATE leads SET score = 100`, `UPDATE ai_suggestions SET status = 'accepted'`, `UPDATE ai_settings SET enabled = true`,
        `INSERT INTO messages (tenant_id,channel_id,contact_id,direction,origin,kind) VALUES ('${a.id}',gen_random_uuid(),gen_random_uuid(),'out','ai','text')`,
        `INSERT INTO audit_log (tenant_id,actor_type,action,entity) VALUES ('${a.id}','system','x','x')`,
        `SELECT list_tenant_ids()`, `SELECT lookup_tenant('x')`, `SELECT lookup_channel('x')`,
        `SELECT change_stock_balance('${a.id}',gen_random_uuid(),gen_random_uuid(),1,0)`, `SET ROLE cf_api`, `CREATE TABLE mine (x int)`,
      ]) expect(await sqlState(ai, statement), statement).toBe(DENIED);
    });
  });

  it('cannot read names, contact details, money or secrets', async () => {
    await inTenant(ai, a.id, async () => {
      for (const [table, column] of [
        ['leads', 'name'], ['leads', 'phone'], ['leads', 'email'], ['leads', 'phone_normalized'], ['customers', 'name'], ['customers', 'phone'], ['customers', 'email'],
        ['customers', 'address'], ['customers', 'notes'], ['users', 'name'], ['users', 'password_hash'], ['messages', 'contact_id'], ['whatsapp_contacts', 'phone'],
        ['whatsapp_channels', 'access_token'], ['customer_contacts', 'name'], ['customer_locations', 'address'], ['tenants', 'name'], ['invoices', 'total'],
        ['payments', 'amount'], ['quotations', 'number'], ['sessions', 'refresh_hash'], ['audit_log', 'changes'], ['portal_links', 'token_hash'],
      ] as const) expect(await sqlState(ai, `SELECT ${column} FROM ${table}`), `${table}.${column}`).toBe(DENIED);
      expect(await sqlState(ai, 'SELECT * FROM leads')).toBe(DENIED);
      expect((await ai.query('SELECT service FROM leads')).rows).toEqual([{ service: 'AC' }]);
    });
  });

  it('sees and proposes for one company at a time', async () => {
    await inTenant(ai, null, async () => {
      expect((await ai.query('SELECT id FROM leads')).rows).toEqual([]);
      expect(await sqlState(ai, ...suggestion() as unknown as [string, unknown[]])).toBe(DENIED);
    });
    await inTenant(ai, b.id, async () => {
      expect((await ai.query('SELECT id FROM leads')).rows).toEqual([]);
      expect(await sqlState(ai, ...suggestion() as unknown as [string, unknown[]])).toBe(DENIED);
    });
  });

  it('can only write open proposals with an end, and never without a trace', async () => {
    await inTenant(ai, a.id, async () => {
      const insert = (changes: Record<string, unknown>) => sqlState(ai, ...suggestion(changes) as unknown as [string, unknown[]]);
      for (const changes of [
        { status: 'accepted', reviewed_by: a.adminId, reviewed_at: new Date(), applied_at: new Date() }, { status: 'rejected' },
        { result: '{}' }, { expires_at: new Date(Date.now() - 1000) }, { expires_at: new Date(Date.now() + 60 * 86_400_000) },
      ]) expect(await insert(changes), JSON.stringify(changes)).toBe(DENIED);
      for (const changes of [{ confidence: 1.5 }, { source_refs: '[]' }, { kind: 'approve_quotation' }, { source_type: 'model' }]) {
        expect(await insert(changes), JSON.stringify(changes)).toBe('23514');
      }
      expect(await insert({ confidence: null })).toBe('23502');
      expect(await insert({})).toBeNull();
      // In the same transaction, written by the database itself.
      expect(await sqlState(ai, 'SELECT * FROM audit_log')).toBe(DENIED);
    });
    await ai.query('BEGIN');
    await ai.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
    await ai.query(...suggestion() as unknown as [string, unknown[]]);
    await ai.query('COMMIT');
    const { rows } = await owner.query(`SELECT actor_type, source, changes->>'kind' AS kind FROM audit_log WHERE tenant_id = $1 AND action = 'ai_suggestion.created'`, [a.id]);
    expect(rows).toEqual([{ actor_type: 'system', source: 'ai', kind: 'follow_up' }]);
  });

  it('is the only one the AI worker starts with', async () => {
    await expect(assertAiLogin(t.aiDb)).resolves.toBeUndefined();
    await expect(assertAiLogin(t.workerDb)).rejects.toThrow('cf_ai_login');
  });
});

describe('a decided proposal', () => {
  it('cannot be reopened, reworded, backdated or removed, not even by the API’s login', async () => {
    await inTenant(api, a.id, async () => {
      const { rows } = await api.query(`SELECT id FROM ai_suggestions LIMIT 1`);
      const change = (set: string) => sqlState(api, `UPDATE ai_suggestions SET ${set} WHERE id = '${rows[0].id}'`);
      expect(await change(`payload = '{}'`)).toBe(DENIED);
      expect(await change(`status = 'accepted', applied_at = now()`)).toBe('23514');
      expect(await change(`status = 'rejected', confidence = 1, reviewed_by = '${a.adminId}', reviewed_at = now()`)).toBe(DENIED);
      expect(await change(`status = 'rejected', reviewed_by = '${a.adminId}', reviewed_at = now()`)).toBeNull();
      for (const again of [`status = 'proposed', reviewed_by = NULL, reviewed_at = NULL`, `status = 'accepted', applied_at = now()`, `review_note = 'later'`]) {
        expect(await change(again), again).toBe(DENIED);
      }
      expect(await sqlState(api, 'DELETE FROM ai_suggestions')).toBe(DENIED);
    });
  });
});
