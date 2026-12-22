/** A customer with something of every kind the portal shows, and the portal calls they make. */
import { randomUUID } from 'node:crypto';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { expect, inject } from 'vitest';
import { commercialHelpers } from './commercial.js';
import { fieldHelpers, slot } from './field.js';
import { connect, type TestApp, type TestTenant } from './harness.js';

export type Helpers = ReturnType<typeof fieldHelpers>;

/** Calls to the portal API as a browser on the company's address would make them. */
export function portalClient(t: TestApp, host: string, cookie?: string) {
  const send = (method: 'get' | 'post' | 'delete', path: string) => {
    const call = t.http()[method](`/portal/v1${path}`).set('Host', host);
    if (method !== 'get') call.set(CSRF_HEADER, '1');
    return cookie ? call.set('Cookie', cookie) : call;
  };
  return {
    get: (path: string) => send('get', path),
    post: (path: string) => send('post', path),
    delete: (path: string) => send('delete', path),
    /** A write with a fresh idempotency key. */
    write: (path: string, body: object, key: string = randomUUID()) =>
      send('post', path).set(IDEMPOTENCY_HEADER, key).send(body),
  };
}

/** Staff create a link to copy, and the token is read from its address. */
export async function issueLink(t: TestApp, tenant: TestTenant, customerId: string, days?: number) {
  const response = await t
    .as(tenant.host, tenant.adminToken)
    .post(`/api/v1/customers/${customerId}/portal-links`)
    .send({ delivery: 'copy', ...(days ? { days } : {}) });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const token = (response.body.url as string).split('#token=')[1]!;
  return { id: response.body.id as string, token, url: response.body.url as string };
}

export const exchange = (t: TestApp, host: string, token: string) =>
  portalClient(t, host).post('/session').send({ token });

export async function signIn(t: TestApp, host: string, token: string): Promise<string> {
  const response = await exchange(t, host, token);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return (response.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
}

export interface InvoiceSeed {
  customerId: string;
  number: number;
  jobId?: string;
  total?: number;
  paid?: number;
  dueOn?: string;
  issued?: boolean;
  description?: string;
}

/**
 * Written straight into the tables, so that a test can choose the number and a due date in the
 * past, which the API would refuse. Row-level security and every trigger still apply.
 */
export async function seedInvoice(tenant: TestTenant, seed: InvoiceSeed): Promise<string> {
  const owner = await connect(inject('database').migratorUrl);
  try {
    await owner.query('BEGIN');
    await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant.id]);
    const total = seed.total ?? 100;
    const { rows } = await owner.query<{ id: string }>(
      `INSERT INTO invoices (tenant_id,customer_id,job_id,currency,price_includes_tax,subtotal,total,base_currency,base_total,due_on,created_by)
       VALUES ($1,$2,$3,'AED',false,$4,$4,'AED',$4,$5,$6) RETURNING id`,
      [tenant.id, seed.customerId, seed.jobId ?? null, total, seed.dueOn ?? '2099-01-01', tenant.adminId],
    );
    const id = rows[0]!.id;
    await owner.query(
      `INSERT INTO invoice_lines (tenant_id,invoice_id,line_number,description,quantity,unit_price,net_amount,tax_amount,gross_amount)
       VALUES ($1,$2,1,$3,1,$4,$4,0,$4)`,
      [tenant.id, id, seed.description ?? 'Service', total],
    );
    if (seed.issued ?? true) {
      await owner.query(
        `UPDATE invoices SET document_status = 'issued', number = $2, issued_at = now(), issued_by = created_by,
           snapshot = '{"seller":{"name":"S","details":null},"buyer":{"name":"B","details":null}}' WHERE id = $1`,
        [id, seed.number],
      );
    }
    if (seed.paid) {
      await owner.query(`INSERT INTO payments (tenant_id,invoice_id,amount,method) VALUES ($1,$2,$3,'cash')`, [tenant.id, id, seed.paid]);
    }
    await owner.query('COMMIT');
    return id;
  } finally {
    await owner.end();
  }
}

export interface Person {
  tenant: TestTenant;
  /** A word that appears in every text of this customer's records and nobody else's. */
  marker: string;
  customerId: string;
  linkId: string;
  linkToken: string;
  cookie: string;
  assetId: string;
  /** A finished job, with a report and files. */
  doneJob: string;
  /** A job still to be done, with extra work waiting for an answer. */
  openJob: string;
  fileId: string;
  extraId: string;
  invoiceId: string;
  /** Sent and waiting for an answer. */
  quotationId: string;
  contractId: string;
  requestId: string;
}

/** Everything that would betray this customer if it turned up in somebody else's answer. */
export const secretsOf = (p: Person) => [
  p.marker, p.customerId, p.assetId, p.doneJob, p.openJob, p.fileId, p.extraId, p.invoiceId, p.quotationId, p.contractId, p.requestId,
];

export async function makePerson(
  t: TestApp, tenant: TestTenant, marker: string, technicianId: string, day: number,
): Promise<Person> {
  const f = fieldHelpers(t, tenant);
  const customer = await f.customer({ name: `${marker} customer`, email: `${marker}@${tenant.slug}.example` });
  const asset = await f.ok<{ id: string }>(
    f.api().create('/api/v1/assets').send({ customerId: customer.id, name: `${marker} unit` }), 201,
  );

  const done = await f.job({
    customerId: customer.id, assetId: asset.id, description: `${marker} finished`, ...slot(day),
  });
  await f.ok(f.keyed('post', `/api/v1/jobs/${done.id}/assign`, { version: done.version, userId: technicianId }));
  await f.finish(done.id);
  const open = await f.job({ customerId: customer.id, description: `${marker} waiting`, ...slot(day + 1) });
  const extra = await f.ok<{ id: string }>(
    f.keyed('post', `/api/v1/jobs/${open.id}/extra-work`, { description: `${marker} part`, amount: '150.00' }), 201,
  );
  const invoiceId = await seedInvoice(tenant, { customerId: customer.id, jobId: done.id, number: day, description: `${marker} bill` });
  const c = commercialHelpers(t, tenant);
  const quote = await c.quotation(customer.id, [{ description: `${marker} offer` }]);
  await c.post(`/api/v1/quotations/${quote.id}/send`, { version: quote.version });
  const contract = await c.contract(customer.id, { name: `${marker} contract` });

  const link = await issueLink(t, tenant, customer.id);
  const cookie = await signIn(t, tenant.host, link.token);
  const portal = portalClient(t, tenant.host, cookie);
  const request = await portal.write('/requests', {
    category: 'service', subject: `${marker} request`, description: `${marker} details`,
  });
  expect(request.status, JSON.stringify(request.body)).toBe(201);
  const report = await portal.get(`/jobs/${done.id}/report`);
  expect(report.status, JSON.stringify(report.body)).toBe(200);

  return {
    tenant, marker, customerId: customer.id, linkId: link.id, linkToken: link.token, cookie,
    assetId: asset.id, doneJob: done.id, openJob: open.id, fileId: report.body.files[0].id,
    extraId: extra.id, invoiceId, quotationId: quote.id, contractId: contract.id, requestId: request.body.id,
  };
}
