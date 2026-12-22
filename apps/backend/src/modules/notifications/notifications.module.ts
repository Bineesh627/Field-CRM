import { Global, Module } from '@nestjs/common';
import { CONFIG, type Config } from '../../kernel/config.js';
import { MAILER, SmtpMailer } from './mailer.js';

@Global()
@Module({
  providers: [
    { provide: MAILER, useFactory: (config: Config) => new SmtpMailer(config), inject: [CONFIG] },
  ],
  exports: [MAILER],
})
export class NotificationsModule {}
