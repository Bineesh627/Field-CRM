import { CSRF_HEADER } from '@core-field/validation';
import { forbidden } from '../errors.js';
import type { AppRequest } from '../request.js';

/**
 * For routes that set or use an authentication cookie, staff or portal. SameSite alone is not
 * enough, because one tenant's subdomain is "same site" as another's. A custom header forces a
 * CORS preflight, which is never granted, and the Origin must be exactly this host.
 */
export function assertSameOrigin(request: AppRequest): void {
  if (request.headers[CSRF_HEADER] !== '1') throw forbidden();
  const origin = request.headers.origin;
  if (origin === undefined) return;
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw forbidden();
  }
  if (originHost.toLowerCase() !== request.headers.host?.toLowerCase()) throw forbidden();
}
