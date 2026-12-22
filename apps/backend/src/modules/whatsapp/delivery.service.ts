/**
 * Sends what is waiting. A message is claimed in one transaction, sent outside any, and its fate
 * written down in another. If the worker stops in between, or Meta gives no answer, nobody knows
 * whether it arrived: it is then marked so and never sent again by itself.
 */
import { MAX_SEND_ATTEMPTS } from '@core-field/validation';
import { sql } from 'kysely';
import type { Config } from '../../kernel/config.js';
import type { Database, Tx } from '../../kernel/database/database.js';
import { credentialsOf, isConfigured } from './channels.service.js';
import { dropRefused } from './consent-rules.js';
import { type Credentials, type OutboundMessage, ProviderError, type WhatsAppProvider } from './provider.js';

const LOST_AFTER_MS = 5 * 60_000;
const BATCH = 20;
/** 30 seconds, then 2, 8 and 32 minutes. */
export const retryDelayMs = (attempts: number) => 30_000 * 4 ** (attempts - 1);

interface Claimed {
  credentials: Credentials;
  channelId: string;
  attempts: number;
  message: OutboundMessage;
}

export async function sendDue(deps: { config: Config; db: Database; provider: WhatsAppProvider }, tenantId: string, now = new Date()): Promise<number> {
  if (!isConfigured(deps.config)) return 0;
  const claimed = await deps.db.withTenant(tenantId, (tx) => claim(tx, deps.config, now));
  for (const item of claimed) {
    let result: { providerId: string } | ProviderError;
    try {
      result = { providerId: await deps.provider.send(item.credentials, item.message) };
    } catch (error) {
      result = error instanceof ProviderError ? error : new ProviderError('unknown', 'OUTCOME_UNKNOWN', 'Sending was interrupted.');
    }
    await deps.db.withTenant(tenantId, (tx) => record(tx, item, result));
  }
  return claimed.length;
}

async function claim(tx: Tx, config: Config, now: Date): Promise<Claimed[]> {
  await tx.updateTable('messages')
    .set({ status: 'failed', failed_at: now, error_code: 'OUTCOME_UNKNOWN', error: 'Sending was interrupted, so it may or may not have arrived.' })
    .where('status', '=', 'sending').where('claimed_at', '<', new Date(now.getTime() - LOST_AFTER_MS)).execute();
  const channels = await tx.selectFrom('whatsapp_channels').selectAll().where('status', '=', 'active').orderBy('id').execute();
  const result: Claimed[] = [];
  for (const channel of channels) {
    // One worker at a time counts and claims for a number, so together they keep its limit.
    await sql`select pg_advisory_xact_lock(hashtextextended(${`whatsapp-send:${channel.id}`}, 0))`.execute(tx);
    const { used } = await tx.selectFrom('messages').select((eb) => eb.fn.countAll<string>().as('used')).where('channel_id', '=', channel.id)
      .where('direction', '=', 'out').where('claimed_at', '>', new Date(now.getTime() - 60_000)).executeTakeFirstOrThrow();
    const room = Math.min(BATCH, channel.messages_per_minute - Number(used));
    if (room <= 0) continue;
    const next = await tx.selectFrom('messages').select(['id', 'contact_id']).where('channel_id', '=', channel.id).where('status', '=', 'queued')
      .where('next_attempt_at', '<=', now).orderBy('next_attempt_at').orderBy('seq').limit(room).execute();
    if (!next.length) continue;
    // A STOP now waits until these are claimed, or has been counted. Much can have changed since they were queued.
    await tx.selectFrom('whatsapp_contacts').select('id').where('id', 'in', next.map((n) => n.contact_id)).orderBy('id').forUpdate().execute();
    const ids = next.map((n) => n.id);
    await dropRefused(tx, { ids }, now);
    const due = await tx.selectFrom('messages as m')
      .innerJoin('whatsapp_contacts as w', (join) => join.onRef('w.tenant_id', '=', 'm.tenant_id').onRef('w.id', '=', 'm.contact_id'))
      .leftJoin('message_templates as t', (join) => join.onRef('t.tenant_id', '=', 'm.tenant_id').onRef('t.id', '=', 'm.template_id'))
      .select([
        'm.id', 'm.body', 'm.attempts', 'm.parameters', 'w.phone', 'w.provider_user_id', 't.name as template', 't.language', 't.named',
        't.parameters as names',
      ])
      .where('m.id', 'in', ids).where('m.status', '=', 'queued')
      .orderBy('m.next_attempt_at').orderBy('m.seq').forUpdate('m').skipLocked().execute();
    if (!due.length) continue;
    const credentials = credentialsOf(config, channel);
    await tx.updateTable('messages')
      .set((eb) => ({ status: 'sending', claimed_at: now, next_attempt_at: null, attempts: eb('attempts', '+', 1) }))
      .where('id', 'in', due.map((d) => d.id)).execute();
    result.push(...due.map((d) => ({
      credentials, channelId: channel.id, attempts: d.attempts + 1,
      message: {
        id: d.id,
        to: d.phone ? { phone: d.phone } : { userId: d.provider_user_id! },
        ...(d.template && d.language ? {
          template: {
            name: d.template, language: d.language,
            parameters: (d.parameters as string[]).map((value, i) => ({ name: d.named ? ((d.names as string[])[i] ?? null) : null, value })),
          },
        } : { text: d.body ?? '' }),
      },
    })));
  }
  return result;
}

async function record(tx: Tx, item: Claimed, result: { providerId: string } | ProviderError): Promise<void> {
  const row = await tx.selectFrom('messages').select(['status', 'provider_id']).where('id', '=', item.message.id).forUpdate().executeTakeFirstOrThrow();
  const now = new Date();
  if (!(result instanceof ProviderError)) {
    // A delivery report can be faster than this answer; then only what is missing is added.
    await tx.updateTable('messages').set({
      ...(row.provider_id ? {} : { provider_id: result.providerId }), ...(row.status === 'sending' ? { status: 'sent' as const, sent_at: now } : {}),
    }).where('id', '=', item.message.id).execute();
    await tx.updateTable('whatsapp_channels').set({ problem: null }).where('id', '=', item.channelId).where('problem', 'is not', null).execute();
    return;
  }
  if (row.status !== 'sending') return;
  const again = (result.kind === 'retry' || result.kind === 'credentials') && item.attempts < MAX_SEND_ATTEMPTS;
  await tx.updateTable('messages').set({
    error_code: result.code, error: result.message.slice(0, 300),
    ...(again
      ? { status: 'queued' as const, next_attempt_at: new Date(now.getTime() + retryDelayMs(item.attempts)) }
      : { status: 'failed' as const, failed_at: now }),
  }).where('id', '=', item.message.id).execute();
  if (result.kind === 'credentials') {
    await tx.updateTable('whatsapp_channels').set({ problem: `${result.code}: ${result.message}`.slice(0, 400) }).where('id', '=', item.channelId).execute();
  }
}
