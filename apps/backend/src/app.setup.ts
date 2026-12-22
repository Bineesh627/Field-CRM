import { type INestApplication, ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ALLOWED_UPLOAD_TYPES, MAX_CSV_BYTES, MAX_UPLOAD_BYTES } from '@core-field/validation';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import type { Config } from './kernel/config.js';
import { AppError } from './kernel/errors.js';
import { LOGGER } from './kernel/logger.js';
import { requestContext } from './kernel/request.js';

/** Everything main.ts and the tests share, so tests exercise the real HTTP pipeline. */
export function configureApp(app: NestExpressApplication, config: Config): void {
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  app.use(requestContext(app.get(LOGGER)));
  app.use(helmet());
  app.use(cookieParser());
  // Attachment bytes and CSV files arrive as raw bodies with their own limits.
  app.useBodyParser('raw', { type: [...ALLOWED_UPLOAD_TYPES], limit: MAX_UPLOAD_BYTES });
  app.useBodyParser('text', { type: 'text/csv', limit: MAX_CSV_BYTES });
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
