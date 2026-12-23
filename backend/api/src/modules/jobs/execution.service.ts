import { Injectable } from '@nestjs/common';
import { sha256 } from '../../kernel/auth/crypto.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { assertNotErased } from '../../kernel/erasure.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { canonicalJson } from '../../kernel/idempotency.js';
import { Storage } from '../../kernel/storage.js';
import type { FormField } from '../workflows/form-fields.js';
import type { RegisterAttachmentDto, SaveFormResponseDto } from './dto.js';
import {
  assertOpen, clockFlag, findJob, formFields, type Job, jobScope, missingFormFields, recordEvent,
} from './job-core.js';

/** Form answers and the files that go with them. */
@Injectable()
export class ExecutionService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
  ) {}

  async formResponse(tx: Tx, staff: Principal, jobId: string) {
    const job = await findJob(tx, staff, jobId, 'execution.view');
    const form = job.form_template_id
      ? await tx.selectFrom('form_templates').select(['name', 'version']).where('id', '=', job.form_template_id).executeTakeFirst()
      : undefined;
    const response = await tx.selectFrom('job_form_responses').select(['answers', 'version'])
      .where('job_id', '=', jobId).executeTakeFirst();
    return {
      templateId: job.form_template_id,
      templateName: form?.name ?? null,
      templateVersion: form?.version ?? null,
      fields: await formFields(tx, job.form_template_id),
      answers: response?.answers ?? {},
      version: response?.version ?? 0,
      missing: await missingFormFields(tx, job),
    };
  }

  /** Replaces the answers. The job row lock orders this against completion and other saves. */
  async saveFormResponse(tx: Tx, staff: Principal, jobId: string, dto: SaveFormResponseDto) {
    const job = await findJob(tx, staff, jobId, 'execution.edit', true);
    assertOpen(job);
    if (!job.form_template_id) throw new AppError(409, 'NO_FORM', 'This job type has no form.');
    checkAnswers(await formFields(tx, job.form_template_id), dto.answers);

    const current = await tx.selectFrom('job_form_responses').select('version').where('job_id', '=', jobId).executeTakeFirst();
    if ((current?.version ?? 0) !== dto.version) throw versionConflict(current?.version ?? 0);
    const answers = JSON.stringify(dto.answers);
    if (current) {
      await tx.updateTable('job_form_responses').set({ answers, updated_by: staff.userId }).where('job_id', '=', jobId).execute();
    } else {
      await tx.insertInto('job_form_responses')
        .values({ tenant_id: staff.tenantId, job_id: jobId, answers, updated_by: staff.userId }).execute();
    }
    await recordEvent(tx, staff, jobId, 'form_response_saved', { version: dto.version + 1 });
    return this.formResponse(tx, staff, jobId);
  }

  async listAttachments(tx: Tx, staff: Principal, jobId: string) {
    await findJob(tx, staff, jobId, 'execution.view');
    const rows = await tx.selectFrom('attachments').selectAll().where('job_id', '=', jobId)
      .orderBy('received_at').orderBy('id').execute();
    return rows.map(attachmentView);
  }

  /** Step one of an upload: declare the file. Nothing is stored yet. */
  async register(tx: Tx, staff: Principal, jobId: string, dto: RegisterAttachmentDto) {
    const job = await findJob(tx, staff, jobId, 'execution.edit', true);
    const existing = await tx.selectFrom('attachments').selectAll().where('id', '=', dto.id).executeTakeFirst();
    if (existing) {
      const same = existing.job_id === jobId && existing.sha256 === dto.sha256 && existing.kind === dto.kind
        && existing.size_bytes === dto.size && existing.mime_type === dto.mimeType;
      if (!same) throw new AppError(409, 'ATTACHMENT_ID_REUSED', 'This attachment ID belongs to another file.');
      return attachmentView(existing);
    }
    assertOpen(job);

    if (dto.fieldKey) {
      const field = (await formFields(tx, job.form_template_id)).find((f) => f.key === dto.fieldKey);
      const fits = field && (dto.kind === 'signature' ? field.type === 'signature' : field.type === 'photo');
      if (!fits) throw invalid('The form has no such photo or signature field.');
    }
    if (dto.kind === 'signature') {
      if (dto.mimeType === 'application/pdf') throw invalid('A signature must be an image.');
      if (dto.signedJobVersion === undefined) throw invalid('Say which job version the customer signed.');
      await this.assertSignedScope(tx, job, dto.signedJobVersion, dto.signedScope);
      const signature = await tx.selectFrom('attachments').select(['id', 'upload_state'])
        .where('job_id', '=', jobId).where('kind', '=', 'signature').where('superseded_at', 'is', null).executeTakeFirst();
      if (signature?.upload_state === 'stored') {
        throw new AppError(409, 'SIGNATURE_EXISTS', 'This job has already been signed.');
      }
      // One that was announced and never uploaded gives way to the new one.
      if (signature) {
        await tx.updateTable('attachments').set({ superseded_at: new Date() }).where('id', '=', signature.id).execute();
      }
    }

    const row = await tx.insertInto('attachments')
      .values({
        id: dto.id,
        tenant_id: staff.tenantId,
        job_id: jobId,
        kind: dto.kind,
        field_key: dto.fieldKey ?? null,
        mime_type: dto.mimeType,
        size_bytes: dto.size,
        storage_key: `tenants/${staff.tenantId}/jobs/${jobId}/${dto.id}`,
        sha256: dto.sha256,
        signed_job_version: dto.kind === 'signature' ? dto.signedJobVersion! : null,
        signed_scope: dto.kind === 'signature' && dto.signedScope ? JSON.stringify(dto.signedScope) : null,
        signer_name: dto.kind === 'signature' ? (dto.signerName?.trim() ?? null) : null,
        superseded_at: null,
        uploaded_by: staff.userId,
        captured_at: dto.capturedAt,
        stored_at: null,
      })
      .returningAll().executeTakeFirstOrThrow();
    return attachmentView(row);
  }

  /** A signature counts only for the scope and price the job still has (Revision 4 §4.3). */
  private async assertSignedScope(
    tx: Tx, job: Job, version: number, scope: RegisterAttachmentDto['signedScope'],
  ): Promise<void> {
    if (!scope) {
      if (version !== job.version) throw versionConflict(job.version, 'JOB_VERSION_CONFLICT');
      return;
    }
    const current = await jobScope(tx, job);
    const comparable = (s: Pick<typeof current, 'description' | 'assetId' | 'jobTypeId' | 'extraWork'>) =>
      canonicalJson({ ...s, extraWork: [...s.extraWork].sort((a, b) => (a.id < b.id ? -1 : 1)) });
    if (version > job.version || comparable(scope) !== comparable(current)) {
      throw new AppError(409, 'SIGNATURE_OUTDATED',
        'The job changed after this was signed. Ask the customer to sign again.',
        { current_version: job.version, scope: current });
    }
  }

  /**
   * Step two: the bytes are checked against what was declared before anything reaches
   * storage. The network call runs outside the database transaction.
   */
  async upload(staff: Principal, id: string, body: unknown, contentType: string | undefined) {
    const attachment = await this.db.withTenant(staff.tenantId, (tx) => this.find(tx, staff, id, 'execution.edit'));
    assertUpload(body, contentType, attachment);
    if (attachment.upload_state === 'stored') return attachmentView(attachment);
    if (attachment.superseded_at) throw outdatedSignature();

    await this.db.withTenant(staff.tenantId, async (tx) => {
      const job = await findJob(tx, staff, attachment.job_id, 'execution.edit');
      if (job.status.category === 'cancelled') assertOpen(job);
      await assertNotErased(tx, attachment.job_id);
    });
    await this.storage.put(attachment.storage_key, body, attachment.mime_type);

    return this.db.withTenant(staff.tenantId, async (tx) => {
      // Orders this against a change to the job, which may end a signature still on its way.
      await tx.selectFrom('jobs').select('id').where('id', '=', attachment.job_id).forUpdate().execute();
      const stored = await tx.updateTable('attachments')
        .set({ upload_state: 'stored', stored_at: new Date() })
        .where('id', '=', id).where('upload_state', '=', 'pending').where('superseded_at', 'is', null)
        .returningAll().executeTakeFirst();
      if (!stored) {
        const current = await this.find(tx, staff, id, 'execution.edit');
        if (current.upload_state !== 'stored') throw outdatedSignature();
        // A parallel retry of the same bytes got there first.
        return attachmentView(current);
      }
      await recordEvent(tx, staff, stored.job_id, 'attachment_stored', {
        attachmentId: id, kind: stored.kind, ...clockFlag(stored.captured_at.toISOString()),
      });
      return attachmentView(stored);
    });
  }

  async download(staff: Principal, id: string) {
    const attachment = await this.db.withTenant(staff.tenantId, async (tx) => {
      const found = await this.find(tx, staff, id, 'execution.view');
      await assertNotErased(tx, found.job_id);
      return found;
    });
    if (attachment.upload_state !== 'stored') throw notFound();
    return { body: await this.storage.get(attachment.storage_key), type: attachment.mime_type, id };
  }

  private async find(tx: Tx, staff: Principal, id: string, permission: 'execution.view' | 'execution.edit') {
    const row = await tx.selectFrom('attachments').selectAll().where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    await findJob(tx, staff, row.job_id, permission);
    return row;
  }
}

const outdatedSignature = () =>
  new AppError(409, 'SIGNATURE_SUPERSEDED', 'The job changed after this was signed. Ask the customer to sign again.');

const rejected = (reason: 'size' | 'type' | 'checksum') =>
  new AppError(400, 'UPLOAD_REJECTED', 'The file does not match what was declared.', { reason });

/** The bytes have to be exactly the file that was declared. */
export function assertUpload(
  body: unknown, contentType: string | undefined,
  expected: { size_bytes: number; mime_type: string; sha256: string },
): asserts body is Buffer {
  if (!Buffer.isBuffer(body) || !body.length) {
    throw new AppError(415, 'UNSUPPORTED_UPLOAD', 'Send the file itself as a JPEG, PNG, WebP or PDF body.');
  }
  const declared = contentType?.split(';')[0]?.trim().toLowerCase();
  if (body.length !== expected.size_bytes) throw rejected('size');
  if (declared !== expected.mime_type || detectType(body) !== expected.mime_type) throw rejected('type');
  if (sha256(body) !== expected.sha256) throw rejected('checksum');
}

/** The real type, from the first bytes of the file. */
export function detectType(body: Buffer): string | null {
  if (body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (body.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (body.toString('latin1', 0, 4) === 'RIFF' && body.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (body.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

export function checkAnswers(fields: FormField[], answers: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(answers)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw invalid(`The form has no field called ${key.slice(0, 40)}.`);
    const fits =
      field.type === 'checkbox' ? typeof value === 'boolean'
      : field.type === 'number' ? typeof value === 'number' && Number.isFinite(value)
      : field.type === 'text' ? typeof value === 'string' && value.trim() !== '' && value.length <= 4000
      : field.type === 'select' ? typeof value === 'string' && field.options!.includes(value)
      // Photos and signatures are attachments, not answers.
      : false;
    if (!fits) throw invalid(`The answer to ${key} is not valid.`);
  }
}

function attachmentView(row: {
  id: string; job_id: string; kind: string; field_key: string | null; mime_type: string;
  size_bytes: number; sha256: string; upload_state: string; signed_job_version: number | null;
  superseded_at: Date | null; uploaded_by: string | null; captured_at: Date; received_at: Date;
  signer_name: string | null;
}) {
  return {
    id: row.id, jobId: row.job_id, kind: row.kind, fieldKey: row.field_key, mimeType: row.mime_type,
    size: row.size_bytes, sha256: row.sha256, state: row.upload_state,
    signedJobVersion: row.signed_job_version, signerName: row.signer_name, superseded: row.superseded_at !== null,
    uploadedBy: row.uploaded_by, capturedAt: row.captured_at.toISOString(),
    receivedAt: row.received_at.toISOString(),
  };
}
