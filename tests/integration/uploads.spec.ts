import { randomUUID } from 'node:crypto';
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

  it('refuses a form field that does not take a file', async () => {
    await f.ok(register(meta(FILES['image/jpeg'], 'image/jpeg', { fieldKey: 'work_done' })), 400);
  });
});
