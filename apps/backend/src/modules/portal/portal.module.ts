import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { FeedbackService } from './feedback.service.js';
import { PortalController } from './portal.controller.js';
import { PortalLinksService } from './portal-links.service.js';
import { PortalRecordsService } from './portal-records.service.js';
import { PortalSessionService } from './portal-session.service.js';
import { PortalSessionController } from './session.controller.js';
import { PortalStaffController } from './staff.controller.js';
import { TicketsService } from './tickets.service.js';

@Module({
  imports: [AuditModule, JobsModule, BillingModule],
  controllers: [PortalSessionController, PortalController, PortalStaffController],
  providers: [PortalSessionService, PortalRecordsService, PortalLinksService, TicketsService, FeedbackService],
  exports: [TicketsService],
})
export class PortalModule {}
