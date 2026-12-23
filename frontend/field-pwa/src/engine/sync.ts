/**
 * Sends waiting work and then fetches the current state. Runs in the page and in the service
 * worker; a lock lets only one run at a time per person.
 */
import type { SyncJob, SyncSnapshot } from '@core-field/shared-types';
import { type Api, ApiFailure, NoAnswer, SessionEnded } from './api.js';
import { holdWork, requeued } from './capture.js';
import { withLock } from './locks.js';
import { FINISHED, mergeAnswers, officeChanges, windowExpired } from './rules.js';
import type { Changes, Store } from './store.js';
import type { Hold, LocalJob, Op, OpError, OpOf } from './types.js';

/** ok: everything was tried. offline: no answer. session: sign-in needed. failed: server trouble. */
export type Outcome = 'ok' | 'offline' | 'session' | 'failed';

export interface EngineOptions {
  now?: () => number;
  random?: () => number;
  device?: { label?: string; platform?: string };
}

const BASE_DELAY = 2_000;
const MAX_DELAY = 5 * 60_000;
/** Checksum failures before the worker is asked. */
const MAX_REJECTED_UPLOADS = 5;
const MAX_REBASES = 3;

/** Refusals that say: this job is no longer yours to change. A person decides (ADR-023). */
const HELD = new Set(['NOT_FOUND', 'JOB_CANCELLED', 'JOB_FINISHED']);
/** Refusals that say nothing about the request itself. */
const TRANSIENT = new Set(['CONCURRENT_UPDATE', 'CONFLICT']);

type Step = 'next' | 'stop';

export class SyncEngine {
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly store: Store, private readonly api: Api, private readonly options: EngineOptions = {}) {
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
    api.bindTo(store.account);
  }

  /** `force` tries work whose waiting time is not over, for "Sync now" and a restored connection. */
  run({ force = false } = {}): Promise<Outcome> {
    return withLock(`${this.store.account.name}:sync`, async () => {
      try {
        await this.connect();
        await this.push(force);
        try {
          await this.pull();
        } catch (error) {
          if (!(error instanceof ApiFailure) || error.code !== 'DEVICE_NOT_REGISTERED') throw error;
          await this.store.write({ meta: { registeredSession: null } });
          await this.connect();
          await this.pull();
        }
        return 'ok';
      } catch (error) {
        if (error instanceof NoAnswer) return 'offline';
        if (error instanceof ApiFailure) return 'failed';
        if (!(error instanceof SessionEnded)) throw error;
        await this.store.write({ meta: { session: error.code } });
        if (error.code !== 'sign_in') await this.purge();
        return 'session';
      }
    });
  }

  /** Makes sure that the session belongs to this device before anything is sent. */
  private async connect(): Promise<void> {
    const claims = await this.api.identity();
    const meta = await this.store.meta();
    if (meta.registeredSession !== claims.sessionId) {
      await this.api.call('POST', '/api/v1/devices', { body: this.options.device ?? {} });
    }
    await this.store.write({ meta: { session: 'ok', registeredSession: claims.sessionId } });
  }

  /* Sending */

  private async push(force: boolean): Promise<void> {
    const waiting = (await this.store.ops()).filter((op) => op.state !== 'local');
    // Jobs are independent of each other; the actions of one job go in order.
    for (const jobId of new Set(waiting.map((op) => op.jobId))) await this.pushJob(jobId, force);
    for (const hold of await this.store.holds()) await this.pushHold(hold.id, force);
  }

  private async pushJob(jobId: string, force: boolean): Promise<void> {
    let rebases = 0;
    for (;;) {
      const op = (await this.store.ops(jobId)).find((x) => x.state !== 'local');
      if (!op || op.state === 'conflict' || (!force && op.nextAttemptAt > this.now())) return;
      const ready = await this.freeze(op.id);
      if (!ready) continue;
      let step: Step;
      try {
        await this.send(ready);
        step = 'next';
      } catch (error) {
        step = await this.refused(ready, error, rebases++ >= MAX_REBASES);
      }
      if (step === 'stop') return;
    }
  }

  /** Fixes the request before it leaves, so that a retry after a crash is the same request. */
  private freeze(opId: string): Promise<Op | null> {
    return this.store.exclusive(async () => {
      const op = await this.store.op(opId);
      // Taken back since, or a draft again.
      if (!op || op.state === 'local' || op.state === 'conflict') return null;
      if (op.body) {
        const again: Op = { ...op, state: 'uploading' };
        await this.store.write({ ops: [again] });
        return again;
      }
      const job = (await this.store.job(op.jobId))!.server;
      const made = this.request(op, job);
      if ('error' in made) {
        await this.store.write({ ops: [{ ...op, state: 'conflict', error: made.error }] });
        return null;
      }
      const frozen: Op = { ...op, state: 'uploading', body: made.body };
      await this.store.write({ ops: [frozen] });
      return frozen;
    });
  }

  private request(op: Op, job: SyncJob): { body: Record<string, unknown> } | { error: OpError } {
    const capturedAt = op.capturedAt;
    switch (op.type) {
      case 'transition': {
        const { toStatusId, reason } = op.payload;
        return { body: { version: job.version, toStatusId, ...(reason ? { reason } : {}), occurredAt: capturedAt } };
      }
      case 'answers': {
        const { merged, conflicts } = mergeAnswers(op.payload.base, op.payload.mine, job.answers);
        if (conflicts.length) return { error: bothChanged(conflicts, job) };
        return { body: { version: job.answersVersion, answers: merged } };
      }
      case 'extra_work': return { body: { ...op.payload } };
      case 'stock_use': {
        const { itemId, locationId, qty, note } = op.payload;
        return { body: { itemId, locationId, jobId: op.jobId, qty, ...(note ? { note } : {}), offlineId: op.id, usedAt: capturedAt } };
      }
      default: return { body: { ...op.payload, capturedAt } };
    }
  }

  private async send(op: Op): Promise<void> {
    const job = `/api/v1/jobs/${op.jobId}`;
    const call = { body: op.body, key: op.key };
    switch (op.type) {
      case 'transition': {
        const result = await this.api.call<{ version: number; status: SyncJob['status'] }>('POST', `${job}/transitions`, call);
        // A replayed answer can be older than what a later fetch brought.
        return this.confirm(op, (s) => (result.version >= s.version ? { ...s, version: result.version, status: result.status } : s));
      }
      case 'answers': {
        const result = await this.api.call<{ version: number; answers: Record<string, unknown> }>('PUT', `${job}/form-response`, call);
        return this.confirm(op, (s) =>
          (result.version >= s.answersVersion ? { ...s, answers: result.answers, answersVersion: result.version } : s));
      }
      case 'attachment': return this.sendFile(op, job);
      case 'reading': {
        const reading = await this.api.call<SyncJob['readings'][number]>('POST', `${job}/readings`, call);
        return this.confirm(op, (s) => ({ ...s, readings: [...s.readings.filter((r) => r.id !== reading.id), reading] }));
      }
      case 'extra_work': {
        const { id, description, amount, status } =
          await this.api.call<SyncJob['extraWork'][number]>('POST', `${job}/extra-work`, call);
        return this.confirm(op, (s) =>
          ({ ...s, extraWork: [...s.extraWork.filter((e) => e.id !== id), { id, description, amount, status }] }));
      }
      case 'stock_use': {
        const { sku, name, unit, qty } = op.payload;
        const { held } = await this.api.call<{ held: boolean }>('POST', '/api/v1/stock/use', call);
        return this.confirm(op, (s) =>
          ({ ...s, partsUsed: [...(s.partsUsed ?? []).filter((p) => p.id !== op.id), { id: op.id, sku, name, unit, qty, held }] }));
      }
      case 'survey':
        await this.api.call('POST', `${job}/survey`, call);
        return this.confirm(op, (s) => ({ ...s, surveyed: true }));
    }
  }

  /** Declared first, then uploaded. The phone's copy goes only when the server says "stored". */
  private async sendFile(op: OpOf<'attachment'>, job: string): Promise<void> {
    const file = op.payload;
    let stored = false;
    if (!op.registered) {
      const declared = await this.api.call<{ state: string }>('POST', `${job}/attachments`, { body: op.body, key: op.key });
      stored = declared.state === 'stored';
      await this.store.exclusive(async () => {
        const current = await this.store.op(op.id);
        if (current) await this.store.write({ ops: [{ ...current, registered: true }] });
      });
    }
    if (!stored) {
      const data = await this.store.blob(file.id).catch(() => null);
      if (!data) throw new ApiFailure(0, 'FILE_LOST', 'The file could not be read from this phone.');
      const answer = await this.api.call<{ state: string }>('PUT', `/api/v1/attachments/${file.id}/content`,
        { bytes: { data, type: file.mimeType } });
      if (answer.state !== 'stored') throw new NoAnswer('the upload was not confirmed');
    }
    await this.confirm(op, (s) => ({
      ...s,
      attachments: [...s.attachments.filter((a) => a.id !== file.id), {
        id: file.id, kind: file.kind, fieldKey: file.fieldKey ?? null, sha256: file.sha256, state: 'stored', capturedAt: op.capturedAt,
      }],
    }), [file.id]);
  }

  /** The operation leaves the phone in the same step that records its result. */
  private confirm(op: Op, apply: (server: SyncJob) => SyncJob, blobs: string[] = []): Promise<void> {
    return this.store.exclusive(async () => {
      const job = await this.store.job(op.jobId);
      await this.store.write({
        ...(job ? { jobs: [{ ...job, server: apply(job.server) }] } : {}),
        remove: { ops: [op.id], blobs },
      });
    });
  }

  /* Refusals */

  private async refused(op: Op, error: unknown, rebasedEnough: boolean): Promise<Step> {
    if (error instanceof NoAnswer || error instanceof SessionEnded) {
      // The server may or may not have it: the same request and key go out again.
      await this.later(op.id, null);
      throw error;
    }
    if (!(error instanceof ApiFailure)) throw error;
    const { code, status } = error;
    if (status >= 500 || status === 429 || TRANSIENT.has(code)
      || (code === 'UPLOAD_REJECTED' && op.attempts + 1 < MAX_REJECTED_UPLOADS)) {
      await this.later(op.id, error.retryAfter);
      return 'stop';
    }
    if (HELD.has(code) && op.type !== 'stock_use') return this.hold(op.jobId);
    const stale = (code === 'JOB_VERSION_CONFLICT' && op.type === 'transition') || (code === 'VERSION_CONFLICT' && op.type === 'answers');
    if (stale) {
      if (rebasedEnough) {
        await this.later(op.id, null);
        return 'stop';
      }
      try {
        return op.type === 'transition' ? await this.rebaseMove(op) : await this.mergeChecklist(op);
      } catch (again) {
        // Looking at the current state failed. The refused request may safely go out again.
        return this.refused(op, again, true);
      }
    }
    const missing = error.details['missing'] as string[] | undefined;
    await this.update(op.id, (current) => ({
      ops: [{ ...current, state: 'conflict', error: { code, message: error.message, ...(missing ? { missing } : {}) } }],
    }));
    return 'stop';
  }

  /** The job moved on. The same step is still right if the job stands where the worker left it. */
  private async rebaseMove(op: OpOf<'transition'>): Promise<Step> {
    const now = await this.api.call<{ version: number; status: SyncJob['status'] }>('GET', `/api/v1/jobs/${op.jobId}`);
    const { fromStatusId, toStatusId } = op.payload;
    if (now.status.id !== toStatusId && FINISHED.has(now.status.category)) return this.hold(op.jobId);
    return this.store.exclusive(async () => {
      const job = await this.store.job(op.jobId);
      const jobs = job ? [{ ...job, server: { ...job.server, version: now.version, status: now.status } }] : [];
      if (now.status.id === toStatusId) {
        await this.store.write({ jobs, remove: { ops: [op.id] } });
        return 'next';
      }
      if (now.status.id === fromStatusId) {
        await this.store.write({ jobs, ops: [requeued(op)] });
        return 'next';
      }
      await this.store.write({
        jobs,
        ops: [{ ...op, state: 'conflict', error: { code: 'STATUS_CHANGED', message: '', server: { status: now.status.label } } }],
      });
      return 'stop';
    });
  }

  private async mergeChecklist(op: OpOf<'answers'>): Promise<Step> {
    const now = await this.api.call<{ answers: Record<string, unknown>; version: number }>('GET', `/api/v1/jobs/${op.jobId}/form-response`);
    return this.store.exclusive(async () => {
      const job = (await this.store.job(op.jobId))!;
      const server = { ...job.server, answers: now.answers, answersVersion: now.version };
      const jobs = [{ ...job, server }];
      const { merged, conflicts } = mergeAnswers(op.payload.base, op.payload.mine, now.answers);
      if (conflicts.length) {
        await this.store.write({ jobs, ops: [{ ...op, state: 'conflict', error: bothChanged(conflicts, server) }] });
        return 'stop';
      }
      await this.store.write({ jobs, ops: [{ ...requeued(op), payload: { base: now.answers, mine: merged } }] });
      return 'next';
    });
  }

  private async hold(jobId: string): Promise<Step> {
    await this.store.exclusive(async () => {
      // Drafts too: nothing that was captured is dropped.
      await this.store.write(holdWork(jobId, await this.store.ops(jobId), 'worker_request'));
    });
    // Used parts may still wait behind it.
    return 'next';
  }

  /** Waits longer each time, with a random part so that phones do not all return at once. */
  private delay(attempts: number, retryAfter: number | null): number {
    const backoff = Math.min(MAX_DELAY, BASE_DELAY * 2 ** Math.min(attempts, 10)) * (0.5 + this.random() / 2);
    return this.now() + Math.max(backoff, (retryAfter ?? 0) * 1000);
  }

  private later(opId: string, retryAfter: number | null): Promise<void> {
    return this.update(opId, (op) => ({
      ops: [{ ...op, state: 'queued', attempts: op.attempts + 1, nextAttemptAt: this.delay(op.attempts, retryAfter) }],
    }));
  }

  private update(opId: string, change: (op: Op) => Changes): Promise<void> {
    return this.store.exclusive(async () => {
      const op = await this.store.op(opId);
      if (op) await this.store.write(change(op));
    });
  }

  /* Work for a supervisor */

  private async pushHold(id: string, force: boolean): Promise<void> {
    let hold = (await this.store.hold(id))!;
    if (!force && hold.nextAttemptAt > this.now()) return;
    const save = async (change: Partial<Hold>, blobs: string[] = []) => {
      hold = { ...hold, ...change };
      await this.store.write({ holds: [hold], remove: { blobs } });
    };
    try {
      if (!hold.submitted) {
        await this.api.call('POST', '/api/v1/sync/reviews', { body: hold.body, key: hold.key });
        await save({ submitted: true, error: null });
      }
      for (const file of hold.files) {
        const data = await this.store.blob(file.id).catch(() => null);
        if (!data) throw new ApiFailure(0, 'FILE_LOST', 'The file could not be read from this phone.');
        await this.api.call('PUT', `/api/v1/sync/reviews/${id}/files/${file.id}`, { bytes: { data, type: file.mimeType } });
        await save({ files: hold.files.filter((f) => f.id !== file.id) }, [file.id]);
      }
      await this.store.write({ remove: { holds: [id] } });
    } catch (error) {
      const known = error instanceof ApiFailure ? error : null;
      const quiet = !known || known.status >= 500 || known.status === 429;
      await save({
        attempts: hold.attempts + 1, nextAttemptAt: this.delay(hold.attempts, known?.retryAfter ?? null),
        error: quiet ? null : { code: known.code, message: known.message },
      });
      if (!known) throw error;
    }
  }

  /* Fetching */

  private async pull(): Promise<void> {
    const snapshot = await this.api.call<SyncSnapshot>('GET', '/api/v1/sync/bootstrap');
    await this.store.exclusive(async () => {
      const [before, ops, holds, catalog] = await Promise.all([
        this.store.jobs(), this.store.ops(), this.store.holds(), this.store.catalog(),
      ]);
      const waiting = new Set([...ops, ...holds].map((x) => x.jobId));
      const jobs: LocalJob[] = snapshot.jobs.map((server) => {
        const old = before.find((j) => j.id === server.id);
        const news = old && !old.stripped && !FINISHED.has(server.status.category) ? officeChanges(old.server, server) : [];
        const changed = FINISHED.has(server.status.category) ? [] : [...new Set([...(old?.changed ?? []), ...news])];
        return { id: server.id, server, gone: false, changed };
      });
      const absent = before.filter((j) => !snapshot.jobs.some((s) => s.id === j.id));
      const kept = absent.filter((j) => waiting.has(j.id)).map((j) => ({ ...j, gone: true }));
      const now = this.now();
      // Forms and workflows stay for as long as a job on the phone needs them.
      const needed = <T extends { id: string }>(fresh: T[], old: T[], used: (job: SyncJob) => string | null) =>
        [...fresh, ...old.filter((x) => !fresh.some((f) => f.id === x.id) && kept.some((j) => used(j.server) === x.id))];
      await this.store.write({
        jobs: [...jobs, ...kept],
        remove: { jobs: absent.filter((j) => !waiting.has(j.id)).map((j) => j.id) },
        catalog: {
          workflows: needed(snapshot.workflows, catalog.workflows, (j) => j.workflowId),
          forms: needed(snapshot.forms, catalog.forms, (j) => j.formTemplateId),
          reviews: snapshot.reviews,
          van: snapshot.van ?? null,
        },
        meta: {
          lastSyncAt: now, highWater: now, windowDays: snapshot.offlineWindowDays, truncated: snapshot.truncated,
          clockSkewMs: now - Date.parse(snapshot.serverTime),
        },
      });
    });
  }

  /** Removes job and customer details from the phone. Work that is not sent yet always stays. */
  async purge(): Promise<void> {
    await this.store.exclusive(async () => {
      const waiting = new Set([...(await this.store.ops()), ...(await this.store.holds())].map((x) => x.jobId));
      const jobs = await this.store.jobs();
      await this.store.write({
        remove: { jobs: jobs.filter((j) => !waiting.has(j.id)).map((j) => j.id) },
        jobs: jobs.filter((j) => waiting.has(j.id) && !j.stripped).map((j) => ({
          ...j, stripped: true, changed: [],
          server: {
            ...j.server, description: null, customer: null, contact: null, site: null, asset: null,
            scope: { ...j.server.scope, description: null },
          },
        })),
      });
    });
  }

  /** Called when the app opens and while it runs. */
  async enforceWindow(): Promise<boolean> {
    const meta = await this.store.meta();
    const now = this.now();
    if (now > meta.highWater) await this.store.write({ meta: { highWater: now } });
    if (!windowExpired(meta, now)) return false;
    await this.purge();
    return true;
  }
}

const bothChanged = (fields: NonNullable<OpError['fields']>, server: SyncJob): OpError => ({
  code: 'BOTH_CHANGED', message: '', fields, server: { answers: server.answers, version: server.answersVersion },
});
