/** Reading what Meta posts: is it from Meta, and what does it say. Pure functions, no database. */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/** Compares without revealing through its timing how much of a guess was right. */
export function sameText(a: string, b: string): boolean {
  const digest = (value: string) => createHmac('sha256', 'compare').update(value).digest();
  return timingSafeEqual(digest(a), digest(b));
}

/** The signature covers the exact bytes, so it is checked before the body is even parsed. */
export function signatureMatches(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  return timingSafeEqual(createHmac('sha256', secret).update(body).digest(), Buffer.from(header.slice(7), 'hex'));
}

const inbound = z.looseObject({
  id: z.string().min(1).max(300),
  from: z.string().regex(/^\+?[1-9]\d{6,14}$/).optional(),
  from_user_id: z.string().min(1).max(200).optional(),
  timestamp: z.string().regex(/^\d{1,12}$/),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  button: z.object({ text: z.string() }).optional(),
  interactive: z.looseObject({
    button_reply: z.object({ title: z.string() }).optional(), list_reply: z.object({ title: z.string() }).optional(),
  }).optional(),
  image: z.looseObject({ caption: z.string().optional() }).optional(),
  video: z.looseObject({ caption: z.string().optional() }).optional(),
  document: z.looseObject({ caption: z.string().optional() }).optional(),
}).refine((m) => m.from ?? m.from_user_id, 'nobody to answer');
const delivery = z.looseObject({
  id: z.string().min(1).max(300),
  status: z.enum(['sent', 'delivered', 'read', 'played', 'failed']),
  timestamp: z.string().regex(/^\d{1,12}$/),
  biz_opaque_callback_data: z.string().max(512).optional(),
  errors: z.array(z.looseObject({ code: z.number(), title: z.string().optional(), message: z.string().optional() })).optional(),
});
const envelope = z.looseObject({
  object: z.literal('whatsapp_business_account'),
  entry: z.array(z.looseObject({
    changes: z.array(z.looseObject({
      field: z.string(),
      value: z.looseObject({
        metadata: z.looseObject({ phone_number_id: z.string() }).optional(),
        contacts: z.array(z.looseObject({
          wa_id: z.string().optional(), user_id: z.string().optional(), profile: z.looseObject({ name: z.string().optional() }).optional(),
        })).optional(),
        messages: z.array(z.unknown()).optional(),
        statuses: z.array(z.unknown()).optional(),
      }),
    })),
  })),
});

export interface InboundMessage {
  id: string;
  phone: string | null;
  userId: string | null;
  profileName: string | null;
  at: string;
  kind: 'text' | 'other';
  text: string | null;
}
export interface DeliveryReport {
  id: string;
  /** Our own message ID, when the message was sent from here. */
  ours: string | null;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  at: string;
  errorCode: string | null;
  error: string | null;
}
export type ParsedEvent = { numberId: string; key: string } & (
  | { kind: 'message'; payload: InboundMessage }
  | { kind: 'status'; payload: DeliveryReport }
);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const time = (seconds: string) => new Date(Math.min(Number(seconds) * 1000, Date.now())).toISOString();
// PostgreSQL cannot store a NUL, and nobody types one.
const clean = (text: string | undefined, max: number) => text?.replaceAll('\0', '').trim().slice(0, max) || null;

/**
 * One event for each message and each step of a delivery, keeping only what is used. What this app
 * does not know is left out rather than refused: Meta adds kinds without notice.
 */
export function parseWebhook(body: unknown): ParsedEvent[] | null {
  const parsed = envelope.safeParse(body);
  if (!parsed.success) return null;
  const events: ParsedEvent[] = [];
  for (const { value, field } of parsed.data.entry.flatMap((e) => e.changes)) {
    const numberId = value.metadata?.phone_number_id;
    if (field !== 'messages' || !numberId) continue;
    for (const raw of value.messages ?? []) {
      const found = inbound.safeParse(raw);
      if (!found.success) continue;
      const m = found.data;
      const phone = m.from?.replace('+', '') ?? null;
      const who = value.contacts?.find((c) => (m.from_user_id && c.user_id === m.from_user_id) || (phone && c.wa_id === phone))
        ?? (value.contacts?.length === 1 ? value.contacts[0] : undefined);
      const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
      events.push({
        numberId, kind: 'message', key: `message:${m.id}`,
        payload: {
          id: m.id, phone, userId: m.from_user_id ?? null, profileName: clean(who?.profile?.name, 200), at: time(m.timestamp),
          kind: text === undefined ? 'other' : 'text',
          text: clean(text ?? m.image?.caption ?? m.video?.caption ?? m.document?.caption, 4096),
        },
      });
    }
    for (const raw of value.statuses ?? []) {
      const found = delivery.safeParse(raw);
      if (!found.success) continue;
      const s = found.data;
      const status = s.status === 'played' ? 'read' : s.status;
      const error = s.errors?.[0];
      events.push({
        numberId, kind: 'status', key: `status:${s.id}:${status}`,
        payload: {
          id: s.id, status, at: time(s.timestamp),
          ours: s.biz_opaque_callback_data && UUID.test(s.biz_opaque_callback_data) ? s.biz_opaque_callback_data : null,
          errorCode: error ? `META_${error.code}` : null, error: clean(error?.message ?? error?.title, 300),
        },
      });
    }
  }
  return events;
}
