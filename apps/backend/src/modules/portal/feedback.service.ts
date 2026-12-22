import { Injectable } from '@nestjs/common';
import type { JobFeedback } from '@core-field/shared-types';
import type { PortalPrincipal } from '../../kernel/auth/portal-token.js';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { findJob, recordEvent } from '../jobs/job-core.js';
import type { FeedbackDto } from './dto.js';
import { ownJob } from './portal-records.service.js';

/** What a customer thought of a finished job. Given once and never edited. */
@Injectable()
export class FeedbackService {
  constructor(private readonly audit: AuditService) {}

  async give(tx: Tx, who: PortalPrincipal, jobId: string, dto: FeedbackDto, meta: RequestMeta): Promise<JobFeedback> {
    const job = await ownJob(tx, who, jobId);
    if (job.category !== 'done') {
      throw new AppError(409, 'JOB_NOT_FINISHED', 'Feedback can be given once the work is finished.');
    }
    const row = await tx.insertInto('job_feedback')
      .values({
        tenant_id: who.tenantId,
        job_id: jobId,
        customer_id: who.customerId,
        rating: dto.rating,
        comment: dto.comment?.trim() ?? null,
      })
      // Two answers at once leave one.
      .onConflict((oc) => oc.columns(['tenant_id', 'job_id']).doNothing())
      .returningAll().executeTakeFirst();
    if (!row) throw new AppError(409, 'FEEDBACK_EXISTS', 'Feedback for this job has already been received.');
    await recordEvent(tx, { tenantId: who.tenantId, userId: null }, jobId, 'feedback_received', {
      rating: dto.rating, by: 'customer',
    });
    await this.audit.record(tx, who.tenantId, {
      actor: { type: 'customer', customerId: who.customerId },
      action: 'job.feedback_received', entity: 'job', entityId: jobId,
      changes: { rating: dto.rating },
    }, meta);
    return view(row);
  }

  /** For the office, within the caller's job scope. */
  async forStaff(tx: Tx, staff: Principal, jobId: string): Promise<{ feedback: JobFeedback | null }> {
    await findJob(tx, staff, jobId, 'execution.view');
    const row = await tx.selectFrom('job_feedback').selectAll()
      .where('tenant_id', '=', staff.tenantId).where('job_id', '=', jobId).executeTakeFirst();
    return { feedback: row ? view(row) : null };
  }
}

const view = (row: { rating: number; comment: string | null; created_at: Date }): JobFeedback => ({
  rating: row.rating, comment: row.comment, createdAt: row.created_at.toISOString(),
});
