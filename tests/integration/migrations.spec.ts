import {
  checkGrants,
  checkRowLevelSecurity,
  checkTenantForeignKeys,
  forEachTenant,
  migrate,
  runAllChecks,
} from '@core-field/database';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, inTenant, startApp, type TestApp } from '../support/harness.js';

let t: TestApp;
let owner: pg.Client;

beforeAll(async () => {
  t = await startApp();
  await t.createTenant('mig-a');
  await t.createTenant('mig-b');
  owner = await connect(inject('database').migratorUrl);
});
afterAll(async () => {
  await owner.end();
  await t.close();
});

describe('migrations', () => {
  it('applied 001 to 013 in order on a clean database', async () => {
    const { rows } = await owner.query('SELECT name FROM pgmigrations ORDER BY id');
    expect(rows.map((r) => r.name)).toEqual([
      '001_extensions_roles_rls',
      '002_tenants_tax',
      '003_identity_access',
      '004_audit_idempotency_numbers',
      '005_provisioning_functions',
      '006_workflows_ac_hvac',
      '007_customers_leads_assets',
      '008_jobs_work_orders',
      '009_workforce',
      '010_field_sync',
      '011_customer_portal',
      '012_commercial',
      '013_sla_reminders_exports',
    ]);
  });

  it('do nothing on a second run over a populated database', async () => {
    expect(await migrate(inject('database').migratorUrl)).toEqual([]);
  });

  it('create no table from a later phase', async () => {
    const { rows } = await owner.query(
      `SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
       AND relname IN ('messages','ai_suggestions')`,
    );
    expect(rows).toEqual([]);
  });

  it('are run by an identity that is neither superuser nor able to bypass RLS', async () => {
    const { rows } = await owner.query(
      'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('pass every isolation and grant check', async () => {
    expect(await runAllChecks(owner)).toEqual([]);
  });
});

describe('upgrading a populated Phase 1 database', () => {
  it('gives companies that already exist their workflow transitions', async () => {
    const { adminUrl, migratorUrl } = inject('database');
    const name = `cf_upgrade_${Date.now()}`;
    const urlOf = (base: string) => Object.assign(new URL(base), { pathname: `/${name}` }).toString();
    const server = await connect(adminUrl);
    await server.query(`CREATE DATABASE ${name} OWNER cf_migrator`);
    let db: pg.Client | undefined;
    try {
      await migrate(urlOf(migratorUrl), undefined, 6);
      db = await connect(urlOf(adminUrl));
      const ids: string[] = [];
      for (const slug of ['old-a', 'old-b']) {
        await db.query('BEGIN');
        const { rows } = await db.query(
          `INSERT INTO tenants (slug,name,currency,timezone) VALUES ($1,$2,'AED','UTC') RETURNING id`,
          [slug, slug],
        );
        await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [rows[0].id]);
        await db.query(`SELECT seed_industry_template('ac_hvac')`);
        await db.query('COMMIT');
        ids.push(rows[0].id);
      }

      expect(await migrate(urlOf(migratorUrl))).toHaveLength(7);
      const { rows } = await db.query(
        `SELECT tenant_id, count(*)::int AS n FROM workflow_transitions GROUP BY tenant_id`,
      );
      // Five forward moves and five ways to cancel for each company.
      expect(rows.sort((x, y) => ids.indexOf(x.tenant_id) - ids.indexOf(y.tenant_id)))
        .toEqual(ids.map((id) => ({ tenant_id: id, n: 10 })));
    } finally {
      await db?.end();
      await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await server.end();
    }
  });
});

describe('the checks catch mistakes', () => {
  async function violationsAfter(statements: string[], check: (db: pg.Client) => Promise<string[]>) {
    await owner.query('BEGIN');
    try {
      for (const statement of statements) await owner.query(statement);
      return await check(owner);
    } finally {
      await owner.query('ROLLBACK');
    }
  }

  it('an unprotected tenant table', async () => {
    const found = await violationsAfter(['CREATE TABLE forgotten (tenant_id uuid)'], checkRowLevelSecurity);
    expect(found).toContain('forgotten: row-level security is not enabled');
  });

  it('a policy that widens access', async () => {
    const found = await violationsAfter(
      ['CREATE POLICY open ON users USING (true)'],
      checkRowLevelSecurity,
    );
    expect(found).toContain('users: policy open widens access for public');
  });

  it('a grant that was not declared', async () => {
    const found = await violationsAfter(['GRANT DELETE ON users TO cf_api'], checkGrants);
    expect(found.join('\n')).toContain('cf_api on users');
  });

  it('a foreign key that leaves out the tenant', async () => {
    const found = await violationsAfter(
      ['ALTER TABLE sessions ADD CONSTRAINT loose FOREIGN KEY (replaced_by) REFERENCES sessions(id)'],
      checkTenantForeignKeys,
    );
    expect(found).toEqual(['sessions.loose references sessions without tenant_id']);
  });

  it('apply_tenant_rls protects a newly added table', async () => {
    const found = await violationsAfter(
      ['CREATE TABLE later (tenant_id uuid)', 'SELECT apply_tenant_rls()'],
      checkRowLevelSecurity,
    );
    expect(found).toEqual([]);
  });
});

describe('backfills under forced RLS (C-06)', () => {
  it('a plain update silently changes nothing, the per-tenant loop changes every row', async () => {
    const superuser = await connect(inject('database').adminUrl);
    const users = (await superuser.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
    await superuser.end();
    expect(users).toBeGreaterThanOrEqual(2);

    await inTenant(owner, null, async () => {
      const plain = await owner.query(`UPDATE users SET name = 'backfilled'`);
      expect(plain.rowCount).toBe(0);

      const total = await forEachTenant(owner, async () => {
        const result = await owner.query(`UPDATE users SET name = 'backfilled'`);
        return result.rowCount ?? 0;
      });
      expect(total).toBe(users);
    });
  });
});
