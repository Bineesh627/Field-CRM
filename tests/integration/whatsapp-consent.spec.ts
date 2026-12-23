/**
 * Decision D3 (2026-12-23): no conversation is started without an explicit opt-in, consent to service
 * messages and to marketing are separate, and an opt-out counts at once and everywhere.
 */
import { randomUUID } from 'node:crypto';
import { migrate } from '@core-field/database';
import type { Conversation, Message, MessageTemplate, Page, PortalWhatsAppConsent, WhatsAppChannel, WhatsAppConsents } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { fieldHelpers } from '../support/field.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import { issueLink, portalClient, signIn } from '../support/portal.js';
import { arrives, connectChannel, FakeMeta, textWebhook } from '../support/whatsapp.js';

let t: TestApp;
let a: TestTenant;
let admin: ReturnType<typeof fieldHelpers>;
let db: pg.Client;
let api: pg.Client;
let channel: WhatsAppChannel;
const meta = new FakeMeta();
const template: Record<string, string> = {};

const TEMPLATES = { visit: 'UTILITY', offer: 'MARKETING', unheard_of: 'SOMETHING_NEW' };
const templates = (changes: Record<string, object> = {}) => Object.entries(TEMPLATES).map(([name, category]) => (
  { name, language: 'en', category, status: 'APPROVED', components: [{ type: 'BODY', text: `This is ${name}.` }], ...changes[name] }));
async function sync(changes: Record<string, object> = {}) {
  meta.templates = templates(changes);
  const list = await admin.ok<MessageTemplate[]>(admin.api().post(`/api/v1/whatsapp/channels/${channel.id}/templates/sync`).send({}));
  for (const x of list) template[x.name] = x.id;
}

beforeAll(async () => {
  t = await startApp(await meta.start());
  a = await t.createTenant('consent');
  admin = fieldHelpers(t, a);
  db = await connect(inject('database').adminUrl);
  api = await connect(inject('database').apiUrl);
  channel = await connectChannel(admin, { perMinute: 600 });
  await sync();
});
beforeEach(() => void (meta.next.length = 0));
afterAll(async () => {
  await db.end();
  await api.end();
  await t.close();
  await meta.stop();
});

let digits = 971520000000 + Math.floor(Math.random() * 1_000_000);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const code = (r: { status: number; body: { error?: { code: string } } }) => [r.status, r.body.error?.code];
const send = (body: object, f = admin) => f.keyed('post', '/api/v1/messages', body);
const WORDING = 'I agree that the company may write to me on WhatsApp.';
const record = (body: object, f = admin, key?: string) => f.keyed('post', '/api/v1/whatsapp/consents', body, key);
const grant = (who: object, purpose: string, more: object = {}) =>
  record({ ...who, purpose, status: 'granted', source: 'paper', obtainedAt: ago(5), wording: WORDING, ...more });
const withdraw = (who: object, purpose: string, more: object = {}) =>
  record({ ...who, purpose, status: 'withdrawn', source: 'phone', obtainedAt: new Date().toISOString(), ...more });
const consents = (query: string, f = admin) => f.ok<WhatsAppConsents>(f.api().get(`/api/v1/whatsapp/consents?limit=100&${query}`));
const talk = async (number: string) => (await admin.ok<Page<Conversation>>(admin.api().get(`/api/v1/conversations?q=${number}`))).items[0]!;
const said = async (contactId: string) => (await admin.ok<Page<Message>>(admin.api().get(`/api/v1/messages?contactId=${contactId}&limit=100`))).items;
const sentTo = (number: string) => meta.sent.filter((r) => r.body['to'] === `+${number}`).map((r) => r.body);
const outgoing = async (number: string) => Number((await db.query(
  `SELECT count(*) AS n FROM messages m JOIN whatsapp_contacts w ON w.id = m.contact_id WHERE w.phone = $1 AND m.direction = 'out'`, [number])).rows[0].n);

/** A customer who has never written. */
async function customer() {
  const number = String(++digits);
  const { id } = await admin.customer({ name: `Customer ${number}`, phone: `+${number}` });
  return { number, customerId: id, who: { customerId: id } };
}
/** Somebody whose message has just come in. */
async function writer(text = 'Hello') {
  const c = await customer();
  await arrives(t, textWebhook(channel.numberId, c.number, text));
  return { ...c, contactId: (await talk(c.number)).id };
}

describe('starting a conversation', () => {
  it('needs an opt-in to service messages, recorded with everything that proves it', async () => {
    const c = await customer();
    expect(await consents(`customerId=${c.customerId}`)).toMatchObject({ contactId: null, phone: c.number, service: 'missing', marketing: 'missing', items: [] });
    expect(code(await send({ ...c.who, templateId: template['visit'] }))).toEqual([409, 'CONSENT_MISSING']);
    expect(await outgoing(c.number)).toBe(0);

    const obtainedAt = ago(90);
    const after = await admin.ok<WhatsAppConsents>(grant(c.who, 'service', { obtainedAt, note: 'Form 17' }), 201);
    expect(after).toMatchObject({ phone: c.number, service: 'granted', marketing: 'missing' });
    expect(after.items).toEqual([{
      id: expect.any(String) as string, purpose: 'service', status: 'granted', source: 'paper', phone: c.number, obtainedAt,
      recordedAt: expect.any(String) as string, recordedBy: expect.any(String) as string, wording: WORDING, note: 'Form 17',
    }]);
    await admin.ok(send({ ...c.who, templateId: template['visit'] }), 201);
    await t.deliverMessages();
    expect(sentTo(c.number)).toMatchObject([{ type: 'template', template: { name: 'visit' } }]);
    const { rows } = await db.query(`SELECT action, user_id, changes FROM audit_log WHERE entity_id = $1 AND action LIKE 'whatsapp_consent.%'`, [after.contactId]);
    expect(rows).toEqual([{ action: 'whatsapp_consent.granted', user_id: a.adminId, changes: expect.objectContaining({ purpose: 'service', source: 'paper' }) as object }]);
  });

  it('keeps marketing apart from service, in both directions', async () => {
    const [one, two] = [await customer(), await customer()];
    await admin.ok(grant(one.who, 'service'), 201);
    expect(code(await send({ ...one.who, templateId: template['offer'] }))).toEqual([409, 'CONSENT_MISSING']);
    // A category this app does not know is treated as marketing.
    expect(code(await send({ ...one.who, templateId: template['unheard_of'] }))).toEqual([409, 'CONSENT_MISSING']);
    await admin.ok(grant(two.who, 'marketing'), 201);
    expect(code(await send({ ...two.who, templateId: template['visit'] }))).toEqual([409, 'CONSENT_MISSING']);
    await admin.ok(send({ ...two.who, templateId: template['offer'] }), 201);

    await admin.ok(grant(one.who, 'marketing'), 201);
    await admin.ok(withdraw(one.who, 'marketing'), 201);
    expect(code(await send({ ...one.who, templateId: template['offer'] }))).toEqual([409, 'CONSENT_WITHDRAWN']);
    await admin.ok(send({ ...one.who, templateId: template['visit'] }), 201);
  });

  it('only ever uses an approved template, also for one that waits or is sent again', async () => {
    const [waiting, again] = [await customer(), await customer()];
    for (const c of [waiting, again]) await admin.ok(grant(c.who, 'service'), 201);
    await t.deliverMessages(); // what other tests left, so that the refusal meets this message
    meta.next.push({ status: 400, body: { error: { code: 131000, message: 'No' } } });
    const failed = await admin.ok<{ id: string }>(send({ ...again.who, templateId: template['visit'] }), 201);
    await t.deliverMessages();
    await admin.ok(send({ ...waiting.who, templateId: template['visit'] }), 201);
    await sync({ visit: { status: 'PAUSED' } });
    try {
      await t.deliverMessages();
      expect(sentTo(waiting.number)).toEqual([]);
      const { contactId } = await consents(`customerId=${waiting.customerId}`);
      expect((await said(contactId!))[0]).toMatchObject({ status: 'failed', errorCode: 'TEMPLATE_NOT_USABLE' });
      expect(code(await admin.keyed('post', `/api/v1/messages/${failed.id}/retry`, {}))).toEqual([409, 'TEMPLATE_NOT_USABLE']);
    } finally {
      await sync();
    }
  });

  it('checks again before sending when Meta calls a template marketing after all', async () => {
    const c = await customer();
    await admin.ok(grant(c.who, 'service'), 201);
    await admin.ok(send({ ...c.who, templateId: template['visit'] }), 201);
    await sync({ visit: { category: 'MARKETING' } });
    await t.deliverMessages();
    await sync();
    expect(sentTo(c.number)).toEqual([]);
  });
});

describe('a customer who writes', () => {
  it('can be answered for 24 hours without an opt-in, and has agreed to nothing', async () => {
    const c = await writer('Please send me offers, yes, subscribe');
    expect(await consents(`contactId=${c.contactId}`)).toMatchObject({ service: 'missing', marketing: 'missing', items: [] });
    await admin.ok(send({ contactId: c.contactId, text: 'We are on our way.' }), 201);
    await admin.ok(send({ contactId: c.contactId, templateId: template['visit'] }), 201);
    // Advertising is not an answer.
    expect(code(await send({ contactId: c.contactId, templateId: template['offer'] }))).toEqual([409, 'CONSENT_MISSING']);

    await db.query(`UPDATE whatsapp_contacts SET last_inbound_at = now() - interval '24 hours 1 minute' WHERE id = $1`, [c.contactId]);
    expect(code(await send({ contactId: c.contactId, text: 'Hello again' }))).toEqual([409, 'TEMPLATE_NEEDED']);
    expect(code(await send({ contactId: c.contactId, templateId: template['visit'] }))).toEqual([409, 'CONSENT_MISSING']);
  });

  it('is not sent an answer that waited until the 24 hours were over', async () => {
    const c = await writer();
    await admin.ok(send({ contactId: c.contactId, text: 'Too late' }), 201);
    await t.deliverMessages(new Date(Date.now() + 25 * 3_600_000));
    expect(sentTo(c.number)).toEqual([]);
    expect((await said(c.contactId)).find((m) => m.body === 'Too late')).toMatchObject({ status: 'failed', errorCode: 'TEMPLATE_NEEDED' });
  });

  it('gives no consent with START alone, and only to service messages after a STOP', async () => {
    const c = await writer('START');
    expect(await consents(`contactId=${c.contactId}`)).toMatchObject({ service: 'missing', marketing: 'missing', items: [] });
    await admin.ok(grant({ contactId: c.contactId }, 'marketing'), 201);
    await arrives(t, textWebhook(channel.numberId, c.number, 'STOP'));
    await arrives(t, textWebhook(channel.numberId, c.number, 'START'));
    const now = await consents(`contactId=${c.contactId}`);
    expect(now).toMatchObject({ service: 'granted', marketing: 'withdrawn' });
    expect(now.items[0]).toMatchObject({ purpose: 'service', status: 'granted', source: 'whatsapp', wording: 'START', recordedBy: null });
    await admin.ok(send({ contactId: c.contactId, templateId: template['visit'] }), 201);
    expect(code(await send({ contactId: c.contactId, templateId: template['offer'] }))).toEqual([409, 'CONSENT_WITHDRAWN']);
  });
});

describe('an opt-out', () => {
  it('is recorded at once and stops everything, however it is sent', async () => {
    const c = await writer();
    const to = { contactId: c.contactId };
    for (const purpose of ['service', 'marketing']) await admin.ok(grant(to, purpose), 201);
    await t.deliverMessages(); // what other tests left, so that the refusal meets this message
    meta.next.push({ status: 400, body: { error: { code: 131000, message: 'No' } } });
    const failed = await admin.ok<{ id: string }>(send({ ...to, templateId: template['visit'] }), 201);
    await t.deliverMessages();
    for (const body of [{ text: 'waiting' }, { templateId: template['visit'] }, { templateId: template['offer'] }]) await admin.ok(send({ ...to, ...body }), 201);

    await arrives(t, textWebhook(channel.numberId, c.number, 'STOP'));
    const now = await consents(`contactId=${c.contactId}`);
    expect(now).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    expect(now.items.slice(0, 2).map((x) => [x.purpose, x.status, x.source, x.phone]).sort()).toEqual([
      ['marketing', 'withdrawn', 'whatsapp', c.number], ['service', 'withdrawn', 'whatsapp', c.number]]);
    expect((await said(c.contactId)).filter((m) => m.status === 'queued')).toHaveLength(1); // the confirmation
    const before = sentTo(c.number).length;
    await t.deliverMessages();
    expect(sentTo(c.number).slice(before)).toMatchObject([{ type: 'text', text: { body: expect.stringContaining('no more messages') as string } }]);

    for (const body of [{ text: 'one more' }, { templateId: template['visit'] }, { templateId: template['offer'] }]) {
      expect(code(await send({ ...to, ...body }))).toEqual([409, 'CONTACT_OPTED_OUT']);
    }
    expect(code(await admin.keyed('post', `/api/v1/messages/${failed.id}/retry`, {}))).toEqual([409, 'CONTACT_OPTED_OUT']);
    await t.deliverMessages(new Date(Date.now() + 3_600_000));
    expect(sentTo(c.number)).toHaveLength(before + 1);
  });

  it('given on the phone or by letter counts the same, and takes back what is waiting', async () => {
    const c = await writer();
    const to = { contactId: c.contactId };
    await admin.ok(grant(to, 'marketing'), 201);
    await admin.ok(send({ ...to, templateId: template['offer'] }), 201);
    await admin.ok(send({ ...to, text: 'an answer' }), 201);
    await admin.ok(withdraw(to, 'marketing'), 201);
    expect((await said(c.contactId)).map((m) => [m.kind, m.status, m.errorCode])).toEqual(expect.arrayContaining([
      ['template', 'failed', 'CONSENT_WITHDRAWN'], ['text', 'queued', null]]));
    // Without service messages there is nothing left, so both are withdrawn.
    expect(await admin.ok(withdraw(to, 'service'), 201)).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    expect((await talk(c.number)).optedOut).toBe(true);
    await t.deliverMessages();
    expect(sentTo(c.number)).toEqual([]);
    expect(code(await send({ ...to, text: 'please' }))).toEqual([409, 'CONTACT_OPTED_OUT']);
    // Offers alone cannot come back while everything is stopped.
    expect(code(await grant(to, 'marketing', { obtainedAt: new Date().toISOString() }))).toEqual([409, 'CONTACT_OPTED_OUT']);
  });

  it('wins over consent that is older, whatever paper turns up later', async () => {
    const c = await customer();
    await admin.ok(withdraw(c.who, 'service', { obtainedAt: ago(60) }), 201);
    expect(code(await grant(c.who, 'service', { obtainedAt: ago(61) }))).toEqual([409, 'CONSENT_OUTDATED']);
    expect(await consents(`customerId=${c.customerId}`)).toMatchObject({ service: 'withdrawn' });
    expect(await admin.ok(grant(c.who, 'service', { obtainedAt: ago(59) }), 201)).toMatchObject({ service: 'granted', marketing: 'withdrawn' });
  });

  it('counts even as one message too many', async () => {
    const c = await writer();
    for (let i = 0; i < 10; i++) await arrives(t, textWebhook(channel.numberId, c.number, 'again'));
    await arrives(t, textWebhook(channel.numberId, c.number, 'STOP'));
    expect(await consents(`contactId=${c.contactId}`)).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    await t.deliverMessages();
    expect(sentTo(c.number)).toEqual([]);
  });

  it('is not undone by a START that is older and only arrives later', async () => {
    const c = await writer();
    const earlier = textWebhook(channel.numberId, c.number, 'START', { at: new Date(Date.now() - 60_000) });
    await arrives(t, textWebhook(channel.numberId, c.number, 'STOP'));
    await arrives(t, earlier);
    expect(await consents(`contactId=${c.contactId}`)).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
  });

  it('at the same moment as a send or a delivery leaves nothing sent after it', async () => {
    const people: Array<Awaited<ReturnType<typeof writer>>> = [];
    for (let i = 0; i < 6; i++) people.push(await writer());
    for (const c of people) await admin.ok(grant({ contactId: c.contactId }, 'service'), 201);
    await Promise.all(people.flatMap((c) => [
      send({ contactId: c.contactId, templateId: template['visit'] }),
      send({ contactId: c.contactId, text: 'at the same time' }),
      withdraw({ contactId: c.contactId }, 'service'),
      send({ contactId: c.contactId, templateId: template['visit'] }),
    ]).concat([t.deliverMessages() as never, t.deliverMessages() as never]));
    await t.deliverMessages();
    for (const c of people) expect(await consents(`contactId=${c.contactId}`)).toMatchObject({ service: 'withdrawn' });
    const { rows } = await db.query(
      `SELECT m.status, m.claimed_at > c.recorded_at AS after FROM messages m
       JOIN whatsapp_consents c ON c.contact_id = m.contact_id AND c.purpose = 'service' AND c.status = 'withdrawn'
       WHERE m.contact_id = ANY($1) AND m.direction = 'out'`, [people.map((c) => c.contactId)]);
    expect(rows.filter((r) => r.after)).toEqual([]);
    expect(rows.filter((r) => ['queued', 'sending'].includes(r.status))).toEqual([]);
  });
});

describe('recording consent', () => {
  it('refuses what proves nothing', async () => {
    const c = await customer();
    const base = { ...c.who, purpose: 'service', status: 'granted', source: 'paper', obtainedAt: ago(1), wording: WORDING };
    for (const [change, why] of [
      [{ wording: undefined }, 'what they agreed to is missing'], [{ obtainedAt: new Date(Date.now() + 3_600_000).toISOString() }, 'in the future'],
      [{ obtainedAt: undefined }, 'no time'], [{ purpose: 'everything' }, 'no such purpose'], [{ status: 'invalid' }, 'not for people to say'],
      [{ source: 'whatsapp' }, 'only their own START'], [{ source: 'portal' }, 'only the portal'], [{ source: 'system' }, 'only the app'],
      [{ contactId: randomUUID() }, 'two people at once'], [{ customerId: undefined }, 'nobody'], [{ phone: '971500000000' }, 'the number is not the caller’s to choose'],
    ] as const) {
      expect((await record({ ...base, ...change })).status, why).toBe(400);
    }
    expect((await record({ ...base, customerId: randomUUID() })).status).toBe(404);
    const local = await admin.customer({ phone: '050 123 4567' });
    expect(code(await record({ ...base, customerId: local.id }))).toEqual([409, 'PHONE_NOT_INTERNATIONAL']);
  });

  it('happens once however often it is sent, and only by those who may write to customers', async () => {
    const c = await customer();
    const body = { ...c.who, purpose: 'service', status: 'granted', source: 'web_form', obtainedAt: ago(1), wording: WORDING };
    const key = randomUUID();
    const answers = [await record(body, admin, key), await record(body, admin, key)];
    expect(answers.map((r) => r.status)).toEqual([201, 201]);
    expect((await consents(`customerId=${c.customerId}`)).items).toHaveLength(1);
    const as = async (role: 'supervisor' | 'field_worker') => fieldHelpers(t, a, (await t.createSignedInUser(a, [role])).token);
    const [supervisor, worker] = [await as('supervisor'), await as('field_worker')];
    expect((await record(body, supervisor)).status).toBe(403);
    expect((await consents(`customerId=${c.customerId}`, supervisor)).service).toBe('granted');
    expect((await record(body, worker)).status).toBe(403);
    expect((await worker.api().get(`/api/v1/whatsapp/consents?customerId=${c.customerId}`)).status).toBe(403);
  });

  it('ends when the number turns out to be somebody else’s, but a STOP stays', async () => {
    const [c, stopped, other] = [await writer(), await writer(), await customer()];
    const link = (contactId: string, customerId: string | null) => admin.ok(admin.api().put(`/api/v1/conversations/${contactId}/customer`).send({ customerId }));
    for (const purpose of ['service', 'marketing']) await admin.ok(grant({ contactId: c.contactId }, purpose), 201);
    await admin.ok(withdraw({ contactId: stopped.contactId }, 'service'), 201);
    await admin.ok(send({ contactId: c.contactId, templateId: template['offer'] }), 201);
    await link(c.contactId, other.customerId);
    await link(stopped.contactId, other.customerId);

    const now = await consents(`contactId=${c.contactId}`);
    expect(now).toMatchObject({ service: 'invalid', marketing: 'invalid' });
    expect(now.items.slice(0, 2).map((x) => [x.status, x.source, x.recordedBy])).toEqual([['invalid', 'system', null], ['invalid', 'system', null]]);
    expect(code(await send({ contactId: c.contactId, templateId: template['offer'] }))).toEqual([409, 'CONSENT_INVALID']);
    await t.deliverMessages();
    expect(sentTo(c.number)).toEqual([]);
    // They wrote a moment ago, so an answer is still fine.
    expect((await send({ contactId: c.contactId, text: 'Who is this, please?' })).status).toBe(201);
    expect(await admin.ok(grant({ contactId: c.contactId }, 'service'), 201)).toMatchObject({ service: 'granted', marketing: 'invalid' });

    expect(await consents(`contactId=${stopped.contactId}`)).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    expect(code(await send({ contactId: stopped.contactId, text: 'Hello' }))).toEqual([409, 'CONTACT_OPTED_OUT']);
  });
});

describe('the database', () => {
  it('refuses a message without consent, whichever program writes it', async () => {
    const c = await customer();
    await admin.ok(withdraw(c.who, 'marketing'), 201);
    const { contactId } = await consents(`customerId=${c.customerId}`);
    const insert = (kind: 'text' | 'template', templateId: string | null, status = 'queued') => `INSERT INTO messages
      (tenant_id,channel_id,contact_id,direction,origin,kind,body,template_id,dedupe_key,status,next_attempt_at,sent_by)
      VALUES ('${a.id}','${channel.id}','${contactId}','out','staff','${kind}','x',${templateId ? `'${templateId}'` : 'NULL'},'${randomUUID()}','${status}',
        ${status === 'queued' ? 'now()' : 'NULL'},'${a.adminId}')`;
    await inTenant(api, a.id, async () => {
      for (const statement of [
        insert('text', null), insert('template', template['visit']!), insert('template', template['offer']!), insert('template', template['visit']!, 'sending'),
        insert('template', template['visit']!, 'sent'),
      ]) expect(await sqlState(api, statement), statement).toBe('CF009');
    });
    await admin.ok(grant(c.who, 'service'), 201);
    const { id } = await admin.ok<{ id: string }>(send({ ...c.who, templateId: template['visit'] }), 201);
    await inTenant(api, a.id, async () => {
      await api.query(`INSERT INTO whatsapp_consents (tenant_id,contact_id,purpose,status,source,obtained_at,recorded_by)
        VALUES ('${a.id}','${contactId}','service','withdrawn','phone',now(),'${a.adminId}')`);
      expect(await sqlState(api, `UPDATE messages SET status = 'sending', next_attempt_at = NULL, claimed_at = now() WHERE id = '${id}'`)).toBe('CF009');
      // Clearing the mark on the contact does not bring consent back.
      await api.query(`UPDATE whatsapp_contacts SET opted_out_at = NULL WHERE id = '${contactId}'`);
      expect(await sqlState(api, insert('template', template['visit']!))).toBe('CF009');
    });
  });

  it('keeps the history as it was, and writes down the number itself', async () => {
    const [c, other] = [await writer(), await writer()];
    await admin.ok(grant({ contactId: c.contactId }, 'service'), 201);
    const theirs = (await db.query(`SELECT id FROM messages WHERE contact_id = $1 AND direction = 'in'`, [other.contactId])).rows[0].id;
    const row = (columns: string, values: string) =>
      `INSERT INTO whatsapp_consents (tenant_id,contact_id,obtained_at,${columns}) VALUES ('${a.id}','${c.contactId}',now(),${values})`;
    await inTenant(api, a.id, async () => {
      expect(await sqlState(api, 'DELETE FROM whatsapp_consents')).toBe('42501');
      expect(await sqlState(api, `UPDATE whatsapp_consents SET status = 'withdrawn'`)).toBe('42501');
      const by = `'${a.adminId}'`;
      for (const [statement, state] of [
        [row('purpose,status,source,message_id,wording', `'marketing','granted','whatsapp',(SELECT id FROM messages WHERE contact_id = '${c.contactId}' LIMIT 1),'yes'`), '23514'],
        [row('purpose,status,source,wording', `'service','granted','whatsapp','START'`), '23514'],
        [row('purpose,status,source,message_id,wording', `'service','granted','whatsapp','${theirs}','START'`), '23514'],
        [row('purpose,status,source,recorded_by', `'service','granted','paper',${by}`), '23514'],
        [row('purpose,status,source,wording', `'service','granted','paper','x'`), '23514'],
        [row('purpose,status,source', `'service','granted','system'`), '23514'],
      ] as const) expect(await sqlState(api, statement), statement).toBe(state);
      const { rows } = await api.query(`${row('purpose,status,source,recorded_by,phone', `'marketing','withdrawn','phone',${by},'999999999'`)} RETURNING phone`);
      expect(rows[0].phone).toBe(c.number);
    });
    // Not even the owner of the tables rewrites it.
    await db.query('BEGIN');
    expect(await sqlState(db, `UPDATE whatsapp_consents SET note = 'x'`)).toBe('42501');
    await db.query('ROLLBACK');
  });

  it('starts existing contacts without consent, and carries over who had said stop', async () => {
    const { adminUrl, migratorUrl } = inject('database');
    const name = `cf_consent_${Date.now()}`;
    const urlOf = (base: string) => Object.assign(new URL(base), { pathname: `/${name}` }).toString();
    const server = await connect(adminUrl);
    await server.query(`CREATE DATABASE ${name} OWNER cf_migrator`);
    let old: pg.Client | undefined;
    try {
      await migrate(urlOf(migratorUrl), undefined, 16);
      old = await connect(urlOf(adminUrl));
      for (const slug of ['old-a', 'old-b']) {
        const { id } = (await old.query(`INSERT INTO tenants (slug,name,currency,timezone) VALUES ($1,$2,'AED','UTC') RETURNING id`, [slug, slug])).rows[0];
        await old.query(`INSERT INTO whatsapp_contacts (tenant_id,phone,opted_out_at,last_inbound_at)
          VALUES ($1,'971500000001','2026-12-01T10:00:00Z',now()), ($1,'971500000002',NULL,now())`, [id]);
      }
      expect(await migrate(urlOf(migratorUrl))).toEqual(['017_whatsapp_consent', '018_erasure_retention']);
      const { rows } = await old.query(`SELECT x.slug, c.phone, c.purpose, c.status, c.source, c.obtained_at, w.opted_out_at
        FROM whatsapp_consents c JOIN tenants x ON x.id = c.tenant_id JOIN whatsapp_contacts w ON w.id = c.contact_id ORDER BY 1, 3`);
      const at = new Date('2026-12-01T10:00:00Z');
      expect(rows).toEqual(['old-a', 'old-b'].flatMap((slug) => ['marketing', 'service'].map((purpose) => (
        { slug, phone: '971500000001', purpose, status: 'withdrawn', source: 'whatsapp', obtained_at: at, opted_out_at: at }))));
    } finally {
      await old?.end();
      await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await server.end();
    }
  });
});

describe('the customer portal', () => {
  async function portal(c: { customerId: string }) {
    const { token } = await issueLink(t, a, c.customerId);
    const client = portalClient(t, a.host, await signIn(t, a.host, token));
    return {
      see: async () => (await client.get('/whatsapp-consent')).body as PortalWhatsAppConsent,
      choose: (purpose: string, agreed: boolean, more: object = {}) => client.write('/whatsapp-consent', { purpose, agreed, language: 'en', ...more }),
    };
  }

  it('lets customers opt in and out for the number on their record, with the words they saw', async () => {
    const c = await customer();
    const mine = await portal(c);
    expect(await mine.see()).toEqual({ inUse: true, phone: c.number, service: 'missing', marketing: 'missing' });
    expect((await mine.choose('service', true)).body).toMatchObject({ service: 'granted', marketing: 'missing' });
    const row = (await consents(`customerId=${c.customerId}`)).items[0]!;
    expect(row).toMatchObject({ purpose: 'service', status: 'granted', source: 'portal', phone: c.number, recordedBy: null });
    expect(row.wording).toMatch(/^I agree that .+ may send me WhatsApp messages about my requests/);
    await admin.ok(send({ ...c.who, templateId: template['visit'] }), 201);
    expect(code(await send({ ...c.who, templateId: template['offer'] }))).toEqual([409, 'CONSENT_MISSING']);

    expect((await mine.choose('service', false)).body).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    await t.deliverMessages();
    expect(sentTo(c.number)).toEqual([]);
    expect(code(await mine.choose('marketing', true))).toEqual([409, 'CONTACT_OPTED_OUT']);
    // Choosing the same again adds nothing.
    const { items } = await consents(`customerId=${c.customerId}`);
    await mine.choose('service', false);
    expect((await consents(`customerId=${c.customerId}`)).items).toHaveLength(items.length);
  });

  it('stops every number of that customer, and nobody else’s', async () => {
    const [c, second, stranger] = [await writer(), await writer(), await writer()];
    await admin.ok(admin.api().put(`/api/v1/conversations/${second.contactId}/customer`).send({ customerId: c.customerId }));
    expect((await (await portal(c)).choose('service', false)).status).toBe(200);
    for (const x of [c, second]) expect(await consents(`contactId=${x.contactId}`)).toMatchObject({ service: 'withdrawn', marketing: 'withdrawn' });
    expect(await consents(`contactId=${stranger.contactId}`)).toMatchObject({ service: 'missing' });
  });

  it('does not touch a number whose conversation is somebody else’s', async () => {
    const owner = await writer();
    const twin = await admin.customer({ name: 'Same number', phone: `+${owner.number}`, allowDuplicate: true });
    const mine = await portal({ customerId: twin.id });
    expect(await mine.see()).toMatchObject({ service: 'missing', marketing: 'missing' });
    for (const agreed of [true, false]) expect(code(await mine.choose('service', agreed))).toEqual([409, 'NUMBER_NOT_YOURS']);
    expect(await consents(`contactId=${owner.contactId}`)).toMatchObject({ service: 'missing', items: [] });
    for (const extra of [{ customerId: owner.customerId }, { phone: owner.number }, { contactId: owner.contactId }, { wording: 'x' }]) {
      expect((await mine.choose('service', true, extra)).status).toBe(400);
    }
  });
});
