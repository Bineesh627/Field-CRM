/** What the rest of the module needs from a WhatsApp provider. Meta's Cloud API is the one built (PO-30). */
export interface Credentials {
  numberId: string;
  businessAccountId: string;
  token: string;
}

export interface OutboundMessage {
  /** Our own ID. Meta repeats it in every delivery report, even if its first answer was lost. */
  id: string;
  to: { phone: string } | { userId: string };
  text?: string;
  template?: { name: string; language: string; parameters: Array<{ name: string | null; value: string }> };
}

export interface ProviderTemplate {
  name: string;
  language: string;
  category: string;
  body: string;
  parameters: string[];
  named: boolean;
  status: string;
  usable: boolean;
}

/**
 * - `retry`: Meta said no for now, so nothing was sent.
 * - `credentials`: the same, until the company mends its token or permissions.
 * - `permanent`: Meta said no for good.
 * - `unknown`: no answer. It may have been sent, so it is never sent again by itself.
 */
export type FailureKind = 'retry' | 'credentials' | 'permanent' | 'unknown';

export class ProviderError extends Error {
  constructor(readonly kind: FailureKind, readonly code: string, message: string) {
    super(message);
  }
}

export interface WhatsAppProvider {
  /** Proves that the token may use the number, and has Meta send its events here. */
  verify(credentials: Credentials): Promise<{ displayNumber: string | null; verifiedName: string | null }>;
  templates(credentials: Credentials): Promise<ProviderTemplate[]>;
  /** Returns Meta's ID for the message. */
  send(credentials: Credentials, message: OutboundMessage): Promise<string>;
}

export const WHATSAPP_PROVIDER = Symbol('WHATSAPP_PROVIDER');
