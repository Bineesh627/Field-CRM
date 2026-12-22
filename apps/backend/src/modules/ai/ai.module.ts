import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { CrmModule } from '../crm/crm.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { WhatsAppModule } from '../whatsapp/whatsapp.module.js';
import { AiController } from './ai.controller.js';
import { SuggestionsService } from './suggestions.service.js';

@Module({
  imports: [AuditModule, CrmModule, CustomersModule, WhatsAppModule],
  controllers: [AiController],
  providers: [SuggestionsService],
})
export class AiModule {}
