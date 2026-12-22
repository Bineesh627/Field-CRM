import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Logger } from 'pino';
import { AppModule } from './app.module.js';
import { buildOpenApi, configureApp } from './app.setup.js';
import { loadConfig } from './kernel/config.js';
import { Database } from './kernel/database/database.js';
import { LOGGER } from './kernel/logger.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(config), {
    logger: ['error', 'warn'],
  });
  configureApp(app, config);
  app.enableShutdownHooks();
  await app.get(Database).assertSafeLogin();
  if (config.NODE_ENV !== 'production') {
    const document = buildOpenApi(app);
    app.getHttpAdapter().getInstance().get('/api/v1/openapi.json', (_: unknown, response: { json(body: unknown): void }) => {
      response.json(document);
    });
  }
  await app.listen(config.PORT);
  app.get<symbol, Logger>(LOGGER).info({ port: config.PORT }, 'API listening');
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
