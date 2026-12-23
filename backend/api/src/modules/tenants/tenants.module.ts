import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';
import { SignupController } from './signup.controller.js';
import { SignupService } from './signup.service.js';

@Module({
  imports: [AuditModule],
  controllers: [SignupController, SettingsController],
  providers: [SignupService, SettingsService],
})
export class TenantsModule {}
