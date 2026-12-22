import { randomUUID } from 'node:crypto';
import type { Conversation, Message, MessageTemplate, Page, ServiceRequest, WebhookEvent, WhatsAppChannel, WhatsAppSetup } from '@core-field/shared-types';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { sweep } from '../../apps/backend/src/worker/jobs.js';
import { fieldHelpers, slot } from '../support/field.js';
import { connect, inTenant, sqlState, startApp, type TestApp, type TestTenant } from '../support/harness.js';
import {
  ACCESS_TOKEN, arrives, connectChannel, FakeMeta, newNumberId, post, sign, statusWebhook, textWebhook, VERIFY_TOKEN,
} from '../support/whatsapp.js';

let t: TestApp;
let a: TestTenant;
let b: TestTenant;
let admin: ReturnType<typeof fieldHelpers>;
let other: ReturnType<typeof fieldHelpers>;
let db: pg.Client;
let channel: WhatsAppChannel;
let bot: WhatsAppChannel;
const meta = new FakeMeta();

beforeAll(async () => {
  t = await startApp(await meta.start());
  a = await t.createTenant('wa');
  b = await t.createTenant('wb');
  admin = fieldHelpers(t, a);
  other = fieldHelpers(t, b);
  db = await connect(inject('database').adminUrl);
  channel = await connectChannel(admin, { perMinute: 600 });
  bot = await connectChannel(admin, { bot: true, perMinute: 600 });
});
beforeEach(() => {
  meta.refuseToken = false;
  meta.next.length = 0;
});
afterAll(async () => {
  await db.end();
  await t.close();
  await meta.stop();
});

let digits = 971500000000 + Math.floor(Math.random() * 1_000_000);
const phone = () => String(++digits);
const conversations = async (f = admin, query = '') => (await f.ok<Page<Conversation>>(f.api().get(`/api/v1/conversations?limit=100${query}`))).items;
const talk = async (number: string, f = admin) => (await conversations(f, `&q=${number}`))[0]!;
const said = async (contactId: string, f = admin) => (await f.ok<Page<Message>>(f.api().get(`/api/v1/messages?contactId=${contactId}&limit=100`))).items;
const code = (r: { status: number; body: { error?: { code: string } } }) => [r.status, r.body.error?.code];
const send = (body: object, key?: string) => admin.keyed('post', '/api/v1/messages', body, key);
/**
 * What went to one person. Numbers take turns in the order of their random IDs, so "the last message
 * sent" can be anybody's.
 */
const sentTo = (who: string) => meta.sent.filter((r) => r.body['to'] === `+${who}` || r.body['recipient'] === who).map((r) => r.body);
/** Counts everything a webhook could bring about. */
const effects = async () => (await db.query(`SELECT (SELECT count(*) FROM messages)::int AS messages, (SELECT count(*) FROM service_tickets)::int AS tickets,
  (SELECT count(*) FROM webhook_events)::int AS events, (SELECT count(*) FROM whatsapp_contacts)::int AS contacts, (SELECT count(*) FROM outbox)::int AS queued,
  (SELECT count(*) FROM audit_log)::int AS audited`)).rows[0];
async function writesFirst(text = 'Hello', on = channel) {
  const number = phone();
  await arrives(t, textWebhook(on.numberId, number, text));
  return { number, contact: await talk(number) };
}

describe('channels', () => {
  it('are used only after Meta has confirmed the token, which nobody can read back', async () => {
    const numberId = newNumberId();
    const made = await admin.ok<WhatsAppChannel>(admin.api().post('/api/v1/whatsapp/channels').send({ numberId, businessAccountId: '123456', accessToken: ACCESS_TOKEN }), 201);
    expect(made.status).toBe('pending');
    const before = await effects();
    expect((await post(t, textWebhook(numberId, phone(), 'too early'))).status).toBe(200);
    expect(await effects()).toEqual(before);

    meta.refuseToken = true;
    expect(code(await admin.api().post(`/api/v1/whatsapp/channels/${made.id}/verify`).send({ version: made.version }))).toEqual([502, 'WHATSAPP_REFUSED']);
    const setup = await admin.ok<WhatsAppSetup>(admin.api().get('/api/v1/whatsapp/channels'));
    const refused = setup.channels.find((c) => c.id === made.id)!;
    expect(refused).toMatchObject({ status: 'pending', problem: 'META_190: Access token has expired' });
    meta.refuseToken = false;
    const active = await admin.ok<WhatsAppChannel>(admin.api().post(`/api/v1/whatsapp/channels/${made.id}/verify`).send({ version: refused.version }));
    expect(active).toMatchObject({ status: 'active', displayNumber: '+971 4 000 0000', problem: null });

    expect(JSON.stringify(setup)).not.toContain(ACCESS_TOKEN);
    const { rows } = await db.query('SELECT access_token FROM whatsapp_channels WHERE id = $1', [made.id]);
    expect(rows[0].access_token).toMatch(/^v1\./);
    const { rows: trail } = await db.query(`SELECT changes::text FROM audit_log WHERE entity = 'whatsapp_channel'`);
    expect(JSON.stringify(trail)).not.toContain(ACCESS_TOKEN);
    // Another token is another claim.
    const changed = await admin.ok<WhatsAppChannel>(admin.api().patch(`/api/v1/whatsapp/channels/${made.id}`).send({ version: active.version, accessToken: `${ACCESS_TOKEN}x` }));
    expect(changed.status).toBe('pending');
  });

  it('belong to one company', async () => {
    const mine = await other.ok<WhatsAppChannel>(other.api().post('/api/v1/whatsapp/channels').send({ numberId: channel.numberId, businessAccountId: '123456', accessToken: ACCESS_TOKEN }), 201);
    expect(code(await other.api().post(`/api/v1/whatsapp/channels/${mine.id}/verify`).send({ version: mine.version }))).toEqual([409, 'CHANNEL_TAKEN']);
    expect((await other.api().post(`/api/v1/whatsapp/channels/${channel.id}/verify`).send({ version: 1 })).status).toBe(404);
  });
});

describe('the webhook', () => {
  it('answers Meta’s question only for the right token', async () => {
    const ask = (token: string, challenge = '12345') => t.http().get('/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': challenge });
    const right = await ask(VERIFY_TOKEN);
    expect([right.status, right.text, right.headers['content-type']]).toEqual([200, '12345', 'text/plain; charset=utf-8']);
    expect((await ask('wrong')).status).toBe(403);
    expect((await ask(VERIFY_TOKEN, '<script>')).status).toBe(400);
  });

  it('believes nothing without a signature over exactly these bytes', async () => {
    const payload = JSON.stringify(textWebhook(channel.numberId, phone(), 'forged'));
    const before = await effects();
    for (const signature of [null, 'sha256=', sign(payload, 'another-secret-entirely'), sign(`${payload} `), sign(payload).toUpperCase(), sign(payload).slice(7)]) {
      expect((await post(t, payload, signature)).status, String(signature)).toBe(401);
    }
    // Signed for one body, sent with another.
    expect((await post(t, payload.replace('forged', 'FORGED'), sign(payload))).status).toBe(401);
    expect(await effects()).toEqual(before);
  });

  it('has no further effect when it is replayed, in turn or at once', async () => {
    const customer = await admin.customer({ phone: `+${phone()}` });
    const number = String(digits);
    await arrives(t, textWebhook(bot.numberId, number, '2'));
    const payload = textWebhook(bot.numberId, number, 'The unit on the roof leaks');
    await arrives(t, payload);
    const after = await effects();
    for (let i = 0; i < 5; i++) await arrives(t, payload);
    await Promise.all(Array.from({ length: 8 }, () => post(t, payload)));
    await Promise.all([t.deliverOutbox(), t.deliverOutbox()]);
    expect(await effects()).toEqual(after);

    const requests = (await admin.ok<Page<ServiceRequest>>(admin.api().get('/api/v1/service-requests?limit=100'))).items.filter((r) => r.customerId === customer.id);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ category: 'service', description: 'The unit on the roof leaks' });
    // Even once the event itself has been cleaned up.
    await db.query(`DELETE FROM webhook_events WHERE status = 'processed'`);
    const messages = (await effects()).messages;
    await arrives(t, payload);
    expect(await effects()).toMatchObject({ messages, tickets: after.tickets });
  });

  it('handles every message of a batch, and leaves out what it cannot read', async () => {
    const [one, two] = [phone(), phone()];
    const batch = textWebhook(channel.numberId, one, 'first') as { entry: object[] };
    batch.entry.push(...(textWebhook(channel.numberId, two, 'second') as { entry: object[] }).entry,
      { changes: [{ field: 'something_new', value: {} }, { field: 'messages', value: { metadata: { phone_number_id: channel.numberId }, messages: [{ odd: true }] } }] });
    await arrives(t, batch);
    expect((await talk(one)).lastMessage).toBe('first');
    expect((await talk(two)).lastMessage).toBe('second');
    expect((await post(t, '{"not":"ours"}')).status).toBe(200);
    expect((await post(t, 'not json')).status).toBe(200);
  });

  it('knows somebody again who comes without a phone number', async () => {
    const number = phone();
    const userId = `AE.${number}`;
    await arrives(t, textWebhook(channel.numberId, number, 'with both', { userId }));
    await arrives(t, textWebhook(channel.numberId, null, 'without', { userId }));
    const contact = await talk(number);
    expect((await said(contact.id)).map((m) => m.body)).toEqual(['without', 'with both']);

    const nameless = `AE.${phone()}`;
    await arrives(t, textWebhook(channel.numberId, null, 'only a name', { userId: nameless, name: 'Unusual Name' }));
    const stranger = (await conversations(admin, '&q=Unusual'))[0]!;
    await admin.ok(send({ contactId: stranger.id, text: 'Hello' }), 201);
    await t.deliverMessages();
    expect(sentTo(nameless)).toMatchObject([{ recipient: nameless, text: { body: 'Hello' } }]);
    expect(sentTo(nameless)[0]).not.toHaveProperty('to');
  });
});

describe('sending', () => {
  it('delivers once, whatever is repeated, and follows the delivery forwards only', async () => {
    const { contact, number } = await writesFirst();
    const key = randomUUID();
    const mine = () => meta.sent.filter((r) => r.body['to'] === `+${number}`);
    const [first, again] = [await send({ contactId: contact.id, text: 'On our way' }, key), await send({ contactId: contact.id, text: 'On our way' }, key)];
    expect([first.status, again.status, again.body.id]).toEqual([201, 201, first.body.id]);
    await Promise.all([t.deliverMessages(), t.deliverMessages(), t.deliverMessages()]);
    await t.deliverMessages();
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({
      path: `/${channel.numberId}/messages`, token: `Bearer ${ACCESS_TOKEN}`,
      body: { to: `+${number}`, type: 'text', text: { body: 'On our way' }, biz_opaque_callback_data: first.body.id },
    });

    const row = async () => (await said(contact.id)).find((m) => m.id === first.body.id)!;
    expect(await row()).toMatchObject({ status: 'sent', origin: 'staff', sentBy: 'Admin' });
    const { rows } = await db.query('SELECT provider_id FROM messages WHERE id = $1', [first.body.id]);
    const wamid = rows[0].provider_id as string;
    await arrives(t, statusWebhook(channel.numberId, wamid, 'read'));
    expect(await row()).toMatchObject({ status: 'read' });
    for (const late of ['delivered', 'sent', 'failed', 'read']) await arrives(t, statusWebhook(channel.numberId, wamid, late));
    expect(await row()).toMatchObject({ status: 'read', errorCode: null });
    // Not even the application's own login can turn it back or reword it.
    const api = await connect(inject('database').apiUrl);
    await inTenant(api, a.id, async () => {
      for (const change of [`status = 'queued', next_attempt_at = now()`, `body = 'other'`, `provider_id = 'x'`]) {
        expect(await sqlState(api, `UPDATE messages SET ${change} WHERE id = '${first.body.id}'`)).toBe('42501');
      }
      expect(await sqlState(api, 'DELETE FROM messages')).toBe('42501');
    });
    await api.end();
  });

  it('tries again when Meta is busy, and stops after five times', async () => {
    const { contact, number } = await writesFirst();
    meta.next.push(...Array.from({ length: 5 }, () => ({ status: 429, body: { error: { code: 130429, message: 'Rate limit hit' } } })));
    const { id } = (await admin.ok<{ id: string }>(send({ contactId: contact.id, text: 'Try' }), 201));
    let now = Date.now();
    await t.deliverMessages(new Date(now));
    await t.deliverMessages(new Date(now + 1000));
    expect(sentTo(number).length).toBe(1);
    for (let i = 0; i < 6; i++) await t.deliverMessages(new Date((now += 60 * 60_000)));
    expect(sentTo(number).length).toBe(5);
    const failed = (await said(contact.id)).find((m) => m.id === id)!;
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'META_130429', canRetry: true });

    // A person sends it again: a new message, once.
    const answers = await Promise.all([1, 2, 3].map(() => admin.keyed('post', `/api/v1/messages/${id}/retry`, {})));
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    await t.deliverMessages();
    expect(sentTo(number).length).toBe(6);
  });

  it('never sends again by itself what may have arrived, but believes Meta’s report about it', async () => {
    const { contact, number } = await writesFirst();
    meta.next.push({ hangUp: true });
    const { id } = await admin.ok<{ id: string }>(send({ contactId: contact.id, text: 'Did this arrive?' }), 201);
    for (let i = 0; i < 3; i++) await t.deliverMessages(new Date(Date.now() + i * 3_600_000));
    expect(sentTo(number).length).toBe(1);
    const row = async () => (await said(contact.id)).find((m) => m.id === id)!;
    expect(await row()).toMatchObject({ status: 'failed', errorCode: 'OUTCOME_UNKNOWN' });
    await arrives(t, statusWebhook(channel.numberId, `wamid.${randomUUID()}`, 'delivered', { ours: id }));
    expect(await row()).toMatchObject({ status: 'delivered', errorCode: null, canRetry: false });
  });

  it('gives up at once on what Meta refuses for good, and names a bad token at the number', async () => {
    const { contact } = await writesFirst();
    meta.next.push({ status: 400, body: { error: { code: 131026, message: 'Message undeliverable' } } });
    await admin.ok(send({ contactId: contact.id, text: 'No' }), 201);
    await t.deliverMessages();
    expect((await said(contact.id))[0]).toMatchObject({ status: 'failed', errorCode: 'META_131026' });
    meta.refuseToken = true;
    await admin.ok(send({ contactId: contact.id, text: 'Later' }), 201);
    await t.deliverMessages();
    expect((await said(contact.id))[0]).toMatchObject({ status: 'queued' });
    const setup = await admin.ok<WhatsAppSetup>(admin.api().get('/api/v1/whatsapp/channels'));
    expect(setup.channels.find((c) => c.id === channel.id)!.problem).toContain('META_190');
    meta.refuseToken = false;
    await t.deliverMessages(new Date(Date.now() + 60_000));
    expect((await said(contact.id))[0]).toMatchObject({ status: 'sent' });
  });

  it('keeps to the number’s own limit, also with several workers', async () => {
    const slow = await connectChannel(other, { perMinute: 3 });
    const number = phone();
    await arrives(t, textWebhook(slow.numberId, number, 'Hi'));
    const contact = await talk(number, other);
    for (let i = 0; i < 7; i++) await other.ok(other.keyed('post', '/api/v1/messages', { contactId: contact.id, text: `n${i}` }), 201);
    const mine = () => meta.sent.filter((r) => r.path === `/${slow.numberId}/messages`).map((r) => (r.body['text'] as { body: string }).body);
    const now = Date.now();
    await Promise.all([1, 2, 3].map(() => t.deliverMessages(new Date(now))));
    expect(mine()).toEqual(['n0', 'n1', 'n2']);
    await t.deliverMessages(new Date(now + 30_000));
    expect(mine()).toHaveLength(3);
    await t.deliverMessages(new Date(now + 61_000));
    expect(mine()).toEqual(['n0', 'n1', 'n2', 'n3', 'n4', 'n5']);
  });

  it('needs a template a day after their last message, filled in completely', async () => {
    meta.templates = [
      { name: 'visit', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Dear {{1}}, we come on {{2}}.' }] },
      { name: 'pending_one', language: 'en', category: 'UTILITY', status: 'PENDING', components: [{ type: 'BODY', text: 'x' }] },
      { name: 'with_picture', language: 'en', category: 'MARKETING', status: 'APPROVED', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'x' }] },
    ];
    const list = await admin.ok<MessageTemplate[]>(admin.api().post(`/api/v1/whatsapp/channels/${channel.id}/templates/sync`).send({}));
    expect(list.map((x) => [x.name, x.usable])).toEqual([['pending_one', false], ['visit', true], ['with_picture', false]]);
    const template = list.find((x) => x.name === 'visit')!;

    const customer = await admin.customer({ name: 'Palm Hotel', phone: `+${phone()}` });
    const number = String(digits);
    expect(code(await send({ customerId: customer.id, text: 'Hello' }))).toEqual([409, 'TEMPLATE_NEEDED']);
    expect((await send({ customerId: customer.id, templateId: template.id, parameters: ['Palm Hotel'] })).status).toBe(400);
    expect(code(await send({ customerId: customer.id, templateId: list[0]!.id }))).toEqual([409, 'TEMPLATE_NOT_USABLE']);
    await admin.ok(admin.keyed('post', '/api/v1/whatsapp/consents', {
      customerId: customer.id, purpose: 'service', status: 'granted', source: 'paper', obtainedAt: new Date().toISOString(), wording: 'Yes',
    }), 201);
    await admin.ok(send({ customerId: customer.id, templateId: template.id, parameters: ['Palm Hotel', 'Monday'] }), 201);
    await t.deliverMessages();
    expect(sentTo(number)[0]).toMatchObject({
      type: 'template',
      template: { name: 'visit', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Palm Hotel' }, { type: 'text', text: 'Monday' }] }] },
    });
    // The customer's history holds what they read.
    const history = (await admin.ok<Page<Message>>(admin.api().get(`/api/v1/messages?customerId=${customer.id}`))).items;
    expect(history[0]).toMatchObject({ kind: 'template', templateName: 'visit', body: 'Dear Palm Hotel, we come on Monday.' });

    const local = await admin.customer({ phone: '050 123 4567' });
    expect(code(await send({ customerId: local.id, templateId: template.id, parameters: ['a', 'b'] }))).toEqual([409, 'PHONE_NOT_INTERNATIONAL']);
  });

  it('respects those who said stop', async () => {
    const { contact, number } = await writesFirst('Hi');
    await admin.ok(send({ contactId: contact.id, text: 'still waiting' }), 201);
    await arrives(t, textWebhook(channel.numberId, number, 'STOP'));
    await t.deliverMessages();
    // Only the confirmation goes out.
    expect(sentTo(number)).toMatchObject([{ text: { body: expect.stringContaining('no more messages') as string } }]);
    expect((await said(contact.id)).find((m) => m.body === 'still waiting')).toMatchObject({ status: 'failed', errorCode: 'CONTACT_OPTED_OUT' });
    expect(code(await send({ contactId: contact.id, text: 'please' }))).toEqual([409, 'CONTACT_OPTED_OUT']);
    await arrives(t, textWebhook(channel.numberId, number, 'start'));
    expect((await send({ contactId: contact.id, text: 'welcome back' })).status).toBe(201);
  });
});

describe('limits and failures of what arrives', () => {
  it('stores but does not act on more than ten messages a minute from one sender', async () => {
    const customer = await admin.customer({ phone: `+${phone()}` });
    const number = String(digits);
    for (let i = 0; i < 13; i++) await arrives(t, textWebhook(bot.numberId, number, '1'));
    const all = await said((await talk(number)).id);
    expect(all.filter((m) => m.direction === 'in')).toHaveLength(13);
    expect(all.filter((m) => m.throttled)).toHaveLength(3);
    expect(all.filter((m) => m.direction === 'out')).toHaveLength(10);
    expect(customer.id).toBeTruthy();
  });

  it('refuses a flood of forged posts', async () => {
    const answers = [];
    for (let i = 0; i < 35; i++) answers.push((await post(t, '{}', null)).status);
    expect(answers.at(0)).toBe(401);
    expect(answers.at(-1)).toBe(429);
  });

  it('puts an event aside after three rounds, until a person tries it again', async () => {
    const number = phone();
    expect((await post(t, textWebhook(channel.numberId, number, 'survives'))).status).toBe(200);
    await db.query(`ALTER TABLE messages ADD CONSTRAINT test_failure CHECK (body <> 'survives') NOT VALID`);
    let now = Date.now();
    for (let round = 0; round < 3; round++) {
      expect(await t.deliverOutbox({ giveUp: true })).toHaveLength(1);
      await sweep({ db: t.workerDb }, new Date((now += 11 * 60_000)));
    }
    const dead = (await admin.ok<Page<WebhookEvent>>(admin.api().get('/api/v1/whatsapp/events'))).items;
    expect(dead).toEqual([expect.objectContaining({ kind: 'message', status: 'dead', attempts: 3 })]);
    expect(await talk(number)).toBeUndefined();

    await db.query('ALTER TABLE messages DROP CONSTRAINT test_failure');
    await admin.ok(admin.keyed('post', `/api/v1/whatsapp/events/${dead[0]!.id}/retry`, {}));
    await t.deliverOutbox();
    expect((await talk(number)).lastMessage).toBe('survives');
    expect((await admin.keyed('post', `/api/v1/whatsapp/events/${dead[0]!.id}/retry`, {})).status).toBe(409);
  });
});

describe('the bot', () => {
  const answers = async (number: string) => (await said((await talk(number)).id)).filter((m) => m.direction === 'out').map((m) => m.body);

  it('shows a customer their own open jobs, in their language', async () => {
    const customer = await admin.customer({ name: 'Bot Customer', phone: `+${phone()}` });
    const number = String(digits);
    const { jobTypeId } = await admin.setup();
    const job = await admin.ok<{ id: string; number: string }>(admin.keyed('post', '/api/v1/jobs', { customerId: customer.id, jobTypeId, ...slot(20) }), 201);
    await admin.job(slot(21));
    await arrives(t, textWebhook(bot.numberId, number, 'hello'));
    expect((await answers(number))[0]).toContain('1. Status of my jobs');
    await arrives(t, textWebhook(bot.numberId, number, 'الحالة'));
    const [arabic] = await answers(number);
    expect(arabic).toContain(`#${job.number}: تم الاستلام`);
    expect(arabic!.split('\n')).toHaveLength(1);
  });

  it('tells a stranger nothing and calls a person', async () => {
    const number = phone();
    await arrives(t, textWebhook(bot.numberId, number, '1'));
    await arrives(t, textWebhook(bot.numberId, number, '1'));
    const contact = await talk(number);
    expect(contact).toMatchObject({ customerId: null, needsPersonSince: expect.any(String), botState: 'person' });
    expect(await answers(number)).toEqual([expect.stringContaining('could not match this number')]);
    // Two customers with one number: a person decides.
    const shared = phone();
    await admin.customer({ phone: `+${shared}` });
    const second = await admin.customer({ name: 'Shares a phone' });
    await admin.ok(admin.api().create(`/api/v1/customers/${second.id}/contacts`).send({ name: 'Same phone', phone: `+${shared}` }), 201);
    await arrives(t, textWebhook(bot.numberId, shared, '1'));
    expect((await talk(shared)).customerId).toBeNull();
    const linked = await admin.ok<Conversation>(admin.api().put(`/api/v1/conversations/${(await talk(shared)).id}/customer`).send({ customerId: second.id }));
    expect(linked).toMatchObject({ customerName: 'Shares a phone', botState: null });
    expect((await admin.ok<Page<Message>>(admin.api().get(`/api/v1/messages?customerId=${second.id}`))).items.length).toBeGreaterThan(0);
  });

  it('is quiet once a person is asked for, until the office is done', async () => {
    await admin.customer({ phone: `+${phone()}` });
    const number = String(digits);
    await arrives(t, textWebhook(bot.numberId, number, '3'));
    await arrives(t, textWebhook(bot.numberId, number, 'my AC is broken'));
    expect(await answers(number)).toHaveLength(1);
    expect((await conversations(admin, '&waiting=true')).map((c) => c.phone)).toContain(number);
    await admin.ok(admin.api().post(`/api/v1/conversations/${(await talk(number)).id}/done`).send({}));
    await arrives(t, textWebhook(bot.numberId, number, '1'));
    expect((await answers(number))[0]).toBe('You have no open jobs.');
  });

  it('says nothing after somebody from the office has written', async () => {
    await admin.customer({ phone: `+${phone()}` });
    const number = String(digits);
    await arrives(t, textWebhook(bot.numberId, number, 'hello'));
    const contact = await talk(number);
    await admin.ok(send({ contactId: contact.id, text: 'We come at ten.' }), 201);
    await arrives(t, textWebhook(bot.numberId, number, 'ok thanks'));
    expect(await answers(number)).toEqual(['We come at ten.', expect.stringContaining('How can we help?')]);
    expect(await talk(number)).toMatchObject({ botState: 'person', needsPersonSince: expect.any(String) });
  });

  it('does not answer what was said hours ago', async () => {
    await admin.customer({ phone: `+${phone()}` });
    const number = String(digits);
    await arrives(t, textWebhook(bot.numberId, number, '1', { at: new Date(Date.now() - 2 * 3_600_000) }));
    expect(await answers(number)).toEqual([]);
    expect((await talk(number)).needsPersonSince).not.toBeNull();
  });
});

describe('companies', () => {
  it('see only their own numbers, conversations and messages', async () => {
    const { contact } = await writesFirst('private');
    const messageId = (await said(contact.id))[0]!.id;
    expect((await conversations(other)).map((c) => c.id)).not.toContain(contact.id);
    expect((await other.api().get(`/api/v1/conversations/${contact.id}`)).status).toBe(404);
    expect((await said(contact.id, other))).toEqual([]);
    expect((await other.keyed('post', '/api/v1/messages', { contactId: contact.id, text: 'x' })).status).toBe(404);
    expect((await other.keyed('post', `/api/v1/messages/${messageId}/retry`, {})).status).toBe(404);
    expect((await other.api().put(`/api/v1/conversations/${contact.id}/customer`).send({ customerId: null })).status).toBe(404);
  });

  it('get a person’s messages only through the number they wrote to', async () => {
    const theirs = await connectChannel(other);
    const number = phone();
    await arrives(t, textWebhook(channel.numberId, number, 'for A'));
    await arrives(t, textWebhook(theirs.numberId, number, 'for B'));
    expect((await said((await talk(number)).id)).map((m) => m.body)).toEqual(['for A']);
    expect((await said((await talk(number, other)).id, other)).map((m) => m.body)).toEqual(['for B']);
    // A report that arrives through B's number cannot touch a message of A.
    const { id } = await admin.ok<{ id: string }>(send({ contactId: (await talk(number)).id, text: 'A answers' }), 201);
    await t.deliverMessages();
    await arrives(t, statusWebhook(theirs.numberId, 'wamid.unknown', 'read', { ours: id }));
    expect((await said((await talk(number)).id)).find((m) => m.id === id)).toMatchObject({ status: 'sent' });
  });
});
