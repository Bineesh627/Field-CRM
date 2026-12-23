/**
 * Migration 012 on a database that already holds invoices and payments of the Phase 5 shape. The
 * application could only read them, so such records come from outside it. They must never be lost or
 * changed without a word: the upgrade stops and leaves everything as it was. The way through is in
 * docs/DATABASE_SCHEMA.md section 3.5, and its statements are the ones used here.
 */
import { migrate, runAllChecks } from '@core-field/database';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, inTenant, sqlState } from '../support/harness.js';

const { adminUrl, migratorUrl, apiUrl } = inject('database');
const name = `cf_legacy_${Date.now()}`;
const here = (base: string) => Object.assign(new URL(base), { pathname: `/${name}` }).toString();

let server: pg.Client;
let db: pg.Client; // a superuser, who sees every company's rows
const companies: Array<{ id: string; customer: string; job: string }> = [];

/** What Phase 5 could hold: every status, tax and rounding, three decimals and a foreign currency. */
const LEGACY = [
  { kind: 'issued and part paid', company: 0, number: 41, status: 'pending', subtotal: 100, tax: 5, rounding: 0, paid: [40, 25.5] },
  { kind: 'paid', company: 0, number: 42, status: 'paid', subtotal: 200.1, tax: 10.01, rounding: -0.01, paid: [210.1] },
  { kind: 'void', company: 0, number: 43, status: 'void', subtotal: 10, tax: 0, rounding: 0, paid: [] },
  { kind: 'never issued or paid', company: 0, number: 44, status: 'pending', subtotal: 7, tax: 0, rounding: 0, paid: [], issued: false },
  { kind: 'in a foreign currency', company: 0, number: 45, status: 'pending', subtotal: 50, tax: 0, rounding: 0, paid: [20], currency: 'USD', fx: 3.6725 },
  { kind: 'another company, three decimals', company: 1, number: 41, status: 'pending', subtotal: 12.345, tax: 0.617, rounding: 0, paid: [1.005] },
] as const;

async function insertLegacy(record: (typeof LEGACY)[number]): Promise<void> {
  const { id, customer, job } = companies[record.company]!;
  const base = record.company === 0 ? 'AED' : 'OMR';
  const currency = 'currency' in record ? record.currency : base;
  const fx = 'fx' in record ? record.fx : 1;
  const total = record.subtotal + record.tax + record.rounding;
  const { rows } = await db.query(
    `INSERT INTO invoices (tenant_id,number,customer_id,job_id,currency,price_includes_tax,lines,subtotal,tax,rounding_adjustment,total,
       base_currency,fx_rate,fx_rate_at,base_total,status,due_on,issued_at)
     VALUES ($1,$2,$3,$4,$5,false,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'2026-02-01',$16)
     RETURNING id`,
    [id, record.number, customer, job, currency, JSON.stringify([{ description: 'Old work', total: record.subtotal }]),
      record.subtotal, record.tax, record.rounding, total.toFixed(3), base, fx, currency === base ? null : '2026-01-01T00:00:00Z',
      (total * fx).toFixed(3), record.status, 'issued' in record ? null : '2026-01-02T00:00:00Z'],
  );
  for (const amount of record.paid) {
    await db.query(`INSERT INTO payments (tenant_id,invoice_id,amount,method,paid_at) VALUES ($1,$2,$3,'Bank Transfer','2026-01-20')`, [id, rows[0].id, amount]);
  }
}

/** Everything about the financial records: each value of each row, the sums, the columns and the history. */
async function state(schema = 'public') {
  const { rows } = await db.query(`SELECT
    (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.id) FROM ${schema}.invoices i) AS invoices,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM ${schema}.payments p) AS payments,
    (SELECT sum(total)::text FROM ${schema}.invoices) AS invoiced,
    (SELECT sum(amount)::text FROM ${schema}.payments) AS paid`);
  return rows[0];
}
async function shape() {
  const { rows } = await db.query(`SELECT
    (SELECT jsonb_agg(table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable ORDER BY table_name, ordinal_position)
       FROM information_schema.columns WHERE table_schema = 'public') AS columns,
    (SELECT jsonb_agg(name ORDER BY id) FROM pgmigrations) AS history,
    (SELECT jsonb_agg(role || ' ' || permission || ' ' || scope ORDER BY role, permission) FROM role_permissions) AS permissions`);
  return rows[0];
}

/** The first statement anybody should run before upgrading. It has to be a superuser. */
const PREFLIGHT = `SELECT (SELECT count(*) FROM invoices)::int AS invoices, (SELECT count(*) FROM payments)::int AS payments`;

beforeAll(async () => {
  server = await connect(adminUrl);
  await server.query(`CREATE DATABASE ${name} OWNER cf_migrator`);
  await migrate(here(migratorUrl), undefined, 11);
  db = await connect(here(adminUrl));
  for (const [slug, currency] of [['legacy-a', 'AED'], ['legacy-b', 'OMR']]) {
    await db.query('BEGIN');
    const one = async (sql: string, values: unknown[]) => (await db.query(sql, values)).rows[0].id as string;
    const id = await one(`INSERT INTO tenants (slug,name,currency,timezone) VALUES ($1,$2,$3,'UTC') RETURNING id`, [slug, slug, currency]);
    await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [id]);
    await db.query(`SELECT seed_industry_template('ac_hvac')`);
    const user = await one(`INSERT INTO users (tenant_id,name,email) VALUES ($1,'U','u@legacy.example') RETURNING id`, [id]);
    const customer = await one(`INSERT INTO customers (tenant_id,name) VALUES ($1,'Old customer') RETURNING id`, [id]);
    const job = await one(
      `INSERT INTO jobs (tenant_id,number,customer_id,job_type_id,workflow_id,status_id,created_by)
       SELECT $1,1,$2,t.id,t.workflow_id,s.id,$3 FROM job_types t
       JOIN workflow_statuses s ON s.workflow_id = t.workflow_id AND s.category = 'pending' WHERE t.tenant_id = $1 AND t.name = 'AC service' RETURNING id`,
      [id, customer, user]);
    await db.query('COMMIT');
    companies.push({ id, customer, job });
  }
});
afterAll(async () => {
  await db?.end();
  await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await server.end();
});

describe('upgrading a database that holds Phase 5 invoices', () => {
  it('could not have got them from the application', async () => {
    const api = await connect(here(apiUrl));
    const { id, customer } = companies[0]!;
    await inTenant(api, id, async () => {
      expect(await sqlState(api, `INSERT INTO invoices (tenant_id,number,customer_id,currency,price_includes_tax,lines,subtotal,total,base_currency,base_total)
        VALUES ($1,1,$2,'AED',false,'[]',1,1,'AED',1)`, [id, customer])).toBe('42501');
      expect(await sqlState(api, `INSERT INTO payments (tenant_id,invoice_id,amount,method) VALUES ($1,gen_random_uuid(),1,'cash')`, [id])).toBe('42501');
    });
    await api.end();
  });

  it.each(LEGACY)('stops for a single invoice: $kind', async (record) => {
    await insertLegacy(record);
    const before = [await state(), await shape()];
    await expect(migrate(here(migratorUrl))).rejects.toThrow(/invoices_number_check/);
    expect([await state(), await shape()]).toEqual(before);
    await db.query('TRUNCATE invoices, payments');
  });

  it('stops for all of them together and changes neither records, tables, history nor permissions', async () => {
    for (const record of LEGACY) await insertLegacy(record);
    const before = [await state(), await shape()];
    expect(before[0].invoices).toHaveLength(6);
    expect(before[0].payments).toHaveLength(5);
    // Asking twice does not wear it down.
    for (let i = 0; i < 2; i++) await expect(migrate(here(migratorUrl))).rejects.toThrow(/invoices_number_check/);
    expect([await state(), await shape()]).toEqual(before);
    expect(before[1].history.at(-1)).toBe('011_customer_portal');
  });

  it('shows the migration identity none of them, so the check needs a superuser', async () => {
    const owner = await connect(here(migratorUrl));
    expect((await owner.query(PREFLIGHT)).rows).toEqual([{ invoices: 0, payments: 0 }]);
    await owner.end();
    expect((await db.query(PREFLIGHT)).rows).toEqual([{ invoices: 6, payments: 5 }]);
  });

  it('goes through once they are kept in an archive, which stays exactly as they were', async () => {
    const before = await state();
    await db.query(`BEGIN;
      CREATE SCHEMA legacy_finance;
      REVOKE ALL ON SCHEMA legacy_finance FROM PUBLIC;
      CREATE TABLE legacy_finance.invoices AS TABLE public.invoices;
      CREATE TABLE legacy_finance.payments AS TABLE public.payments;
      DO $$ BEGIN
        IF EXISTS (TABLE public.invoices EXCEPT TABLE legacy_finance.invoices)
          OR EXISTS (TABLE public.payments EXCEPT TABLE legacy_finance.payments)
          OR (SELECT count(*) FROM public.invoices) <> (SELECT count(*) FROM legacy_finance.invoices)
          OR (SELECT count(*) FROM public.payments) <> (SELECT count(*) FROM legacy_finance.payments) THEN
          RAISE EXCEPTION 'the archive is not complete';
        END IF;
      END $$;
      INSERT INTO number_sequences (tenant_id, kind, last)
        SELECT tenant_id, 'invoice', max(number) FROM legacy_finance.invoices GROUP BY tenant_id
        ON CONFLICT (tenant_id, kind) DO UPDATE SET last = greatest(number_sequences.last, excluded.last);
      DELETE FROM public.payments;
      DELETE FROM public.invoices;
      COMMIT;`);
    expect(await state('legacy_finance')).toEqual(before);

    expect(await migrate(here(migratorUrl))).toEqual(['012_commercial', '013_sla_reminders_exports', '014_whatsapp', '015_ai_suggestions', '016_tax_approval', '017_whatsapp_consent', '018_erasure_retention']);
    expect(await state('legacy_finance')).toEqual(before);
    expect((await db.query(PREFLIGHT)).rows).toEqual([{ invoices: 0, payments: 0 }]);
    // New invoices go on after the highest old number, so no number is used twice.
    const numbers = await db.query(`SELECT last::int FROM number_sequences WHERE kind = 'invoice' ORDER BY last DESC`);
    expect(numbers.rows.map((r) => r.last)).toEqual([45, 41]);

    const owner = await connect(here(migratorUrl));
    expect(await runAllChecks(owner)).toEqual([]);
    await owner.end();
    // The archive is out of the application's reach.
    const api = await connect(here(apiUrl));
    await inTenant(api, companies[0]!.id, async () => {
      expect(await sqlState(api, 'SELECT 1 FROM legacy_finance.invoices')).toBe('42501');
    });
    await api.end();
  });
});
