import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { CSRF_HEADER } from '@core-field/validation';
import { forbidden } from '../../kernel/errors.js';
import type { AppRequest } from '../../kernel/request.js';

/**
 * For routes that set or use the refresh cookie. SameSite alone is not enough, because one
 * tenant's subdomain is "same site" as another's. A custom header forces a CORS preflight,
 * which is never granted, and the Origin must be exactly this host.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<AppRequest>();
    if (request.headers[CSRF_HEADER] !== '1') throw forbidden();
    const origin = request.headers.origin;
    if (origin !== undefined) {
      let originHost: string;
      try {
        originHost = new URL(origin).host;
      } catch {
        throw forbidden();
      }
      if (originHost.toLowerCase() !== request.headers.host?.toLowerCase()) throw forbidden();
    }
    return true;
  }
}
