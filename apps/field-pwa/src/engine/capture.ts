/**
 * Everything the worker does. Each action is stored on the phone before the screen moves on,
 * and waits there until the server confirms it.
 */
import type { JobScope } from '@core-field/shared-types';
import {
  type AttachmentKind, MAX_REVIEW_OPERATIONS, MAX_UPLOAD_BYTES, type ReviewReason,
} from '@core-field/validation';
import { sha256 } from './crypto.js';
import {
  type Answers, FINISHED, type JobView, mergeAnswers, movesFrom, signatureOf, viewJob, windowExpired,
} from './rules.js';
import type { Changes, Store } from './store.js';
import { type Hold, LocalError, type Op, type OpOf, type Payloads, type Profile } from './types.js';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Handed to the network and not refused, so the server may already have it. */
export const maybeSent = (op: Op) => op.body !== null && op.state !== 'conflict';

/** Ready to be sent again as a new request, after the server refused the last one. */
export function requeued<T extends Op>(op: T): T {
  return { ...op, state: 'queued', key: crypto.randomUUID(), body: null, registered: false, attempts: 0, nextAttemptAt: 0, error: null };
}

function heldPayload(op: Exclude<Op, { type: 'stock_use' }>): Record<string, unknown> | null {
  const capturedAt = op.capturedAt;
  switch (op.type) {
    case 'transition': {
      const { toStatusId, reason } = op.payload;
      return { toStatusId, ...(reason ? { reason } : {}), occurredAt: capturedAt };
    }
    case 'answers': {
      const { base, mine } = op.payload;
      const answers = Object.fromEntries(Object.entries(mine).filter(([k, v]) => v !== undefined && !same(v, base[k])));
      return Object.keys(answers).length ? { answers } : null;
    }
    case 'extra_work': return { ...op.payload };
    default: return { ...op.payload, capturedAt };
  }
}

/** Turns the waiting work of a job into parcels for a supervisor. Used parts stay and go out on their own. */
export function holdWork(jobId: string, all: Op[], reason: ReviewReason): Changes {
  const ops = all.filter((op) => op.type !== 'stock_use');
  const operations = ops.flatMap((op) => {
    const payload = heldPayload(op);
    return payload ? [{ id: op.id, type: op.type, capturedAt: op.capturedAt, payload }] : [];
  });
  const holds: Hold[] = [];
  for (let i = 0; i < operations.length; i += MAX_REVIEW_OPERATIONS) {
    const part = operations.slice(i, i + MAX_REVIEW_OPERATIONS);
    const id = crypto.randomUUID();
    holds.push({
      id, jobId, reason, key: id, submitted: false, attempts: 0, nextAttemptAt: 0, error: null,
      body: { id, jobId, reason, operations: part },
      files: part.filter((o) => o.type === 'attachment').map((o) => {
        const { id: file, mimeType } = o.payload as Payloads['attachment'];
        return { id: file, mimeType };
      }),
    });
  }
  return { holds, remove: { ops: ops.map((op) => op.id) } };
}

export interface Photo {
  kind: Exclude<AttachmentKind, 'signature'>;
  fieldKey?: string;
  bytes: ArrayBuffer;
  mimeType: string;
}

export interface Signature {
  bytes: ArrayBuffer;
  signerName: string;
  /** What was on the screen when the customer signed. */
  shown: { version: number; scope: JobScope };
}

interface Context {
  view: JobView;
  profile: Profile;
}

export class Capture {
  constructor(private readonly store: Store, private readonly now: () => number = Date.now) {}

  /** Reads the job, decides, and stores the result, with nothing else in between. */
  private edit<T>(
    jobId: string, decide: (context: Context) => Promise<{ changes: Changes; result: T }>,
  ): Promise<T> {
    return this.store.exclusive(async () => {
      const [meta, profile, job, ops, catalog] = await Promise.all([
        this.store.meta(), this.store.profile(), this.store.job(jobId), this.store.ops(jobId), this.store.catalog(),
      ]);
      if (meta.session === 'device_revoked' || meta.session === 'account_disabled') throw new LocalError('SESSION_BLOCKED');
      if (windowExpired(meta, this.now())) throw new LocalError('WINDOW_EXPIRED');
      if (!job || !profile) throw new LocalError('JOB_GONE');
      const { changes, result } = await decide({ view: viewJob(job, ops, catalog), profile });
      await this.store.write({ ...changes, meta: { highWater: Math.max(meta.highWater, this.now()) } });
      return result;
    });
  }

  private make<T extends Op['type']>(view: JobView, type: T, payload: Payloads[T], extra: Partial<Op> = {}): OpOf<T> {
    const id = crypto.randomUUID();
    return {
      id, key: id, jobId: view.job.id, seq: (view.ops.at(-1)?.seq ?? 0) + 1, type, payload,
      capturedAt: new Date(this.now()).toISOString(), state: 'queued', body: null, attempts: 0,
      nextAttemptAt: 0, error: null, ...extra,
    } as unknown as OpOf<T>;
  }

  private assertEditable(view: JobView): void {
    if (view.gone) throw new LocalError('JOB_GONE');
    // Finished on this phone counts too: changes would arrive after the completion.
    if (FINISHED.has(view.status.category)) throw new LocalError(view.completionWaiting ? 'COMPLETION_WAITING' : 'JOB_FINISHED');
  }

  /** Stored at every change, so closing the app loses nothing. It is sent once it is saved. */
  answer(jobId: string, key: string, value: unknown): Promise<void> {
    return this.edit(jobId, async ({ view }) => {
      this.assertEditable(view);
      const last = view.ops.filter((op): op is OpOf<'answers'> => op.type === 'answers').at(-1);
      if (last?.state === 'conflict') throw new LocalError('RESOLVE_FIRST');
      const open = last && !maybeSent(last) ? last : null;
      const mine: Answers = { ...(open ? open.payload.mine : view.answers) };
      if (value === undefined || value === '') delete mine[key];
      else mine[key] = value;
      const base = open ? open.payload.base : view.answers;
      if (open && same(sorted(mine), sorted(base))) return { changes: { remove: { ops: [open.id] } }, result: undefined };
      const op: Op = open
        ? { ...open, payload: { base, mine }, state: 'local' }
        : this.make(view, 'answers', { base, mine }, { state: 'local' });
      return { changes: { ops: [op] }, result: undefined };
    });
  }

  saveAnswers(jobId: string): Promise<void> {
    return this.edit(jobId, async ({ view }) => ({ changes: { ops: readyDrafts(view) }, result: undefined }));
  }

  move(jobId: string, toStatusId: string, reason?: string): Promise<void> {
    return this.edit(jobId, async ({ view, profile }) => {
      this.assertEditable(view);
      const move = movesFrom(view, profile).find((m) => m.toStatusId === toStatusId);
      if (!move) throw new LocalError('MOVE_NOT_ALLOWED');
      if (move.missing.length) throw new LocalError('REQUIREMENTS_MISSING', { missing: move.missing });
      if (move.requiresReason && !reason?.trim()) throw new LocalError('REQUIREMENTS_MISSING', { missing: ['reason'] });
      const op = this.make(view, 'transition', {
        fromStatusId: view.status.id, toStatusId, ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      return { changes: { ops: [...readyDrafts(view), op] }, result: undefined };
    });
  }

  async addPhoto(jobId: string, photo: Photo): Promise<string> {
    if (photo.bytes.byteLength > MAX_UPLOAD_BYTES) throw new LocalError('FILE_TOO_LARGE');
    const hash = await sha256(photo.bytes);
    return this.edit(jobId, async ({ view }) => {
      this.assertEditable(view);
      const twice = [
        ...view.job.attachments.map((a) => ({ kind: a.kind, sha256: a.sha256 })),
        ...view.ops.flatMap((op) => (op.type === 'attachment' ? [op.payload] : [])),
      ].some((f) => f.kind === photo.kind && f.sha256 === hash);
      if (twice) throw new LocalError('DUPLICATE_PHOTO');
      const id = crypto.randomUUID();
      const op = this.make(view, 'attachment', {
        id, kind: photo.kind, mimeType: photo.mimeType, size: photo.bytes.byteLength, sha256: hash,
        ...(photo.fieldKey ? { fieldKey: photo.fieldKey } : {}),
      });
      return { changes: { ops: [op], blobs: [{ id, bytes: photo.bytes }] }, result: id };
    });
  }

  /** A new signature takes the place, and the turn, of one that is outdated or not sent yet. */
  async sign(jobId: string, signature: Signature): Promise<string> {
    const hash = await sha256(signature.bytes);
    return this.edit(jobId, async ({ view }) => {
      const current = signatureOf(view);
      const replaced = current?.op ?? null;
      // After completion only a refused signature may be given again.
      if (replaced?.state !== 'conflict') this.assertEditable(view);
      if (current && !replaced) throw new LocalError('ALREADY_SIGNED');
      if (replaced && maybeSent(replaced)) throw new LocalError('ALREADY_SENT');
      if (!same(signature.shown.scope, view.job.scope)) throw new LocalError('SCOPE_CHANGED');
      const id = crypto.randomUUID();
      const fieldKey = view.form?.fields.find((f) => f.type === 'signature')?.key;
      const op = this.make(view, 'attachment', {
        id, kind: 'signature', mimeType: 'image/png', size: signature.bytes.byteLength, sha256: hash,
        signedJobVersion: signature.shown.version, signedScope: signature.shown.scope,
        ...(signature.signerName.trim() ? { signerName: signature.signerName.trim() } : {}),
        ...(fieldKey ? { fieldKey } : {}),
      }, replaced ? { seq: replaced.seq } : {});
      return {
        changes: {
          ops: [op], blobs: [{ id, bytes: signature.bytes }],
          ...(replaced ? { remove: { ops: [replaced.id], blobs: [replaced.payload.id] } } : {}),
        },
        result: id,
      };
    });
  }

  addReading(jobId: string, reading: Omit<Payloads['reading'], 'id'>): Promise<void> {
    return this.edit(jobId, async ({ view }) => {
      this.assertEditable(view);
      return { changes: { ops: [this.make(view, 'reading', { id: crypto.randomUUID(), ...reading })] }, result: undefined };
    });
  }

  requestExtraWork(jobId: string, work: Payloads['extra_work']): Promise<void> {
    return this.edit(jobId, async ({ view }) => {
      this.assertEditable(view);
      return { changes: { ops: [this.make(view, 'extra_work', work)] }, result: undefined };
    });
  }

  /** Never refused for want of stock: the part is already fitted. The storekeeper settles a difference. */
  useStock(jobId: string, use: Payloads['stock_use']): Promise<void> {
    return this.edit(jobId, async ({ view }) => {
      this.assertEditable(view);
      if (!/^\d{1,9}(\.\d{1,3})?$/.test(use.qty) || Number(use.qty) <= 0) throw new LocalError('QUANTITY');
      return { changes: { ops: [this.make(view, 'stock_use', use)] }, result: undefined };
    });
  }

  /** The one thing a customer may still add after the work is finished. */
  survey(jobId: string, answer: Payloads['survey']): Promise<void> {
    return this.edit(jobId, async ({ view }) => {
      if (view.gone) throw new LocalError('JOB_GONE');
      if (view.job.surveyed || view.ops.some((op) => op.type === 'survey')) throw new LocalError('SURVEY_EXISTS');
      return { changes: { ops: [this.make(view, 'survey', answer)] }, result: undefined };
    });
  }

  /** Undoes what the server cannot have, or has refused. Later status changes go with it. */
  takeBack(opId: string): Promise<void> {
    return this.change(opId, (op, ops) => {
      if (maybeSent(op)) throw new LocalError('ALREADY_SENT');
      const completing = ops.some((x) => x.type === 'transition' && x.seq > op.seq);
      if (op.type !== 'transition' && op.state !== 'conflict' && op.type !== 'survey' && completing) {
        throw new LocalError('COMPLETION_WAITING');
      }
      const removed = op.type === 'transition' ? ops.filter((x) => x.type === 'transition' && x.seq >= op.seq) : [op];
      return {
        remove: {
          ops: removed.map((x) => x.id),
          blobs: removed.flatMap((x) => (x.type === 'attachment' ? [x.payload.id] : [])),
        },
      };
    });
  }

  retry(opId: string): Promise<void> {
    return this.change(opId, (op) => {
      if (op.state !== 'conflict') return {};
      if (op.error?.fields) throw new LocalError('RESOLVE_FIRST');
      return { ops: [requeued(op)] };
    });
  }

  /** The worker's choice for each answer that changed on both sides. */
  resolveAnswers(opId: string, choices: Record<string, 'mine' | 'theirs'>): Promise<void> {
    return this.change(opId, (op) => {
      const server = op.error?.server?.answers;
      if (op.type !== 'answers' || op.state !== 'conflict' || !server) throw new LocalError('NOTHING_TO_RESOLVE');
      const { merged, conflicts } = mergeAnswers(op.payload.base, op.payload.mine, server);
      for (const { key, mine, theirs } of conflicts) {
        const choice = choices[key];
        if (!choice) throw new LocalError('CHOICE_MISSING', { key });
        const value = choice === 'mine' ? mine : theirs;
        if (value === undefined) delete merged[key];
        else merged[key] = value;
      }
      return { ops: [{ ...requeued(op), payload: { base: server, mine: merged } }] };
    });
  }

  sendToSupervisor(jobId: string): Promise<void> {
    return this.store.exclusive(async () => {
      const ops = await this.store.ops(jobId);
      const refused = ops.find((op) => op.state === 'conflict');
      if (ops.some(maybeSent)) throw new LocalError('ALREADY_SENT');
      const outdated = refused?.error?.code === 'SIGNATURE_OUTDATED' || refused?.error?.code === 'SIGNATURE_SUPERSEDED';
      await this.store.write(holdWork(jobId, ops, outdated ? 'signature_outdated' : 'worker_request'));
    });
  }

  dismissChanges(jobId: string): Promise<void> {
    return this.store.exclusive(async () => {
      const job = await this.store.job(jobId);
      if (job) await this.store.write({ jobs: [{ ...job, changed: [] }] });
    });
  }

  private change(opId: string, decide: (op: Op, ops: Op[]) => Changes): Promise<void> {
    return this.store.exclusive(async () => {
      const op = await this.store.op(opId);
      // Confirmed in the meantime.
      if (!op) return;
      await this.store.write(decide(op, await this.store.ops(op.jobId)));
    });
  }
}

const sorted = (answers: Answers) => Object.entries(answers).sort(([a], [b]) => (a < b ? -1 : 1));

const readyDrafts = (view: JobView): Op[] =>
  view.ops.filter((op) => op.state === 'local').map((op) => ({ ...op, state: 'queued' as const }));
