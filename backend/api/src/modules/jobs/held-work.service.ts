import { Injectable } from '@nestjs/common';
import type { HeldOperation } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound } from '../../kernel/errors.js';
import type { ExtraWorkDto, ReadingDto, RegisterAttachmentDto, SurveyDto } from './dto.js';
import { checkAnswers } from './execution.service.js';
import { ExtraWorkService } from './extra-work.service.js';
import { formFields, type JobEventKind, recordEvent } from './job-core.js';

/** Who captured the work. The records name them, not the person who accepted it. */
export type Worker = Pick<Principal, 'tenantId' | 'userId'>;

/**
 * Work that arrived too late to be applied by itself (ADR-023). Accepting it adds what the job
 * does not have yet and never replaces anything.
 */
@Injectable()
export class HeldWorkService {
  constructor(private readonly extraWork: ExtraWorkService) {}

  /** Any booking counts, also an ended one: the work may have been done before it ended. */
  async jobFor(tx: Tx, worker: Worker, jobId: string) {
    const job = await tx.selectFrom('jobs')
      .innerJoin('workflow_statuses', 'workflow_statuses.id', 'jobs.status_id')
      .select(['jobs.id', 'jobs.number', 'workflow_statuses.category'])
      .where('jobs.id', '=', jobId).executeTakeFirst();
    const bookings = await tx.selectFrom('job_assignments').select('active')
      .where('job_id', '=', jobId).where('user_id', '=', worker.userId).execute();
    if (!job || !bookings.length) throw notFound();
    return { ...job, assigned: bookings.some((b) => b.active) };
  }

  /** Callers hold the job's row lock and undo a failed item on their own savepoint. */
  async apply(
    tx: Tx, worker: Worker, jobId: string, operation: HeldOperation, storageKey: (fileId: string) => string,
  ): Promise<void> {
    const job = await tx.selectFrom('jobs').select(['id', 'asset_id', 'form_template_id'])
      .where('id', '=', jobId).executeTakeFirstOrThrow();
    switch (operation.type) {
      case 'transition':
        // The office may have decided otherwise since, so a person moves the job.
        throw new AppError(409, 'STATUS_NOT_CHANGED', 'A status is never changed from held work.');

      case 'answers': {
        const { answers } = operation.payload as { answers: Record<string, unknown> };
        checkAnswers(await formFields(tx, job.form_template_id), answers);
        const current = await tx.selectFrom('job_form_responses').select('answers')
          .where('job_id', '=', jobId).executeTakeFirst();
        const existing = (current?.answers ?? {}) as Record<string, unknown>;
        const added = Object.entries(answers).filter(([key]) => existing[key] === undefined);
        if (!added.length) throw new AppError(409, 'ALREADY_ANSWERED', 'The job already has these answers.');
        const merged = JSON.stringify({ ...existing, ...Object.fromEntries(added) });
        if (current) {
          await tx.updateTable('job_form_responses').set({ answers: merged, updated_by: worker.userId })
            .where('job_id', '=', jobId).execute();
        } else {
          await tx.insertInto('job_form_responses')
            .values({ tenant_id: worker.tenantId, job_id: jobId, answers: merged, updated_by: worker.userId })
            .execute();
        }
        await recordEvent(tx, worker, jobId, 'form_response_saved', { held: true, keys: added.map(([k]) => k) });
        return;
      }

      case 'attachment':
        return this.adopt(tx, worker, jobId, operation.payload as unknown as RegisterAttachmentDto, storageKey);

      case 'reading': {
        const reading = operation.payload as unknown as ReadingDto;
        const added = await tx.insertInto('job_readings')
          .values({
            id: reading.id, tenant_id: worker.tenantId, job_id: jobId, asset_id: job.asset_id,
            name: reading.name.trim(), value: String(reading.value), unit: reading.unit?.trim() ?? null,
            recorded_by: worker.userId, captured_at: reading.capturedAt,
          })
          .onConflict((oc) => oc.columns(['tenant_id', 'id']).doNothing())
          .returning('id').executeTakeFirst();
        if (!added) throw new AppError(409, 'ALREADY_RECORDED', 'This reading is already on a job.');
        await recordEvent(tx, worker, jobId, 'reading_recorded',
          { readingId: reading.id, name: reading.name.trim(), held: true }, reading.capturedAt);
        return;
      }

      case 'extra_work':
        await this.extraWork.add(tx, worker, jobId, operation.payload as unknown as ExtraWorkDto);
        return;

      case 'survey': {
        const survey = operation.payload as unknown as SurveyDto;
        const added = await tx.insertInto('job_surveys')
          .values({
            tenant_id: worker.tenantId, job_id: jobId, rating: survey.rating,
            comment: survey.comment?.trim() ?? null, recorded_by: worker.userId, captured_at: survey.capturedAt,
          })
          .onConflict((oc) => oc.columns(['tenant_id', 'job_id']).doNothing())
          .returning('job_id').executeTakeFirst();
        if (!added) throw new AppError(409, 'SURVEY_EXISTS', 'This job already has a survey answer.');
        await recordEvent(tx, worker, jobId, 'survey_recorded', { held: true }, survey.capturedAt);
      }
    }
  }

  /** The bytes were checked when they arrived. A signature counts only where none stands. */
  private async adopt(
    tx: Tx, worker: Worker, jobId: string, file: RegisterAttachmentDto, storageKey: (fileId: string) => string,
  ): Promise<void> {
    const existing = await tx.selectFrom('attachments').select(['job_id', 'sha256', 'upload_state'])
      .where('id', '=', file.id).executeTakeFirst();
    if (existing && (existing.job_id !== jobId || existing.sha256 !== file.sha256)) {
      throw new AppError(409, 'ATTACHMENT_ID_REUSED', 'This attachment ID belongs to another file.');
    }
    if (existing?.upload_state === 'stored') {
      throw new AppError(409, 'ALREADY_RECORDED', 'The job already has this file.');
    }
    let superseded: Date | null = null;
    if (file.kind === 'signature') {
      const current = await tx.selectFrom('attachments').select(['id', 'upload_state'])
        .where('job_id', '=', jobId).where('kind', '=', 'signature').where('superseded_at', 'is', null)
        .where('id', '!=', file.id).executeTakeFirst();
      if (current?.upload_state === 'stored') superseded = new Date();
      else if (current) {
        await tx.updateTable('attachments').set({ superseded_at: new Date() }).where('id', '=', current.id).execute();
      }
    }
    const stored = { upload_state: 'stored' as const, stored_at: new Date(), superseded_at: superseded };
    if (existing) {
      await tx.updateTable('attachments').set({ ...stored, storage_key: storageKey(file.id) })
        .where('id', '=', file.id).execute();
    } else {
      await tx.insertInto('attachments')
        .values({
          ...stored,
          id: file.id, tenant_id: worker.tenantId, job_id: jobId, kind: file.kind,
          field_key: file.fieldKey ?? null, mime_type: file.mimeType, size_bytes: file.size,
          storage_key: storageKey(file.id), sha256: file.sha256,
          signed_job_version: file.kind === 'signature' ? file.signedJobVersion! : null,
          signed_scope: file.signedScope ? JSON.stringify(file.signedScope) : null,
          signer_name: file.signerName?.trim() ?? null,
          uploaded_by: worker.userId, captured_at: file.capturedAt,
        })
        .execute();
    }
    await recordEvent(tx, worker, jobId, 'attachment_stored', { attachmentId: file.id, kind: file.kind, held: true });
  }

  record(tx: Tx, staff: Worker, jobId: string, kind: JobEventKind, reviewId: string): Promise<void> {
    return recordEvent(tx, staff, jobId, kind, { reviewId });
  }
}
