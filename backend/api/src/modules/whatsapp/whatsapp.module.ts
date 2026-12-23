import { Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../kernel/config.js';
import { AuditModule } from '../audit/audit.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { PortalModule } from '../portal/portal.module.js';
import { ChannelsService } from './channels.service.js';
import { ConsentsService } from './consents.service.js';
import { EventsService } from './events.service.js';
import { MessagesService } from './messages.service.js';
import { MetaProvider } from './meta.provider.js';
import { PortalConsentController } from './portal-consent.controller.js';
import { WHATSAPP_PROVIDER } from './provider.js';
import { WebhooksController } from './webhooks.controller.js';
import { MessagesController, WhatsAppController } from './whatsapp.controller.js';

@Module({
  imports: [AuditModule, CustomersModule, PortalModule],
  controllers: [WebhooksController, WhatsAppController, MessagesController, PortalConsentController],
  providers: [
    ChannelsService, EventsService, MessagesService, ConsentsService,
    { provide: WHATSAPP_PROVIDER, useFactory: (config: Config) => new MetaProvider(config), inject: [CONFIG] },
  ],
  exports: [MessagesService],
})
export class WhatsAppModule {}
