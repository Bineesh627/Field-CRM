/**
 * What Meta reported: stored first, acted on once. Everything an event brings about happens in the
 * transaction that marks it processed, so a repeat, a crash or two workers cannot double it.
 */
import { Injectable } from '@nestjs/common';
import type { Page, WebhookEvent } from '@core-field/shared-types';
import { MAX_INBOUND_PER_MINUTE, type StatusCategory, type WebhookEventStatus } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { AppError, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import { type PageRequest, pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { TicketsService } from '../portal/tickets.service.js';
import { type BotStep, consentWord, jobLines, languageOf, nextStep, requestReceived, say, SESSION_MS } from './bot.js';
import { MessagesService } from './messages.service.js';
import type { DeliveryReport, InboundMessage, ParsedEvent } from './webhook.js';

/** The bot does not answer what was said long ago, such as after an outage. */
const FRESH_MS = 3_600_000;
/** Each round is five attempts by the queue. */
const MAX_ROUNDS = 3;
const REQUEUE_AFTER_MS = 10 * 60_000;
const MAX_JOBS_SHOWN = 5;
const SYSTEM: RequestMeta = { requestId: 'whatsapp', ip: null, userAgent: null };

type Contact = Awaited<ReturnType<MessagesService['lockContact']>>;

@Injectable()
export class EventsService {
  constructor(
    private readonly db: Database,
    private readonly audit: AuditService,
    private readonly messages: MessagesService,
    private readonly tickets: TicketsService,
  ) {}

  /** Returns how many were new. An event for a number nobody has confirmed here belongs to no one. */
  async store(events: ParsedEvent[]): Promise<{ stored: number; unknown: number }> {
    let stored = 0;
    let unknown = 0;
    for (const numberId of new Set(events.map((e) => e.numberId))) {
      const mine = events.filter((e) => e.numberId === numberId);
      const tenantId = /^[0-9]{5,32}$/.test(numberId) ? await this.db.lookupChannel(numberId) : null;
      if (!tenantId) {
        unknown += mine.length;
        continue;
      }
      stored += await this.db.withTenant(tenantId, async (tx) => {
        const channel = await tx.selectFrom('whatsapp_channels').select('id')
          .where('provider_number_id', '=', numberId).where('status', '=', 'active').executeTakeFirst();
        if (!channel) return 0;
        const rows = await tx.insertInto('webhook_events').values(mine.map((e) => ({
          tenant_id: tenantId, provider: 'meta' as const, event_key: e.key, channel_id: channel.id, kind: e.kind, payload: JSON.stringify(e.payload),
        }))).onConflict((oc) => oc.columns(['tenant_id', 'provider', 'event_key']).doNothing()).returning('id').execute();
        for (const { id } of rows) await addToOutbox(tx, tenantId, 'whatsapp.event', { eventId: id });
        return rows.length;
      });
    }
    return { stored, unknown };
  }

  async process(tx: Tx, tenantId: string, eventId: string): Promise<void> {
    const event = await tx.selectFrom('webhook_events').selectAll().where('id', '=', eventId).forUpdate().executeTakeFirst();
    if (!event || event.status !== 'received') return;
    if (event.kind === 'message') await this.receive(tx, tenantId, event.channel_id, event.payload as InboundMessage);
    else await this.report(tx, event.payload as DeliveryReport);
    await tx.updateTable('webhook_events').set({ status: 'processed', processed_at: new Date(), last_error: null }).where('id', '=', eventId).execute();
  }

  /** The queue has given up for now. */
  async abandon(tx: Tx, eventId: string, error: string): Promise<void> {
    await tx.updateTable('webhook_events').set((eb) => ({ attempts: eb('attempts', '+', 1), last_error: error.slice(0, 300) }))
      .where('id', '=', eventId).where('status', '=', 'received').execute();
  }

  async list(tx: Tx, query: PageRequest & { status?: WebhookEventStatus }): Promise<Page<WebhookEvent>> {
    const { offset, fetch } = pageBounds(query);
    const rows = await tx.selectFrom('webhook_events').select(['id', 'kind', 'status', 'attempts', 'last_error', 'received_at'])
      .where('status', '=', query.status ?? 'dead').orderBy('received_at', 'desc').orderBy('id').offset(offset).limit(fetch).execute();
    return toPage(rows.map((r) => ({
      id: r.id, kind: r.kind, status: r.status, attempts: r.attempts, lastError: r.last_error, receivedAt: r.received_at.toISOString(),
    })), query);
  }

  async retry(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<{ id: string }> {
    const event = await tx.selectFrom('webhook_events').select('status').where('id', '=', id).forUpdate().executeTakeFirst();
    if (!event) throw notFound();
    if (event.status !== 'dead') throw new AppError(409, 'NOT_FAILED', 'Only an event that was put aside can be tried again.');
    await tx.updateTable('webhook_events').set({ status: 'received', attempts: 0, queued_at: new Date() }).where('id', '=', id).execute();
    await addToOutbox(tx, staff.tenantId, 'whatsapp.event', { eventId: id });
    await this.audit.byStaff(tx, staff, 'webhook_event.retried', 'webhook_event', id, meta);
    return { id };
  }

  /** Forward only. The message is found by Meta's ID, or by ours if Meta's first answer was lost. */
  private async report(tx: Tx, report: DeliveryReport): Promise<void> {
    const message = await tx.selectFrom('messages').selectAll().where('direction', '=', 'out')
      .where((eb) => eb.or([eb('provider_id', '=', report.id), ...(report.ours ? [eb.and([eb('id', '=', report.ours), eb('provider_id', 'is', null)])] : [])]))
      .forUpdate().executeTakeFirst();
    // Sent from somewhere else with the same number, such as Meta's own inbox.
    if (!message) return;
    const steps = ['queued', 'sending', 'sent', 'delivered', 'read'];
    const rank = (status: string) => steps.indexOf(status);
    const recovered = message.status === 'failed' && message.error_code === 'OUTCOME_UNKNOWN';
    const forward = report.status === 'failed'
      ? message.status !== 'failed' && rank(message.status!) < rank('delivered')
      : recovered || (message.status !== 'failed' && rank(report.status) > rank(message.status!));
    if (!forward && message.provider_id) return;
    const at = new Date(report.at);
    await tx.updateTable('messages').set({
      ...(message.provider_id ? {} : { provider_id: report.id }),
      ...(forward ? {
        status: report.status, next_attempt_at: null,
        ...(report.status === 'failed'
          ? { failed_at: at, error_code: report.errorCode ?? 'FAILED', error: report.error }
          : { failed_at: null, error_code: null, error: null, sent_at: message.sent_at ?? at }),
        ...(report.status === 'delivered' ? { delivered_at: at } : {}),
        ...(report.status === 'read' ? { read_at: at, delivered_at: message.delivered_at ?? at } : {}),
      } : {}),
    }).where('id', '=', message.id).execute();
  }

  private async receive(tx: Tx, tenantId: string, channelId: string, said: InboundMessage): Promise<void> {
    const contact = await this.contactOf(tx, tenantId, said);
    const at = new Date(said.at);
    const { recent } = await tx.selectFrom('messages').select((eb) => eb.fn.countAll<string>().as('recent')).where('contact_id', '=', contact.id)
      .where('direction', '=', 'in').where('at', '>', new Date(at.getTime() - 60_000)).where('at', '<=', at).executeTakeFirstOrThrow();
    const throttled = Number(recent) >= MAX_INBOUND_PER_MINUTE;
    const stored = await tx.insertInto('messages').values({
      tenant_id: tenantId, channel_id: channelId, contact_id: contact.id, customer_id: contact.customer_id, direction: 'in', origin: 'customer',
      kind: said.kind, body: said.text, provider_id: said.id, throttled, at,
    }).onConflict((oc) => oc.columns(['tenant_id', 'provider_id']).doNothing()).returning('id').executeTakeFirst();
    // Known already, even if its event has been cleaned up since.
    if (!stored) return;
    const latest = (before: Date | null) => (before && before > at ? before : at);
    await tx.updateTable('whatsapp_contacts').set({
      last_inbound_at: latest(contact.last_inbound_at), last_message_at: latest(contact.last_message_at), last_channel_id: channelId,
      ...(said.profileName ? { profile_name: said.profileName } : {}),
    }).where('id', '=', contact.id).execute();
    if (throttled) return;

    const channel = await tx.selectFrom('whatsapp_channels').select('bot_enabled').where('id', '=', channelId).executeTakeFirstOrThrow();
    const answer = (key: string, body: string) => this.messages.queue(tx, {
      tenantId, channelId, contact, origin: 'bot', body, dedupeKey: `bot:${stored.id}:${key}`,
    });
    const consent = consentWord(said.text);
    if (consent === 'opt_out' || (consent === 'opt_in' && contact.opted_out_at)) {
      await this.consent(tx, tenantId, contact, consent);
      await answer('0', say(languageOf(said.text, null), consent === 'opt_out' ? 'opted_out' : 'opted_in'));
      return;
    }
    const fresh = Date.now() - at.getTime() < FRESH_MS;
    if (!channel.bot_enabled || !fresh || contact.opted_out_at) return this.callPerson(tx, contact);

    const session = await tx.selectFrom('bot_sessions').selectAll().where('contact_id', '=', contact.id)
      .where('expires_at', '>', new Date()).executeTakeFirst();
    const step = nextStep(session ?? null, said.text, contact.customer_id !== null);
    if (!step) return this.callPerson(tx, contact);
    const answers = step.say.map((key) => say(step.language, key));
    if (step.action === 'fetch_person') await this.callPerson(tx, contact);
    if (step.action === 'show_jobs') answers.push(await this.jobs(tx, tenantId, contact.customer_id!, step));
    if (step.action === 'create_request') answers.push(await this.request(tx, tenantId, contact, said.text!, step));
    const state = { state: step.state, language: step.language, expires_at: new Date(Date.now() + SESSION_MS), updated_at: new Date() };
    await tx.insertInto('bot_sessions').values({ tenant_id: tenantId, contact_id: contact.id, ...state })
      .onConflict((oc) => oc.columns(['tenant_id', 'contact_id']).doUpdateSet(state)).execute();
    if (answers.length) await answer('0', answers.join('\n\n'));
  }

  /** One row per person, locked, so their messages are handled one after another. */
  private async contactOf(tx: Tx, tenantId: string, said: InboundMessage): Promise<Contact> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`whatsapp-contacts:${tenantId}`}, 0))`.execute(tx);
    const found = await tx.selectFrom('whatsapp_contacts').selectAll().where((eb) => eb.or([
      ...(said.userId ? [eb('provider_user_id', '=', said.userId)] : []), ...(said.phone ? [eb('phone', '=', said.phone)] : []),
    ])).orderBy(sql`provider_user_id is null`).forUpdate().execute();
    let contact = found[0];
    if (!contact) {
      contact = await tx.insertInto('whatsapp_contacts')
        .values({ tenant_id: tenantId, phone: said.phone, provider_user_id: said.userId }).returningAll().executeTakeFirstOrThrow();
    } else {
      // Meta may name the person by one of the two now and by the other later.
      const phone = contact.phone ?? (found.some((c) => c.phone === said.phone) ? null : said.phone);
      const userId = contact.provider_user_id ?? said.userId;
      if (phone !== contact.phone || userId !== contact.provider_user_id) {
        await tx.updateTable('whatsapp_contacts').set({ phone, provider_user_id: userId }).where('id', '=', contact.id).execute();
        contact = { ...contact, phone, provider_user_id: userId };
      }
    }
    if (!contact.customer_id && contact.phone) {
      const customerId = await this.onlyCustomerWith(tx, contact.phone);
      if (customerId) {
        await tx.updateTable('whatsapp_contacts').set({ customer_id: customerId }).where('id', '=', contact.id).execute();
        contact = { ...contact, customer_id: customerId };
      }
    }
    return contact;
  }

  /** The whole number has to match, and only one customer may have it. Otherwise a person decides. */
  private async onlyCustomerWith(tx: Tx, phone: string): Promise<string | null> {
    const rows = await tx.selectFrom('customers').select('id').where('phone_normalized', '=', phone).where('archived_at', 'is', null)
      .union(tx.selectFrom('customer_contacts as p')
        .innerJoin('customers as c', (join) => join.onRef('c.tenant_id', '=', 'p.tenant_id').onRef('c.id', '=', 'p.customer_id'))
        .select('c.id').where('p.phone_normalized', '=', phone).where('p.archived_at', 'is', null).where('c.archived_at', 'is', null))
      .execute();
    return rows.length === 1 ? rows[0]!.id : null;
  }

  private async callPerson(tx: Tx, contact: Contact): Promise<void> {
    await tx.updateTable('whatsapp_contacts').set({ needs_person_at: contact.needs_person_at ?? new Date() }).where('id', '=', contact.id).execute();
  }

  private async consent(tx: Tx, tenantId: string, contact: Contact, word: 'opt_out' | 'opt_in'): Promise<void> {
    const out = word === 'opt_out';
    await tx.updateTable('whatsapp_contacts').set({ opted_out_at: out ? (contact.opted_out_at ?? new Date()) : null }).where('id', '=', contact.id).execute();
    if (out) {
      await tx.updateTable('messages')
        .set({ status: 'failed', failed_at: new Date(), next_attempt_at: null, error_code: 'CONTACT_OPTED_OUT', error: 'They asked not to receive messages.' })
        .where('contact_id', '=', contact.id).where('status', '=', 'queued').execute();
    }
    await this.audit.record(tx, tenantId, {
      actor: contact.customer_id ? { type: 'customer', customerId: contact.customer_id } : { type: 'system' },
      action: out ? 'whatsapp_contact.opted_out' : 'whatsapp_contact.opted_in', entity: 'whatsapp_contact', entityId: contact.id,
    }, SYSTEM);
  }

  /** Only number, status and time: nothing that would help somebody who holds the wrong phone. */
  private async jobs(tx: Tx, tenantId: string, customerId: string, step: BotStep): Promise<string> {
    const { timezone } = await tx.selectFrom('tenants').select('timezone').where('id', '=', tenantId).executeTakeFirstOrThrow();
    const rows = await tx.selectFrom('jobs as j')
      .innerJoin('workflow_statuses as s', (join) => join.onRef('s.tenant_id', '=', 'j.tenant_id').onRef('s.id', '=', 'j.status_id'))
      .select(['j.number', 's.category', 'j.starts_at']).where('j.customer_id', '=', customerId).where('s.category', 'not in', ['done', 'cancelled'])
      .orderBy(sql`j.starts_at asc nulls last`).orderBy('j.number').limit(MAX_JOBS_SHOWN).execute();
    return jobLines(step.language, timezone, rows.map((r) => ({ number: String(r.number), category: r.category as StatusCategory, startsAt: r.starts_at })));
  }

  private async request(tx: Tx, tenantId: string, contact: Contact, text: string, step: BotStep): Promise<string> {
    const customerId = contact.customer_id!;
    try {
      const ticket = await this.tickets.create(tx, { tenantId, customerId }, { category: 'service', subject: text.slice(0, 80), description: text.slice(0, 4000) }, SYSTEM);
      return requestReceived(step.language, ticket.number);
    } catch (error) {
      // Refused before anything was written: the customer has asked often enough for now.
      if (!(error instanceof AppError) || error.status !== 429) throw error;
      await this.callPerson(tx, contact);
      return say(step.language, 'too_many');
    }
  }
}

/** Tries again what is still waiting, and puts aside what has failed often enough. */
export async function requeueEvents(tx: Tx, tenantId: string, now: Date): Promise<void> {
  const waiting = await tx.selectFrom('webhook_events').select(['id', 'attempts']).where('status', '=', 'received')
    .where('queued_at', '<', new Date(now.getTime() - REQUEUE_AFTER_MS)).orderBy('queued_at').limit(200).forUpdate().skipLocked().execute();
  for (const { id, attempts } of waiting) {
    if (attempts >= MAX_ROUNDS) {
      await tx.updateTable('webhook_events').set({ status: 'dead' }).where('id', '=', id).execute();
    } else {
      await tx.updateTable('webhook_events').set({ queued_at: now }).where('id', '=', id).execute();
      await addToOutbox(tx, tenantId, 'whatsapp.event', { eventId: id });
    }
  }
}
