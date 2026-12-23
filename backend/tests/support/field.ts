/** Builders for the records the Phase 2 tests work on, all made through the public API. */
import { createHash, randomUUID } from 'node:crypto';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import { expect } from 'vitest';
import type { TestApp, TestTenant } from './harness.js';

export interface Status {
  id: string;
  label: string;
  category: string;
}

export interface Setup {
  jobTypeId: string;
  workflowId: string;
  formTemplateId: string;
  status: Record<string, Status>;
}

/** A tiny but real file of each accepted type: enough bytes to be recognised. */
export const FILES = {
  'image/jpeg': Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  'image/webp': Buffer.from('RIFF\u0004\u0000\u0000\u0000WEBPVP8 ', 'latin1'),
  'application/pdf': Buffer.from('%PDF-1.4\n%%EOF\n'),
} as const;

export const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex');

/** An hour-long slot on its own day, so bookings in different tests never collide. */
export function slot(day: number, fromHour = 9, hours = 1) {
  const start = new Date(Date.UTC(2027, 0, day, fromHour));
  return { startsAt: start.toISOString(), endsAt: new Date(start.getTime() + hours * 3_600_000).toISOString() };
}

export function fieldHelpers(t: TestApp, tenant: TestTenant, token = tenant.adminToken) {
  const api = () => t.as(tenant.host, token);

  async function ok<T = Record<string, never>>(
    call: PromiseLike<{ status: number; body: unknown }>, status = 200,
  ): Promise<T> {
    const response = await call;
    expect(response.status, JSON.stringify(response.body)).toBe(status);
    return response.body as T;
  }

  /** Writes that move a job or a lead need an idempotency key. */
  const keyed = (method: 'post' | 'put' | 'patch', path: string, body: object, key: string = randomUUID()) =>
    api()[method](path).set(IDEMPOTENCY_HEADER, key).send(body);

  async function setup(): Promise<Setup> {
    const types = await ok<Array<{ id: string; name: string; workflowId: string; formTemplateId: string }>>(
      api().get('/api/v1/job-types'),
    );
    const type = types.find((x) => x.name === 'AC service')!;
    const workflow = await ok<{ statuses: Status[] }>(api().get(`/api/v1/workflows/${type.workflowId}`));
    return {
      jobTypeId: type.id,
      workflowId: type.workflowId,
      formTemplateId: type.formTemplateId,
      status: Object.fromEntries(workflow.statuses.map((s) => [s.category, s])),
    };
  }

  const customer = (body: object = {}) =>
    ok<{ id: string; version: number }>(
      api().create('/api/v1/customers').send({ name: `Customer ${randomUUID().slice(0, 8)}`, ...body }),
      201,
    );

  async function job(body: object = {}) {
    const { jobTypeId } = await setup();
    const customerId = (body as { customerId?: string }).customerId ?? (await customer()).id;
    return ok<Job>(api().create('/api/v1/jobs').send({ customerId, jobTypeId, ...body }), 201);
  }

  const getJob = (id: string) => ok<Job>(api().get(`/api/v1/jobs/${id}`));

  const move = (id: string, version: number, toStatusId: string, extra: object = {}) =>
    keyed('post', `/api/v1/jobs/${id}/transitions`, { version, toStatusId, ...extra });

  /** Registers and uploads one file, as a phone would. */
  async function attach(
    jobId: string,
    meta: { kind: string; fieldKey?: string; signedJobVersion?: number; mimeType?: keyof typeof FILES },
    body?: Buffer,
  ) {
    const mimeType = meta.mimeType ?? 'image/jpeg';
    const file = body ?? FILES[mimeType];
    const id = randomUUID();
    await ok(
      keyed('post', `/api/v1/jobs/${jobId}/attachments`, {
        ...meta, id, mimeType, size: file.length, sha256: digest(file), capturedAt: new Date().toISOString(),
      }),
      201,
    );
    await ok(api().put(`/api/v1/attachments/${id}/content`).set('Content-Type', mimeType).send(file));
    return id;
  }

  /** Walks an assigned job to "Working" and fills everything the checklist asks for. */
  async function completeForm(jobId: string): Promise<void> {
    await attach(jobId, { kind: 'before', fieldKey: 'before_photo' });
    await attach(jobId, { kind: 'after', fieldKey: 'after_photo' });
    await ok(keyed('put', `/api/v1/jobs/${jobId}/form-response`, { version: 0, answers: { work_done: 'Cleaned' } }));
    const { version } = await getJob(jobId);
    await attach(jobId, { kind: 'signature', signedJobVersion: version });
  }

  async function finish(jobId: string): Promise<Job> {
    const { status } = await setup();
    let current = await getJob(jobId);
    for (const category of ['accepted', 'en_route', 'on_site', 'in_progress']) {
      current = await ok<Job>(move(jobId, current.version, status[category]!.id));
    }
    await completeForm(jobId);
    current = await getJob(jobId);
    return ok<Job>(move(jobId, current.version, status['done']!.id));
  }

  return { api, ok, keyed, setup, customer, job, getJob, move, attach, completeForm, finish };
}

export interface Job {
  id: string;
  version: number;
  customerId: string;
  status: Status;
  formTemplateId: string;
  startsAt: string | null;
  endsAt: string | null;
  actualStartedAt: string | null;
  actualCompletedAt: string | null;
  assignments: Array<{ userId: string; startsAt: string; endsAt: string }>;
}
