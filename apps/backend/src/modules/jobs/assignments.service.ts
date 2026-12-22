import { Injectable } from '@nestjs/common';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid } from '../../kernel/errors.js';
import { UsersService } from '../users/users.service.js';
import { AvailabilityService } from '../workforce/availability.service.js';
import type { AssignJobDto, UnassignJobDto } from './dto.js';
import {
  activeAssignments, assertOpen, lockJob, lockPerson, recordEvent, timeRange, touchJob,
} from './job-core.js';
import { JobsService } from './jobs.service.js';

@Injectable()
export class AssignmentsService {
  constructor(
    private readonly users: UsersService,
    private readonly jobs: JobsService,
    private readonly availability: AvailabilityService,
  ) {}

  async assign(tx: Tx, staff: Principal, jobId: string, dto: AssignJobDto) {
    const job = await lockJob(tx, staff, jobId, 'job.assign', dto.version);
    assertOpen(job);
    // Only someone who can carry the work out can be booked for it.
    await this.users.requireWithPermission(tx, dto.userId, 'execution.edit');

    if (!dto.startsAt !== !dto.endsAt) throw invalid('Give both a start and an end, or neither.');
    const start = dto.startsAt ? new Date(dto.startsAt) : job.starts_at;
    const end = dto.endsAt ? new Date(dto.endsAt) : job.ends_at;
    if (!start || !end) {
      throw new AppError(400, 'ASSIGNMENT_NEEDS_TIME', 'Schedule the job or give a start and end.');
    }
    if (end <= start) throw invalid('The end must be after the start.');

    await lockPerson(tx, staff.tenantId, dto.userId);
    if ((await activeAssignments(tx, jobId)).some((a) => a.user_id === dto.userId)) {
      throw new AppError(409, 'ALREADY_ASSIGNED', 'This person is already on the job.');
    }
    await this.availability.assertFree(tx, staff.tenantId, dto.userId, start, end);
    // The exclusion constraint refuses an overlap, whatever any earlier read saw.
    await tx.insertInto('job_assignments')
      .values({
        tenant_id: staff.tenantId,
        job_id: jobId,
        user_id: dto.userId,
        during: timeRange(start, end),
        assigned_by: staff.userId,
      })
      .execute();
    await touchJob(tx, staff, jobId);
    await recordEvent(tx, staff, jobId, 'assigned', {
      userId: dto.userId, startsAt: start.toISOString(), endsAt: end.toISOString(),
    });
    return this.jobs.reload(tx, staff, jobId);
  }

  async unassign(tx: Tx, staff: Principal, jobId: string, dto: UnassignJobDto) {
    const job = await lockJob(tx, staff, jobId, 'job.assign', dto.version);
    assertOpen(job);
    const removed = await tx.updateTable('job_assignments').set({ active: false })
      .where('job_id', '=', jobId).where('user_id', '=', dto.userId).where('active', '=', true)
      .returning('id').executeTakeFirst();
    if (!removed) throw new AppError(409, 'NOT_ASSIGNED', 'This person is not on the job.');
    await touchJob(tx, staff, jobId);
    await recordEvent(tx, staff, jobId, 'unassigned', { userId: dto.userId });
    return this.jobs.reload(tx, staff, jobId);
  }
}
