import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';

const INSUFFICIENT_PRIVILEGE = '42501'; // also the code for a row-level security violation
const FOREIGN_KEY = '23503';
const CHECK = '23514';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let api: pg.Client;
let tables: string[];

/** One row per tenant in every table that signup and login do not already fill. */
async function fillRemainingTables(tenant: TestTenant): Promise<void> {
  await api.query('BEGIN');
  await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant.id]);
  const id = [tenant.id];
  await api.query(`INSERT INTO tax_rates (tenant_id,name,rate_percent) VALUES ($1,'VAT',5)`, id);
  await api.query(`INSERT INTO number_sequences (tenant_id,kind,last) VALUES ($1,'job',1)`, id);
  await api.query(`INSERT INTO outbox (tenant_id,topic) VALUES ($1,'user.invited')`, id);
  await api.query(
    `INSERT INTO idempotency_keys (tenant_id,principal_id,key,request_hash) VALUES ($1,$2,$3,'x')`,
    [tenant.id, tenant.adminId, randomUUID()],
  );
  await api.query(
    `INSERT INTO auth_tokens (tenant_id,user_id,kind,token_hash,expires_at)
     VALUES ($1,$2,'password_reset','hash',now() + interval '1 hour')`,
    [tenant.id, tenant.adminId],
  );
  await fillFieldTables(tenant);
  const staff = [tenant.id, tenant.adminId];
  await api.query(
    `INSERT INTO staff_shifts (tenant_id,user_id,starts_at,ends_at) VALUES ($1,$2,now(),now() + interval '1 hour')`, staff);
  await api.query(
    `INSERT INTO staff_leave (tenant_id,user_id,starts_at,ends_at,leave_type) VALUES ($1,$2,now(),now() + interval '1 day','annual')`, staff);
  await api.query(`INSERT INTO staff_attendance (tenant_id,user_id,check_in_at,source) VALUES ($1,$2,now(),'web')`, staff);
  await api.query('COMMIT');
  await fillPortalTables(tenant);
}

/** Phase 5 tables. The API may only read invoices and payments, so their owner writes those. */
async function fillPortalTables(tenant: TestTenant): Promise<void> {
  const t = tenant.id;
  const owner = await connect(inject('database').migratorUrl);
  await owner.query('BEGIN');
  await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [t]);
  const { rows } = await owner.query<{ id: string; customer_id: string }>('SELECT id, customer_id FROM jobs LIMIT 1');
  const job = rows[0]!;
  const invoice = await owner.query<{ id: string }>(
    `INSERT INTO invoices (tenant_id,number,customer_id,job_id,currency,price_includes_tax,lines,subtotal,total,base_currency,base_total,issued_at)
     VALUES ($1,1,$2,$3,'AED',false,'[]',100,100,'AED',100,now()) RETURNING id`,
    [t, job.customer_id, job.id],
  );
  await owner.query(`INSERT INTO payments (tenant_id,invoice_id,amount,method) VALUES ($1,$2,10,'cash')`, [t, invoice.rows[0]!.id]);
  await owner.query('COMMIT');
  await owner.end();

  await api.query('BEGIN');
  await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [t]);
  const hash = () => createHash('sha256').update(randomUUID()).digest('hex');
  const link = await api.query<{ id: string }>(
    `INSERT INTO portal_links (tenant_id,customer_id,token_hash,expires_at,created_by)
     VALUES ($1,$2,$3,now() + interval '1 day',$4) RETURNING id`,
    [t, job.customer_id, hash(), tenant.adminId],
  );
  await api.query(
    `INSERT INTO portal_sessions (tenant_id,customer_id,link_id,token_hash,expires_at)
     VALUES ($1,$2,$3,$4,now() + interval '1 hour')`,
    [t, job.customer_id, link.rows[0]!.id, hash()],
  );
  await api.query(
    `INSERT INTO service_tickets (tenant_id,number,customer_id,category,subject,description)
     VALUES ($1,1,$2,'service','s','d')`,
    [t, job.customer_id],
  );
  await api.query(
    `INSERT INTO job_feedback (tenant_id,job_id,customer_id,rating) VALUES ($1,$2,$3,5)`,
    [t, job.id, job.customer_id],
  );
  await api.query('COMMIT');
}

/** Phase 2 tables. Signup already filled the workflows, forms, job types and transitions. */
async function fillFieldTables(tenant: TestTenant): Promise<void> {
  const one = async (sql: string, values: unknown[]) => (await api.query(sql, values)).rows[0].id as string;
  const t = tenant.id;
  const customer = await one(`INSERT INTO customers (tenant_id,name) VALUES ($1,'C') RETURNING id`, [t]);
  await api.query(`INSERT INTO customer_contacts (tenant_id,customer_id,name) VALUES ($1,$2,'P')`, [t, customer]);
  await api.query(
    `INSERT INTO customer_locations (tenant_id,customer_id,label,address) VALUES ($1,$2,'Home','Street')`,
    [t, customer],
  );
  await api.query(`INSERT INTO assets (tenant_id,customer_id,code,name) VALUES ($1,$2,'A1','Unit')`, [t, customer]);
  const lead = await one(`INSERT INTO leads (tenant_id,name) VALUES ($1,'L') RETURNING id`, [t]);
  await api.query(`INSERT INTO lead_activities (tenant_id,lead_id,activity_type) VALUES ($1,$2,'created')`, [t, lead]);
  const imported = await one(
    `INSERT INTO import_jobs (tenant_id,kind,content,total_rows,created_by) VALUES ($1,'leads','name',1,$2) RETURNING id`,
    [t, tenant.adminId],
  );
  await api.query(
    `INSERT INTO import_row_results (tenant_id,import_id,row_number,outcome,message) VALUES ($1,$2,2,'error','x')`,
    [t, imported],
  );
  const job = await one(
    `INSERT INTO jobs (tenant_id,number,customer_id,job_type_id,workflow_id,status_id,created_by)
     SELECT $1, 1, $2, jt.id, jt.workflow_id, s.id, $3 FROM job_types jt
     JOIN workflow_statuses s ON s.workflow_id = jt.workflow_id AND s.category = 'pending'
     WHERE jt.name = 'AC service' RETURNING id`,
    [t, customer, tenant.adminId],
  );
  await api.query(
    `INSERT INTO job_assignments (tenant_id,job_id,user_id,during,assigned_by)
     VALUES ($1,$2,$3,'[2027-03-01 09:00Z,2027-03-01 10:00Z)',$3)`,
    [t, job, tenant.adminId],
  );
  await api.query(`INSERT INTO job_events (tenant_id,job_id,kind) VALUES ($1,$2,'created')`, [t, job]);
  await api.query(`INSERT INTO job_form_responses (tenant_id,job_id,answers) VALUES ($1,$2,'{}')`, [t, job]);
  await api.query(
    `INSERT INTO attachments (tenant_id,id,job_id,kind,mime_type,size_bytes,storage_key,sha256,captured_at)
     VALUES ($1,gen_random_uuid(),$2,'before','image/jpeg',1,'k',repeat('a',64),now())`,
    [t, job],
  );
  await api.query(
    `INSERT INTO extra_work (tenant_id,job_id,description,amount,requested_by) VALUES ($1,$2,'d',1,$3)`,
    [t, job, tenant.adminId],
  );
  const mine = [t, job, tenant.adminId];
  await api.query(`INSERT INTO user_devices (tenant_id,user_id,device_key_hash) VALUES ($1,$2,'h')`, [t, tenant.adminId]);
  await api.query(
    `INSERT INTO job_readings (tenant_id,id,job_id,recorded_by,name,value,captured_at) VALUES ($1,gen_random_uuid(),$2,$3,'r',1,now())`, mine);
  await api.query(`INSERT INTO job_surveys (tenant_id,job_id,recorded_by,rating,captured_at) VALUES ($1,$2,$3,5,now())`, mine);
  const review = await one(
    `INSERT INTO sync_reviews (tenant_id,id,job_id,submitted_by,reason,operations)
     VALUES ($1,gen_random_uuid(),$2,$3,'worker_request','[]') RETURNING id`, mine);
  await api.query(
    `INSERT INTO sync_review_files (tenant_id,id,review_id,kind,mime_type,size_bytes,sha256,storage_key,captured_at)
     VALUES ($1,gen_random_uuid(),$2,'before','image/jpeg',1,repeat('a',64),'k',now())`, [t, review]);
}

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('iso-a');
  b = await t.createTenant('iso-b');
  api = await connect(inject('database').apiUrl);
  await fillRemainingTables(a);
  await fillRemainingTables(b);
  const { rows } = await api.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_attribute x ON x.attrelid = c.oid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND x.attname = 'tenant_id'
     ORDER BY 1`,
  );
  tables = rows.map((r) => r.name);
});

afterAll(async () => {
  await api.end();
  await t.close();
});

describe('row-level security under the API login', () => {
  it('connects as a role that owns nothing and cannot bypass RLS', async () => {
    const { rows } = await api.query(
      `SELECT current_user, rolsuper, rolbypassrls,
              (SELECT count(*)::int FROM pg_class WHERE relowner = pg_roles.oid) AS owned
       FROM pg_roles WHERE rolname = current_user`,
    );
    expect(rows[0]).toEqual({ current_user: 'cf_api_login', rolsuper: false, rolbypassrls: false, owned: 0 });
  });

  it('has data for both tenants in every tenant table', async () => {
    expect(tables.length).toBeGreaterThanOrEqual(38);
    for (const tenant of [a, b]) {
      await inTenant(api, tenant.id, async () => {
        for (const table of tables) {
          const { rows } = await api.query(`SELECT count(*)::int AS n FROM ${table}`);
          expect(rows[0].n, `${table} needs a fixture`).toBeGreaterThan(0);
        }
      });
    }
  });

  it('returns nothing without a tenant context', async () => {
    await inTenant(api, null, async () => {
      for (const table of [...tables, 'tenants']) {
        const { rows } = await api.query(`SELECT count(*)::int AS n FROM ${table}`);
        expect(rows[0].n, table).toBe(0);
      }
    });
  });

  it('never shows tenant B rows to tenant A', async () => {
    await inTenant(api, a.id, async () => {
      for (const table of tables) {
        const { rows } = await api.query(
          `SELECT count(*)::int AS n FROM ${table} WHERE tenant_id <> $1`,
          [a.id],
        );
        expect(rows[0].n, table).toBe(0);
      }
      const tenants = await api.query('SELECT id FROM tenants');
      expect(tenants.rows).toEqual([{ id: a.id }]);
    });
  });

  it('cannot update or delete tenant B rows', async () => {
    await inTenant(api, a.id, async () => {
      for (const table of tables) {
        for (const statement of [
          `UPDATE ${table} SET tenant_id = tenant_id WHERE tenant_id = $1`,
          `DELETE FROM ${table} WHERE tenant_id = $1`,
        ]) {
          await api.query('SAVEPOINT s');
          try {
            const result = await api.query(statement, [b.id]);
            expect(result.rowCount, statement).toBe(0);
          } catch (error) {
            // No grant for this command at all.
            expect((error as { code: string }).code, statement).toBe(INSUFFICIENT_PRIVILEGE);
          }
          await api.query('ROLLBACK TO SAVEPOINT s');
        }
      }
      const update = await api.query('UPDATE tenants SET name = $1 WHERE id = $2', ['taken', b.id]);
      expect(update.rowCount).toBe(0);
    });
  });

  it('cannot insert rows for tenant B', async () => {
    await inTenant(api, a.id, async () => {
      for (const table of tables) {
        const columns = await api.query<{ name: string }>(
          `SELECT attname AS name FROM pg_attribute WHERE attrelid = $1::regclass
           AND attnum > 0 AND NOT attisdropped AND attidentity = '' AND attgenerated = ''`,
          [table],
        );
        const list = columns.rows.map((c) => c.name).join(', ');
        // Copy one of A's own rows and relabel it as B's.
        const state = await sqlState(
          api,
          `INSERT INTO ${table} (${list})
           SELECT ${list} FROM jsonb_populate_record(NULL::${table},
             (SELECT to_jsonb(x) FROM ${table} x LIMIT 1) || jsonb_build_object('tenant_id', $1::text))`,
          [b.id],
        );
        expect(state, table).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });
  });

  it('cannot move its own row into tenant B', async () => {
    await inTenant(api, a.id, async () => {
      expect(await sqlState(api, 'UPDATE users SET tenant_id = $1', [b.id])).toBe(INSUFFICIENT_PRIVILEGE);
    });
  });

  it('refuses references to another tenant through composite keys', async () => {
    let foreignWorkflow = '';
    await inTenant(api, b.id, async () => {
      foreignWorkflow = (await api.query('SELECT id FROM workflows LIMIT 1')).rows[0].id;
    });
    await inTenant(api, a.id, async () => {
      const cases: Array<[string, unknown[]]> = [
        [`INSERT INTO user_roles VALUES ($1,$2,'supervisor')`, [a.id, b.adminId]],
        [
          `INSERT INTO sessions (tenant_id,user_id,family_id,refresh_hash,expires_at,family_expires_at)
           VALUES ($1,$2,gen_random_uuid(),'h',now(),now())`,
          [a.id, b.adminId],
        ],
        [
          `INSERT INTO auth_tokens (tenant_id,user_id,kind,token_hash,expires_at)
           VALUES ($1,$2,'invitation','h2',now())`,
          [a.id, b.adminId],
        ],
        [
          `INSERT INTO audit_log (tenant_id,user_id,action,entity) VALUES ($1,$2,'x','y')`,
          [a.id, b.adminId],
        ],
        [
          `INSERT INTO workflow_statuses (tenant_id,workflow_id,label,position,category)
           VALUES ($1,$2,'X',99,'done')`,
          [a.id, foreignWorkflow],
        ],
        [
          `INSERT INTO job_types (tenant_id,name,workflow_id) VALUES ($1,'X',$2)`,
          [a.id, foreignWorkflow],
        ],
      ];
      for (const [text, values] of cases) {
        expect(await sqlState(api, text, values), text).toBe(FOREIGN_KEY);
      }
    });
  });

  it('refuses field records that point at another tenant', async () => {
    const theirs = await inTenant(api, b.id, async () => ({
      customer: (await api.query('SELECT id FROM customers LIMIT 1')).rows[0].id,
      job: (await api.query('SELECT id FROM jobs LIMIT 1')).rows[0].id,
      lead: (await api.query('SELECT id FROM leads LIMIT 1')).rows[0].id,
    }));
    await inTenant(api, a.id, async () => {
      const own = (await api.query('SELECT id FROM jobs LIMIT 1')).rows[0].id;
      const cases: Array<[string, unknown[]]> = [
        [`INSERT INTO assets (tenant_id,customer_id,code,name) VALUES ($1,$2,'X','x')`, [a.id, theirs.customer]],
        [`INSERT INTO customer_contacts (tenant_id,customer_id,name) VALUES ($1,$2,'x')`, [a.id, theirs.customer]],
        [`INSERT INTO lead_activities (tenant_id,lead_id,activity_type) VALUES ($1,$2,'created')`, [a.id, theirs.lead]],
        [`INSERT INTO job_events (tenant_id,job_id,kind) VALUES ($1,$2,'created')`, [a.id, theirs.job]],
        [
          `INSERT INTO job_assignments (tenant_id,job_id,user_id,during)
           VALUES ($1,$2,$3,'[2028-01-01 09:00Z,2028-01-01 10:00Z)')`,
          [a.id, own, b.adminId],
        ],
        [
          `INSERT INTO extra_work (tenant_id,job_id,description,amount,requested_by) VALUES ($1,$2,'d',1,$3)`,
          [a.id, theirs.job, a.adminId],
        ],
        [
          `INSERT INTO portal_links (tenant_id,customer_id,token_hash,expires_at,created_by)
           VALUES ($1,$2,repeat('c',64),now() + interval '1 day',$3)`,
          [a.id, theirs.customer, a.adminId],
        ],
        [
          `INSERT INTO service_tickets (tenant_id,number,customer_id,category,subject,description)
           VALUES ($1,99,$2,'service','s','d')`,
          [a.id, theirs.customer],
        ],
      ];
      for (const [text, values] of cases) {
        expect(await sqlState(api, text, values), text).toBe(FOREIGN_KEY);
      }
    });
  });

  it('refuses overlapping bookings and edits to history in the database itself', async () => {
    await inTenant(api, a.id, async () => {
      const EXCLUSION = '23P01';
      expect(
        await sqlState(
          api,
          `INSERT INTO job_assignments (tenant_id,job_id,user_id,during)
           SELECT tenant_id, job_id, user_id, '[2027-03-01 09:30Z,2027-03-01 11:00Z)' FROM job_assignments LIMIT 1`,
        ),
      ).toBe(EXCLUSION);
      for (const statement of [
        'UPDATE job_events SET kind = kind',
        'DELETE FROM job_events',
        'UPDATE lead_activities SET activity_type = activity_type',
        'DELETE FROM jobs',
        'DELETE FROM customers',
        'UPDATE job_feedback SET rating = 1',
        'DELETE FROM job_feedback',
        // Staff create these in Phase 6; until then nothing the API runs may change them.
        'UPDATE invoices SET total = total',
        'UPDATE payments SET amount = amount',
        'DELETE FROM portal_links',
      ]) {
        expect(await sqlState(api, statement), statement).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });
  });

  it('does not keep the tenant on the connection after the transaction', async () => {
    await inTenant(api, a.id, async () => {
      expect((await api.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBeGreaterThan(0);
    });
    expect((await api.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
  });

  it('cannot escape its role', async () => {
    await inTenant(api, a.id, async () => {
      for (const statement of [
        'SET ROLE cf_migrator',
        'SET ROLE cf_provisioner',
        'ALTER TABLE users DISABLE ROW LEVEL SECURITY',
        'CREATE TABLE intruder (id int)',
        'SELECT list_tenant_ids()',
        'SELECT apply_tenant_rls()',
        'UPDATE role_permissions SET scope = scope',
        'UPDATE tenants SET slug = slug',
        'DELETE FROM tenants',
        'DELETE FROM users',
      ]) {
        expect(await sqlState(api, statement), statement).toBe(INSUFFICIENT_PRIVILEGE);
      }
      await api.query('SAVEPOINT s');
      await api.query('SET LOCAL row_security = off');
      await expect(api.query('SELECT * FROM users')).rejects.toMatchObject({ code: INSUFFICIENT_PRIVILEGE });
      await api.query('ROLLBACK TO SAVEPOINT s');
    });
  });

  it('can never make a customer into a staff account', async () => {
    await inTenant(api, a.id, async () => {
      expect(
        await sqlState(api, `INSERT INTO user_roles VALUES ($1,$2,'customer')`, [a.id, a.adminId]),
      ).toBe(CHECK);
    });
    const admin = await connect(inject('database').adminUrl);
    const { rows } = await admin.query(`SELECT count(*)::int AS n FROM role_permissions WHERE role = 'customer'`);
    expect(rows[0].n).toBe(0);
    await admin.end();
  });

  it('only accepts an Argon2id hash at signup', async () => {
    await inTenant(api, null, async () => {
      expect(
        await sqlState(
          api,
          `SELECT signup_tenant('plain-hash','X','AED','UTC','X','x@x.example','plaintext')`,
        ),
      ).toBe(CHECK);
    });
  });
});

describe('the audit log is append-only', () => {
  it('gives the API no way to change it', async () => {
    await inTenant(api, a.id, async () => {
      for (const statement of ['UPDATE audit_log SET action = action', 'DELETE FROM audit_log', 'TRUNCATE audit_log']) {
        expect(await sqlState(api, statement), statement).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });
  });

  it('stops even the table owner with a trigger', async () => {
    const owner = await connect(inject('database').migratorUrl);
    await inTenant(owner, a.id, async () => {
      for (const statement of ['UPDATE audit_log SET action = action', 'DELETE FROM audit_log', 'TRUNCATE audit_log']) {
        expect(await sqlState(owner, statement), statement).toBe(INSUFFICIENT_PRIVILEGE);
      }
    });
    await owner.end();
  });
});

describe('the worker login', () => {
  it('can list tenants but still sees rows only under one tenant context', async () => {
    const worker = await connect(inject('database').workerUrl);
    await inTenant(worker, null, async () => {
      const ids = await worker.query('SELECT list_tenant_ids() AS id');
      expect(ids.rows.map((r) => r.id)).toEqual(expect.arrayContaining([a.id, b.id]));
      expect((await worker.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(0);
    });
    await worker.end();
  });
});
