/** Whether a message may go out. The database decides (migration 017); this asks it and says why not. */
import { REPLY_WINDOW_HOURS } from '@core-field/validation';
import { sql } from 'kysely';
import type { Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';

const WHY = {
  CONTACT_OPTED_OUT: 'This person asked not to receive messages.',
  TEMPLATE_NEEDED: `More than ${REPLY_WINDOW_HOURS} hours have passed since they last wrote. Use a template.`,
  TEMPLATE_NOT_USABLE: 'WhatsApp has not approved this template, or it cannot be filled in here.',
  CONSENT_MISSING: 'This person has not agreed to receive this kind of WhatsApp message. Record their consent first.',
  CONSENT_WITHDRAWN: 'This person no longer wants to receive this kind of WhatsApp message.',
  CONSENT_INVALID: 'This number belongs to somebody else now, so the earlier consent no longer counts.',
} as const;
export type Refusal = keyof typeof WHY;

export const refused = (why: Refusal) => new AppError(409, why, WHY[why]);

export async function refusalOf(
  tx: Tx, message: { tenantId: string; contactId: string; templateId: string | null; dedupeKey: string },
): Promise<Refusal | null> {
  const { rows } = await sql<{ why: Refusal | null }>`
    select whatsapp_refusal(${message.tenantId}, ${message.contactId}, ${message.templateId}, ${message.dedupeKey}, now()) as why`.execute(tx);
  return rows[0]!.why;
}

/** Takes back what is waiting and may no longer be sent. The caller holds the contacts' rows. */
export async function dropRefused(tx: Tx, which: { contactId: string } | { ids: string[] }, now = new Date()): Promise<void> {
  const waiting = await tx.selectFrom('messages').select('id')
    .select(sql<Refusal | null>`whatsapp_refusal(tenant_id, contact_id, template_id, dedupe_key, ${now})`.as('why'))
    .where('status', '=', 'queued').where((eb) => ('ids' in which ? eb('id', 'in', which.ids) : eb('contact_id', '=', which.contactId))).execute();
  for (const { id, why } of waiting) {
    if (!why) continue;
    await tx.updateTable('messages').set({ status: 'failed', failed_at: now, next_attempt_at: null, error_code: why, error: WHY[why] })
      .where('id', '=', id).where('status', '=', 'queued').execute();
  }
}
