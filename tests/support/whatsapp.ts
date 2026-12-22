/** A stand-in for Meta: a real HTTP server for what is sent, and signed posts for what arrives. */
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WhatsAppChannel } from '@core-field/shared-types';
import { expect } from 'vitest';
import { type fieldHelpers } from './field.js';
import type { TestApp } from './harness.js';

export const APP_SECRET = 'test-only-meta-app-secret';
export const VERIFY_TOKEN = 'test-only-verify-token';
export const ACCESS_TOKEN = 'test-only-access-token-0123456789';

export interface MetaRequest {
  method: string;
  path: string;
  token: string;
  body: Record<string, unknown>;
}
type Answer = { status?: number; body?: unknown; hangUp?: boolean };

export class FakeMeta {
  readonly requests: MetaRequest[] = [];
  /** Answers the next sends, in order; after that everything is accepted. */
  readonly next: Answer[] = [];
  templates: unknown[] = [];
  refuseToken = false;
  private server!: Server;
  private count = 0;

  async start(): Promise<Record<string, string>> {
    this.server = createServer((request, response) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', () => {
        const path = request.url!.replace(/^\/v\d+\.\d/, '');
        const seen = { method: request.method!, path, token: request.headers.authorization ?? '', body: text ? JSON.parse(text) : {} };
        this.requests.push(seen);
        const answer = this.answer(seen);
        if (answer.hangUp) return void request.socket.destroy();
        response.writeHead(answer.status ?? 200, { 'Content-Type': 'application/json' });
        response.end(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return {
      WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN, CREDENTIALS_KEY: 'test-only-credentials-key-0123456789',
      WHATSAPP_API_URL: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`,
    };
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  get sent(): MetaRequest[] {
    return this.requests.filter((r) => r.path.endsWith('/messages') && r.method === 'POST');
  }

  private answer(request: MetaRequest): Answer {
    if (this.refuseToken) return { status: 401, body: { error: { code: 190, message: 'Access token has expired' } } };
    if (request.path.endsWith('/subscribed_apps')) return { body: { success: true } };
    if (request.path.includes('/message_templates')) return { body: { data: this.templates } };
    if (request.path.endsWith('/messages')) return this.next.shift() ?? { body: { messages: [{ id: `wamid.sent-${++this.count}-${randomUUID()}` }] } };
    return { body: { display_phone_number: '+971 4 000 0000', verified_name: 'Test Cooling' } };
  }
}

/** Meta's numbers are unique across companies, so each test channel gets its own. */
let last = Date.now();
export const newNumberId = () => String(++last);

export async function connectChannel(
  f: ReturnType<typeof fieldHelpers>, { bot = false, perMinute = 60, numberId = newNumberId() } = {},
): Promise<WhatsAppChannel> {
  const made = await f.ok<WhatsAppChannel>(f.api().post('/api/v1/whatsapp/channels').send({ numberId, businessAccountId: `9${numberId}`, accessToken: ACCESS_TOKEN }), 201);
  const active = await f.ok<WhatsAppChannel>(f.api().post(`/api/v1/whatsapp/channels/${made.id}/verify`).send({ version: made.version }));
  return f.ok<WhatsAppChannel>(f.api().patch(`/api/v1/whatsapp/channels/${made.id}`).send({ version: active.version, botEnabled: bot, messagesPerMinute: perMinute }));
}

export const sign = (body: string, secret = APP_SECRET) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

const change = (numberId: string, value: object) => ({
  field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '1', phone_number_id: numberId }, ...value },
});
const envelope = (...changes: object[]) => ({ object: 'whatsapp_business_account', entry: [{ id: '1', changes }] });
const seconds = (at: Date) => String(Math.floor(at.getTime() / 1000));

export function textWebhook(
  numberId: string, from: string | null, text: string,
  { id = `wamid.in-${randomUUID()}`, at = new Date(), userId = null as string | null, name = 'Someone' } = {},
) {
  return envelope(change(numberId, {
    contacts: [{ profile: { name }, ...(from ? { wa_id: from } : {}), ...(userId ? { user_id: userId } : {}) }],
    messages: [{ id, ...(from ? { from } : {}), ...(userId ? { from_user_id: userId } : {}), timestamp: seconds(at), type: 'text', text: { body: text } }],
  }));
}

export const statusWebhook = (
  numberId: string, id: string, status: string, { ours, errors, at = new Date() }: { ours?: string; errors?: object[]; at?: Date } = {},
) => envelope(change(numberId, {
  statuses: [{ id, status, timestamp: seconds(at), ...(ours ? { biz_opaque_callback_data: ours } : {}), ...(errors ? { errors } : {}) }],
}));

/** Posts exactly these bytes. The signature is right unless another is given. */
export function post(t: TestApp, payload: object | string, signature?: string | null) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const call = t.http().post('/webhooks/whatsapp').set('Content-Type', 'application/json');
  if (signature !== null) call.set('X-Hub-Signature-256', signature ?? sign(body));
  return call.send(body);
}

export async function arrives(t: TestApp, payload: object): Promise<void> {
  const response = await post(t, payload);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  await t.deliverOutbox();
}
