/** A company's WhatsApp numbers and the templates Meta has approved for them. */
import { Inject, Injectable } from '@nestjs/common';
import type { MessageTemplate, WhatsAppChannel, WhatsAppSetup } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { AppError, notFound, versionConflict } from '../../kernel/errors.js';
import type { RequestMeta } from '../../kernel/request.js';
import { open, seal } from '../../kernel/secret-box.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateChannelDto, UpdateChannelDto } from './dto.js';
import { type Credentials, ProviderError, WHATSAPP_PROVIDER, type WhatsAppProvider } from './provider.js';

export const WEBHOOK_PATH = '/webhooks/whatsapp';

/** The token opens only as the token of this company's this number. */
const purpose = (tenantId: string, numberId: string) => `whatsapp:${tenantId}:${numberId}`;

export const isConfigured = (config: Config) => Boolean(config.WHATSAPP_APP_SECRET);
export function assertConfigured(config: Config): void {
  if (!isConfigured(config)) throw new AppError(503, 'NOT_CONFIGURED', 'WhatsApp is not connected to this installation yet.');
}

export const credentialsOf = (
  config: Config, channel: { tenant_id: string; provider_number_id: string; business_account_id: string; access_token: string },
): Credentials => ({
  numberId: channel.provider_number_id, businessAccountId: channel.business_account_id,
  token: open(config, channel.access_token, purpose(channel.tenant_id, channel.provider_number_id)),
});

@Injectable()
export class ChannelsService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    @Inject(WHATSAPP_PROVIDER) private readonly provider: WhatsAppProvider,
    private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async setup(tx: Tx): Promise<WhatsAppSetup> {
    const rows = await tx.selectFrom('whatsapp_channels').selectAll().orderBy('created_at').orderBy('id').execute();
    return { configured: isConfigured(this.config), webhookPath: WEBHOOK_PATH, channels: rows.map(channelView) };
  }

  async create(tx: Tx, staff: Principal, dto: CreateChannelDto, meta: RequestMeta): Promise<WhatsAppChannel> {
    assertConfigured(this.config);
    const { id } = await tx.insertInto('whatsapp_channels').values({
      tenant_id: staff.tenantId, provider_number_id: dto.numberId, business_account_id: dto.businessAccountId,
      access_token: seal(this.config, dto.accessToken, purpose(staff.tenantId, dto.numberId)), created_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'whatsapp_channel.created', 'whatsapp_channel', id, meta, { numberId: dto.numberId });
    return this.get(tx, id);
  }

  async update(tx: Tx, staff: Principal, id: string, dto: UpdateChannelDto, meta: RequestMeta): Promise<WhatsAppChannel> {
    const channel = await this.lock(tx, id, dto.version);
    await tx.updateTable('whatsapp_channels').set({
      // Another token has to be confirmed again before the number is used with it.
      ...(dto.accessToken ? {
        access_token: seal(this.config, dto.accessToken, purpose(staff.tenantId, channel.provider_number_id)),
        status: 'pending' as const, verified_at: null, problem: null,
      } : {}),
      ...(dto.botEnabled !== undefined ? { bot_enabled: dto.botEnabled } : {}),
      ...(dto.messagesPerMinute !== undefined ? { messages_per_minute: dto.messagesPerMinute } : {}),
      created_by: channel.created_by,
    }).where('id', '=', id).execute();
    await this.audit.byStaff(tx, staff, 'whatsapp_channel.updated', 'whatsapp_channel', id, meta, {
      ...(dto.accessToken ? { accessToken: 'changed' } : {}), botEnabled: dto.botEnabled, messagesPerMinute: dto.messagesPerMinute,
    });
    return this.get(tx, id);
  }

  /** Asks Meta, outside any transaction, and only then lets the number carry messages. */
  async verify(staff: Principal, id: string, version: number, meta: RequestMeta): Promise<WhatsAppChannel> {
    assertConfigured(this.config);
    const channel = await this.db.withTenant(staff.tenantId, (tx) => this.lock(tx, id, version));
    const found = await this.ask(staff, id, () => this.provider.verify(credentialsOf(this.config, channel)));
    try {
      return await this.db.withTenant(staff.tenantId, async (tx) => {
        await this.lock(tx, id, version);
        await tx.updateTable('whatsapp_channels').set({
          status: 'active', verified_at: new Date(), problem: null, display_number: found.displayNumber, verified_name: found.verifiedName,
        }).where('id', '=', id).execute();
        await this.audit.byStaff(tx, staff, 'whatsapp_channel.verified', 'whatsapp_channel', id, meta, { displayNumber: found.displayNumber });
        return this.get(tx, id);
      });
    } catch (error) {
      if ((error as { code?: string }).code !== '23505') throw error;
      throw new AppError(409, 'CHANNEL_TAKEN', 'This number is already connected to another company here.');
    }
  }

  async disable(tx: Tx, staff: Principal, id: string, version: number, meta: RequestMeta): Promise<WhatsAppChannel> {
    await this.lock(tx, id, version);
    await tx.updateTable('whatsapp_channels').set({ status: 'disabled' }).where('id', '=', id).execute();
    // What was still waiting is not sent later by surprise.
    await tx.updateTable('messages')
      .set({ status: 'failed', failed_at: new Date(), next_attempt_at: null, error_code: 'CHANNEL_DISABLED', error: 'The number was switched off.' })
      .where('channel_id', '=', id).where('status', '=', 'queued').execute();
    await this.audit.byStaff(tx, staff, 'whatsapp_channel.disabled', 'whatsapp_channel', id, meta);
    return this.get(tx, id);
  }

  async templates(tx: Tx): Promise<MessageTemplate[]> {
    const rows = await tx.selectFrom('message_templates').selectAll()
      .where('business_account_id', 'in', tx.selectFrom('whatsapp_channels').select('business_account_id').where('status', '=', 'active'))
      .orderBy('name').orderBy('language').execute();
    return rows.map((r) => ({
      id: r.id, name: r.name, language: r.language, category: r.category, body: r.body, parameters: r.parameters as string[],
      status: r.provider_status, usable: r.usable, syncedAt: r.synced_at.toISOString(),
    }));
  }

  /** Brings the copies up to date. One that is gone at Meta stays for old messages, unusable. */
  async sync(staff: Principal, id: string, meta: RequestMeta): Promise<MessageTemplate[]> {
    const channel = await this.db.withTenant(staff.tenantId, (tx) =>
      tx.selectFrom('whatsapp_channels').selectAll().where('id', '=', id).where('status', '=', 'active').executeTakeFirst());
    if (!channel) throw notFound();
    const found = await this.ask(staff, id, () => this.provider.templates(credentialsOf(this.config, channel)));
    return this.db.withTenant(staff.tenantId, async (tx) => {
      const account = channel.business_account_id;
      await tx.updateTable('message_templates').set({ usable: false, provider_status: 'NOT_FOUND', synced_at: new Date() })
        .where('business_account_id', '=', account).execute();
      for (const t of found) {
        const values = {
          category: t.category, body: t.body, parameters: JSON.stringify(t.parameters), named: t.named, provider_status: t.status,
          usable: t.usable, synced_at: new Date(),
        };
        await tx.insertInto('message_templates')
          .values({ tenant_id: staff.tenantId, business_account_id: account, name: t.name, language: t.language, ...values })
          .onConflict((oc) => oc.columns(['tenant_id', 'business_account_id', 'name', 'language']).doUpdateSet(values)).execute();
      }
      await this.audit.byStaff(tx, staff, 'whatsapp_templates.synced', 'whatsapp_channel', id, meta, { count: found.length });
      return this.templates(tx);
    });
  }

  /** Turns Meta's refusal into an answer the person can act on, and keeps it with the number. */
  private async ask<T>(staff: Principal, id: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      await this.db.withTenant(staff.tenantId, (tx) =>
        tx.updateTable('whatsapp_channels').set({ problem: `${error.code}: ${error.message}` }).where('id', '=', id).execute());
      throw new AppError(502, 'WHATSAPP_REFUSED', `WhatsApp did not accept this: ${error.message}`, { code: error.code });
    }
  }

  private async get(tx: Tx, id: string): Promise<WhatsAppChannel> {
    return channelView(await tx.selectFrom('whatsapp_channels').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  private async lock(tx: Tx, id: string, version: number) {
    const row = await tx.selectFrom('whatsapp_channels').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!row) throw notFound();
    if (row.version !== version) throw versionConflict(row.version);
    return row;
  }
}

/** Never carries the token, not even in part. */
function channelView(r: {
  id: string; provider_number_id: string; business_account_id: string; display_number: string | null; verified_name: string | null;
  status: WhatsAppChannel['status']; bot_enabled: boolean; messages_per_minute: number; problem: string | null; verified_at: Date | null; version: number;
}): WhatsAppChannel {
  return {
    id: r.id, numberId: r.provider_number_id, businessAccountId: r.business_account_id, displayNumber: r.display_number,
    verifiedName: r.verified_name, status: r.status, botEnabled: r.bot_enabled, messagesPerMinute: r.messages_per_minute,
    problem: r.problem, verifiedAt: r.verified_at?.toISOString() ?? null, version: r.version,
  };
}
