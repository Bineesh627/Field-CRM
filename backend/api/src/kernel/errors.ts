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
/** Nothing was changed. The same request may be sent again. */
export const busy = () =>
  new AppError(503, 'BUSY', 'The service is busy. Try again in a moment.');
export const invalid = (message: string, details?: Record<string, unknown>) =>
  new AppError(400, 'VALIDATION_FAILED', message, details);
/** The caller's copy is out of date. */
export const versionConflict = (currentVersion: number, code = 'VERSION_CONFLICT') =>
  new AppError(409, code, 'The record has changed since it was loaded.', {
    current_version: currentVersion,
  });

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
  '23P01': [409, 'ASSIGNMENT_OVERLAP', 'That person is already booked for this time.'],
  '40001': [409, 'CONCURRENT_UPDATE', 'The record changed at the same time. Try again.'],
  '40P01': [409, 'CONCURRENT_UPDATE', 'The record changed at the same time. Try again.'],
  // A statement or a lock took longer than allowed; see database.ts.
  '57014': [503, 'BUSY', 'The service is busy. Try again in a moment.'],
  '55P03': [503, 'BUSY', 'The service is busy. Try again in a moment.'],
  // Raised by the triggers of migration 012.
  CF001: [409, 'INSUFFICIENT_STOCK', 'There is not enough free stock at this place.'],
  CF002: [409, 'PAYMENT_EXCEEDS_BALANCE', 'That is more than is still owed.'],
  CF003: [409, 'DOCUMENT_FIXED', 'This document can no longer be changed.'],
  CF004: [409, 'TOTALS_DO_NOT_ADD_UP', 'The lines, tax and total of this document do not agree.'],
  CF005: [409, 'CREDIT_EXCEEDS_INVOICE', 'That is more than was invoiced.'],
  CF006: [409, 'REFUND_EXCEEDS_PAYMENT', 'That is more than was paid.'],
  // Migration 016.
  CF007: [409, 'TAX_INVOICING_LOCKED', 'Invoices with tax cannot be issued until an accountant’s approval of the tax settings is recorded.'],
  CF008: [409, 'TAX_LINES_OUTDATED', 'The tax settings have changed since this draft was written. Edit and save it, then check the amounts.'],
  // Migration 017.
  CF009: [409, 'CONSENT_MISSING', 'This WhatsApp message may not be sent: consent is missing or withdrawn, or a template is needed.'],
  CF010: [409, 'CONSENT_OUTDATED', 'This person has withdrawn their consent since then. Newer consent is needed.'],
  // Migration 018.
  CF011: [409, 'CUSTOMER_ERASED', 'This customer has been erased. Nothing can be added or changed.'],
  CF012: [409, 'CUSTOMER_HAS_OPEN_WORK', 'Finish or cancel the open jobs and settle the invoices of this customer first.'],
  CF013: [409, 'CUSTOMER_ON_HOLD', 'This customer is on hold. Lift the hold first.'],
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
    // Body parser failures, such as a payload over the limit.
    const parser = exception as { type?: unknown; status?: unknown } | null;
    if (typeof parser?.type === 'string' && typeof parser.status === 'number' && parser.status < 500) {
      const code = STATUS_CODES[parser.status] ?? 'REQUEST_FAILED';
      return { status: parser.status, code, message: 'The request is not valid.' };
    }
    const databaseCode = (exception as { code?: unknown } | null)?.code;
    const mapped = typeof databaseCode === 'string' ? DATABASE_ERRORS[databaseCode] : undefined;
    if (mapped) return { status: mapped[0], code: mapped[1], message: mapped[2] };
    return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong.' };
  }
}
