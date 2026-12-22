import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { InvoicesController, QuotationsController, ReminderRulesController } from './billing.controller.js';
import { InvoicesService } from './invoices.service.js';
import { PricingService } from './pricing.service.js';
import { QuotationsService } from './quotations.service.js';
import { RemindersService } from './reminders.service.js';
import { SettlementService } from './settlement.service.js';

@Module({
  imports: [AuditModule, CustomersModule],
  controllers: [QuotationsController, InvoicesController, ReminderRulesController],
  providers: [PricingService, QuotationsService, InvoicesService, SettlementService, RemindersService],
  exports: [QuotationsService, SettlementService],
})
export class BillingModule {}
