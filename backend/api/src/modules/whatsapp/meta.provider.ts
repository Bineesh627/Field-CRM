/** Meta's WhatsApp Cloud API. The only file that knows its addresses, formats and error codes. */
import { z } from 'zod';
import type { Config } from '../../kernel/config.js';
import {
  type Credentials, type FailureKind, type OutboundMessage, ProviderError, type ProviderTemplate, type WhatsAppProvider,
} from './provider.js';

const TIMEOUT_MS = 15_000;
const MAX_TEMPLATE_PAGES = 10;

/** Meta's codes for "not now": overload, maintenance and rate limits. */
const TEMPORARY = new Set([1, 2, 4, 80007, 130429, 131016, 131056, 131057, 133004, 2494100]);
const isCredentials = (code: number) => [0, 3, 10, 190, 131005].includes(code) || (code >= 200 && code <= 299);
/** The request never left, so nothing can have been sent. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);

const errorBody = z.object({ error: z.object({ code: z.number(), message: z.string().optional() }) });
const number = z.object({ display_phone_number: z.string().optional(), verified_name: z.string().optional() });
const sent = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) });
const templatePage = z.object({
  data: z.array(z.object({
    name: z.string(), language: z.string(), category: z.string(), status: z.string(), parameter_format: z.string().optional(),
    components: z.array(z.object({
      type: z.string(), format: z.string().optional(), text: z.string().optional(),
      buttons: z.array(z.object({ type: z.string(), url: z.string().optional() })).optional(),
    })).default([]),
  })),
  paging: z.object({ cursors: z.object({ after: z.string().optional() }).optional(), next: z.string().optional() }).optional(),
});

const PLACEHOLDER = /\{\{\s*(\w{1,60})\s*\}\}/g;

export class MetaProvider implements WhatsAppProvider {
  constructor(private readonly config: Pick<Config, 'WHATSAPP_API_URL' | 'WHATSAPP_API_VERSION'>) {}

  async verify(credentials: Credentials) {
    const found = number.parse(await this.call(credentials, 'GET', `${credentials.numberId}?fields=display_phone_number,verified_name`));
    await this.call(credentials, 'POST', `${credentials.businessAccountId}/subscribed_apps`);
    return { displayNumber: found.display_phone_number ?? null, verifiedName: found.verified_name ?? null };
  }

  async templates(credentials: Credentials): Promise<ProviderTemplate[]> {
    const result: ProviderTemplate[] = [];
    let after = '';
    for (let page = 0; page < MAX_TEMPLATE_PAGES; page++) {
      const query = `fields=name,language,category,status,parameter_format,components&limit=100${after && `&after=${encodeURIComponent(after)}`}`;
      const { data, paging } = templatePage.parse(await this.call(credentials, 'GET', `${credentials.businessAccountId}/message_templates?${query}`));
      result.push(...data.map(toTemplate));
      after = paging?.next ? (paging.cursors?.after ?? '') : '';
      if (!after) break;
    }
    return result;
  }

  async send(credentials: Credentials, message: OutboundMessage): Promise<string> {
    const answer = await this.call(credentials, 'POST', `${credentials.numberId}/messages`, {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...('phone' in message.to ? { to: `+${message.to.phone}` } : { recipient: message.to.userId }),
      biz_opaque_callback_data: message.id,
      ...(message.template
        ? {
            type: 'template',
            template: {
              name: message.template.name,
              language: { code: message.template.language },
              ...(message.template.parameters.length ? {
                components: [{
                  type: 'body',
                  parameters: message.template.parameters.map((p) => ({ type: 'text', ...(p.name ? { parameter_name: p.name } : {}), text: p.value })),
                }],
              } : {}),
            },
          }
        : { type: 'text', text: { body: message.text ?? '', preview_url: false } }),
    });
    const parsed = sent.safeParse(answer);
    // Meta took it but did not say under which name. Its delivery reports will.
    if (!parsed.success) throw new ProviderError('unknown', 'OUTCOME_UNKNOWN', 'WhatsApp gave an answer that could not be read.');
    return parsed.data.messages[0]!.id;
  }

  private async call(credentials: Credentials, method: 'GET' | 'POST', path: string, body?: object): Promise<unknown> {
    let response: Response;
    let text: string;
    try {
      response = await fetch(`${this.config.WHATSAPP_API_URL}/${this.config.WHATSAPP_API_VERSION}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${credentials.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      });
      text = await response.text();
    } catch (error) {
      const code = ((error as { cause?: { code?: string } }).cause?.code) ?? '';
      if (NOT_CONNECTED.has(code)) throw new ProviderError('retry', 'NOT_REACHED', 'WhatsApp could not be reached.');
      throw new ProviderError('unknown', 'OUTCOME_UNKNOWN', 'WhatsApp did not answer.');
    }
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      answer = undefined;
    }
    const failure = errorBody.safeParse(answer);
    if (failure.success) {
      const { code, message } = failure.data.error;
      const kind: FailureKind = TEMPORARY.has(code) ? 'retry' : isCredentials(code) ? 'credentials' : 'permanent';
      throw new ProviderError(kind, `META_${code}`, (message ?? 'WhatsApp refused the request.').slice(0, 300));
    }
    if (!response.ok || answer === undefined) throw new ProviderError('unknown', 'OUTCOME_UNKNOWN', `WhatsApp answered with status ${response.status}.`);
    return answer;
  }
}

function toTemplate(t: z.infer<typeof templatePage>['data'][number]): ProviderTemplate {
  const body = t.components.find((c) => c.type.toUpperCase() === 'BODY')?.text ?? '';
  // Only the body can be filled in here. Anything else with a gap or a picture cannot be sent.
  const plain = t.components.every((c) => {
    if (c.type.toUpperCase() === 'BODY') return true;
    if (c.type.toUpperCase() === 'HEADER' && (c.format ?? 'TEXT').toUpperCase() !== 'TEXT') return false;
    return !`${c.text ?? ''}${(c.buttons ?? []).map((b) => b.url ?? '').join('')}`.includes('{{')
      && (c.buttons ?? []).every((b) => !['OTP', 'FLOW', 'CATALOG', 'MPM', 'COPY_CODE'].includes(b.type.toUpperCase()));
  });
  return {
    name: t.name, language: t.language, category: t.category, body,
    parameters: [...new Set([...body.matchAll(PLACEHOLDER)].map((m) => m[1]!))],
    named: t.parameter_format?.toUpperCase() === 'NAMED',
    status: t.status, usable: t.status.toUpperCase() === 'APPROVED' && plain && body !== '',
  };
}

/** A template's text as the customer will read it. */
export const fillTemplate = (body: string, names: readonly string[], values: readonly string[]) =>
  body.replace(PLACEHOLDER, (whole, name: string) => values[names.indexOf(name)] ?? whole);
