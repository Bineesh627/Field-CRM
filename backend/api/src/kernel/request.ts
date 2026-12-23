import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Logger } from 'pino';
import type { PortalPrincipal } from './auth/portal-token.js';
import type { Principal } from './auth/principal.js';

export interface ResolvedTenant {
  id: string;
  slug: string;
}

export interface AppRequest extends Request {
  requestId: string;
  tenant?: ResolvedTenant | null;
  staff?: Principal;
  /** Set only by the portal guard. A request never has both. */
  portal?: PortalPrincipal;
}

export interface RequestMeta {
  requestId: string;
  ip: string | null;
  userAgent: string | null;
}

export function requestMeta(request: AppRequest): RequestMeta {
  return {
    requestId: request.requestId,
    ip: request.ip ?? null,
    userAgent: request.headers['user-agent']?.slice(0, 300) ?? null,
  };
}

/** Assigns a request ID and logs one line per request. Bodies, headers and queries stay out. */
export function requestContext(logger: Logger) {
  return (request: AppRequest, response: Response, next: NextFunction): void => {
    const incoming = request.headers['x-request-id'];
    request.requestId =
      typeof incoming === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    response.setHeader('X-Request-Id', request.requestId);
    response.setHeader('Cache-Control', 'no-store');

    const started = Date.now();
    const path = request.path;
    response.on('finish', () => {
      logger.info(
        {
          requestId: request.requestId,
          tenantId: request.tenant?.id,
          method: request.method,
          path,
          status: response.statusCode,
          ms: Date.now() - started,
        },
        'request',
      );
    });
    next();
  };
}
