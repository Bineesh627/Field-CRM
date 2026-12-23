import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { ContractsModule } from '../contracts/contracts.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { SlaModule } from '../sla/sla.module.js';
import { UsersModule } from '../users/users.module.js';
import { WorkflowsModule } from '../workflows/workflows.module.js';
import { WorkforceModule } from '../workforce/workforce.module.js';
import { AssignmentsService } from './assignments.service.js';
import { ExecutionController } from './execution.controller.js';
import { ExecutionService } from './execution.service.js';
import { ExtraWorkService } from './extra-work.service.js';
import { FieldRecordsService } from './field-records.service.js';
import { HeldWorkService } from './held-work.service.js';
import { JobsController } from './jobs.controller.js';
import { JobsService } from './jobs.service.js';

@Module({
  imports: [AuditModule, CustomersModule, AssetsModule, UsersModule, WorkflowsModule, WorkforceModule, ContractsModule, InventoryModule, SlaModule],
  controllers: [JobsController, ExecutionController],
  providers: [JobsService, AssignmentsService, ExecutionService, ExtraWorkService, FieldRecordsService, HeldWorkService],
  exports: [JobsService, HeldWorkService, ExtraWorkService],
})
export class JobsModule {}
