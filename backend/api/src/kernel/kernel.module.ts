import { type DynamicModule, Global, Module } from '@nestjs/common';
import { StaffTokens } from './auth/access-token.js';
import { PortalTokens } from './auth/portal-token.js';
import { StaffAuthenticator } from './auth/staff-authenticator.js';
import { CONFIG, type Config } from './config.js';
import { Database } from './database/database.js';
import { Idempotency } from './idempotency.js';
import { createLogger, LOGGER } from './logger.js';
import { RedisService } from './redis.js';
import { Storage } from './storage.js';
import { TenantResolver } from './tenant-resolver.js';

const SERVICES = [Database, RedisService, TenantResolver, StaffTokens, StaffAuthenticator, PortalTokens, Idempotency, Storage];

@Global()
@Module({})
export class KernelModule {
  static register(config: Config): DynamicModule {
    return {
      module: KernelModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: LOGGER, useValue: createLogger(config) },
        ...SERVICES,
      ],
      exports: [CONFIG, LOGGER, ...SERVICES],
    };
  }
}
