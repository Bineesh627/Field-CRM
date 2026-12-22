import { Injectable } from '@nestjs/common';
import type { Reading, Survey } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import type { ReadingDto, SurveyDto } from './dto.js';
import { assertOpen, clockFlag, findJob, recordEvent } from './job-core.js';

/** Equipment readings and the customer's survey answer. Both only add up: nothing is edited. */
@Injectable()
export class FieldRecordsService {
  async listReadings(tx: Tx, staff: Principal, jobId: string): Promise<Reading[]> {
    await findJob(tx, staff, jobId, 'execution.view');
    const rows = await tx.selectFrom('job_readings').selectAll().where('job_id', '=', jobId)
      .orderBy('captured_at').orderBy('id').execute();
    return rows.map(readingView);
  }

  async addReading(tx: Tx, staff: Principal, jobId: string, dto: ReadingDto): Promise<Reading> {
    // Four decimals are stored, so a retry has to compare the same way.
    const value = Number(dto.value.toFixed(4));
    const job = await findJob(tx, staff, jobId, 'execution.edit', true);
    const existing = await tx.selectFrom('job_readings').selectAll().where('id', '=', dto.id).executeTakeFirst();
    if (existing) {
      const same = existing.job_id === jobId && Number(existing.value) === value
        && existing.name === dto.name.trim() && existing.unit === (dto.unit?.trim() ?? null);
      if (!same) throw new AppError(409, 'READING_ID_REUSED', 'This reading ID belongs to another reading.');
      return readingView(existing);
    }
    assertOpen(job);
    const row = await tx.insertInto('job_readings')
      .values({
        id: dto.id,
        tenant_id: staff.tenantId,
        job_id: jobId,
        // The equipment the job is about, so its history can be read later.
        asset_id: job.asset_id,
        name: dto.name.trim(),
        value: String(value),
        unit: dto.unit?.trim() ?? null,
        recorded_by: staff.userId,
        captured_at: dto.capturedAt,
      })
      .returningAll().executeTakeFirstOrThrow();
    await recordEvent(tx, staff, jobId, 'reading_recorded',
      { readingId: row.id, name: row.name, ...clockFlag(dto.capturedAt) }, dto.capturedAt);
    return readingView(row);
  }

  async survey(tx: Tx, staff: Principal, jobId: string): Promise<{ survey: Survey | null }> {
    await findJob(tx, staff, jobId, 'execution.view');
    const row = await tx.selectFrom('job_surveys').selectAll().where('job_id', '=', jobId).executeTakeFirst();
    return { survey: row ? surveyView(row) : null };
  }

  /** Customers often answer after the work is done, so a completed job still takes one. */
  async addSurvey(tx: Tx, staff: Principal, jobId: string, dto: SurveyDto): Promise<Survey> {
    const job = await findJob(tx, staff, jobId, 'execution.edit', true);
    if (job.status.category === 'cancelled') assertOpen(job);
    const existing = await tx.selectFrom('job_surveys').select('job_id').where('job_id', '=', jobId).executeTakeFirst();
    if (existing) throw new AppError(409, 'SURVEY_EXISTS', 'This job already has a survey answer.');
    const row = await tx.insertInto('job_surveys')
      .values({
        tenant_id: staff.tenantId,
        job_id: jobId,
        rating: dto.rating,
        comment: dto.comment?.trim() ?? null,
        recorded_by: staff.userId,
        captured_at: dto.capturedAt,
      })
      .returningAll().executeTakeFirstOrThrow();
    // The history says that it happened, not what the customer said.
    await recordEvent(tx, staff, jobId, 'survey_recorded', clockFlag(dto.capturedAt), dto.capturedAt);
    return surveyView(row);
  }
}

export function readingView(row: {
  id: string; job_id: string; asset_id: string | null; name: string; value: string; unit: string | null;
  recorded_by: string; captured_at: Date;
}): Reading {
  return {
    id: row.id, jobId: row.job_id, assetId: row.asset_id, name: row.name, value: Number(row.value),
    unit: row.unit, recordedBy: row.recorded_by, capturedAt: row.captured_at.toISOString(),
  };
}

function surveyView(row: {
  job_id: string; rating: number; comment: string | null; recorded_by: string; captured_at: Date;
}): Survey {
  return {
    jobId: row.job_id, rating: row.rating, comment: row.comment, recordedBy: row.recorded_by,
    capturedAt: row.captured_at.toISOString(),
  };
}
