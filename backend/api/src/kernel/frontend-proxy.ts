import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Response } from 'express';
import { forbidden } from './errors.js';
import type { AppRequest } from './request.js';

export const PROXY_SECRET_HEADER = 'x-corefield-proxy-secret';

const digest = (value: string) => createHash('sha256').update(value).digest();

/**
 * For a frontend that is hosted elsewhere, such as on Vercel, and forwards API calls with this
 * server's own name as Host. The visitor's host, which names the company, then arrives as
 * X-Forwarded-Host. It is believed only with the shared secret, and without it nothing but the
 * health checks is answered, so nobody can go around the frontend.
 */
export function frontendProxy(secret: string) {
  const expected = digest(secret);
  return (request: AppRequest, _response: Response, next: NextFunction): void => {
    if (/^\/health\//.test(request.path)) return next();
    const sent = request.headers[PROXY_SECRET_HEADER];
    if (typeof sent !== 'string' || !timingSafeEqual(digest(sent), expected)) return next(forbidden());
    const host = request.headers['x-forwarded-host'];
    // A proxy in front of this server may have added its own value after the first.
    if (typeof host === 'string') request.headers.host = host.split(',')[0]!.trim();
    next();
  };
}
