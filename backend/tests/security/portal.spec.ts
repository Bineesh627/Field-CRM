/**
 * The portal's boundaries, attacked: one company against another, one customer against another
 * of the same company, and staff and customers against each other's doors.
 */
import { createHash, randomUUID } from 'node:crypto';
import { CSRF_HEADER, IDEMPOTENCY_HEADER } from '@core-field/validation';
import { SignJWT } from 'jose';
import type pg from 'pg';
import type { Test } from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { exchange, issueLink, makePerson, type Person, portalClient, secretsOf, signIn } from '../support/portal.js';
import { discoverRoutes, type Route } from '../support/routes.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
/** Two customers of company A, and one of company B. */
let alice: Person;
let bob: Person;
let carol: Person;
let routes: Route[];
let portalRoutes: Route[];
let api: pg.Client;

const name = (route: Route) => `${route.method} ${route.path}`;
const as = (who: Person) => portalClient(t, who.tenant.host, who.cookie);

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('portal-a');
  b = await t.createTenant('portal-b');
  const techA = await t.createSignedInUser(a, ['field_worker']);
  const techB = await t.createSignedInUser(b, ['field_worker']);
  alice = await makePerson(t, a, 'alice', techA.id, 2);
  bob = await makePerson(t, a, 'bob', techA.id, 5);
  carol = await makePerson(t, b, 'carol', techB.id, 8);
  routes = discoverRoutes(t.app);
  portalRoutes = routes.filter((r) => r.path.startsWith('/portal/'));
  api = await connect(inject('database').apiUrl);
});
afterAll(async () => {
  await api.end();
  await t.close();
});

/** 404, saying nothing about whether the record exists for somebody. */
async function missing(call: Test, label: string, victim: Person): Promise<void> {
  const response = await call;
  expect(response.status, `${label}: ${JSON.stringify(response.body)}`).toBe(404);
  for (const secret of secretsOf(victim)) expect(JSON.stringify(response.body), label).not.toContain(secret);
}

/** A list holds the caller's own records and nothing of the victim's. */
async function onlyMine(me: Person, victim: Person, path: string, own: string): Promise<void> {
  const response = await as(me).get(path);
  expect(response.status, path).toBe(200);
  const text = JSON.stringify(response.body);
  expect(text, `${path} shows the caller's own`).toContain(own);
  for (const secret of secretsOf(victim)) expect(text, `${path} shows ${victim.marker}`).not.toContain(secret);
}

/** An address or a body that names somebody else is refused, never obeyed. */
async function refusedIds(call: () => Test, label: string): Promise<void> {
  const response = await call();
  expect(response.status, `${label}: ${JSON.stringify(response.body)}`).toBe(400);
}

const foreignIds = (victim: Person) => ({ customerId: victim.customerId, tenantId: victim.tenant.id });

/**
 * One entry for every portal route, each trying to reach a victim's data through it. A route
 * added without an entry here fails the first test below.
 */
const ATTACKS: Record<string, (me: Person, victim: Person) => Promise<void>> = {
  'post /portal/v1/session': async (me, victim) => {
    // The session is the link's customer, whatever else the body claims.
    await refusedIds(
      () => portalClient(t, me.tenant.host).post('/session').send({ token: me.linkToken, ...foreignIds(victim) }),
      'sign-in naming a customer',
    );
    // A link of another company opens nothing on this company's address.
    if (victim.tenant.id !== me.tenant.id) {
      const response = await exchange(t, me.tenant.host, victim.linkToken);
      expect(response.status).toBe(401);
      expect(response.body.error.code).toBe('PORTAL_LINK_INVALID');
      expect(response.headers['set-cookie']).toBeUndefined();
    }
  },
  'get /portal/v1/session': async (me, victim) => {
    const response = await as(me).get(`/session?customerId=${victim.customerId}&tenantId=${victim.tenant.id}`);
    expect(response.status).toBe(200);
    expect(response.body.customerName).toBe(`${me.marker} customer`);
    if (victim.tenant.id !== me.tenant.id) {
      expect((await portalClient(t, me.tenant.host, victim.cookie).get('/session')).status).toBe(401);
    }
  },
  'delete /portal/v1/session': async (me, victim) => {
    if (victim.tenant.id !== me.tenant.id) {
      expect((await portalClient(t, me.tenant.host, victim.cookie).delete('/session')).status).toBe(401);
    }
    // Signing out ends the caller's own visit only.
    const spare = await signIn(t, me.tenant.host, me.linkToken);
    const out = await portalClient(t, me.tenant.host, spare).delete(`/session?customerId=${victim.customerId}`);
    expect(out.status).toBe(204);
    expect((await portalClient(t, me.tenant.host, spare).get('/session')).status).toBe(401);
    expect((await as(victim).get('/session')).status).toBe(200);
  },
  'get /portal/v1/jobs': async (me, victim) => {
    await onlyMine(me, victim, '/jobs', me.doneJob);
    await onlyMine(me, victim, '/jobs?state=active', me.openJob);
    await onlyMine(me, victim, '/jobs?state=past', me.doneJob);
    await refusedIds(() => as(me).get(`/jobs?customerId=${victim.customerId}`), 'job list by customer');
    await refusedIds(() => as(me).get(`/jobs?tenantId=${victim.tenant.id}`), 'job list by company');
  },
  'get /portal/v1/jobs/:id': async (me, victim) => {
    for (const id of [victim.doneJob, victim.openJob]) await missing(as(me).get(`/jobs/${id}`), 'job', victim);
  },
  'get /portal/v1/jobs/:id/report': async (me, victim) => {
    await missing(as(me).get(`/jobs/${victim.doneJob}/report`), 'report', victim);
  },
  'get /portal/v1/jobs/:id/files/:fileId': async (me, victim) => {
    await missing(as(me).get(`/jobs/${victim.doneJob}/files/${victim.fileId}`), 'their file', victim);
    // Mixing an own job with their file, or their job with an own file, finds nothing either.
    await missing(as(me).get(`/jobs/${me.doneJob}/files/${victim.fileId}`), 'their file on my job', victim);
    await missing(as(me).get(`/jobs/${victim.doneJob}/files/${me.fileId}`), 'my file on their job', victim);
  },
  'post /portal/v1/jobs/:id/feedback': async (me, victim) => {
    await missing(as(me).write(`/jobs/${victim.doneJob}/feedback`, { rating: 1 }), 'feedback', victim);
    await refusedIds(
      () => as(me).write(`/jobs/${me.doneJob}/feedback`, { rating: 1, ...foreignIds(victim) }),
      'feedback naming a customer',
    );
  },
  'get /portal/v1/extra-work': async (me, victim) => {
    await onlyMine(me, victim, `/extra-work?customerId=${victim.customerId}`, me.extraId);
  },
  'post /portal/v1/extra-work/:id/approve': async (me, victim) => {
    await missing(as(me).write(`/extra-work/${victim.extraId}/approve`, { version: 1 }), 'approve', victim);
    await refusedIds(
      () => as(me).write(`/extra-work/${me.extraId}/approve`, { version: 1, ...foreignIds(victim) }),
      'approval naming a customer',
    );
  },
  'post /portal/v1/extra-work/:id/reject': async (me, victim) => {
    await missing(as(me).write(`/extra-work/${victim.extraId}/reject`, { version: 1 }), 'reject', victim);
    await refusedIds(
      () => as(me).write(`/extra-work/${me.extraId}/reject`, { version: 1, ...foreignIds(victim) }),
      'rejection naming a customer',
    );
  },
  'get /portal/v1/invoices': async (me, victim) => {
    await onlyMine(me, victim, '/invoices', me.invoiceId);
    await refusedIds(() => as(me).get(`/invoices?customerId=${victim.customerId}`), 'invoices by customer');
  },
  'get /portal/v1/invoices/:id': async (me, victim) => {
    await missing(as(me).get(`/invoices/${victim.invoiceId}`), 'invoice', victim);
  },
  'get /portal/v1/quotations': async (me, victim) => {
    await onlyMine(me, victim, '/quotations', me.quotationId);
    await refusedIds(() => as(me).get(`/quotations?customerId=${victim.customerId}`), 'quotations by customer');
  },
  'get /portal/v1/quotations/:id': async (me, victim) => {
    await missing(as(me).get(`/quotations/${victim.quotationId}`), 'quotation', victim);
  },
  'post /portal/v1/quotations/:id/approve': async (me, victim) => {
    // Every version, so that a version conflict cannot give the quotation away either.
    for (const version of [1, 2, 3]) {
      await missing(as(me).write(`/quotations/${victim.quotationId}/approve`, { version }), 'approve quotation', victim);
    }
    await refusedIds(
      () => as(me).write(`/quotations/${me.quotationId}/approve`, { version: 1, ...foreignIds(victim) }),
      'quotation approval naming a customer',
    );
  },
  'post /portal/v1/quotations/:id/reject': async (me, victim) => {
    for (const version of [1, 2, 3]) {
      await missing(as(me).write(`/quotations/${victim.quotationId}/reject`, { version }), 'reject quotation', victim);
    }
    await refusedIds(
      () => as(me).write(`/quotations/${me.quotationId}/reject`, { version: 1, ...foreignIds(victim) }),
      'quotation rejection naming a customer',
    );
  },
  'get /portal/v1/contracts': async (me, victim) => {
    await onlyMine(me, victim, `/contracts?customerId=${victim.customerId}`, me.contractId);
  },
  'get /portal/v1/assets': async (me, victim) => {
    await onlyMine(me, victim, `/assets?customerId=${victim.customerId}`, me.assetId);
  },
  'get /portal/v1/requests': async (me, victim) => {
    await onlyMine(me, victim, '/requests', me.requestId);
    await refusedIds(() => as(me).get(`/requests?customerId=${victim.customerId}`), 'requests by customer');
  },
  'get /portal/v1/whatsapp-consent': async (me, victim) => {
    const response = await as(me).get(`/whatsapp-consent?customerId=${victim.customerId}`);
    expect(response.status).toBe(200);
    expect(Object.keys(response.body).sort()).toEqual(['inUse', 'marketing', 'phone', 'service']);
    for (const secret of secretsOf(victim)) expect(JSON.stringify(response.body)).not.toContain(secret);
  },
  'post /portal/v1/whatsapp-consent': async (me, victim) => {
    const body = { purpose: 'service', agreed: false, language: 'en' };
    for (const more of [foreignIds(victim), { phone: '971500000000' }, { contactId: randomUUID() }]) {
      await refusedIds(() => as(me).write('/whatsapp-consent', { ...body, ...more }), 'consent for them');
    }
  },
  'post /portal/v1/requests': async (me, victim) => {
    const body = { category: 'service', subject: 'Attempt', description: 'Attempt' };
    for (const about of [{ jobId: victim.doneJob }, { assetId: victim.assetId }]) {
      await missing(as(me).write('/requests', { ...body, ...about }), 'request about their record', victim);
    }
    await refusedIds(() => as(me).write('/requests', { ...body, ...foreignIds(victim) }), 'request for them');
  },
};

describe('every portal route', () => {
  it('has an attack written for it', () => {
    expect(Object.keys(ATTACKS).sort()).toEqual(portalRoutes.map(name).sort());
  });

  it('keeps a customer out of another customer of the same company', async () => {
    for (const route of portalRoutes) await ATTACKS[name(route)]!(alice, bob);
  });

  it('keeps a customer out of another company', async () => {
    for (const route of portalRoutes) await ATTACKS[name(route)]!(alice, carol);
    for (const route of portalRoutes) await ATTACKS[name(route)]!(carol, alice);
  });

  it('left the victims exactly as they were', async () => {
    for (const victim of [alice, bob, carol]) {
      const extra = await as(victim).get('/extra-work');
      expect(extra.body.map((e: { id: string; status: string }) => [e.id, e.status])).toEqual([[victim.extraId, 'pending']]);
      expect((await as(victim).get(`/quotations/${victim.quotationId}`)).body.status).toBe('sent');
      expect((await as(victim).get(`/jobs/${victim.doneJob}`)).body.feedback).toBeNull();
      expect((await as(victim).get('/requests')).body.items).toHaveLength(1);
    }
  });
});

const call = (route: Route, host: string) => {
  const path = route.path.replace(/:\w+/g, () => randomUUID());
  return t.http()[route.method](path).set('Host', host).set(CSRF_HEADER, '1').set(IDEMPOTENCY_HEADER, randomUUID());
};
const needsSession = () => portalRoutes.filter((r) => r.access?.kind === 'portal');
const cookieToken = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);

describe('who gets in', () => {
  async function forged(secret: string, claims: { tid: string; sub: string; sid: string }, audience = 'portal') {
    return new SignJWT({ tid: claims.tid, sid: claims.sid })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.sub)
      .setIssuer('corefield')
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(secret));
  }

  it('refuses every portal route without a portal session', async () => {
    const claims = { tid: a.id, sub: alice.customerId, sid: randomUUID() };
    const payload = JSON.parse(Buffer.from(cookieToken(alice.cookie).split('.')[1]!, 'base64url').toString()) as { sid: string };
    const attempts: Array<[string, (request: Test) => Test]> = [
      ['nothing', (r) => r],
      ['a staff token', (r) => r.set('Authorization', `Bearer ${a.adminToken}`)],
      ['a staff token as the cookie', (r) => r.set('Cookie', `cf_portal=${a.adminToken}`)],
      ['a portal token as a bearer', (r) => r.set('Authorization', `Bearer ${cookieToken(alice.cookie)}`)],
    ];
    const tokens: Array<[string, string]> = [
      ['signed with the staff key', await forged(t.config.STAFF_JWT_SECRET, { ...claims, sid: payload.sid })],
      ['for the staff audience', await forged(t.config.PORTAL_JWT_SECRET, { ...claims, sid: payload.sid }, 'staff')],
      ['with no session behind it', await forged(t.config.PORTAL_JWT_SECRET, claims)],
      // Even the right key cannot make one customer's session into another's.
      ["naming Bob on Alice's session", await forged(t.config.PORTAL_JWT_SECRET, { ...claims, sub: bob.customerId, sid: payload.sid })],
    ];
    for (const [label, token] of tokens) attempts.push([label, (r) => r.set('Cookie', `cf_portal=${token}`)]);

    for (const route of needsSession()) {
      for (const [label, dress] of attempts) {
        const response = await dress(call(route, a.host));
        expect(response.status, `${label}: ${name(route)}`).toBe(401);
      }
    }
  });

  it('refuses every staff route to a customer, however the token is carried', async () => {
    const token = cookieToken(alice.cookie);
    const staffRoutes = routes.filter((r) => r.access?.kind === 'permission' || r.access?.kind === 'authenticated');
    expect(staffRoutes.length).toBeGreaterThan(50);
    for (const route of staffRoutes) {
      for (const request of [
        call(route, a.host).set('Cookie', alice.cookie),
        call(route, a.host).set('Authorization', `Bearer ${token}`),
      ]) {
        expect((await request).status, name(route)).toBe(401);
      }
    }
  });

  it('keeps the session in a cookie no script can read, for the portal alone', async () => {
    const response = await exchange(t, a.host, alice.linkToken);
    const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^cf_portal=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/portal\/v1;/);
    expect(cookie).not.toMatch(/Domain=/i);
    // The token itself is never in a body.
    expect(JSON.stringify(response.body)).not.toContain(cookie.split(';')[0]!.split('=')[1]);
  });

  it('refuses a write that another site could have made', async () => {
    const writes = portalRoutes.filter((r) => r.method !== 'get');
    expect(writes.length).toBeGreaterThanOrEqual(5);
    for (const route of writes) {
      const path = route.path.replace(/:\w+/g, () => randomUUID());
      const bare = () => t.http()[route.method](path).set('Host', a.host).set('Cookie', alice.cookie);
      expect((await bare()).status, `no header: ${name(route)}`).toBe(403);
      // Another company's subdomain is the same site, so the cookie would travel.
      const sibling = await bare().set(CSRF_HEADER, '1').set('Origin', `http://${b.host}`);
      expect(sibling.status, `sibling origin: ${name(route)}`).toBe(403);
    }
  });

  it('stores only hashes of links and sessions', async () => {
    await inTenant(api, a.id, async () => {
      const links = await api.query<{ token_hash: string }>('SELECT token_hash FROM portal_links');
      const sessions = await api.query<{ token_hash: string }>('SELECT token_hash FROM portal_sessions');
      const sha = (value: string) => createHash('sha256').update(value).digest('hex');
      expect(links.rows.map((r) => r.token_hash)).toContain(sha(alice.linkToken));
      expect(sessions.rows.map((r) => r.token_hash)).toContain(sha(cookieToken(alice.cookie)));
      const all = JSON.stringify([links.rows, sessions.rows]);
      expect(all).not.toContain(alice.linkToken);
      expect(all).not.toContain(cookieToken(alice.cookie));
    });
  });

  it('never replays one customer’s write to another who sends the same key', async () => {
    const key = randomUUID();
    const body = { category: 'renewal', subject: 'Same words', description: 'Same words' };
    const first = await as(alice).write('/requests', body, key);
    const second = await as(bob).write('/requests', body, key);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.id).not.toBe(first.body.id);
    expect(second.headers['idempotent-replay']).toBeUndefined();
  });
});

describe('links and sessions that have ended', () => {
  /** A fresh customer each time, so ending their access disturbs nobody else. */
  async function visitor(days?: number) {
    const created = await t.as(a.host, a.adminToken).create('/api/v1/customers').send({ name: `Visitor ${randomUUID()}` });
    const link = await issueLink(t, a, created.body.id, days);
    const cookie = await signIn(t, a.host, link.token);
    return { customerId: created.body.id as string, version: created.body.version as number, ...link, cookie };
  }

  /** The same refusal whatever the reason, so a link cannot be probed. */
  async function dead(token: string, cookie: string): Promise<void> {
    const again = await exchange(t, a.host, token);
    expect([again.status, again.body.error?.code]).toEqual([401, 'PORTAL_LINK_INVALID']);
    for (const path of ['/session', '/jobs', '/invoices', '/quotations', '/contracts', '/extra-work']) {
      expect((await portalClient(t, a.host, cookie).get(path)).status, path).toBe(401);
    }
  }

  const change = async (sql: string, values: unknown[]) => {
    await api.query('BEGIN');
    await api.query(`SELECT set_config('app.tenant_id', $1, true)`, [a.id]);
    const result = await api.query(sql, values);
    await api.query('COMMIT');
    expect(result.rowCount).toBeGreaterThan(0);
  };

  it('stops a revoked link and the visits it opened, at once', async () => {
    const v = await visitor();
    const other = await signIn(t, a.host, v.token);
    const revoked = await t.as(a.host, a.adminToken).post(`/api/v1/portal-links/${v.id}/revoke`);
    expect(revoked.body.state).toBe('revoked');
    await dead(v.token, v.cookie);
    await dead(v.token, other);
    // Revoking again is harmless.
    expect((await t.as(a.host, a.adminToken).post(`/api/v1/portal-links/${v.id}/revoke`)).status).toBe(200);
  });

  it('stops an expired link and the visits it opened', async () => {
    const v = await visitor();
    await change(
      `UPDATE portal_links SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = $1`,
      [v.id],
    );
    await dead(v.token, v.cookie);
    const listed = await t.as(a.host, a.adminToken).get(`/api/v1/customers/${v.customerId}/portal-links`);
    expect(listed.body[0].state).toBe('expired');
  });

  it('ends a visit when its own time is up, though the link still works', async () => {
    const v = await visitor();
    await change(`UPDATE portal_sessions SET expires_at = now() - interval '1 second' WHERE link_id = $1`, [v.id]);
    expect((await portalClient(t, a.host, v.cookie).get('/session')).status).toBe(401);
    expect((await exchange(t, a.host, v.token)).status).toBe(200);
  });

  it('shuts out an archived customer', async () => {
    const v = await visitor();
    const archived = await t.as(a.host, a.adminToken).post(`/api/v1/customers/${v.customerId}/archive`).send({ version: v.version });
    expect(archived.status, JSON.stringify(archived.body)).toBeLessThan(300);
    await dead(v.token, v.cookie);
    const again = await t.as(a.host, a.adminToken).post(`/api/v1/customers/${v.customerId}/portal-links`).send({ delivery: 'copy' });
    expect(again.body.error.code).toBe('CUSTOMER_ARCHIVED');
  });

  it('never lets a session outlive its link, and limits how long a link may last', async () => {
    const tooLong = await t.as(a.host, a.adminToken).post(`/api/v1/customers/${alice.customerId}/portal-links`).send({ delivery: 'copy', days: 31 });
    expect(tooLong.status).toBe(400);
    const v = await visitor();
    await change(`UPDATE portal_links SET expires_at = now() + interval '5 minutes' WHERE id = $1`, [v.id]);
    const response = await exchange(t, a.host, v.token);
    expect(Date.parse(response.body.expiresAt)).toBeLessThanOrEqual(Date.now() + 5 * 60_000);
  });
});

describe('staff against another company', () => {
  it('cannot issue, list or revoke its links, or see its requests', async () => {
    const staff = t.as(a.host, a.adminToken);
    expect((await staff.post(`/api/v1/customers/${carol.customerId}/portal-links`).send({ delivery: 'copy' })).status).toBe(404);
    expect((await staff.get(`/api/v1/customers/${carol.customerId}/portal-links`)).status).toBe(404);
    expect((await staff.post(`/api/v1/portal-links/${carol.linkId}/revoke`)).status).toBe(404);
    const requests = await staff.get('/api/v1/service-requests?limit=100');
    expect(JSON.stringify(requests.body)).not.toContain('carol');
    const change = await staff.patch(`/api/v1/service-requests/${carol.requestId}`).send({ version: 1, status: 'closed' });
    expect(change.status).toBe(404);
    expect((await staff.get(`/api/v1/jobs/${carol.doneJob}/feedback`)).status).toBe(404);
    expect((await as(carol).get('/session')).status).toBe(200);
  });
});

/**
 * The database underneath. Even a query that forgot both filters returns only the session's own
 * rows, because portal transactions also set app.customer_id.
 */
describe('row-level security between customers', () => {
  const asCustomer = <T>(who: Person, work: () => Promise<T>) =>
    inTenant(api, who.tenant.id, async () => {
      await api.query(`SELECT set_config('app.customer_id', $1, true)`, [who.customerId]);
      return work();
    });
  const count = async (sql: string, values: unknown[] = []) =>
    (await api.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values)).rows[0]!.n;

  it('shows a customer only their own rows, in every table that names a customer or a job', async () => {
    await asCustomer(alice, async () => {
      for (const table of ['jobs', 'assets', 'portal_links', 'portal_sessions', 'invoices', 'service_tickets']) {
        expect(await count(table), table).toBeGreaterThan(0);
        expect(await count(`${table} WHERE customer_id <> $1`, [alice.customerId]), table).toBe(0);
      }
      expect(await count('customers')).toBe(1);
      for (const table of ['job_assignments', 'job_events', 'attachments', 'extra_work', 'job_form_responses']) {
        expect(await count(table), table).toBeGreaterThan(0);
        expect(await count(`${table} WHERE job_id NOT IN ($1, $2)`, [alice.doneJob, alice.openJob]), table).toBe(0);
      }
      expect(await count('payments p WHERE p.invoice_id <> $1', [alice.invoiceId])).toBe(0);
      expect(await count('audit_log')).toBe(0);
      expect(await count('sync_reviews')).toBe(0);
    });
  });

  it('cannot change or add another customer’s rows', async () => {
    await asCustomer(alice, async () => {
      const update = await api.query(`UPDATE extra_work SET status = 'approved' WHERE id = $1`, [bob.extraId]);
      expect(update.rowCount).toBe(0);
      expect((await api.query('UPDATE jobs SET description = $1 WHERE id = $2', ['x', bob.openJob])).rowCount).toBe(0);
      expect(
        await sqlState(
          api,
          `INSERT INTO service_tickets (tenant_id,number,customer_id,category,subject,description)
           VALUES ($1,9999,$2,'service','s','d')`,
          [a.id, bob.customerId],
        ),
      ).toBe('42501');
      expect(
        await sqlState(api, `INSERT INTO job_events (tenant_id,job_id,kind) VALUES ($1,$2,'created')`, [a.id, bob.openJob]),
      ).toBe('42501');
    });
  });

  it('shows nothing for a customer of another company', async () => {
    await inTenant(api, a.id, async () => {
      await api.query(`SELECT set_config('app.customer_id', $1, true)`, [carol.customerId]);
      for (const table of ['customers', 'jobs', 'invoices', 'payments', 'extra_work', 'attachments']) {
        expect(await count(table), table).toBe(0);
      }
    });
  });

  it('forgets the customer with the transaction', async () => {
    await asCustomer(alice, async () => {});
    await inTenant(api, a.id, async () => {
      expect(await count('customers WHERE id IN ($1, $2)', [alice.customerId, bob.customerId])).toBe(2);
    });
  });
});
