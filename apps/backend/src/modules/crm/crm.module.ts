import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { UsersModule } from '../users/users.module.js';
import { LeadRecords } from './lead-records.js';
import { LeadsController } from './leads.controller.js';
import { LeadsService } from './leads.service.js';

@Module({
  imports: [AuditModule, CustomersModule, JobsModule, UsersModule],
  controllers: [LeadsController],
  providers: [LeadRecords, LeadsService],
  exports: [LeadRecords, LeadsService],
})
export class CrmModule {}
