import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { ErasureService } from './erasure.service.js';
import { PrivacyController } from './privacy.controller.js';

@Module({
  imports: [AuditModule, CustomersModule],
  controllers: [PrivacyController],
  providers: [ErasureService],
})
export class PrivacyModule {}
