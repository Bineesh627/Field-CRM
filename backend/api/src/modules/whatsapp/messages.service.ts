/** Conversations: what was said, who with, and putting a message in the queue. Nothing is sent here. */
import { Injectable } from '@nestjs/common';
import type { Conversation, Message, Page } from '@core-field/shared-types';
import { REPLY_WINDOW_HOURS } from '@core-field/validation';
import { SESSION_MS } from './bot.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound } from '../../kernel/errors.js';
import { contains, pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { dropRefused, refusalOf, refused } from './consent-rules.js';
import type { ConversationQuery, MessageQuery, SendMessageDto } from './dto.js';
import { fillTemplate } from './meta.provider.js';

const WINDOW_MS = REPLY_WINDOW_HOURS * 3_600_000;

/** Digits only, or null without a country code: the message could reach a stranger with the same digits. */
export function internationalPhone(phone: string | null): string | null {
  const digits = /^\s*(\+|00)/.test(phone ?? '') ? phone!.replace(/\D/g, '').replace(/^0+/, '') : '';
  return /^[1-9][0-9]{6,14}$/.test(digits) ? digits : null;
}

export interface Outgoing {
  tenantId: string;
  channelId: string;
  contact: { id: string; customer_id: string | null };
  origin: 'staff' | 'bot' | 'ai';
  body: string;
  template?: { id: string; parameters: string[] };
  /** Two messages never share one, so the same cause never sends twice. */
  dedupeKey: string;
  sentBy?: string | null;
  suggestionId?: string | null;
}

const anotherCustomers = (contactId: string) =>
  new AppError(409, 'NUMBER_OF_ANOTHER_CUSTOMER', 'This number’s conversation belongs to somebody else. Check it in the messages first.', { contact_id: contactId });

@Injectable()
export class MessagesService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
  ) {}

  async conversations(tx: Tx, query: ConversationQuery): Promise<Page<Conversation>> {
    const { offset, fetch } = pageBounds(query);
    let select = this.conversationQuery(tx).offset(offset).limit(fetch);
    if (query.waiting) select = select.where('w.needs_person_at', 'is not', null).orderBy('w.needs_person_at').orderBy('w.id');
    else select = select.orderBy(sql`w.last_message_at desc nulls last`).orderBy('w.id');
    if (query.q) {
      const term = contains(query.q.trim());
      const digits = query.q.replace(/\D/g, '');
      select = select.where((eb) => eb.or([
        eb('c.name', 'ilike', term), eb('w.profile_name', 'ilike', term), ...(digits.length > 3 ? [eb('w.phone', 'like', `%${digits}%`)] : []),
      ]));
    }
    return toPage((await select.execute()).map(conversationView), query);
  }

  async conversation(tx: Tx, id: string): Promise<Conversation> {
    const row = await this.conversationQuery(tx).where('w.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return conversationView(row);
  }

  /** Newest first: one conversation, or everything ever said with a customer. */
  async list(tx: Tx, query: MessageQuery): Promise<Page<Message>> {
    if (!query.contactId === !query.customerId) throw invalid('Name either a conversation or a customer.');
    const { offset, fetch } = pageBounds(query);
    let select = tx.selectFrom('messages as m')
      .leftJoin('message_templates as t', (join) => join.onRef('t.tenant_id', '=', 'm.tenant_id').onRef('t.id', '=', 'm.template_id'))
      .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'm.tenant_id').onRef('u.id', '=', 'm.sent_by'))
      .selectAll('m').select(['t.name as template_name', 'u.name as sender_name'])
      .select(sql<boolean>`exists (select 1 from messages r where r.tenant_id = m.tenant_id and r.dedupe_key = 'retry:' || m.id)`.as('retried'))
      .orderBy('m.at', 'desc').orderBy('m.seq', 'desc').offset(offset).limit(fetch);
    if (query.contactId) select = select.where('m.contact_id', '=', query.contactId);
    if (query.customerId) select = select.where('m.customer_id', '=', query.customerId);
    return toPage((await select.execute()).map((m) => ({
      id: m.id, contactId: m.contact_id, direction: m.direction, origin: m.origin, kind: m.kind, body: m.body, templateName: m.template_name,
      status: m.status, errorCode: m.error_code, error: m.error, throttled: m.throttled, sentBy: m.sender_name, at: m.at.toISOString(),
      sentAt: m.sent_at?.toISOString() ?? null, deliveredAt: m.delivered_at?.toISOString() ?? null, readAt: m.read_at?.toISOString() ?? null,
      canRetry: m.status === 'failed' && m.origin !== 'bot' && !m.retried,
    })), query);
  }

  async send(
    tx: Tx, staff: Principal, dto: SendMessageDto, meta: RequestMeta, from: { suggestionId: string } | null = null,
  ): Promise<{ id: string; contactId: string }> {
    if (!dto.contactId === !dto.customerId) throw invalid('Name either a conversation or a customer.');
    if (!dto.text === !dto.templateId) throw invalid('Write a text or choose a template.');
    const contact = dto.contactId ? await this.lockContact(tx, dto.contactId) : await this.contactOf(tx, staff, dto.customerId!);
    if (contact.opted_out_at) throw refused('CONTACT_OPTED_OUT');
    const channel = await this.channelFor(tx, contact.last_channel_id);
    let body = dto.text?.trim() ?? '';
    let template: Outgoing['template'];
    if (dto.templateId) {
      const row = await tx.selectFrom('message_templates').selectAll().where('id', '=', dto.templateId)
        .where('business_account_id', '=', channel.business_account_id).executeTakeFirst();
      if (!row) throw notFound();
      if (!row.usable) throw refused('TEMPLATE_NOT_USABLE');
      const names = row.parameters as string[];
      const values = (dto.parameters ?? []).map((p) => p.trim());
      if (values.length !== names.length) throw invalid(`This template needs ${names.length} values.`, { fields: ['parameters'] });
      body = fillTemplate(row.body, names, values);
      template = { id: row.id, parameters: values };
    }
    const id = await this.queue(tx, {
      tenantId: staff.tenantId, channelId: channel.id, contact, origin: from ? 'ai' : 'staff', body, ...(template ? { template } : {}),
      dedupeKey: from ? `suggestion:${from.suggestionId}` : `staff:${randomUUID()}`, sentBy: staff.userId, suggestionId: from?.suggestionId ?? null,
    });
    if (!id) throw new AppError(409, 'CONFLICT', 'This message is already on its way.');
    await this.takeOver(tx, staff.tenantId, contact.id);
    await this.audit.byStaff(tx, staff, 'message.queued', 'message', id, meta, { contactId: contact.id, ...(template ? { templateId: template.id } : {}), ...from });
    return { id, contactId: contact.id };
  }

  /** A failed message stays as it was. The new attempt is a message of its own, once. */
  async retry(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<{ id: string; contactId: string }> {
    const failed = await tx.selectFrom('messages').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!failed || failed.direction === 'in') throw notFound();
    if (failed.status !== 'failed' || failed.origin === 'bot') throw new AppError(409, 'NOT_FAILED', 'Only a message that failed can be sent again.');
    const contact = await this.lockContact(tx, failed.contact_id);
    if (contact.opted_out_at) throw refused('CONTACT_OPTED_OUT');
    const channel = await this.channelFor(tx, failed.channel_id);
    const again = await this.queue(tx, {
      tenantId: staff.tenantId, channelId: channel.id, contact, origin: 'staff', body: failed.body ?? '',
      ...(failed.template_id ? { template: { id: failed.template_id, parameters: failed.parameters as string[] } } : {}),
      dedupeKey: `retry:${id}`, sentBy: staff.userId,
    });
    if (!again) throw new AppError(409, 'ALREADY_RETRIED', 'This message has already been sent again.');
    await this.audit.byStaff(tx, staff, 'message.queued', 'message', again, meta, { contactId: contact.id, retryOf: id });
    return { id: again, contactId: contact.id };
  }

  /** Says whose number this is. Earlier messages without a customer join that customer's history. */
  async link(tx: Tx, staff: Principal, id: string, customerId: string | null, meta: RequestMeta): Promise<Conversation> {
    const contact = await this.lockContact(tx, id);
    if (customerId) {
      await this.customers.require(tx, customerId);
      await tx.updateTable('messages').set({ customer_id: customerId }).where('contact_id', '=', id).where('customer_id', 'is', null).execute();
    }
    await tx.updateTable('whatsapp_contacts').set({ customer_id: customerId, linked_by: customerId ? staff.userId : null }).where('id', '=', id).execute();
    await tx.deleteFrom('bot_sessions').where('contact_id', '=', id).execute();
    // The database has ended the consent of whoever had this number before.
    await dropRefused(tx, { contactId: id });
    await this.audit.byStaff(tx, staff, 'whatsapp_contact.linked', 'whatsapp_contact', id, meta, { from: contact.customer_id, to: customerId });
    return this.conversation(tx, id);
  }

  /** Somebody from the office has written, so nobody is waiting, and the bot keeps out of it. */
  private async takeOver(tx: Tx, tenantId: string, contactId: string): Promise<void> {
    await tx.updateTable('whatsapp_contacts').set({ needs_person_at: null }).where('id', '=', contactId).execute();
    const session = { state: 'person' as const, expires_at: new Date(Date.now() + SESSION_MS), updated_at: new Date() };
    await tx.insertInto('bot_sessions').values({ tenant_id: tenantId, contact_id: contactId, language: 'en', ...session })
      .onConflict((oc) => oc.columns(['tenant_id', 'contact_id']).doUpdateSet(session)).execute();
  }

  /** The office is done; the bot may answer again. */
  async release(tx: Tx, id: string): Promise<Conversation> {
    await this.lockContact(tx, id);
    await tx.updateTable('whatsapp_contacts').set({ needs_person_at: null }).where('id', '=', id).execute();
    await tx.deleteFrom('bot_sessions').where('contact_id', '=', id).execute();
    return this.conversation(tx, id);
  }

  /**
   * The only way into the queue. Null when the same cause already queued it, or when it is the bot's and
   * may not be sent; a person is told why.
   */
  async queue(tx: Tx, message: Outgoing): Promise<string | null> {
    const now = new Date();
    const why = await refusalOf(tx, {
      tenantId: message.tenantId, contactId: message.contact.id, templateId: message.template?.id ?? null, dedupeKey: message.dedupeKey,
    });
    if (why && message.origin === 'bot') return null;
    if (why) throw refused(why);
    const row = await tx.insertInto('messages').values({
      tenant_id: message.tenantId, channel_id: message.channelId, contact_id: message.contact.id, customer_id: message.contact.customer_id,
      direction: 'out', origin: message.origin, kind: message.template ? 'template' : 'text', body: message.body,
      template_id: message.template?.id ?? null, parameters: JSON.stringify(message.template?.parameters ?? []), sent_by: message.sentBy ?? null,
      dedupe_key: message.dedupeKey, status: 'queued', next_attempt_at: now, suggestion_id: message.suggestionId ?? null,
    }).onConflict((oc) => oc.columns(['tenant_id', 'dedupe_key']).doNothing()).returning('id').executeTakeFirst();
    if (row) await tx.updateTable('whatsapp_contacts').set({ last_message_at: now }).where('id', '=', message.contact.id).execute();
    return row?.id ?? null;
  }

  async lockContact(tx: Tx, id: string) {
    const contact = await tx.selectFrom('whatsapp_contacts').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!contact) throw notFound();
    return contact;
  }

  /** The number the person wrote to, as long as it is in use. */
  private async channelFor(tx: Tx, last: string | null) {
    const rows = await tx.selectFrom('whatsapp_channels').select(['id', 'business_account_id']).where('status', '=', 'active')
      .orderBy('created_at').orderBy('id').execute();
    const channel = rows.find((r) => r.id === last) ?? rows[0];
    if (!channel) throw new AppError(409, 'NO_CHANNEL', 'Connect and confirm a WhatsApp number first.');
    return channel;
  }

  /** Whoever of this customer's people wrote last, or else the owner of the number on record. */
  async knownContact(tx: Tx, customerId: string, lock = true) {
    const customer = await this.customers.require(tx, customerId);
    const known = await tx.selectFrom('whatsapp_contacts').selectAll().where('customer_id', '=', customerId)
      .orderBy(sql`last_inbound_at desc nulls last`).orderBy('created_at').limit(1).$if(lock, (q) => q.forUpdate()).executeTakeFirst();
    const phone = internationalPhone(customer.phone);
    if (known || !phone) return known;
    const holder = await tx.selectFrom('whatsapp_contacts').select('id').where('phone', '=', phone).executeTakeFirst();
    if (holder) throw anotherCustomers(holder.id);
    return undefined;
  }

  async contactOf(tx: Tx, staff: Principal, customerId: string) {
    const known = await this.knownContact(tx, customerId);
    if (known) return known;
    const { phone: written } = await this.customers.require(tx, customerId);
    const phone = internationalPhone(written);
    if (!phone && /^\s*(\+|00)/.test(written ?? '')) throw invalid('This phone number is not complete.');
    if (!phone) {
      throw new AppError(409, 'PHONE_NOT_INTERNATIONAL', 'Write this customer’s phone number with its country code, such as +971 50 123 4567.');
    }
    await tx.insertInto('whatsapp_contacts').values({ tenant_id: staff.tenantId, phone, customer_id: customerId, linked_by: staff.userId })
      .onConflict((oc) => oc.columns(['tenant_id', 'phone']).where('phone', 'is not', null).doNothing()).execute();
    const contact = await tx.selectFrom('whatsapp_contacts').selectAll().where('phone', '=', phone).forUpdate().executeTakeFirstOrThrow();
    if (contact.customer_id !== customerId) {
      throw anotherCustomers(contact.id);
    }
    return contact;
  }

  private conversationQuery(tx: Tx) {
    return tx.selectFrom('whatsapp_contacts as w')
      .leftJoin('customers as c', (join) => join.onRef('c.tenant_id', '=', 'w.tenant_id').onRef('c.id', '=', 'w.customer_id'))
      .leftJoin('bot_sessions as b', (join) => join.onRef('b.tenant_id', '=', 'w.tenant_id').onRef('b.contact_id', '=', 'w.id')
        .on('b.expires_at', '>', sql<Date>`now()`))
      .selectAll('w').select(['c.name as customer_name', 'b.state as bot_state'])
      .select(sql<string | null>`(select m.body from messages m where m.tenant_id = w.tenant_id and m.contact_id = w.id
        order by m.at desc, m.seq desc limit 1)`.as('last_body'));
  }
}

function conversationView(
  r: Awaited<ReturnType<ReturnType<MessagesService['conversationQuery']>['executeTakeFirstOrThrow']>>,
): Conversation {
  const until = r.last_inbound_at ? r.last_inbound_at.getTime() + WINDOW_MS : 0;
  return {
    id: r.id, phone: r.phone, profileName: r.profile_name, customerId: r.customer_id, customerName: r.customer_name,
    optedOut: r.opted_out_at !== null, needsPersonSince: r.needs_person_at?.toISOString() ?? null, botState: r.bot_state,
    lastMessage: r.last_body?.slice(0, 120) ?? null, lastMessageAt: r.last_message_at?.toISOString() ?? null,
    replyUntil: until > Date.now() ? new Date(until).toISOString() : null,
  };
}
