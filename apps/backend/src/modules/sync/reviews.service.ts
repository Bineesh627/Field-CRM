import { Injectable } from '@nestjs/common';
import type { HeldOperation, Page, SyncReview, SyncReviewDetail } from '@core-field/shared-types';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { assertNotErased } from '../../kernel/erasure.js';
import { AppError, invalid, notFound, versionConflict } from '../../kernel/errors.js';
import { canonicalJson } from '../../kernel/idempotency.js';
import { pageBounds, toPage } from '../../kernel/paging.js';
import type { RequestMeta } from '../../kernel/request.js';
import { Storage } from '../../kernel/storage.js';
import { AuditService } from '../audit/audit.service.js';
import type { RegisterAttachmentDto } from '../jobs/dto.js';
import { assertUpload } from '../jobs/execution.service.js';
import { HeldWorkService } from '../jobs/held-work.service.js';
import { checkOperations, type ResolveReviewDto, type ReviewQuery, type SubmitReviewDto } from './dto.js';

/** Work the phone could not apply waits here for a person, exactly as captured (ADR-023). */
@Injectable()
export class ReviewsService {
  constructor(
    private readonly db: Database,
    private readonly storage: Storage,
    private readonly audit: AuditService,
    private readonly held: HeldWorkService,
  ) {}

  async submit(tx: Tx, staff: Principal, dto: SubmitReviewDto, meta: RequestMeta): Promise<SyncReviewDetail> {
    const operations: HeldOperation[] = dto.operations.map(({ id, type, capturedAt, payload }) =>
      ({ id, type, capturedAt, payload }));
    checkOperations(operations);
    const job = await this.held.jobFor(tx, staff, dto.jobId);
    const existing = await tx.selectFrom('sync_reviews').select(['submitted_by', 'job_id', 'operations'])
      .where('id', '=', dto.id).executeTakeFirst();
    if (existing) {
      const same = existing.submitted_by === staff.userId && existing.job_id === dto.jobId
        && canonicalJson(existing.operations) === canonicalJson(operations);
      if (!same) throw new AppError(409, 'REVIEW_ID_REUSED', 'This review ID belongs to other work.');
      return this.get(tx, dto.id);
    }
    // What the server can see for itself is not taken from the phone.
    const reason = job.category === 'cancelled' ? 'job_cancelled'
      : job.category === 'done' ? 'job_finished'
      : !job.assigned ? 'job_reassigned'
      : dto.reason === 'signature_outdated' ? dto.reason : 'worker_request';

    await tx.insertInto('sync_reviews')
      .values({
        id: dto.id, tenant_id: staff.tenantId, job_id: dto.jobId, submitted_by: staff.userId,
        device_id: staff.deviceId, reason, operations: JSON.stringify(operations),
        resolved_by: null, resolved_at: null, resolution_note: null, outcome: null,
      })
      .execute();
    const files = operations.filter((o) => o.type === 'attachment')
      .map((o) => o.payload as unknown as RegisterAttachmentDto);
    if (files.some((f) => f.kind === 'signature' && f.signedJobVersion === undefined)) {
      throw invalid('Say which job version the customer signed.');
    }
    if (files.length) {
      const taken = await tx.selectFrom('sync_review_files').select('id')
        .where('id', 'in', files.map((f) => f.id)).executeTakeFirst();
      if (taken) throw new AppError(409, 'ATTACHMENT_ID_REUSED', 'This file is already held for review.');
      await tx.insertInto('sync_review_files')
        .values(files.map((f) => ({
          id: f.id, tenant_id: staff.tenantId, review_id: dto.id, kind: f.kind, field_key: f.fieldKey ?? null,
          mime_type: f.mimeType, size_bytes: f.size, sha256: f.sha256,
          storage_key: `tenants/${staff.tenantId}/reviews/${dto.id}/${f.id}`,
          signed_job_version: f.kind === 'signature' ? f.signedJobVersion! : null,
          signed_scope: f.signedScope ? JSON.stringify(f.signedScope) : null,
          signer_name: f.signerName?.trim() ?? null, captured_at: f.capturedAt, stored_at: null,
        })))
        .execute();
    }
    await this.held.record(tx, staff, dto.jobId, 'held_work_submitted', dto.id);
    await this.audit.byStaff(tx, staff, 'sync_review.submitted', 'sync_review', dto.id, meta,
      { jobId: dto.jobId, reason });
    return this.get(tx, dto.id);
  }

  /** Safe to repeat. The network call runs outside the database transaction. */
  async upload(
    staff: Principal, reviewId: string, fileId: string, body: unknown, contentType: string | undefined,
  ): Promise<{ id: string; stored: true }> {
    const file = await this.db.withTenant(staff.tenantId, async (tx) => {
      const found = await tx.selectFrom('sync_review_files').innerJoin('sync_reviews', 'sync_reviews.id', 'sync_review_files.review_id')
        .select(['size_bytes', 'mime_type', 'sha256', 'storage_key', 'stored_at', 'job_id'])
        .where('sync_review_files.id', '=', fileId).where('sync_reviews.id', '=', reviewId)
        .where('sync_reviews.submitted_by', '=', staff.userId).executeTakeFirst();
      if (found) await assertNotErased(tx, found.job_id);
      return found;
    });
    if (!file) throw notFound();
    assertUpload(body, contentType, file);
    if (!file.stored_at) {
      await this.storage.put(file.storage_key, body, file.mime_type);
      await this.db.withTenant(staff.tenantId, (tx) =>
        tx.updateTable('sync_review_files').set({ stored_at: new Date() })
          .where('id', '=', fileId).where('stored_at', 'is', null).execute());
    }
    return { id: fileId, stored: true };
  }

  async download(staff: Principal, reviewId: string, fileId: string) {
    const file = await this.db.withTenant(staff.tenantId, async (tx) => {
      const found = await tx.selectFrom('sync_review_files').innerJoin('sync_reviews', 'sync_reviews.id', 'sync_review_files.review_id')
        .select(['mime_type', 'storage_key', 'stored_at', 'job_id'])
        .where('sync_review_files.id', '=', fileId).where('review_id', '=', reviewId).executeTakeFirst();
      if (found) await assertNotErased(tx, found.job_id);
      return found;
    });
    if (!file?.stored_at) throw notFound();
    return { id: fileId, type: file.mime_type, body: await this.storage.get(file.storage_key) };
  }

  async list(tx: Tx, query: ReviewQuery): Promise<Page<SyncReview>> {
    const { offset, fetch } = pageBounds(query);
    let select = reviews(tx).orderBy('sync_reviews.created_at', 'desc').orderBy('sync_reviews.id')
      .offset(offset).limit(fetch);
    if (query.status) select = select.where('sync_reviews.status', '=', query.status);
    if (query.jobId) select = select.where('sync_reviews.job_id', '=', query.jobId);
    return toPage((await select.execute()).map(view), query);
  }

  async get(tx: Tx, id: string): Promise<SyncReviewDetail> {
    const row = await reviews(tx).select(['sync_reviews.operations', 'sync_reviews.outcome'])
      .where('sync_reviews.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    const files = await tx.selectFrom('sync_review_files').selectAll().where('review_id', '=', id)
      .orderBy('captured_at').orderBy('id').execute();
    return {
      ...view(row),
      operations: row.operations as HeldOperation[],
      files: files.map((f) => ({
        id: f.id, kind: f.kind, fieldKey: f.field_key, mimeType: f.mime_type, size: f.size_bytes,
        sha256: f.sha256, signerName: f.signer_name, capturedAt: f.captured_at.toISOString(),
        stored: f.stored_at !== null,
      })),
      outcome: row.outcome as SyncReviewDetail['outcome'],
    };
  }

  async resolve(tx: Tx, staff: Principal, id: string, dto: ResolveReviewDto, meta: RequestMeta) {
    const review = await tx.selectFrom('sync_reviews').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!review) throw notFound();
    if (review.version !== dto.version) throw versionConflict(review.version);
    if (review.status !== 'open') throw new AppError(409, 'ALREADY_DECIDED', 'This work has already been decided.');
    const own = review.submitted_by === staff.userId;
    if (own && !staff.roles.includes('tenant_admin')) {
      throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Someone else has to decide on your work.');
    }
    const accept = dto.decision === 'accept';
    if (!accept && !dto.note) throw invalid('Say why the work is rejected.', { fields: ['note'] });

    let outcome: SyncReviewDetail['outcome'] = null;
    if (accept) {
      const waiting = await tx.selectFrom('sync_review_files').select('id').where('review_id', '=', id)
        .where('stored_at', 'is', null).limit(1).executeTakeFirst();
      if (waiting) throw new AppError(409, 'REVIEW_INCOMPLETE', 'Some files have not arrived from the phone yet.');
      outcome = await this.applyAll(tx, review);
    }
    const status = accept ? 'accepted' : 'rejected';
    await tx.updateTable('sync_reviews')
      .set({
        status, resolved_by: staff.userId, resolved_at: new Date(), resolution_note: dto.note?.trim() ?? null,
        outcome: outcome ? JSON.stringify(outcome) : null,
      })
      .where('id', '=', id).execute();
    await this.held.record(tx, staff, review.job_id, `held_work_${status}`, id);
    await this.audit.byStaff(tx, staff, `sync_review.${status}`, 'sync_review', id, meta,
      { jobId: review.job_id, ...(own ? { selfApproval: true } : {}) });
    return this.get(tx, id);
  }

  /** Item by item: one that no longer fits is reported and leaves the others standing. */
  private async applyAll(
    tx: Tx, review: { id: string; tenant_id: string; job_id: string; submitted_by: string; operations: unknown },
  ) {
    const worker = { tenantId: review.tenant_id, userId: review.submitted_by };
    await tx.selectFrom('jobs').select('id').where('id', '=', review.job_id).forUpdate().execute();
    const storageKey = (fileId: string) => `tenants/${review.tenant_id}/reviews/${review.id}/${fileId}`;
    const outcome: NonNullable<SyncReviewDetail['outcome']> = [];
    for (const operation of review.operations as HeldOperation[]) {
      const { id, type } = operation;
      await sql`savepoint held_item`.execute(tx);
      try {
        await this.held.apply(tx, worker, review.job_id, operation, storageKey);
        outcome.push({ id, type, applied: true });
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        await sql`rollback to savepoint held_item`.execute(tx);
        outcome.push({ id, type, applied: false, reason: error.code });
      }
      await sql`release savepoint held_item`.execute(tx);
    }
    return outcome;
  }
}

const reviews = (tx: Tx) =>
  tx.selectFrom('sync_reviews')
    .innerJoin('jobs', 'jobs.id', 'sync_reviews.job_id')
    .innerJoin('users', 'users.id', 'sync_reviews.submitted_by')
    .select((eb) => [
      'sync_reviews.id', 'sync_reviews.job_id', 'jobs.number', 'submitted_by', 'users.name', 'reason',
      'sync_reviews.status', 'resolved_by', 'resolved_at', 'resolution_note', 'sync_reviews.version',
      'sync_reviews.created_at',
      eb.not(eb.exists(eb.selectFrom('sync_review_files').select('sync_review_files.id')
        .whereRef('sync_review_files.review_id', '=', 'sync_reviews.id')
        .where('stored_at', 'is', null))).as('complete'),
    ]);

function view(row: {
  id: string; job_id: string; number: string | number; submitted_by: string; name: string;
  reason: SyncReview['reason']; status: SyncReview['status']; complete: unknown; resolved_by: string | null;
  resolved_at: Date | null; resolution_note: string | null; version: number; created_at: Date;
}): SyncReview {
  return {
    id: row.id, jobId: row.job_id, jobNumber: String(row.number), submittedBy: row.submitted_by,
    submittedByName: row.name, reason: row.reason, status: row.status, complete: Boolean(row.complete),
    resolvedBy: row.resolved_by, resolvedAt: row.resolved_at?.toISOString() ?? null,
    resolutionNote: row.resolution_note, version: row.version, createdAt: row.created_at.toISOString(),
  };
}
