import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { StaffGuard } from './kernel/auth/staff.guard.js';
import type { Config } from './kernel/config.js';
import { ErrorFilter } from './kernel/errors.js';
import { KernelModule } from './kernel/kernel.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { AssetsModule } from './modules/assets/assets.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { BillingModule } from './modules/billing/billing.module.js';
import { ContractsModule } from './modules/contracts/contracts.module.js';
import { CrmModule } from './modules/crm/crm.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { DashboardModule } from './modules/dashboard/dashboard.module.js';
import { DevicesModule } from './modules/devices/devices.module.js';
import { HealthController } from './modules/health/health.controller.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { InventoryModule } from './modules/inventory/inventory.module.js';
import { JobsModule } from './modules/jobs/jobs.module.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { PortalModule } from './modules/portal/portal.module.js';
import { PrivacyModule } from './modules/privacy/privacy.module.js';
import { ReportsModule } from './modules/reports/reports.module.js';
import { SlaModule } from './modules/sla/sla.module.js';
import { SyncModule } from './modules/sync/sync.module.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';
import { UsersModule } from './modules/users/users.module.js';
import { WhatsAppModule } from './modules/whatsapp/whatsapp.module.js';
import { WorkforceModule } from './modules/workforce/workforce.module.js';
import { WorkflowsModule } from './modules/workflows/workflows.module.js';

@Module({})
export class AppModule {
  static register(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [
        KernelModule.register(config),
        NotificationsModule,
        AuditModule,
        AuthModule,
        TenantsModule,
        UsersModule,
        WorkflowsModule,
        CustomersModule,
        AssetsModule,
        JobsModule,
        CrmModule,
        ImportsModule,
        DashboardModule,
        WorkforceModule,
        DevicesModule,
        SyncModule,
        InventoryModule,
        ContractsModule,
        SlaModule,
        BillingModule,
        ReportsModule,
        PortalModule,
        WhatsAppModule,
        AiModule,
        PrivacyModule,
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_GUARD, useClass: StaffGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}
