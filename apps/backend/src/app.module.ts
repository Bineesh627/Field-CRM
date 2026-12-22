import { type DynamicModule, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { StaffGuard } from './kernel/auth/staff.guard.js';
import type { Config } from './kernel/config.js';
import { ErrorFilter } from './kernel/errors.js';
import { KernelModule } from './kernel/kernel.module.js';
import { AuditModule } from './modules/audit/audit.module.js';
import { AuthModule } from './modules/auth/auth.module.js';
import { HealthController } from './modules/health/health.controller.js';
import { NotificationsModule } from './modules/notifications/notifications.module.js';
import { TenantsModule } from './modules/tenants/tenants.module.js';
import { UsersModule } from './modules/users/users.module.js';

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
      ],
      controllers: [HealthController],
      providers: [
        { provide: APP_GUARD, useClass: StaffGuard },
        { provide: APP_FILTER, useClass: ErrorFilter },
      ],
    };
  }
}
