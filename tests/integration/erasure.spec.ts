/**
 * Erasing customers and removing old texts (requirement 2 for accepting Phase 7; decisions D4 to D7).
 * The first customer here has something in every column that can hold text about a customer. After the
 * erasure every table is searched for it, and so is the file storage.
 */
import { randomUUID } from 'node:crypto';
import type { AuditEntry, CustomerErasure, ErasureRequest, Page, TenantSettings } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { Storage } from '../../apps/backend/src/kernel/storage.js';
import { carryOutErasures, cleanup } from '../../apps/backend/src/worker/jobs.js';
import { commercialHelpers, day } from '../support/commercial.js';
import { columnsWith, TEXT_COLUMNS } from '../support/erasure.js';
import { digest, FILES, slot } from '../support/field.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { makePerson, type Person } from '../support/portal.js';

let t: TestApp;
let db: pg.Client;
let api: pg.Client;
let mine: TestTenant;
let other: TestTenant;
let admin: ReturnType<typeof commercialHelpers>;
let technician: string;

const PHONE = '971509876501';
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

beforeAll(async () => {
  t = await startApp();
  db = await connect(inject('database').adminUrl);
  api = await connect(inject('database').apiUrl);
  mine = await t.createTenant('erase');
  other = await t.createTenant('erase-b');
  admin = commercialHelpers(t, mine);
  technician = (await t.createSignedInUser(mine, ['field_worker'])).id;
});
afterAll(async () => {
  await db.end();
  await api.end();
  await t.close();
});

/** As a superuser past every trigger: to write what no part of the program would, and to move time. */
async function force(work: (q: (text: string, values?: unknown[]) => Promise<pg.QueryResult>) => Promise<void>): Promise<void> {
  await db.query('BEGIN');
  try {
    await db.query(`SET LOCAL session_replication_role = replica`);
    await work(async (text, values = []) => {
      try {
        return await db.query(text, values);
      } catch (error) {
        throw new Error(`${(error as Error).message} in: ${text}`, { cause: error });
      }
    });
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

const erasure = (id: string) => admin.ok<CustomerErasure>(admin.api().get(`/api/v1/customers/${id}/erasure`));
const ask = (id: string) => admin.keyed('post', `/api/v1/customers/${id}/erasure`, {});
const code = (r: { status: number; body: { error?: { code: string } } }) => [r.status, r.body.error?.code];
const due = (customerId: string) =>
  force(async (q) => void (await q(`UPDATE erasure_requests SET erase_after = now() - interval '1 minute' WHERE customer_id = $1 AND status = 'waiting'`, [customerId])));
/** Asks, lets the seven days pass, and lets the worker run. */
async function erase(customerId: string): Promise<CustomerErasure> {
  const asked = await ask(customerId);
  expect(asked.status, JSON.stringify(asked.body)).toBe(201);
  await due(customerId);
  await carryOutErasures(t.worker);
  return erasure(customerId);
}

/** Every row of every table that mentions one of these, apart from the columns left out. */
async function mentions(secrets: string[], leaveOut: Array<{ table: string; column: string }> = []): Promise<string[]> {
  const { rows: tables } = await db.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`);
  const found: string[] = [];
  for (const { name } of tables) {
    const out = leaveOut.filter((c) => c.table === name).map((c) => c.column);
    const { rows } = await db.query<{ row: string }>(
      `SELECT (to_jsonb(x) - $1::text[])::text AS row FROM ${name} x WHERE (to_jsonb(x) - $1::text[])::text ILIKE ANY ($2)`,
      [out, secrets.map((s) => `%${s}%`)]);
    found.push(...rows.map((r) => `${name}: ${r.row.slice(0, 300)}`));
  }
  return found;
}

/** Fills in by hand what the calls to the API have not. Every text of theirs carries the marker. */
async function fillEverything(p: Person, marker: string, phone: string): Promise<void> {
  const [tenant, c, me] = [p.tenant.id, p.customerId, p.tenant.adminId];
  const note = JSON.stringify({ note: marker, name: `${marker} x` });
  await force(async (q) => {
    const id = async (text: string, values: unknown[]) => (await q(`${text} RETURNING id`, values)).rows[0].id as string;
    await q(`UPDATE customers SET phone = $2, address = $3, notes = $3, lat = 1, lng = 1 WHERE id = $1`, [c, `+${phone}`, marker]);
    await q(`INSERT INTO customer_contacts (tenant_id,customer_id,name,title,phone,email) VALUES ($1,$2,$3,$3,$4,$5)`, [tenant, c, marker, `+${phone}`, `${marker}@contact.example`]);
    await q(`INSERT INTO customer_locations (tenant_id,customer_id,label,address,lat,lng) VALUES ($1,$2,$3,$3,1,1)`, [tenant, c, marker]);
    await q(`INSERT INTO customer_holds (tenant_id,customer_id,reason,placed_by,lifted_by,lifted_at) VALUES ($1,$2,$3,$4,$4,now())`, [tenant, c, marker, me]);
    await q(`UPDATE assets SET code = $2, attributes = $3 WHERE customer_id = $1`, [c, marker, note]);

    // One lead became this customer, one came in with the same phone, and one is somebody else's.
    const lead = await id(
      `INSERT INTO leads (tenant_id,name,phone,email,service,notes,source,conversion_source,status,customer_id,converted_at,converted_by)
       VALUES ($1,$2,$3,$4,$2,$2,$2,$2,'converted',$5,now(),$6)`, [tenant, marker, `+${phone}`, `${marker}@lead.example`, c, me]);
    await q(`INSERT INTO leads (tenant_id,name,phone,notes,next_follow_up_at) VALUES ($1,$2,$3,$2,now())`, [tenant, marker, `+${phone}`]);
    await q(`INSERT INTO leads (tenant_id,name,email,status,lost_reason) VALUES ($1,$2,$3,'lost',$2)`, [tenant, marker, `${marker}@contact.example`]);
    await q(`INSERT INTO lead_activities (tenant_id,lead_id,activity_type,details) VALUES ($1,$2,'note_added',$3)`, [tenant, lead, note]);

    // The work. The job that was still open is cancelled, with everything on it left as it was.
    await q(
      `UPDATE jobs SET cancelled_at = now(), cancellation_reason = $2, exception = 'on_hold', exception_reason = $2,
         status_id = (SELECT s.id FROM workflow_statuses s WHERE s.workflow_id = jobs.workflow_id AND s.category = 'cancelled' LIMIT 1) WHERE id = $1`, [p.openJob, marker]);
    await q(`INSERT INTO job_events (tenant_id,job_id,kind,data) VALUES ($1,$2,'note',$3)`, [tenant, p.doneJob, note]);
    await q(`UPDATE job_form_responses SET answers = $2 WHERE job_id = $1`, [p.doneJob, note]);
    await q(`UPDATE attachments SET signer_name = $2, signed_scope = $3 WHERE job_id = $1`, [p.doneJob, marker, note]);
    await q(`INSERT INTO extra_work (tenant_id,job_id,description,amount,requested_by,status,decided_at,decision_note) VALUES ($1,$2,$3,1,$4,'approved',now(),$3)`, [tenant, p.doneJob, marker, me]);
    await q(`INSERT INTO job_readings (tenant_id,id,job_id,recorded_by,name,unit,value,captured_at) VALUES ($1,gen_random_uuid(),$2,$3,$4,$4,1,now())`, [tenant, p.doneJob, me, marker]);
    await q(`INSERT INTO job_surveys (tenant_id,job_id,recorded_by,rating,comment,captured_at) VALUES ($1,$2,$3,5,$4,now())`, [tenant, p.doneJob, me, marker]);
    await q(`INSERT INTO job_feedback (tenant_id,job_id,customer_id,rating,comment) VALUES ($1,$2,$3,5,$4)`, [tenant, p.doneJob, c, marker]);
    const review = await id(
      `INSERT INTO sync_reviews (tenant_id,id,job_id,submitted_by,reason,operations,status,resolved_by,resolved_at,resolution_note,outcome)
       VALUES ($1,gen_random_uuid(),$2,$3,'worker_request',$4,'rejected',$3,now(),$5,$4)`, [tenant, p.doneJob, me, `[${note}]`, marker]);
    await q(
      `INSERT INTO sync_review_files (tenant_id,id,review_id,kind,mime_type,size_bytes,sha256,storage_key,captured_at,stored_at,signer_name,signed_scope)
       VALUES ($1,gen_random_uuid(),$2,'before','image/jpeg',1,repeat('a',64),$3,now(),now(),$4,$5)`, [tenant, review, `tenants/${tenant}/reviews/${review}/f`, marker, note]);
    await q(`UPDATE service_tickets SET resolution_summary = $2 WHERE customer_id = $1`, [c, marker]);
    const item = await id(`INSERT INTO items (tenant_id,sku,name,unit) VALUES ($1,$2,'Part','pc')`, [tenant, randomUUID().slice(0, 8)]);
    const store = await id(`INSERT INTO stock_locations (tenant_id,kind,name) VALUES ($1,'head_office',$2)`, [tenant, randomUUID().slice(0, 8)]);
    await q(`INSERT INTO stock_movements (tenant_id,item_id,from_location,qty,reason,job_id,note,actor_id) VALUES ($1,$2,$3,1,'use',$4,$5,$6)`, [tenant, item, store, p.doneJob, marker, me]);
    await q(
      `INSERT INTO stock_use_holds (id,tenant_id,item_id,location_id,job_id,qty,used_by,used_at,status,decided_by,decided_at,note)
       VALUES (gen_random_uuid(),$1,$2,$3,$4,1,$5,now(),'rejected',$5,now(),$6)`, [tenant, item, store, p.doneJob, me, marker]);

    await q(`UPDATE contracts SET notes = $2, cancelled_at = now(), cancellation_reason = $2 WHERE customer_id = $1`, [c, marker]);
    await q(`UPDATE quotation_revisions SET notes = $2, decision_note = $2 WHERE quotation_id = $1`, [p.quotationId, marker]);
    await q(`INSERT INTO payment_events (tenant_id,provider,event_key,provider_payment_id,invoice_id,amount,currency,outcome,detail) VALUES ($1,'p',$3,$3,$2,1,'AED','needs_review',$4)`, [tenant, p.invoiceId, randomUUID(), marker]);
    await q(`INSERT INTO invoice_reminders (tenant_id,invoice_id,customer_id,offset_days,sent_to) VALUES ($1,$2,$3,7,$4)`, [tenant, p.invoiceId, c, `${marker}@x.example`]);

    // WhatsApp: read and unread messages, one that still waits to be sent, and events not handled yet.
    const channel = await id(
      `INSERT INTO whatsapp_channels (tenant_id,provider_number_id,business_account_id,access_token,created_by) VALUES ($1,$2,'123456','x',$3)`, [tenant, String(Date.now()), me]);
    const contact = await id(
      `INSERT INTO whatsapp_contacts (tenant_id,phone,provider_user_id,profile_name,customer_id,needs_person_at) VALUES ($1,$2,$3,$4,$5,now())`, [tenant, phone, `user-${marker}`, marker, c]);
    await q(`INSERT INTO messages (tenant_id,channel_id,contact_id,customer_id,direction,origin,kind,body,provider_id) VALUES ($1,$2,$3,$4,'in','customer','text',$5,$6)`, [tenant, channel, contact, c, marker, `wamid.${marker}`]);
    await q(
      `INSERT INTO messages (tenant_id,channel_id,contact_id,customer_id,direction,origin,kind,body,sent_by,status,failed_at,error_code,error,parameters,dedupe_key)
       VALUES ($1,$2,$3,$4,'out','staff','text',$5,$6,'failed',now(),'X',$5,$7,gen_random_uuid()::text)`, [tenant, channel, contact, c, marker, me, JSON.stringify([marker])]);
    await q(
      `INSERT INTO messages (tenant_id,channel_id,contact_id,customer_id,direction,origin,kind,body,sent_by,status,next_attempt_at,dedupe_key)
       VALUES ($1,$2,$3,$4,'out','staff','text',$5,$6,'queued',now() + interval '1 day',gen_random_uuid()::text)`, [tenant, channel, contact, c, marker, me]);
    await q(
      `INSERT INTO whatsapp_consents (tenant_id,contact_id,customer_id,phone,provider_user_id,purpose,status,source,obtained_at,recorded_by,wording,note)
       VALUES ($1,$2,$3,$4,$5,'service','granted','paper',now(),$6,$7,$7)`, [tenant, contact, c, phone, `user-${marker}`, me, marker]);
    await q(`INSERT INTO bot_sessions (tenant_id,contact_id,state,language,expires_at) VALUES ($1,$2,'menu','en',now() + interval '1 hour')`, [tenant, contact]);
    await q(`INSERT INTO webhook_events (tenant_id,provider,event_key,channel_id,kind,payload,last_error,status) VALUES ($1,'meta',$2,$3,'message',$4,$5,'dead')`,
      [tenant, `message:${marker}`, channel, JSON.stringify({ phone, text: marker }), marker]);

    const run = await id(
      `INSERT INTO ai_runs (tenant_id,kind,target_entity,target_id,requested_by,instructions,status,finished_at) VALUES ($1,'message_draft','customer',$2,$3,$4,'completed',now())`, [tenant, c, me, marker]);
    await q(
      `INSERT INTO ai_suggestions (tenant_id,run_id,kind,payload,confidence,source_type,model,prompt_version,source_refs,target_entity,target_id,expires_at,review_note,result)
       VALUES ($1,$2,'message_draft',$3,1,'model','m','x',$4,'customer',$5,now() + interval '1 day',$6,$3)`, [tenant, run, note, `[${note}]`, c, marker]);
    await q(`INSERT INTO export_jobs (tenant_id,kind,from_day,to_day,requested_by,status,content,row_count,finished_at) VALUES ($1,'jobs','2026-01-01','2026-01-31',$2,'completed',$3,1,now())`, [tenant, me, marker]);
    await q(`UPDATE portal_links SET sent_to = $2 WHERE customer_id = $1`, [c, `${marker}@x.example`]);
    await q(`UPDATE portal_sessions SET ip_address = '10.9.8.7', user_agent = $2 WHERE customer_id = $1`, [c, marker]);
    await q(`INSERT INTO audit_log (tenant_id,actor_type,customer_id,action,entity,entity_id,changes,ip_address,user_agent) VALUES ($1,'customer',$2,'portal.signed_in','customer',$2,$3,'10.9.8.7',$4)`, [tenant, c, note, marker]);
    // Mentioned only inside the entry, as an ID next to a text.
    await q(`INSERT INTO audit_log (tenant_id,actor_type,user_id,action,entity,changes) VALUES ($1,'user',$2,'x','other',$3)`, [tenant, me, JSON.stringify({ jobId: p.doneJob, reason: marker })]);
  });
}

const books = async () => ({
  finance: await admin.ok(admin.api().get(`/api/v1/reports/finance?from=${day(-300)}&to=${day(1)}`)),
  stock: await admin.ok(admin.api().get(`/api/v1/reports/stock?from=${day(-300)}&to=${day(1)}`)),
  operations: await admin.ok(admin.api().get(`/api/v1/reports/operations?from=${day(-300)}&to=${day(1)}`)),
  ledger: (await db.query(
    `SELECT 'i' AS k, number::text, total::text, tax::text, document_status, issued_at::text FROM invoices WHERE tenant_id = $1
     UNION ALL SELECT 'p', number::text, amount::text, '', method, paid_at::text FROM payments WHERE tenant_id = $1
     UNION ALL SELECT 'r', number::text, amount::text, '', method, refunded_at::text FROM refunds WHERE tenant_id = $1
     UNION ALL SELECT 'c', number::text, total::text, tax::text, '', issued_at::text FROM credit_notes WHERE tenant_id = $1
     UNION ALL SELECT 'm', '', qty::text, '', reason, at::text FROM stock_movements WHERE tenant_id = $1 ORDER BY 1,2,3,4,5,6`, [mine.id])).rows,
});

describe('every column that can hold text', () => {
  it('has been decided about', async () => {
    const { rows } = await db.query<{ table: string; column: string }>(
      `SELECT c.relname AS table, a.attname AS column FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped AND c.relname <> 'pgmigrations'
         AND a.atttypid IN ('text'::regtype,'citext'::regtype,'varchar'::regtype,'json'::regtype,'jsonb'::regtype,'inet'::regtype,'text[]'::regtype,'bytea'::regtype)`);
    const undecided = rows.filter(({ table, column }) => {
      const fate = TEXT_COLUMNS[table];
      return fate === undefined || (typeof fate === 'object' && fate[column] === undefined);
    });
    expect(undecided).toEqual([]);
    const known = new Set(rows.map((r) => `${r.table}.${r.column}`));
    expect(Object.entries(TEXT_COLUMNS).flatMap(([table, c]) => (typeof c === 'string' ? [] : Object.keys(c).map((k) => `${table}.${k}`))).filter((k) => !known.has(k))).toEqual([]);
  });
});

describe('erasing a customer with a full history', () => {
  const marker = `zq${randomUUID().slice(0, 8)}`;
  const theirs = `yk${randomUUID().slice(0, 8)}`;
  const secrets = [marker, PHONE.slice(3), '10.9.8.7'];
  let person: Person;
  let stranger: Person;
  let files: string[];
  let before: Awaited<ReturnType<typeof books>>;
  let strangerBefore: string[];

  beforeAll(async () => {
    person = await makePerson(t, mine, marker, technician, 40);
    stranger = await makePerson(t, mine, theirs, technician, 50);
    const theirTechnician = (await t.createSignedInUser(other, ['field_worker'])).id;
    // Another company knows the same person, by the same name and phone.
    const elsewhere = await makePerson(t, other, theirs, theirTechnician, 40);
    await force(async (q) => void (await q(`UPDATE customers SET phone = $2 WHERE id = $1`, [elsewhere.customerId, `+${PHONE}`])));

    // The books: paid, credited, refunded, voided and discarded.
    await admin.ok(admin.pay(person.invoiceId, '100'), 201);
    const invoice = await admin.invoice(person.customerId, [{ description: `${marker} line` }], { notes: `${marker} terms` });
    const pay = await admin.keyed('post', `/api/v1/invoices/${invoice.id}/payments`, { amount: '100', method: 'cash', reference: `${marker} ref` });
    expect(pay.status, JSON.stringify(pay.body)).toBeLessThan(300);
    const paymentId = (await db.query(`SELECT id FROM payments WHERE invoice_id = $1`, [invoice.id])).rows[0].id as string;
    const lineId = (await db.query(`SELECT id FROM invoice_lines WHERE invoice_id = $1`, [invoice.id])).rows[0].id as string;
    for (const [path, body] of [
      ['credit-notes', { reason: `${marker} credit`, lines: [{ lineId, quantity: '0.5' }] }],
      ['refunds', { paymentId, amount: '50', method: 'cash', reference: `${marker} back`, reason: `${marker} refund` }],
    ] as const) {
      const done = await admin.keyed('post', `/api/v1/invoices/${invoice.id}/${path}`, body);
      expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    }
    const wrong = await admin.invoice(person.customerId, [{ description: 'Mistake' }]);
    await admin.post(`/api/v1/invoices/${wrong.id}/void`, { version: wrong.version, reason: `${marker} wrong` });
    const draft = await admin.draft(person.customerId, [{ description: `${marker} draft` }], { notes: marker });
    await admin.post(`/api/v1/invoices/${draft.id}/discard`, { version: draft.version });

    await fillEverything(person, marker, PHONE);
    files = (await db.query<{ key: string }>(`SELECT storage_key AS key FROM attachments WHERE job_id = ANY ($1)`, [[person.doneJob, person.openJob]])).rows.map((r) => r.key);
    before = await books();
    strangerBefore = (await mentions([theirs])).filter((row) => !row.startsWith('export_jobs'));
  });

  it('starts from a history that is in every one of the columns', async () => {
    expect(files.length).toBeGreaterThan(2);
    const empty: string[] = [];
    for (const { table, column } of [...columnsWith('erased'), ...columnsWith('kept with the invoice')]) {
      const { rows } = await db.query(`SELECT 1 FROM ${table} WHERE tenant_id = $1 AND ${column}::text ILIKE ANY ($2) LIMIT 1`, [mine.id, secrets.map((s) => `%${s}%`)]);
      if (!rows.length) empty.push(`${table}.${column}`);
    }
    expect(empty).toEqual([]);
  });

  it('shows what goes and what stays, and asks for nothing yet', async () => {
    const preview = await erasure(person.customerId);
    expect(preview).toMatchObject({ erased: false, request: null, hold: null, openJobs: 0, unsettledInvoices: 0 });
    expect(preview.goes).toMatchObject({ contacts: 1, locations: 1, messages: 3, requests: 1, leads: 1 });
    expect(preview.goes.files).toBeGreaterThan(2);
    expect(preview.stays).toMatchObject({ jobs: 2, quotations: 1, invoices: 4, payments: 2, contracts: 1 });
  });

  it('waits seven days, and does nothing before that', async () => {
    const key = randomUUID();
    const asked = await admin.keyed('post', `/api/v1/customers/${person.customerId}/erasure`, {}, key);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    const { request } = asked.body as CustomerErasure;
    expect(request).toMatchObject({ status: 'waiting', requestedBy: 'Admin' });
    expect(Date.parse(request!.eraseAfter) - Date.parse(request!.requestedAt)).toBe(7 * 86_400_000);
    expect((await admin.keyed('post', `/api/v1/customers/${person.customerId}/erasure`, {}, key)).body).toEqual(asked.body);
    expect(code(await ask(person.customerId))).toEqual([409, 'ERASURE_REQUESTED']);

    // Even a worker whose clock is wrong: the database looks at its own.
    await carryOutErasures(t.worker, later(8 * 24 * 60));
    expect((await erasure(person.customerId)).request!.status).toBe('waiting');
  });

  it('then leaves no trace of them in any table, apart from the invoices as they were issued', async () => {
    await due(person.customerId);
    await carryOutErasures(t.worker);
    expect((await erasure(person.customerId)).request).toMatchObject({ status: 'erasing', completedAt: null });
    const kept = columnsWith('kept with the invoice');
    expect(await mentions(secrets, kept).then((rows) => rows.filter((r) => !r.includes(other.id)))).toEqual([]);

    // What stays is on papers that were issued, and nowhere else.
    const { rows } = await db.query(
      `SELECT DISTINCT i.document_status FROM invoices i LEFT JOIN invoice_lines l ON l.invoice_id = i.id
       WHERE i.tenant_id = $1 AND (i.notes ILIKE $2 OR i.snapshot::text ILIKE $2 OR l.description ILIKE $2) ORDER BY 1`, [mine.id, `%${marker}%`]);
    expect(rows).toEqual([{ document_status: 'issued' }, { document_status: 'void' }]);
    expect(await admin.ok(admin.api().get(`/api/v1/customers/${person.customerId}`))).toMatchObject({ name: '—', phone: null, email: null, archived: true, erased: true });
  });

  it('leaves the books exactly as they were', async () => {
    expect(await books()).toEqual(before);
  });

  it('removes the files from storage, and only then says that it is done', async () => {
    const storage = t.app.get(Storage);
    const [attachment] = (await db.query(`SELECT id FROM attachments WHERE job_id = $1 LIMIT 1`, [person.doneJob])).rows;
    expect(code(await admin.api().get(`/api/v1/attachments/${attachment.id}/content`))).toEqual([409, 'CUSTOMER_ERASED']);
    expect((await storage.get(files[0]!)).length).toBeGreaterThan(0);

    // Storage out of order: nothing is ticked off, and the next run tries again.
    const broken = { ...t.worker, storage: { delete: () => Promise.reject(new Error('down')) } };
    await expect(carryOutErasures(broken, later(20))).rejects.toThrow('down');
    expect((await erasure(person.customerId)).request!.status).toBe('erasing');

    await carryOutErasures(t.worker, later(20));
    for (const key of files) await expect(storage.get(key), key).rejects.toThrow();
    expect((await erasure(person.customerId)).request).toMatchObject({ status: 'completed' });
  });

  it('changes nothing when it runs again', async () => {
    const all = async () => (await db.query(
      `SELECT (SELECT md5(string_agg(c::text, '' ORDER BY id)) FROM customers c WHERE tenant_id = $1) AS c,
        (SELECT md5(string_agg(a::text, '' ORDER BY id)) FROM audit_log a WHERE tenant_id = $1) AS a,
        (SELECT md5(string_agg(r::text, '' ORDER BY id)) FROM erasure_requests r WHERE tenant_id = $1) AS r`, [mine.id])).rows[0];
    const state = await all();
    await carryOutErasures(t.worker, later(40));
    const worker = await connect(inject('database').workerUrl);
    const { rows: [request] } = await db.query(`SELECT id FROM erasure_requests WHERE customer_id = $1`, [person.customerId]);
    await inTenant(worker, mine.id, async () => {
      expect((await worker.query(`SELECT erase_customer($1) AS x`, [request.id])).rows).toEqual([{ x: 'nothing' }]);
    });
    await worker.end();
    expect(await all()).toEqual(state);
  });

  it('leaves other customers and other companies alone, even with the same name and phone', async () => {
    expect((await mentions([theirs])).filter((row) => !row.startsWith('export_jobs'))).toEqual(strangerBefore);
    expect((await admin.ok<{ name: string }>(admin.api().get(`/api/v1/customers/${stranger.customerId}`))).name).toBe(`${theirs} customer`);
    expect((await db.query(`SELECT count(*)::int AS n FROM customers WHERE phone = $1`, [`+${PHONE}`])).rows[0].n).toBe(1);
  });

  it('keeps who asked and what was done in the audit log', async () => {
    const page = await admin.ok<Page<AuditEntry>>(admin.api().get('/api/v1/audit-log?entity=customer&limit=100'));
    expect(page.items.filter((e) => e.entityId === person.customerId).map((e) => e.action)).toEqual(expect.arrayContaining(['customer.erasure_requested', 'customer.erased']));
    // The entries from before are all there, with their IDs, times and amounts.
    const { rows } = await db.query(`SELECT changes FROM audit_log WHERE tenant_id = $1 AND action = 'payment.refunded'`, [mine.id]);
    expect(rows[0].changes).toMatchObject({ amount: '50', reason: '—' });
  });

  it('lets nothing new be written about them', async () => {
    const { rows: [customer] } = await db.query(`SELECT version FROM customers WHERE id = $1`, [person.customerId]);
    const { jobTypeId } = await admin.setup();
    const tries = [
      admin.api().patch(`/api/v1/customers/${person.customerId}`).send({ version: customer.version, name: 'Back' }),
      admin.api().post(`/api/v1/customers/${person.customerId}/restore`).send({ version: customer.version }),
      ask(person.customerId),
      admin.api().post(`/api/v1/customers/${person.customerId}/hold`).send({ reason: 'x' }),
    ];
    for (const attempt of tries) expect(code(await attempt)).toEqual([409, 'CUSTOMER_ERASED']);
    expect((await admin.api().create('/api/v1/jobs').send({ customerId: person.customerId, jobTypeId })).status).toBe(409);
    // The same from below the services, where every module ends up.
    await inTenant(api, mine.id, async () => {
      for (const [text, values] of [
        [`INSERT INTO customer_contacts (tenant_id,customer_id,name) VALUES ($1,$2,'x')`, [mine.id, person.customerId]],
        [`UPDATE jobs SET description = 'x' WHERE id = $1`, [person.doneJob]],
        [`INSERT INTO job_readings (tenant_id,id,job_id,recorded_by,name,value,captured_at) VALUES ($1,gen_random_uuid(),$2,$3,'r',1,now())`, [mine.id, person.doneJob, mine.adminId]],
        [`UPDATE customers SET erased_at = NULL WHERE id = $1`, [person.customerId]],
      ] as Array<[string, unknown[]]>) {
        expect(await sqlState(api, text, values), text).toBe('CF011');
      }
    });
  });

  it('removes the rest of the invoices once the legal period is known and over, and not before', async () => {
    const age = (years: number) => force(async (q) => void (await q(`UPDATE invoices SET issued_at = issued_at - make_interval(years => $2) WHERE customer_id = $1 AND issued_at IS NOT NULL`, [person.customerId, years])));
    const left = async () => (await mentions(secrets)).filter((r) => !r.includes(other.id)).length;
    await age(30);
    await cleanup(t.worker);
    expect(await left()).toBeGreaterThan(0);

    // No login of the program can set the years.
    await inTenant(api, mine.id, async () => {
      expect(await sqlState(api, `UPDATE tenants SET invoice_buyer_years = 1 WHERE id = $1`, [mine.id])).toBe('42501');
    });
    await db.query(`UPDATE tenants SET invoice_buyer_years = 40 WHERE id = $1`, [mine.id]);
    await cleanup(t.worker);
    expect(await left()).toBeGreaterThan(0);

    await db.query(`UPDATE tenants SET invoice_buyer_years = 10 WHERE id = $1`, [mine.id]);
    const amounts = () => db.query(`SELECT number, total, tax, due_on FROM invoices WHERE customer_id = $1 ORDER BY number`, [person.customerId]).then((r) => r.rows);
    const numbers = await amounts();
    await cleanup(t.worker);
    expect(await mentions(secrets).then((rows) => rows.filter((r) => !r.includes(other.id)))).toEqual([]);
    expect(await amounts()).toEqual(numbers);
    // Invoices of customers who were not erased keep their buyer, whatever their age.
    expect((await db.query(`SELECT description FROM invoice_lines WHERE invoice_id = $1`, [stranger.invoiceId])).rows[0].description).toContain(theirs);
    await db.query(`UPDATE tenants SET invoice_buyer_years = NULL WHERE id = $1`, [mine.id]);
  });
});

describe('a customer who may not be erased', () => {
  it('has an open job, a draft or an invoice that is not settled', async () => {
    const { id } = await admin.customer({ email: `${randomUUID()}@x.example` });
    const job = await admin.job({ customerId: id });
    expect(code(await ask(id))).toEqual([409, 'CUSTOMER_HAS_OPEN_WORK']);
    const { status } = await admin.setup();
    await admin.ok(admin.move(job.id, job.version, status['cancelled']!.id, { reason: 'No longer wanted' }));

    const draft = await admin.draft(id);
    expect(code(await ask(id))).toEqual([409, 'CUSTOMER_HAS_OPEN_WORK']);
    const invoice = await admin.issue(draft);
    expect(await erasure(id)).toMatchObject({ openJobs: 0, unsettledInvoices: 1 });
    expect(code(await ask(id))).toEqual([409, 'CUSTOMER_HAS_OPEN_WORK']);
    expect((await admin.pay(invoice.id, '100')).status).toBeLessThan(300);
    expect((await ask(id)).status).toBe(201);
  });

  it('got new work during the seven days: the request is refused and has to be made again', async () => {
    const { id } = await admin.customer();
    expect((await ask(id)).status).toBe(201);
    const job = await admin.job({ customerId: id });
    await due(id);
    await carryOutErasures(t.worker);
    expect(await erasure(id)).toMatchObject({ erased: false, openJobs: 1, request: { status: 'refused', refusal: 'open_work' } });
    const { status } = await admin.setup();
    await admin.ok(admin.move(job.id, job.version, status['cancelled']!.id, { reason: 'x' }));
    expect(await erase(id)).toMatchObject({ erased: true });
  });

  it('is on hold, and a hold ends a request that was waiting', async () => {
    const { id } = await admin.customer();
    expect((await ask(id)).status).toBe(201);
    const held = await admin.ok<CustomerErasure>(admin.api().post(`/api/v1/customers/${id}/hold`).send({ reason: 'A dispute' }));
    expect(held).toMatchObject({ hold: { reason: 'A dispute', placedBy: 'Admin' }, request: { status: 'cancelled' } });
    expect(code(await admin.api().post(`/api/v1/customers/${id}/hold`).send({ reason: 'Again' }))).toEqual([409, 'ALREADY_ON_HOLD']);
    expect(code(await ask(id))).toEqual([409, 'CUSTOMER_ON_HOLD']);
    await due(id);
    await carryOutErasures(t.worker);
    const lifted = await admin.ok<CustomerErasure>(admin.api().post(`/api/v1/customers/${id}/hold/lift`).send({}));
    expect(lifted).toMatchObject({ erased: false, hold: null });
    expect(code(await admin.api().post(`/api/v1/customers/${id}/hold/lift`).send({}))).toEqual([409, 'NOT_ON_HOLD']);
  });

  it('leaves no visit to plan behind when they had a contract', async () => {
    const { id } = await admin.customer();
    const contract = await admin.contract(id, { nextVisitOn: day(1), visitIntervalDays: 30 });
    const planned = async () => (await admin.ok<Page<{ id: string }>>(admin.api().get(`/api/v1/contracts?dueBy=${day(5)}&limit=100`))).items.map((c) => c.id);
    expect(await planned()).toContain(contract.id);
    expect(await erase(id)).toMatchObject({ erased: true });
    expect(await planned()).not.toContain(contract.id);
  });

  it('was spared by a cancellation', async () => {
    const { id } = await admin.customer({ name: 'Second thoughts' });
    expect((await ask(id)).status).toBe(201);
    expect(await admin.ok<CustomerErasure>(admin.api().post(`/api/v1/customers/${id}/erasure/cancel`).send({}))).toMatchObject({ request: { status: 'cancelled', closedBy: 'Admin' } });
    expect(code(await admin.api().post(`/api/v1/customers/${id}/erasure/cancel`).send({}))).toEqual([409, 'NO_ERASURE_WAITING']);
    await due(id);
    await carryOutErasures(t.worker, later(8 * 24 * 60));
    expect((await admin.ok<{ name: string }>(admin.api().get(`/api/v1/customers/${id}`))).name).toBe('Second thoughts');
    const { items } = await admin.ok<Page<ErasureRequest>>(admin.api().get('/api/v1/erasures?limit=100'));
    expect(items.find((r) => r.customerId === id)).toMatchObject({ status: 'cancelled', customerName: 'Second thoughts' });
  });

  it('has a request to the AI under way, which would bring the details back', async () => {
    const { id } = await admin.customer();
    expect((await ask(id)).status).toBe(201);
    await force(async (q) => void (await q(`INSERT INTO ai_runs (tenant_id,kind,target_entity,target_id,requested_by) VALUES ($1,'message_draft','customer',$2,$3)`, [mine.id, id, mine.adminId])));
    await due(id);
    await carryOutErasures(t.worker);
    expect((await erasure(id)).request!.status).toBe('waiting');
    await force(async (q) => void (await q(`UPDATE ai_runs SET status = 'failed', error_code = 'X', finished_at = now() WHERE target_id = $1`, [id])));
    await carryOutErasures(t.worker);
    expect((await erasure(id)).erased).toBe(true);
  });
});

describe('who may do this', () => {
  it('is an administrator of the same company, and nobody else', async () => {
    const { id } = await admin.customer({ name: 'Out of reach' });
    const accounts = (await t.createSignedInUser(mine, ['accounts', 'supervisor', 'sales_support'])).token;
    for (const [host, token, status] of [[other.host, other.adminToken, 404], [mine.host, accounts, 403]] as const) {
      const as = commercialHelpers(t, { ...mine, host }, token);
      const answers = [
        await as.api().get(`/api/v1/customers/${id}/erasure`), await as.keyed('post', `/api/v1/customers/${id}/erasure`, {}),
        await as.api().post(`/api/v1/customers/${id}/erasure/cancel`).send({}), await as.api().post(`/api/v1/customers/${id}/hold`).send({ reason: 'x' }),
        await as.api().post(`/api/v1/customers/${id}/hold/lift`).send({}),
      ];
      expect(answers.map((r) => r.status)).toEqual(answers.map(() => status));
    }
    const list = await t.as(other.host, other.adminToken).get('/api/v1/erasures');
    expect(list.body.items).toEqual([]);
    expect(await erasure(id)).toMatchObject({ erased: false, request: null, hold: null });
  });
});

describe('the database, whatever a service does', () => {
  it('runs the erasure for the worker only, and never lets a request skip its steps', async () => {
    const { id } = await admin.customer();
    const { request } = (await ask(id)).body as CustomerErasure;
    await inTenant(api, mine.id, async () => {
      for (const text of [
        `SELECT erase_customer('${request!.id}')`, 'SELECT * FROM expire_texts()', 'SET ROLE cf_eraser',
        `UPDATE erasure_requests SET erase_after = now()`, `UPDATE erasure_requests SET status = 'erasing' WHERE id = '${request!.id}'`,
        `UPDATE erasure_requests SET status = 'completed', completed_at = now() WHERE id = '${request!.id}'`,
        `UPDATE customers SET erased_at = now() WHERE id = '${id}'`, `UPDATE customer_holds SET reason = 'x'`, 'DELETE FROM customer_holds', 'DELETE FROM erasure_requests',
        `UPDATE invoices SET snapshot = '{}'`, `UPDATE audit_log SET changes = NULL`, `UPDATE payments SET payment_reference = NULL`,
      ]) {
        expect(await sqlState(api, text), text).not.toBeNull();
      }
      // The date is the database's, whatever is asked for.
      await api.query(`UPDATE erasure_requests SET status = 'cancelled', closed_by = $2, closed_at = now() WHERE id = $1`, [request!.id, mine.adminId]);
      const { rows } = await api.query(`INSERT INTO erasure_requests (tenant_id,customer_id,requested_by) VALUES ($1,$2,$3) RETURNING erase_after - requested_at = interval '7 days' AS ok`, [mine.id, id, mine.adminId]);
      expect(rows).toEqual([{ ok: true }]);
    });
  });

  it('makes a job that is added at the same moment wait, and then refuses it', async () => {
    const { id } = await admin.customer();
    const { jobTypeId } = await admin.setup();
    const { request } = (await ask(id)).body as CustomerErasure;
    await due(id);
    const worker = await connect(inject('database').workerUrl);
    await worker.query('BEGIN');
    await worker.query(`SELECT set_config('app.tenant_id', $1, true)`, [mine.id]);
    expect((await worker.query(`SELECT erase_customer($1) AS x`, [request!.id])).rows).toEqual([{ x: 'erased' }]);
    const adding = admin.api().create('/api/v1/jobs').send({ customerId: id, jobTypeId, ...slot(200) }).then((r) => r);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await worker.query('COMMIT');
    await worker.end();
    expect(code(await adding)).toEqual([409, 'CUSTOMER_ERASED']);
  });

  it('takes no file for them from a phone that comes back later', async () => {
    const { id } = await admin.customer();
    const job = await admin.job({ customerId: id });
    const fileId = randomUUID();
    const body = FILES['image/jpeg'];
    await admin.ok(admin.keyed('post', `/api/v1/jobs/${job.id}/attachments`, {
      kind: 'before', id: fileId, mimeType: 'image/jpeg', size: body.length, sha256: digest(body), capturedAt: new Date().toISOString(),
    }), 201);
    const { status } = await admin.setup();
    await admin.ok(admin.move(job.id, (await admin.getJob(job.id)).version, status['cancelled']!.id, { reason: 'x' }));
    expect(await erase(id)).toMatchObject({ erased: true });
    expect((await admin.api().put(`/api/v1/attachments/${fileId}/content`).set('Content-Type', 'image/jpeg').send(body)).status).toBe(409);
  });
});

describe('how long texts are kept', () => {
  async function talk(tenant: TestTenant, customerId: string | null, months: number, text: string) {
    await force(async (q) => {
      const { rows: [channel] } = await q(
        `INSERT INTO whatsapp_channels (tenant_id,provider_number_id,business_account_id,access_token,created_by) VALUES ($1,$2,'123456','x',$3) RETURNING id`, [tenant.id, String(Math.floor(Math.random() * 1e15)), tenant.adminId]);
      const { rows: [contact] } = await q(
        `INSERT INTO whatsapp_contacts (tenant_id,phone,customer_id) VALUES ($1,$2,$3) RETURNING id`, [tenant.id, `9715${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`, customerId]);
      await q(
        `INSERT INTO messages (tenant_id,channel_id,contact_id,customer_id,direction,origin,kind,body,provider_id,at)
         VALUES ($1,$2,$3,$4,'in','customer','text',$5,$6,now() - make_interval(months => $7) - interval '1 day')`, [tenant.id, channel.id, contact.id, customerId, text, randomUUID(), months]);
      await q(
        `INSERT INTO ai_runs (tenant_id,kind,target_entity,target_id,requested_by,instructions,status,finished_at,created_at)
         VALUES ($1,'message_draft','customer',$2,$3,$4,'completed',now(),now() - make_interval(months => $5) - interval '1 day')`, [tenant.id, customerId ?? randomUUID(), tenant.adminId, text, months]);
    });
  }
  const has = async (text: string) => (await mentions([text])).map((r) => r.split(':')[0]);

  it('is twelve months until a company chooses otherwise, from one to sixty', async () => {
    const settings = await admin.ok<TenantSettings>(admin.api().get('/api/v1/settings'));
    expect(settings).toMatchObject({ messageRetentionMonths: 12, invoiceBuyerYears: null });
    for (const messageRetentionMonths of [0, 61, 1.5]) expect((await admin.api().patch('/api/v1/settings').send({ messageRetentionMonths })).status).toBe(400);
    expect((await admin.api().patch('/api/v1/settings').send({ invoiceBuyerYears: 1 })).status).toBe(400);
  });

  it('removes the texts and keeps the messages, in each company by its own setting, except on hold', async () => {
    const [old, recent, held, elsewhere] = [0, 1, 2, 3].map(() => `kx${randomUUID().slice(0, 8)}`) as [string, string, string, string];
    const free = await admin.customer();
    const disputed = await admin.customer();
    await admin.ok(admin.api().post(`/api/v1/customers/${disputed.id}/hold`).send({ reason: 'A dispute' }));
    await talk(mine, free.id, 7, old);
    await talk(mine, free.id, 5, recent);
    await talk(mine, disputed.id, 7, held);
    await talk(other, null, 7, elsewhere);

    await cleanup(t.worker);
    expect(await has(old)).toEqual(['ai_runs', 'messages']);
    expect(await admin.ok<TenantSettings>(admin.api().patch('/api/v1/settings').send({ messageRetentionMonths: 6 }))).toMatchObject({ messageRetentionMonths: 6 });
    const count = async () => (await db.query(`SELECT count(*)::int AS n FROM messages WHERE tenant_id = $1`, [mine.id])).rows[0].n;
    const messages = await count();
    await cleanup(t.worker);
    expect(await has(old)).toEqual([]);
    expect(await count()).toBe(messages);
    for (const text of [recent, held, elsewhere]) expect(await has(text), text).toEqual(['ai_runs', 'messages']);

    const entries = () => db.query(`SELECT changes FROM audit_log WHERE tenant_id = $1 AND action = 'texts.expired' ORDER BY at DESC`, [mine.id]).then((r) => r.rows);
    const written = await entries();
    expect(written[0].changes).toEqual({ messages: 1, aiRequests: 1, invoices: 0 });
    await cleanup(t.worker);
    expect(await entries()).toEqual(written);
    await admin.ok(admin.api().post(`/api/v1/customers/${disputed.id}/hold/lift`).send({}));
    await cleanup(t.worker);
    expect(await has(held)).toEqual([]);
  });
});
