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

/** Phase 5 and 6 tables, all written by the API's own login. */
async function fillPortalTables(tenant: TestTenant): Promise<void> {
  const t = tenant.id;
  await api.query('BEGIN');
  await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [t]);
  const { rows } = await api.query<{ id: string; customer_id: string }>('SELECT id, customer_id FROM jobs LIMIT 1');
  const job = rows[0]!;
  await fillCommercialTables(tenant, job);
  await fillMessagingTables(tenant);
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

async function fillCommercialTables(tenant: TestTenant, job: { id: string; customer_id: string }): Promise<void> {
  const one = async (sql: string, values: unknown[]) => (await api.query(sql, values)).rows[0].id as string;
  const t = tenant.id;
  const me = tenant.adminId;
  const rate = (await api.query('SELECT id FROM tax_rates LIMIT 1')).rows[0].id as string;
  await api.query(`INSERT INTO tax_rate_components (tenant_id,tax_rate_id,position,name,rate_percent) VALUES ($1,$2,1,'P',5)`, [t, rate]);
  const item = await one(`INSERT INTO items (tenant_id,sku,name) VALUES ($1,'S','I') RETURNING id`, [t]);
  const store = await one(`INSERT INTO stock_locations (tenant_id,kind,name) VALUES ($1,'head_office','H') RETURNING id`, [t]);
  const order = await one(`INSERT INTO purchase_orders (tenant_id,number,supplier,currency,created_by) VALUES ($1,1,'S','AED',$2) RETURNING id`, [t, me]);
  const orderLine = await one(
    `INSERT INTO purchase_order_lines (tenant_id,purchase_order_id,line_number,item_id,qty,unit_cost) VALUES ($1,$2,1,$3,9,1) RETURNING id`, [t, order, item]);
  const receipt = await one(
    `INSERT INTO goods_receipts (tenant_id,number,purchase_order_id,location_id,received_by) VALUES ($1,1,$2,$3,$4) RETURNING id`, [t, order, store, me]);
  await api.query(`INSERT INTO goods_receipt_lines VALUES ($1,$2,$3,$4,$5,9)`, [t, receipt, order, orderLine, item]);
  await api.query(
    `INSERT INTO stock_movements (tenant_id,item_id,to_location,qty,reason,goods_receipt_id,actor_id) VALUES ($1,$2,$3,9,'grn',$4,$5)`,
    [t, item, store, receipt, me]);
  await api.query(
    `INSERT INTO stock_reservations (tenant_id,item_id,stock_location_id,job_id,qty,created_by) VALUES ($1,$2,$3,$4,1,$5)`,
    [t, item, store, job.id, me]);
  await api.query(
    `INSERT INTO stock_use_holds (id,tenant_id,item_id,location_id,job_id,qty,used_by,used_at) VALUES (gen_random_uuid(),$1,$2,$3,$4,1,$5,now())`,
    [t, item, store, job.id, me]);

  const asset = (await api.query('SELECT id FROM assets LIMIT 1')).rows[0].id as string;
  const contract = await one(
    `INSERT INTO contracts (tenant_id,number,customer_id,name,starts_on,ends_on,visits_total,currency,created_by)
     VALUES ($1,1,$2,'C','2026-01-01','2026-12-31',4,'AED',$3) RETURNING id`, [t, job.customer_id, me]);
  await api.query(`INSERT INTO contract_assets VALUES ($1,$2,$3,$4)`, [t, contract, job.customer_id, asset]);
  await api.query(
    `INSERT INTO contract_visits (tenant_id,contract_id,customer_id,job_id,visit_on) VALUES ($1,$2,$3,$4,'2026-02-01')`,
    [t, contract, job.customer_id, job.id]);
  const quote = await one(`INSERT INTO quotations (tenant_id,number,customer_id,created_by) VALUES ($1,1,$2,$3) RETURNING id`, [t, job.customer_id, me]);
  await api.query(
    `INSERT INTO quotation_revisions (tenant_id,quotation_id,revision,currency,price_includes_tax,subtotal,total,created_by)
     VALUES ($1,$2,1,'AED',false,100,100,$3)`, [t, quote, me]);
  await api.query(
    `INSERT INTO quotation_lines (tenant_id,quotation_id,revision,line_number,description,quantity,unit_price,net_amount,tax_amount,gross_amount)
     VALUES ($1,$2,1,1,'L',1,100,100,0,100)`, [t, quote]);

  // Without it the database would not let the invoice below, which has tax, be issued.
  await api.query(
    `INSERT INTO tax_approvals (tenant_id,decision,accountant_name,country,approved_on,configuration,recorded_by) VALUES ($1,'approved','A','AE','2026-01-01','{}',$2)`, [t, me]);
  const invoice = async () => {
    const id = await one(
      `INSERT INTO invoices (tenant_id,customer_id,job_id,currency,price_includes_tax,subtotal,tax,total,base_currency,base_total,due_on,created_by)
       VALUES ($1,$2,$3,'AED',false,100,5,105,'AED',105,'2099-01-01',$4) RETURNING id`, [t, job.customer_id, job.id, me]);
    const line = await one(
      `INSERT INTO invoice_lines (tenant_id,invoice_id,line_number,description,quantity,unit_price,tax_rate_id,tax_name,tax_rate_percent,net_amount,tax_amount,gross_amount)
       VALUES ($1,$2,1,'L',1,100,$3,'VAT',5,100,5,105) RETURNING id`, [t, id, rate]);
    await api.query(`INSERT INTO invoice_line_taxes VALUES ($1,$2,$3,1,'P',5,5)`, [t, id, line]);
    return { id, line };
  };
  // One stays a draft and one is issued.
  await invoice();
  const { id, line } = await invoice();
  await api.query(
    `UPDATE invoices SET document_status = 'issued', number = 1, issued_at = now(), issued_by = $2, snapshot = '{}' WHERE id = $1`, [id, me]);
  const payment = await one(`INSERT INTO payments (tenant_id,number,invoice_id,amount,method) VALUES ($1,1,$2,10,'cash') RETURNING id`, [t, id]);
  await api.query(
    `INSERT INTO refunds (tenant_id,number,invoice_id,payment_id,amount,method,reason,refunded_by) VALUES ($1,1,$2,$3,1,'cash','r',$4)`,
    [t, id, payment, me]);
  const credit = await one(
    `INSERT INTO credit_notes (tenant_id,number,invoice_id,customer_id,currency,reason,subtotal,tax,total,issued_by)
     VALUES ($1,1,$2,$3,'AED','r',10,0.5,10.5,$4) RETURNING id`, [t, id, job.customer_id, me]);
  await api.query(`INSERT INTO credit_note_lines VALUES ($1,$2,$3,$4,0.1,10,0.5,10.5,'[]')`, [t, credit, id, line]);
  await api.query(
    `INSERT INTO payment_events (tenant_id,provider,event_key,provider_payment_id,amount,currency,outcome) VALUES ($1,'p','e','x',1,'AED','needs_review')`, [t]);

  const policy = await one(
    `INSERT INTO sla_policies (tenant_id,name,priority,response_minutes,resolution_minutes) VALUES ($1,'P','low',1,2) RETURNING id`, [t]);
  await api.query(`INSERT INTO business_hours VALUES ($1,1,480,1020)`, [t]);
  await api.query(`INSERT INTO holidays VALUES ($1,'2026-12-02','H')`, [t]);
  const rule = await one(
    `INSERT INTO sla_escalation_rules (tenant_id,sla_policy_id,target,threshold_percent,notify_role) VALUES ($1,$2,'response',50,'supervisor') RETURNING id`, [t, policy]);
  const clock = await one(
    `INSERT INTO job_sla_instances (tenant_id,job_id,sla_policy_id,snapshot,started_at,response_due_at,resolution_due_at)
     VALUES ($1,$2,$3,'{}',now(),now(),now()) RETURNING id`, [t, job.id, policy]);
  await api.query(
    `INSERT INTO sla_escalations (tenant_id,sla_instance_id,job_id,rule_id,target,threshold_percent) VALUES ($1,$2,$3,$4,'response',50)`, [t, clock, job.id, rule]);
  await api.query(`INSERT INTO payment_reminder_rules VALUES ($1,7)`, [t]);
  await api.query(
    `INSERT INTO invoice_reminders (tenant_id,invoice_id,customer_id,offset_days,sent_to) VALUES ($1,$2,$3,7,'x@x.example')`, [t, id, job.customer_id]);
  await api.query(
    `INSERT INTO export_jobs (tenant_id,kind,from_day,to_day,requested_by) VALUES ($1,'jobs','2026-01-01','2026-01-31',$2)`, [t, me]);
}

/** Phase 7 tables. */
async function fillMessagingTables(tenant: TestTenant): Promise<void> {
  const [t, me] = [tenant.id, tenant.adminId];
  const one = async (sql: string, values: unknown[]) => (await api.query(sql, values)).rows[0].id as string;
  const channel = await one(
    `INSERT INTO whatsapp_channels (tenant_id,provider_number_id,business_account_id,access_token,created_by) VALUES ($1,'123456','123456','x',$2) RETURNING id`, [t, me]);
  const contact = await one(`INSERT INTO whatsapp_contacts (tenant_id,phone) VALUES ($1,'971501234567') RETURNING id`, [t]);
  await api.query(
    `INSERT INTO message_templates (tenant_id,business_account_id,name,language,category,body,provider_status,usable)
     VALUES ($1,'123456','n','en','UTILITY','b','APPROVED',true)`, [t]);
  await api.query(`INSERT INTO webhook_events (tenant_id,provider,event_key,channel_id,kind,payload) VALUES ($1,'meta','k',$2,'message','{}')`, [t, channel]);
  await api.query(
    `INSERT INTO messages (tenant_id,channel_id,contact_id,direction,origin,kind,body,provider_id) VALUES ($1,$2,$3,'in','customer','text','b','p')`, [t, channel, contact]);
  await api.query(
    `INSERT INTO whatsapp_consents (tenant_id,contact_id,purpose,status,source,obtained_at,recorded_by,wording) VALUES ($1,$2,'service','granted','paper',now(),$3,'w')`, [t, contact, me]);
  await api.query(`INSERT INTO bot_sessions (tenant_id,contact_id,state,language,expires_at) VALUES ($1,$2,'menu','en',now() + interval '1 hour')`, [t, contact]);
  await api.query(`INSERT INTO ai_settings (tenant_id,changed_by) VALUES ($1,$2)`, [t, me]);
  await api.query(`INSERT INTO ai_runs (tenant_id,kind,target_entity,target_id,requested_by) VALUES ($1,'operational_insight','tenant',$1,$2)`, [t, me]);
  await api.query(
    `INSERT INTO ai_suggestions (tenant_id,kind,payload,confidence,source_type,prompt_version,source_refs,target_entity,target_id,expires_at)
     VALUES ($1,'follow_up','{}',1,'rules','x','[1]','lead',gen_random_uuid(),now() + interval '1 day')`, [t]);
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

  await api.query(`INSERT INTO customer_holds (tenant_id,customer_id,reason,placed_by) VALUES ($1,$2,'r',$3)`, [t, customer, tenant.adminId]);
  const leaving = await one(`INSERT INTO customers (tenant_id,name) VALUES ($1,'D') RETURNING id`, [t]);
  await api.query(`INSERT INTO erasure_requests (tenant_id,customer_id,requested_by) VALUES ($1,$2,$3)`, [t, leaving, tenant.adminId]);
}

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('iso-a');
  b = await t.createTenant('iso-b');
  api = await connect(inject('database').apiUrl);
  await fillRemainingTables(a);
  await fillRemainingTables(b);
  // Only the erasing function writes these.
  const admin = await connect(inject('database').adminUrl);
  await admin.query(`INSERT INTO erasure_files (tenant_id,request_id,storage_key) SELECT tenant_id, id, 'k' FROM erasure_requests WHERE tenant_id = ANY ($1)`, [[a.id, b.id]]);
  await admin.end();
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
    expect(tables.length).toBeGreaterThanOrEqual(70);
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
        // Copy one of A's own rows and relabel it as B's. An invoice is copied as a draft, since a rule
        // refuses any other before the isolation policy is reached.
        const state = await sqlState(
          api,
          `INSERT INTO ${table} (${list})
           SELECT ${list} FROM jsonb_populate_record(NULL::${table},
             (SELECT to_jsonb(x) FROM ${table} x LIMIT 1) || jsonb_build_object('tenant_id', $1::text, 'document_status', 'draft'))`,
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
      item: (await api.query('SELECT id FROM items LIMIT 1')).rows[0].id,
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
        [
          `INSERT INTO invoices (tenant_id,customer_id,currency,price_includes_tax,subtotal,total,base_currency,base_total,created_by)
           VALUES ($1,$2,'AED',false,1,1,'AED',1,$3)`,
          [a.id, theirs.customer, a.adminId],
        ],
        [`INSERT INTO quotations (tenant_id,number,customer_id,created_by) VALUES ($1,99,$2,$3)`, [a.id, theirs.customer, a.adminId]],
        [
          `INSERT INTO contracts (tenant_id,number,customer_id,name,starts_on,ends_on,visits_total,currency,created_by)
           VALUES ($1,99,$2,'C','2026-01-01','2026-12-31',4,'AED',$3)`,
          [a.id, theirs.customer, a.adminId],
        ],
        [
          `INSERT INTO stock_movements (tenant_id,item_id,to_location,qty,reason,note,actor_id)
           SELECT $1, $2, id, 1, 'adjust', 'x', $3 FROM stock_locations LIMIT 1`,
          [a.id, theirs.item, a.adminId],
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
        'DELETE FROM invoices',
        'UPDATE payments SET amount = amount',
        'DELETE FROM payments',
        'UPDATE refunds SET amount = amount',
        'UPDATE credit_notes SET total = total',
        'UPDATE stock_movements SET qty = qty',
        'UPDATE stock_balances SET on_hand = on_hand',
        'DELETE FROM quotation_revisions',
        'UPDATE sla_escalations SET threshold_percent = threshold_percent',
        'DELETE FROM portal_links',
        'DELETE FROM messages',
        `UPDATE messages SET body = 'other'`,
        'DELETE FROM whatsapp_consents',
        `UPDATE whatsapp_consents SET status = 'granted'`,
        'DELETE FROM ai_suggestions',
        'DELETE FROM tax_approvals',
        `UPDATE tax_approvals SET country = 'IN'`,
        `UPDATE ai_suggestions SET confidence = 0`,
        `UPDATE customer_holds SET reason = 'other'`,
        'DELETE FROM customer_holds',
        'DELETE FROM erasure_requests',
        `UPDATE erasure_requests SET erase_after = now()`,
        `UPDATE customers SET erased_at = now()`,
        `UPDATE tenants SET invoice_buyer_years = 1`,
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
