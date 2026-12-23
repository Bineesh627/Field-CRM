/** What the phone keeps. Everything marked "sealed" is encrypted before it reaches storage. */
import type { Permission, PermissionScopes, SyncJob, SyncSnapshot } from '@core-field/shared-types';
import type { AttachmentKind, OperationType, ReviewReason } from '@core-field/validation';

/**
 * local      captured, not ready to send (a checklist still being filled in)
 * queued     waiting its turn
 * uploading  handed to the network; the answer is not known yet
 * conflict   needs the worker's choice
 * An acknowledged operation is removed in the same transaction that updates the job.
 */
export type OpState = 'local' | 'queued' | 'uploading' | 'conflict';

export interface Payloads {
  transition: { fromStatusId: string; toStatusId: string; reason?: string };
  /** The whole checklist as the worker left it, and as the server had it when they started. */
  answers: { base: Record<string, unknown>; mine: Record<string, unknown> };
  attachment: {
    id: string; kind: AttachmentKind; fieldKey?: string; mimeType: string; size: number; sha256: string;
    signedJobVersion?: number; signedScope?: SyncJob['scope']; signerName?: string;
  };
  reading: { id: string; name: string; value: number; unit?: string };
  extra_work: { description: string; amount: string };
  survey: { rating: number; comment?: string };
  /** The names are for this phone's screens only. */
  stock_use: { itemId: string; locationId: string; qty: string; note?: string; sku: string; name: string; unit: string };
}

/** Stock use never goes to a supervisor: the server takes it late, or holds it for the storekeeper. */
export type LocalOperation = OperationType | 'stock_use';

export interface FieldConflict {
  key: string;
  mine: unknown;
  theirs: unknown;
}

export interface OpError {
  code: string;
  message: string;
  /** Checklist answers changed on both sides. */
  fields?: FieldConflict[];
  /** What the server had when it refused, kept for the choice that follows. */
  server?: { answers?: Record<string, unknown>; version?: number; status?: string };
  missing?: string[];
}

interface OpBase<T extends LocalOperation> {
  /** Made once on the phone and never changed. */
  id: string;
  jobId: string;
  seq: number;
  type: T;
  payload: Payloads[T];
  /** By the phone's clock. */
  capturedAt: string;
  state: OpState;
  /** The Idempotency-Key. Equal to the ID until a merge or rebase makes a different request. */
  key: string;
  /** Fixed when first sent, so every retry is the same request (ADR-022). */
  body: Record<string, unknown> | null;
  /** An attachment the server has already been told about. */
  registered?: boolean;
  attempts: number;
  nextAttemptAt: number;
  error: OpError | null;
}

export type Op = { [T in LocalOperation]: OpBase<T> }[LocalOperation];
export type OpOf<T extends LocalOperation> = Extract<Op, { type: T }>;

export interface LocalJob {
  id: string;
  /** Exactly what the server last confirmed. Waiting work is never written into it. */
  server: SyncJob;
  /** No longer assigned here; kept only while work waits. */
  gone: boolean;
  /** What the office changed since the worker last looked. */
  changed: string[];
  /** Customer and site details were removed after the offline period or a revocation. */
  stripped?: boolean;
}

/** Work on its way to a supervisor. */
export interface Hold {
  id: string;
  jobId: string;
  key: string;
  reason: ReviewReason;
  body: Record<string, unknown>;
  submitted: boolean;
  /** Files not uploaded yet. */
  files: Array<{ id: string; mimeType: string }>;
  attempts: number;
  nextAttemptAt: number;
  error: OpError | null;
}

export type SessionState = 'ok' | 'sign_in' | 'device_revoked' | 'account_disabled';

export interface SyncMeta {
  session: SessionState;
  /** The session this device was registered for. */
  registeredSession: string | null;
  lastSyncAt: number | null;
  /** The latest time ever seen, so turning the clock back does not extend the window. */
  highWater: number;
  windowDays: number;
  truncated: boolean;
  /** Phone clock minus server clock, as last measured. */
  clockSkewMs: number;
}

export interface Profile {
  tenantId: string;
  userId: string;
  name: string;
  company: string;
  timezone: string;
  currency: string;
  currencyDecimals: number;
  permissions: PermissionScopes;
}

export type Catalog = Pick<SyncSnapshot, 'workflows' | 'forms' | 'reviews' | 'van'>;

export const can = (profile: Profile, permission: Permission) => Boolean(profile.permissions[permission]);

/** A refusal the screen explains in the worker's language. */
export class LocalError extends Error {
  constructor(readonly code: string, readonly details: Record<string, unknown> = {}) {
    super(code);
  }
}
