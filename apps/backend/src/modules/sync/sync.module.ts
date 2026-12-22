import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { ReviewsService } from './reviews.service.js';
import { SnapshotService } from './snapshot.service.js';
import { SyncController } from './sync.controller.js';

/** Serves the field app: its working set, and the queue for work that needs a person. */
@Module({
  imports: [AuditModule, JobsModule, WorkflowsModule],
  controllers: [SyncController],
  providers: [SnapshotService, ReviewsService],
})
export class SyncModule {}
