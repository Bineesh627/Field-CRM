import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Inject } from '@nestjs/common';
import type { Response } from 'express';
import type { Logger } from 'pino';
import { LOGGER } from './logger.js';
import type { AppRequest } from './request.js';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const unauthenticated = () => new AppError(401, 'UNAUTHENTICATED', 'Sign in to continue.');
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'You are not allowed to do that.');
export const notFound = () => new AppError(404, 'NOT_FOUND', 'Not found.');
export const rateLimited = () =>
  new AppError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.');

const STATUS_CODES: Record<number, string> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
};

/** PostgreSQL error codes that are the caller's fault. Their text is never returned. */
const DATABASE_ERRORS: Record<string, [number, string, string]> = {
  '23505': [409, 'CONFLICT', 'A record with these details already exists.'],
  '23503': [409, 'CONFLICT', 'A related record does not allow this change.'],
  '23514': [400, 'VALIDATION_FAILED', 'A value is not allowed.'],
  '22P02': [400, 'VALIDATION_FAILED', 'A value has the wrong format.'],
  '22003': [400, 'VALIDATION_FAILED', 'A number is out of range.'],
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<AppRequest>();
    const response = http.getResponse<Response>();
    const { status, code, message, details } = this.describe(exception);

    if (status >= 500) {
      const error = exception as { message?: string; stack?: string; code?: string };
      this.logger.error(
        {
          requestId: request.requestId,
          error: { message: error?.message, stack: error?.stack, code: error?.code },
        },
        'request failed',
      );
    }
    response.status(status).json({
      error: { code, message, request_id: request.requestId, ...(details ? { details } : {}) },
    });
  }

  private describe(exception: unknown) {
    if (exception instanceof AppError) {
      const { status, code, message, details } = exception;
      return { status, code, message, details };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const code = STATUS_CODES[status] ?? 'REQUEST_FAILED';
      return { status, code, message: status === 404 ? 'Not found.' : 'The request is not valid.' };
    }
    const databaseCode = (exception as { code?: unknown } | null)?.code;
    const mapped = typeof databaseCode === 'string' ? DATABASE_ERRORS[databaseCode] : undefined;
    if (mapped) return { status: mapped[0], code: mapped[1], message: mapped[2] };
    return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong.' };
  }
}
