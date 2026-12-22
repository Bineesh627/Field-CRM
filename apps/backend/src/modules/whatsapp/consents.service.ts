/**
 * Who agreed to be written to, for what, when and how (decision D3). A history that is only added to;
 * the newest entry for a purpose counts. Service messages and marketing are separate, and without
 * service messages there is nothing at all, as after a STOP.
 */
import { Injectable } from '@nestjs/common';
import type { ConsentState, PortalWhatsAppConsent, WhatsAppConsents } from '@core-field/shared-types';
import { CONSENT_PURPOSES, type ConsentPurpose, type ConsentSource, consentWording } from '@core-field/validation';
import { sql } from 'kysely';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound } from '../../kernel/errors.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { CustomersService } from '../customers/customers.service.js';
import { dropRefused, refused } from './consent-rules.js';
import type { ChooseConsentDto, ConsentQuery, RecordConsentDto } from './dto.js';
import { internationalPhone, MessagesService } from './messages.service.js';

const SYSTEM: RequestMeta = { requestId: 'whatsapp', ip: null, userAgent: null };
/** Whoever wants no service messages wants none at all. */
const covers = (purpose: ConsentPurpose, status: 'granted' | 'withdrawn'): readonly ConsentPurpose[] =>
  status === 'withdrawn' && purpose === 'service' ? CONSENT_PURPOSES : [purpose];

interface Entry {
  tenantId: string;
  contactId: string;
  status: 'granted' | 'withdrawn';
  source: ConsentSource;
  obtainedAt: Date;
  recordedBy?: string;
  messageId?: string;
  wording?: string | null;
  note?: string | null;
}

@Injectable()
export class ConsentsService {
  constructor(
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly messages: MessagesService,
  ) {}

  async view(tx: Tx, staff: Principal, query: ConsentQuery): Promise<WhatsAppConsents> {
    if (!query.contactId === !query.customerId) throw invalid('Name either a conversation or a customer.');
    const contact = query.contactId
      ? await tx.selectFrom('whatsapp_contacts').select(['id', 'phone']).where('id', '=', query.contactId).executeTakeFirst()
      : await this.messages.knownContact(tx, query.customerId!, false);
    if (!contact && query.contactId) throw notFound();
    if (!contact) {
      const customer = await this.customers.require(tx, query.customerId!);
      return { contactId: null, phone: internationalPhone(customer.phone), service: 'missing', marketing: 'missing', items: [], nextCursor: null };
    }
    const { offset, fetch } = pageBounds(query);
    const rows = await tx.selectFrom('whatsapp_consents as c')
      .leftJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'c.tenant_id').onRef('u.id', '=', 'c.recorded_by'))
      .selectAll('c').select('u.name as recorder').where('c.contact_id', '=', contact.id).orderBy('c.seq', 'desc').offset(offset).limit(fetch).execute();
    return {
      contactId: contact.id, phone: contact.phone, ...(await this.states(tx, staff.tenantId, contact.id)),
      ...toPage(rows.map((r) => ({
        id: r.id, purpose: r.purpose, status: r.status, source: r.source, phone: r.phone, obtainedAt: r.obtained_at.toISOString(),
        recordedAt: r.recorded_at.toISOString(), recordedBy: r.recorder, wording: r.wording, note: r.note,
      })), query),
    };
  }

  /** What somebody told the office. The database refuses consent that is older than a withdrawal. */
  async record(tx: Tx, staff: Principal, dto: RecordConsentDto, meta: RequestMeta): Promise<WhatsAppConsents> {
    if (!dto.contactId === !dto.customerId) throw invalid('Name either a conversation or a customer.');
    if (dto.status === 'granted' && !dto.wording) throw invalid('Write down what the person agreed to.', { fields: ['wording'] });
    const obtainedAt = new Date(dto.obtainedAt);
    if (obtainedAt.getTime() > Date.now() + 5 * 60_000) throw invalid('This time is in the future.', { fields: ['obtainedAt'] });
    const contact = dto.contactId ? await this.messages.lockContact(tx, dto.contactId) : await this.messages.contactOf(tx, staff, dto.customerId!);
    if (dto.status === 'granted' && dto.purpose === 'marketing' && contact.opted_out_at) throw refused('CONTACT_OPTED_OUT');
    const ids = await this.add(tx, covers(dto.purpose, dto.status), {
      tenantId: staff.tenantId, contactId: contact.id, status: dto.status, source: dto.source, obtainedAt, recordedBy: staff.userId,
      wording: trimmed(dto.wording), note: trimmed(dto.note),
    });
    for (const { id, purpose } of ids) {
      await this.audit.byStaff(tx, staff, `whatsapp_consent.${dto.status}`, 'whatsapp_contact', contact.id, meta, {
        consentId: id, purpose, source: dto.source, obtainedAt: obtainedAt.toISOString(),
      });
    }
    await dropRefused(tx, { contactId: contact.id });
    return this.view(tx, staff, { contactId: contact.id });
  }

  /** STOP ends everything. START, only after a STOP, brings back service messages and nothing else. */
  async saidInChat(
    tx: Tx, tenantId: string, contact: { id: string; customer_id: string | null }, word: 'opt_out' | 'opt_in', message: { id: string; at: Date; text: string },
  ): Promise<void> {
    const status = word === 'opt_out' ? 'withdrawn' : 'granted';
    await this.add(tx, covers('service', status), {
      tenantId, contactId: contact.id, status, source: 'whatsapp', obtainedAt: message.at < new Date() ? message.at : new Date(), messageId: message.id,
      wording: message.text.slice(0, 1000),
    });
    await dropRefused(tx, { contactId: contact.id });
    await this.audit.record(tx, tenantId, {
      actor: contact.customer_id ? { type: 'customer', customerId: contact.customer_id } : { type: 'system' },
      action: word === 'opt_out' ? 'whatsapp_contact.opted_out' : 'whatsapp_contact.opted_in', entity: 'whatsapp_contact', entityId: contact.id,
    }, SYSTEM);
  }

  /** In the portal. Row security shows it the contacts of its own customer and no others. */
  async mine(tx: Tx, who: PortalPrincipal): Promise<PortalWhatsAppConsent> {
    const { phone, inUse } = await this.portalNumber(tx, who);
    const contact = phone ? await this.ownContacts(tx, who).where('phone', '=', phone).executeTakeFirst() : undefined;
    const states = contact ? await this.states(tx, who.tenantId, contact.id) : { service: 'missing' as const, marketing: 'missing' as const };
    return { inUse, phone, ...states };
  }

  async choose(tx: Tx, who: PortalPrincipal, dto: ChooseConsentDto, meta: RequestMeta): Promise<PortalWhatsAppConsent> {
    const { phone, inUse, company } = await this.portalNumber(tx, who);
    if (dto.agreed && !inUse) throw new AppError(409, 'NO_CHANNEL', 'This company does not use WhatsApp here yet.');
    if (phone) {
      await tx.insertInto('whatsapp_contacts').values({ tenant_id: who.tenantId, phone, customer_id: who.customerId })
        .onConflict((oc) => oc.columns(['tenant_id', 'phone']).where('phone', 'is not', null).doNothing()).execute();
    }
    // Agreeing is for the number they see. Stopping is for every number the company has of them.
    const own = await this.ownContacts(tx, who).orderBy('id').forUpdate().execute();
    const contacts = dto.agreed ? own.filter((c) => c.phone === phone) : own;
    if (!contacts.length) {
      if (!phone) throw new AppError(409, 'PHONE_NOT_INTERNATIONAL', 'Ask the company to add your mobile number with its country code.');
      throw new AppError(409, 'NUMBER_NOT_YOURS', 'This number is linked to another customer. Please ask the company.');
    }
    const status = dto.agreed ? 'granted' : 'withdrawn';
    for (const contact of contacts) {
      if (dto.agreed && dto.purpose === 'marketing' && contact.opted_out_at) throw refused('CONTACT_OPTED_OUT');
      const states = await this.states(tx, who.tenantId, contact.id);
      const purposes = covers(dto.purpose, status).filter((p) => states[p] !== status);
      const ids = await this.add(tx, purposes, {
        tenantId: who.tenantId, contactId: contact.id, status, source: 'portal', obtainedAt: new Date(),
        wording: dto.agreed ? consentWording(dto.purpose, dto.language, company) : null,
      });
      for (const { id, purpose } of ids) {
        await this.audit.record(tx, who.tenantId, {
          actor: { type: 'customer', customerId: who.customerId }, action: `whatsapp_consent.${status}`, entity: 'whatsapp_contact', entityId: contact.id,
          changes: { consentId: id, purpose, source: 'portal' },
        }, meta);
      }
    }
    return this.mine(tx, who);
  }

  private async add(tx: Tx, purposes: readonly ConsentPurpose[], entry: Entry): Promise<Array<{ id: string; purpose: ConsentPurpose }>> {
    if (!purposes.length) return [];
    return tx.insertInto('whatsapp_consents').values(purposes.map((purpose) => ({
      tenant_id: entry.tenantId, contact_id: entry.contactId, purpose, status: entry.status, source: entry.source, obtained_at: entry.obtainedAt,
      recorded_by: entry.recordedBy ?? null, message_id: entry.messageId ?? null, wording: entry.wording ?? null, note: entry.note ?? null,
    }))).returning(['id', 'purpose']).execute();
  }

  private async states(tx: Tx, tenantId: string, contactId: string): Promise<Record<ConsentPurpose, ConsentState>> {
    const { rows } = await sql<Record<ConsentPurpose, ConsentState>>`select whatsapp_consent(${tenantId}, ${contactId}, 'service') as service,
      whatsapp_consent(${tenantId}, ${contactId}, 'marketing') as marketing`.execute(tx);
    return rows[0]!;
  }

  private ownContacts(tx: Tx, who: PortalPrincipal) {
    return tx.selectFrom('whatsapp_contacts').select(['id', 'phone', 'opted_out_at']).where('tenant_id', '=', who.tenantId).where('customer_id', '=', who.customerId);
  }

  private async portalNumber(tx: Tx, who: PortalPrincipal): Promise<{ phone: string | null; inUse: boolean; company: string }> {
    const row = await tx.selectFrom('customers as c').innerJoin('tenants as t', 't.id', 'c.tenant_id').select(['c.phone', 't.name'])
      .where('c.tenant_id', '=', who.tenantId).where('c.id', '=', who.customerId).executeTakeFirstOrThrow();
    const { rows } = await sql<{ in_use: boolean }>`select company_uses_whatsapp() as in_use`.execute(tx);
    return { phone: internationalPhone(row.phone), inUse: rows[0]!.in_use, company: row.name };
  }
}
