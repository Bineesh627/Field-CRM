import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Database, type Tx } from '../database/database.js';
import { forbidden, notFound, unauthenticated } from '../errors.js';
import type { AppRequest } from '../request.js';
import { TenantResolver } from '../tenant-resolver.js';
import { ACCESS_KEY, type Access } from './access.js';
import { assertSameOrigin } from './csrf.js';
import { sha256 } from './crypto.js';
import { PORTAL_COOKIE, type PortalClaims, type PortalPrincipal, PortalTokens } from './portal-token.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Authenticates a customer. It is attached only by the portal route decorators, and reads only
 * the portal cookie: a staff token sent to a portal route is never looked at.
 */
@Injectable()
export class PortalGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenants: TenantResolver,
    private readonly tokens: PortalTokens,
    private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    const access = this.reflector.get<Access | undefined>(ACCESS_KEY, context.getHandler());
    if (access?.kind !== 'portal' && access?.kind !== 'portal-public') throw forbidden();

    const tenant = await this.tenants.resolve(request);
    request.tenant = tenant;
    if (!tenant) throw notFound();
    if (!SAFE_METHODS.has(request.method)) assertSameOrigin(request);
    if (access.kind === 'portal-public') return true;

    const token = (request.cookies as Record<string, unknown> | undefined)?.[PORTAL_COOKIE];
    if (typeof token !== 'string') throw unauthenticated();
    const claims = await this.tokens.verify(token);
    // The session's tenant must match the subdomain the request arrived on.
    if (claims.tenantId !== tenant.id) throw unauthenticated();

    const principal = await this.db.withTenant(tenant.id, (tx) => loadPortalPrincipal(tx, tenant.id, claims, token));
    if (!principal) throw unauthenticated();
    request.portal = principal;
    return true;
  }
}

/**
 * Read on every request, so that revoking or expiring a link, or archiving the customer, stops
 * the sessions it opened at once.
 */
async function loadPortalPrincipal(
  tx: Tx, tenantId: string, claims: PortalClaims, token: string,
): Promise<PortalPrincipal | null> {
  const now = new Date();
  const row = await tx
    .selectFrom('portal_sessions as s')
    .innerJoin('portal_links as l', (join) => join
      .onRef('l.tenant_id', '=', 's.tenant_id')
      .onRef('l.id', '=', 's.link_id')
      .onRef('l.customer_id', '=', 's.customer_id'))
    .innerJoin('customers as c', (join) => join
      .onRef('c.tenant_id', '=', 's.tenant_id')
      .onRef('c.id', '=', 's.customer_id'))
    .select(['s.id', 's.customer_id', 's.link_id', 's.expires_at'])
    .where('s.tenant_id', '=', tenantId)
    .where('s.token_hash', '=', sha256(token))
    .where('s.id', '=', claims.sessionId)
    .where('s.customer_id', '=', claims.customerId)
    .where('s.revoked_at', 'is', null)
    .where('s.expires_at', '>', now)
    .where('l.revoked_at', 'is', null)
    .where('l.expires_at', '>', now)
    .where('c.archived_at', 'is', null)
    .executeTakeFirst();
  return row
    ? { tenantId, customerId: row.customer_id, sessionId: row.id, linkId: row.link_id, expiresAt: row.expires_at }
    : null;
}
