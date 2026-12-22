/** Reading, locking and recording jobs: shared by every service in this module. */
import type { JobScope, Permission } from '@core-field/shared-types';
import { CLOCK_TOLERANCE_MS } from '@core-field/validation';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import { assignedJobIds, limitedTo } from '../../kernel/auth/scope.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound, versionConflict } from '../../kernel/errors.js';
export { lockPerson } from '../../kernel/database/person-lock.js';
import { FINISHED, type FormField } from '../workflows/form-fields.js';

export type JobEventKind =
  | 'created' | 'updated' | 'rescheduled' | 'status_changed' | 'reopened' | 'assigned'
  | 'unassigned' | 'exception_raised' | 'exception_resolved' | 'form_response_saved'
  | 'attachment_stored' | 'extra_work_requested' | 'extra_work_decided'
  | 'reading_recorded' | 'survey_recorded'
  | 'held_work_submitted' | 'held_work_accepted' | 'held_work_rejected'
  | 'feedback_received';

export async function recordEvent(
  tx: Tx,
  /** A null user is the customer, acting through the portal. */
  staff: { tenantId: string; userId: string | null },
  jobId: string,
  kind: JobEventKind,
  data: Record<string, unknown> = {},
  occurredAt?: string,
): Promise<void> {
  await tx.insertInto('job_events')
    .values({
      tenant_id: staff.tenantId,
      job_id: jobId,
      kind,
      data: JSON.stringify(data),
      actor_id: staff.userId,
      ...(occurredAt ? { occurred_at: occurredAt } : {}),
    })
    .execute();
}

/** 404 when the job does not exist or the caller's scope does not reach it. */
export async function findJob(tx: Tx, staff: Principal, id: string, permission: Permission, lock = false) {
  const limited = limitedTo(staff, permission);
  let query = tx.selectFrom('jobs').selectAll().where('id', '=', id);
  if (limited) query = query.where('id', 'in', assignedJobIds(tx, limited));
  if (lock) query = query.forUpdate();
  const job = await query.executeTakeFirst();
  if (!job) throw notFound();
  const status = await tx.selectFrom('workflow_statuses').select(['id', 'label', 'category'])
    .where('id', '=', job.status_id).executeTakeFirstOrThrow();
  return { ...job, status };
}

export type Job = Awaited<ReturnType<typeof findJob>>;

/** Takes the row lock, then refuses a caller working from an old copy. */
export async function lockJob(
  tx: Tx, staff: Principal, id: string, permission: Permission, version: number,
): Promise<Job> {
  const job = await findJob(tx, staff, id, permission, true);
  if (job.version !== version) throw versionConflict(job.version, 'JOB_VERSION_CONFLICT');
  return job;
}

export function assertOpen(job: Job): void {
  if (job.status.category === 'cancelled') {
    throw new AppError(409, 'JOB_CANCELLED', 'This job is cancelled.');
  }
  if (FINISHED.has(job.status.category)) {
    throw new AppError(409, 'JOB_FINISHED', 'This job is finished. Reopen it to make changes.');
  }
}

/** Advances the job's version after a change that lives in another table. */
export async function touchJob(tx: Tx, staff: Principal, id: string): Promise<void> {
  await tx.updateTable('jobs').set({ updated_by: staff.userId }).where('id', '=', id).execute();
}

/**
 * A signature covers the scope and price the customer was shown, so a change to either ends it
 * and a new one is needed (Revision 4 §4.3). One announced but not uploaded yet ends too.
 * Callers hold the job's row lock.
 */
export async function supersedeSignature(tx: Tx, jobId: string): Promise<boolean> {
  const ended = await tx.updateTable('attachments').set({ superseded_at: new Date() })
    .where('job_id', '=', jobId).where('kind', '=', 'signature').where('superseded_at', 'is', null)
    .returning('id').execute();
  return ended.length > 0;
}

/** Marks an entry whose phone clock runs ahead of the server. It is recorded, never refused. */
export const clockFlag = (occurredAt: string | undefined) =>
  occurredAt && Date.parse(occurredAt) > Date.now() + CLOCK_TOLERANCE_MS ? { clockAhead: true } : {};

/** What a customer signs for: the work, the equipment and the approved extra work (ADR-024). */
export async function jobScope(
  tx: Tx, job: { id: string; description: string | null; asset_id: string | null; job_type_id: string },
): Promise<JobScope> {
  const extraWork = await tx.selectFrom('extra_work').select(['id', 'amount'])
    .where('job_id', '=', job.id).where('status', '=', 'approved').orderBy('id').execute();
  return { description: job.description, assetId: job.asset_id, jobTypeId: job.job_type_id, extraWork };
}

export const timeRange = (start: Date, end: Date) => `[${start.toISOString()},${end.toISOString()})`;

export function activeAssignments(tx: Tx, jobId: string) {
  return tx.selectFrom('job_assignments')
    .select([
      'id', 'user_id',
      sql<Date>`lower(during)`.as('starts_at'),
      sql<Date>`upper(during)`.as('ends_at'),
    ])
    .where('job_id', '=', jobId)
    .where('active', '=', true)
    .orderBy('user_id')
    .execute();
}

export async function formFields(tx: Tx, templateId: string | null): Promise<FormField[]> {
  if (!templateId) return [];
  const form = await tx.selectFrom('form_templates').select('fields').where('id', '=', templateId)
    .executeTakeFirstOrThrow();
  return form.fields as FormField[];
}

/** Which required form fields still have no answer or stored file. */
export async function missingFormFields(tx: Tx, job: { id: string; form_template_id: string | null }) {
  const fields = (await formFields(tx, job.form_template_id)).filter((f) => f.required);
  if (!fields.length) return [];
  const response = await tx.selectFrom('job_form_responses').select('answers')
    .where('job_id', '=', job.id).executeTakeFirst();
  const answers = (response?.answers ?? {}) as Record<string, unknown>;
  const files = await tx.selectFrom('attachments').select(['kind', 'field_key'])
    .where('job_id', '=', job.id).where('upload_state', '=', 'stored')
    .where('superseded_at', 'is', null).execute();

  return fields.filter((f) => {
    if (f.type === 'signature') return !files.some((a) => a.kind === 'signature');
    if (f.type === 'photo') return !files.some((a) => a.field_key === f.key);
    // A required tick box has to be ticked; other answers have to be present.
    return f.type === 'checkbox' ? answers[f.key] !== true : answers[f.key] === undefined;
  }).map((f) => f.key);
}
