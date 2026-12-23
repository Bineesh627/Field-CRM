/** What the model has to answer with, and the checks its answer passes before anybody sees it. */
import type { SourceRef, SuggestionPayloads } from '@core-field/shared-types';
import type { RequestableKind } from '@core-field/validation';
import { z } from 'zod';
import type { Context } from './context.js';
import { holdsContactDetails } from './redact.js';

export class AiError extends Error {
  constructor(readonly code: string, readonly retry: boolean, message = code) {
    super(message);
  }
}

const text = (max: number) => z.string().trim().min(1).max(max);
const common = {
  confidence: z.number().min(0).max(1),
  sources: z.array(z.string().max(60)).min(1).max(20),
};

/** Strict: an answer with a field more or less is no answer. */
export const OUTPUTS = {
  lead_score: z.strictObject({ score: z.number().int().min(0).max(100), reasons: z.array(text(200)).min(1).max(5), ...common }),
  lead_summary: z.strictObject({ summary: text(1200), ...common }),
  message_draft: z.strictObject({ body: text(1000), language: z.enum(['en', 'ar']), ...common }),
  job_summary: z.strictObject({ summary: text(1200), openPoints: z.array(text(200)).max(6), ...common }),
  service_recommendation: z.strictObject({ service: text(120), reason: text(600), asset: z.string().max(60).nullable(), ...common }),
  follow_up: z.strictObject({ on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reason: text(400), ...common }),
  operational_insight: z.strictObject({ title: text(120), insight: text(1000), action: text(400), ...common }),
} satisfies Record<RequestableKind, z.ZodType>;

export interface Proposal<K extends RequestableKind = RequestableKind> {
  payload: SuggestionPayloads[K];
  confidence: number;
  sourceRefs: SourceRef[];
}

const PLACEHOLDER = /\[[A-Z]{3,}\]/g;
const MAX_FOLLOW_UP_DAYS = 60;
/** Invisible characters, some of which reverse the reading direction of what follows. */
const CONTROL = /(?![\t\n])\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu;

/**
 * The shape first, then the sense: every source must be one that was given, no contact detail or
 * link may appear, since none was sent, and dates must be ones that can be meant.
 */
export function checkOutput(kind: RequestableKind, answer: unknown, context: Context, customerName: string): Proposal {
  const parsed = OUTPUTS[kind].safeParse(answer);
  if (!parsed.success) throw new AiError('INVALID_OUTPUT', true, z.prettifyError(parsed.error).slice(0, 300));
  const { confidence, sources, ...fields } = parsed.data;
  const refs = [...new Set(sources)].map((ref) => context.items.find((item) => item.ref === ref));
  if (refs.some((ref) => !ref)) throw new AiError('INVALID_OUTPUT', true, 'a source that was not given');

  const words = (value: string): string => {
    const clean = value.replace(CONTROL, '').trim();
    if (!clean || holdsContactDetails(clean)) throw new AiError('INVALID_OUTPUT', true, 'a contact detail or link that was not given');
    const left = clean.replaceAll('[CUSTOMER]', '').match(PLACEHOLDER);
    // A message with a gap must not go out. In a note for the office the gap is honest.
    if (left && kind === 'message_draft') throw new AiError('INVALID_OUTPUT', true, 'a gap in the message');
    return clean.replaceAll('[CUSTOMER]', () => customerName);
  };
  const payload = Object.fromEntries(Object.entries(fields).map(([key, value]) => [
    key, key === 'on' || key === 'asset' || key === 'language' ? value : Array.isArray(value) ? value.map((v) => words(String(v))) : typeof value === 'string' ? words(value) : value,
  ])) as Record<string, unknown>;

  if (kind === 'follow_up') {
    const days = (Date.parse(`${String(payload['on'])}T00:00:00Z`) - Date.parse(`${context.today}T00:00:00Z`)) / 86_400_000;
    if (!Number.isInteger(days) || days < 1 || days > MAX_FOLLOW_UP_DAYS) throw new AiError('INVALID_OUTPUT', true, 'a date that cannot be meant');
  }
  if (kind === 'service_recommendation') {
    const { asset } = payload;
    delete payload['asset'];
    const found = asset === null ? null : context.items.find((item) => item.ref === asset && item.entity === 'asset');
    if (found === undefined) throw new AiError('INVALID_OUTPUT', true, 'equipment that was not given');
    payload['assetId'] = found?.id ?? null;
  }
  return {
    payload: payload as unknown as Proposal['payload'],
    confidence: Math.round(confidence * 1000) / 1000,
    sourceRefs: refs.map((item) => ({ entity: item!.entity, id: item!.id, label: item!.label })),
  };
}
