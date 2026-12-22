import { randomUUID } from 'node:crypto';
import { IDEMPOTENCY_HEADER } from '@core-field/validation';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { digest, FILES, fieldHelpers, type Job } from '../support/field.js';
import { startApp, type TestApp, type TestTenant } from '../support/harness.js';

let t: TestApp;
let a: TestTenant;
let f: ReturnType<typeof fieldHelpers>;
let job: Job;

beforeAll(async () => {
  t = await startApp();
  a = await t.createTenant('files');
  f = fieldHelpers(t, a);
  job = await f.job();
});
afterAll(() => t.close());

const meta = (body: Buffer, mimeType: string, extra: object = {}) => ({
  id: randomUUID(), kind: 'before', mimeType, size: body.length, sha256: digest(body),
  capturedAt: new Date().toISOString(), ...extra,
});
const register = (data: object, jobId = job.id) => f.keyed('post', `/api/v1/jobs/${jobId}/attachments`, data);
const upload = (id: string, body: Buffer | string, type: string) =>
  f.api().put(`/api/v1/attachments/${id}/content`).set('Content-Type', type).send(body);
const download = (id: string) =>
  f.api().get(`/api/v1/attachments/${id}/content`).buffer(true).parse((response, done) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () => done(null, Buffer.concat(chunks)));
  });

describe('uploads', () => {
  it.each(Object.entries(FILES))('stores and returns %s unchanged', async (mimeType, body) => {
    const data = meta(body, mimeType);
    await f.ok(register(data), 201);
    await f.ok(f.api().get(`/api/v1/attachments/${data.id}/content`), 404);
    expect((await upload(data.id, body, mimeType)).body.state).toBe('stored');

    const file = await download(data.id);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe(mimeType);
    expect(file.headers['content-disposition']).toContain('attachment');
    expect(Buffer.compare(file.body as Buffer, body)).toBe(0);
  });

  it('refuses other types and oversized files at registration', async () => {
    const body = FILES['image/jpeg'];
    for (const change of [{ mimeType: 'text/html' }, { mimeType: 'image/svg+xml' }, { size: 10 * 1024 * 1024 + 1 }, { size: 0 }, { sha256: 'abc' }]) {
      await f.ok(register({ ...meta(body, 'image/jpeg'), ...change }), 400);
    }
  });

  it('rejects bytes that are not what was declared', async () => {
    const html = Buffer.from('<script>alert(1)</script>');
    const disguised = meta(html, 'image/jpeg');
    await f.ok(register(disguised), 201);
    expect((await upload(disguised.id, html, 'image/jpeg')).body.error).toMatchObject({ code: 'UPLOAD_REJECTED', details: { reason: 'type' } });

    const body = FILES['image/jpeg'];
    const data = meta(body, 'image/jpeg');
    await f.ok(register(data), 201);
    expect((await upload(data.id, Buffer.concat([body, body]), 'image/jpeg')).body.error.details.reason).toBe('size');
    const tampered = Buffer.from(body);
    tampered[tampered.length - 1] = 0;
    expect((await upload(data.id, tampered, 'image/jpeg')).body.error.details.reason).toBe('checksum');
    expect((await upload(data.id, body, 'image/png')).body.error.details.reason).toBe('type');
    expect((await upload(data.id, 'text', 'text/plain')).status).toBe(415);
    await f.ok(f.api().get(`/api/v1/attachments/${data.id}/content`), 404);
  });

  it('refuses a request body over the limit', async () => {
    const data = meta(FILES['image/jpeg'], 'image/jpeg');
    await f.ok(register(data), 201);
    const response = await upload(data.id, Buffer.alloc(10 * 1024 * 1024 + 1, 0xff), 'image/jpeg');
    expect(response.status).toBe(413);
  });

  it('reads file bodies only on the upload route', async () => {
    // Over the limit, so 413 here would mean that the body had been read.
    const response = await f.api().post('/api/v1/customers').set('Content-Type', 'image/png')
      .set('Connection', 'keep-alive').set(IDEMPOTENCY_HEADER, randomUUID()).send(Buffer.alloc(10 * 1024 * 1024 + 1, 200));
    expect(response.status).toBe(400);
  });

  it('treats a repeated registration and upload as the same file', async () => {
    const body = FILES['image/png'];
    const data = meta(body, 'image/png');
    await f.ok(register(data), 201);
    await f.ok(register(data), 201);
    await f.ok(upload(data.id, body, 'image/png'));
    await f.ok(upload(data.id, body, 'image/png'));
    const list = await f.ok<Array<{ id: string }>>(f.api().get(`/api/v1/jobs/${job.id}/attachments`));
    expect(list.filter((x) => x.id === data.id)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('tenants/');

    const reused = await register({ ...data, sha256: digest(FILES['image/jpeg']) });
    expect(reused.body.error.code).toBe('ATTACHMENT_ID_REUSED');
  });

  it('takes a signature only for the version the customer saw, once', async () => {
    const signed = await f.job();
    const body = FILES['image/png'];
    const signature = (version: number) =>
      meta(body, 'image/png', { kind: 'signature', signedJobVersion: version });

    expect((await register(signature(signed.version + 1), signed.id)).body.error.code).toBe('JOB_VERSION_CONFLICT');
    await f.ok(register({ ...signature(signed.version), mimeType: 'application/pdf' }, signed.id), 400);
    await f.attach(signed.id, { kind: 'signature', signedJobVersion: signed.version, mimeType: 'image/png' });
    const current = await f.getJob(signed.id);
    expect((await register(signature(current.version), signed.id)).body.error.code).toBe('SIGNATURE_EXISTS');
  });

  describe('a signature after the job changes', () => {
    const edit = (current: Job, changes: object) =>
      f.ok<Job>(f.keyed('patch', `/api/v1/jobs/${current.id}`, { version: current.version, ...changes }));
    const sign = async (current: Job) =>
      f.attach(current.id, { kind: 'signature', signedJobVersion: current.version, mimeType: 'image/png' });
    const superseded = async (jobId: string, id: string) =>
      (await f.ok<Array<{ id: string; superseded: boolean }>>(f.api().get(`/api/v1/jobs/${jobId}/attachments`)))
        .find((x) => x.id === id)!.superseded;

    it('ends when the description, asset or job type changes, and can be given again', async () => {
      let current = await f.job({ description: 'Service one unit' });
      const asset = await f.ok<{ id: string }>(
        f.api().create('/api/v1/assets').send({ customerId: current.customerId, name: 'Split unit' }), 201,
      );
      const { workflowId, formTemplateId } = await f.setup();
      const type = await f.ok<{ id: string }>(
        f.api().create('/api/v1/job-types').send({ name: 'Deep clean', workflowId, formTemplateId }), 201,
      );
      for (const change of [{ description: 'Service two units' }, { assetId: asset.id }, { jobTypeId: type.id }]) {
        const id = await sign(current);
        current = await edit(current, change);
        expect(await superseded(current.id, id), JSON.stringify(change)).toBe(true);
      }
      await sign(current);
    });

    it('stays valid when the price and scope are the same', async () => {
      let current = await f.job({ description: 'Service one unit' });
      const id = await sign(current);
      current = await edit(current, { priority: 'high', startsAt: '2027-11-01T09:00:00Z', endsAt: '2027-11-01T10:00:00Z' });
      current = await edit(current, { description: 'Service one unit' });
      const asked = await f.ok<{ id: string; version: number }>(
        f.keyed('post', `/api/v1/jobs/${current.id}/extra-work`, { description: 'Capacitor', amount: '90.00' }), 201,
      );
      await f.ok(f.keyed('post', `/api/v1/extra-work/${asked.id}/reject`, { version: asked.version }));
      expect(await superseded(current.id, id)).toBe(false);
    });

    it('ends when extra work is approved, and the old version can no longer be signed', async () => {
      const current = await f.job();
      const id = await sign(current);
      const asked = await f.ok<{ id: string; version: number }>(
        f.keyed('post', `/api/v1/jobs/${current.id}/extra-work`, { description: 'Capacitor', amount: '90.00' }), 201,
      );
      expect(await superseded(current.id, id)).toBe(false);
      await f.ok(f.keyed('post', `/api/v1/extra-work/${asked.id}/approve`, { version: asked.version }));
      expect(await superseded(current.id, id)).toBe(true);

      const body = FILES['image/png'];
      const old = await register(
        meta(body, 'image/png', { kind: 'signature', signedJobVersion: current.version }), current.id,
      );
      expect(old.body.error.code).toBe('JOB_VERSION_CONFLICT');
      await sign(await f.getJob(current.id));
    });

    it('is refused when the change came between announcing and uploading it', async () => {
      const current = await f.job();
      const body = FILES['image/png'];
      const data = meta(body, 'image/png', { kind: 'signature', signedJobVersion: current.version });
      await f.ok(register(data, current.id), 201);
      await edit(current, { description: 'Something else' });
      expect((await upload(data.id, body, 'image/png')).body.error.code).toBe('SIGNATURE_SUPERSEDED');
    });

    it('never survives a change made at the same moment', async () => {
      for (let i = 0; i < 8; i++) {
        const current = await f.job();
        const body = FILES['image/png'];
        const data = meta(body, 'image/png', { kind: 'signature', signedJobVersion: current.version });
        await f.ok(register(data, current.id), 201);
        const [uploaded] = await Promise.all([upload(data.id, body, 'image/png'), edit(current, { description: 'New' })]);
        expect([200, 409]).toContain(uploaded.status);
        expect(await superseded(current.id, data.id)).toBe(true);
      }
    });
  });

  it('refuses a form field that does not take a file', async () => {
    await f.ok(register(meta(FILES['image/jpeg'], 'image/jpeg', { fieldKey: 'work_done' })), 400);
  });
});
