import type { IncomingMessage } from 'node:http';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ALLOWED_UPLOAD_TYPES, MAX_CSV_BYTES, MAX_UPLOAD_BYTES } from '@core-field/validation';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { bodyGate } from './body-gate.js';
import type { Config } from './kernel/config.js';
import { AppError } from './kernel/errors.js';
import { frontendProxy } from './kernel/frontend-proxy.js';
import { LOGGER } from './kernel/logger.js';
import { proxyCheck } from './kernel/proxy-check.js';
import { requestContext } from './kernel/request.js';

const UPLOAD_ROUTE = /^\/api\/v1\/(attachments\/[^/?]+\/content|sync\/reviews\/[^/?]+\/files\/[^/?]+)\/?(\?|$)/i;
const WEBHOOK_ROUTE = /^\/webhooks\/whatsapp\/?(\?|$)/i;
const IMPORT_ROUTE = /^\/api\/v1\/imports\/[^/?]+\/?(\?|$)/i;

/** Large bodies are read only on the route that takes them. Anywhere else they stay unread. */
const accepts = (route: RegExp, types: readonly string[]) => (request: IncomingMessage) =>
  route.test(request.url ?? '') &&
  types.includes(request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? '');

/** Everything main.ts and the tests share, so tests exercise the real HTTP pipeline. */
export function configureApp(app: NestExpressApplication, config: Config): void {
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(requestContext(app.get(LOGGER)));
  // Before anything that reads Host.
  if (config.FRONTEND_PROXY_SECRET) app.use(frontendProxy(config.FRONTEND_PROXY_SECRET));
  if (config.NODE_ENV === 'production') app.use(proxyCheck(app.get(LOGGER)));
  app.use(helmet());
  app.use(cookieParser());
  const upload = accepts(UPLOAD_ROUTE, ALLOWED_UPLOAD_TYPES);
  const spreadsheet = accepts(IMPORT_ROUTE, ['text/csv']);
  const webhook = accepts(WEBHOOK_ROUTE, ['application/json']);
  app.use(bodyGate(app, config, { staff: (request) => upload(request) || spreadsheet(request), webhook }));
  // Attachment bytes and CSV files arrive as raw bodies with their own limits.
  app.useBodyParser('raw', { type: upload, limit: MAX_UPLOAD_BYTES });
  // Meta signs the exact bytes, so they must reach the check unparsed.
  app.useBodyParser('raw', { type: webhook, limit: '3mb' });
  app.useBodyParser('text', { type: spreadsheet, limit: MAX_CSV_BYTES });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      // Unknown fields, such as a smuggled tenant_id, reject the request.
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: (errors) =>
        new AppError(400, 'VALIDATION_FAILED', 'Request validation failed.', {
          fields: errors.map((error) => error.property),
        }),
    }),
  );
}

export function buildOpenApi(app: INestApplication): OpenAPIObject {
  const document = new DocumentBuilder()
    .setTitle('Core Field API')
    .setVersion('1')
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, document);
}
