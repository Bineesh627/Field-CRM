/** WhatsApp and AI (Phase 7), as the API answers. */
import type {
  BotState, ChannelStatus, ConsentPurpose, ConsentSource, ConsentStatus, MessageDirection, MessageKind, MessageOrigin, MessageStatus, RequestableKind, SuggestionKind,
  SuggestionStatus, SuggestionTarget, WebhookEventStatus,
} from '@core-field/validation';

export interface WhatsAppChannel {
  id: string;
  numberId: string;
  businessAccountId: string;
  displayNumber: string | null;
  verifiedName: string | null;
  status: ChannelStatus;
  botEnabled: boolean;
  messagesPerMinute: number;
  problem: string | null;
  verifiedAt: string | null;
  version: number;
}

export interface WhatsAppSetup {
  /** Whether the operator has connected a Meta app to this installation. */
  configured: boolean;
  webhookPath: string;
  channels: WhatsAppChannel[];
}

export interface MessageTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  body: string;
  parameters: string[];
  status: string;
  usable: boolean;
  syncedAt: string;
}

export interface Conversation {
  id: string;
  phone: string | null;
  profileName: string | null;
  customerId: string | null;
  customerName: string | null;
  optedOut: boolean;
  /** Since when somebody waits for an answer from the office. */
  needsPersonSince: string | null;
  botState: BotState | null;
  lastMessage: string | null;
  lastMessageAt: string | null;
  /** Until when free text may be sent. Null when only a template may. */
  replyUntil: string | null;
}

export interface Message {
  id: string;
  contactId: string;
  direction: MessageDirection;
  origin: MessageOrigin;
  kind: MessageKind;
  body: string | null;
  templateName: string | null;
  status: MessageStatus | null;
  errorCode: string | null;
  error: string | null;
  throttled: boolean;
  sentBy: string | null;
  at: string;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  canRetry: boolean;
}

export type ConsentState = 'missing' | ConsentStatus;

export interface ConsentEntry {
  id: string;
  purpose: ConsentPurpose;
  status: ConsentStatus;
  source: ConsentSource;
  /** The number it was given for. Null for people WhatsApp names without one. */
  phone: string | null;
  obtainedAt: string;
  recordedAt: string;
  /** Null when the person did it themselves. */
  recordedBy: string | null;
  wording: string | null;
  note: string | null;
}

/** What somebody agrees to now, and the history, newest first. */
export interface WhatsAppConsents {
  contactId: string | null;
  phone: string | null;
  service: ConsentState;
  marketing: ConsentState;
  items: ConsentEntry[];
  nextCursor: string | null;
}

export interface PortalWhatsAppConsent {
  /** Whether the company uses WhatsApp at all. */
  inUse: boolean;
  /** The number on the customer's record, when it has a country code. */
  phone: string | null;
  service: ConsentState;
  marketing: ConsentState;
}

export interface WebhookEvent {
  id: string;
  kind: 'message' | 'status';
  status: WebhookEventStatus;
  attempts: number;
  lastError: string | null;
  receivedAt: string;
}

export interface AiSettings {
  enabled: boolean;
  dailyLimit: number;
  usedToday: number;
  changedBy: string | null;
  changedAt: string | null;
}

export type AiRunStatus = 'queued' | 'completed' | 'failed';

export interface AiRun {
  id: string;
  kind: RequestableKind;
  status: AiRunStatus;
  errorCode: string | null;
  suggestionId: string | null;
  createdAt: string;
}

/** Where a suggestion's statements come from. */
export interface SourceRef {
  entity: 'lead' | 'lead_activity' | 'customer' | 'job' | 'job_event' | 'asset' | 'contract' | 'message' | 'sla' | 'metric';
  id: string;
  label: string;
}

export interface SuggestionPayloads {
  lead_score: { score: number; reasons: string[] };
  lead_summary: { summary: string };
  message_draft: { body: string; language: 'en' | 'ar' };
  job_summary: { summary: string; openPoints: string[] };
  service_recommendation: { service: string; reason: string; assetId: string | null };
  follow_up: { on: string; reason: string };
  sla_risk: { target: 'response' | 'resolution'; dueAt: string; usedPercent: number };
  operational_insight: { title: string; insight: string; action: string };
}

export type Suggestion = {
  [K in SuggestionKind]: {
    id: string;
    kind: K;
    payload: SuggestionPayloads[K];
    confidence: number;
    source: 'model' | 'rules';
    model: string | null;
    promptVersion: string;
    sourceRefs: SourceRef[];
    targetEntity: SuggestionTarget;
    targetId: string;
    targetName: string | null;
    status: SuggestionStatus;
    reviewedBy: string | null;
    reviewedAt: string | null;
    reviewNote: string | null;
    result: Record<string, unknown> | null;
    expiresAt: string;
    createdAt: string;
    /** Whether the person asking may accept this one. */
    canAccept: boolean;
  };
}[SuggestionKind];
