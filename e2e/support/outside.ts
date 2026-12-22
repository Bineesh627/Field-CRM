/** Stand-ins for Meta and for the AI model, so a journey needs neither an account nor the internet. */
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { expect } from '@playwright/test';
import { API_PORT, OUTSIDE_PORT } from './env.js';

export const OUTSIDE_ENV = {
  WHATSAPP_API_URL: `http://127.0.0.1:${OUTSIDE_PORT}/meta`,
  WHATSAPP_APP_SECRET: 'test-only-meta-app-secret',
  WHATSAPP_VERIFY_TOKEN: 'test-only-verify-token',
  CREDENTIALS_KEY: 'test-only-credentials-key-0123456789',
  ANTHROPIC_API_KEY: 'test-only-key',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${OUTSIDE_PORT}/ai`,
};

const DRAFT = { body: 'Dear [CUSTOMER], is the air conditioning cooling well again?', language: 'en', confidence: 0.8, sources: ['customer:1'] };

export async function startOutside(): Promise<Server> {
  const sent: unknown[] = [];
  const server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += chunk));
    request.on('end', () => {
      const url = request.url ?? '';
      const answer = (body: unknown) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      if (url === '/sent') return answer(sent);
      if (url.startsWith('/ai')) {
        return answer({
          id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-test', stop_reason: 'end_turn', stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(DRAFT) }],
        });
      }
      if (url.endsWith('/messages')) {
        sent.push(JSON.parse(text));
        return answer({ messages: [{ id: `wamid.${randomUUID()}` }] });
      }
      if (url.includes('/message_templates')) {
        return answer({ data: [{ name: 'visit_reminder', language: 'en', category: 'UTILITY', status: 'APPROVED', components: [{ type: 'BODY', text: 'Dear {{1}}, we visit you on {{2}}.' }] }] });
      }
      return answer({ success: true, display_phone_number: '+971 4 000 0000', verified_name: 'Test Cooling' });
    });
  });
  await new Promise<void>((resolve) => server.listen(OUTSIDE_PORT, '127.0.0.1', resolve));
  return server;
}

/** What was sent to this number, in order. */
export async function sentTo(phone: string): Promise<string[]> {
  const all = (await (await fetch(`http://127.0.0.1:${OUTSIDE_PORT}/sent`)).json()) as Array<{ to?: string; text?: { body: string } }>;
  return all.filter((m) => m.to === `+${phone}`).map((m) => m.text?.body ?? '');
}

/** A customer writes. Signed as Meta signs it. */
export async function customerWrites(numberId: string, phone: string, text: string): Promise<void> {
  const body = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{ id: '1', changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: numberId }, contacts: [{ wa_id: phone, profile: { name: 'Nadia' } }],
      messages: [{ id: `wamid.${randomUUID()}`, from: phone, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
    } }] }],
  });
  const signature = `sha256=${createHmac('sha256', OUTSIDE_ENV.WHATSAPP_APP_SECRET).update(body).digest('hex')}`;
  const response = await fetch(`http://127.0.0.1:${API_PORT}/webhooks/whatsapp`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature }, body,
  });
  expect(response.status).toBe(200);
}
