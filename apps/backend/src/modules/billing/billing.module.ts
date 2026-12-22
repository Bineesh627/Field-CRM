import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { InvoicesController, QuotationsController, ReminderRulesController, TaxApprovalController } from './billing.controller.js';
import { InvoicesService } from './invoices.service.js';
import { PricingService } from './pricing.service.js';
import { QuotationsService } from './quotations.service.js';
import { RemindersService } from './reminders.service.js';
import { SettlementService } from './settlement.service.js';
import { TaxApprovalService } from './tax-approval.service.js';

@Module({
  imports: [AuditModule, CustomersModule],
  controllers: [QuotationsController, InvoicesController, ReminderRulesController, TaxApprovalController],
  providers: [PricingService, QuotationsService, InvoicesService, SettlementService, RemindersService, TaxApprovalService],
  exports: [QuotationsService, SettlementService],
})
export class BillingModule {}
