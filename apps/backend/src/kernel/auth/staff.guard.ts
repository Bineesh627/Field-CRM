import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Database } from '../database/database.js';
import { forbidden, notFound, unauthenticated } from '../errors.js';
import type { AppRequest } from '../request.js';
import { TenantResolver } from '../tenant-resolver.js';
import { ACCESS_KEY, type Access } from './access.js';
import { StaffTokens } from './access-token.js';
import { loadPrincipal } from './principal.js';

/** Registered globally: resolves the tenant, authenticates staff and checks permissions. */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenants: TenantResolver,
    private readonly tokens: StaffTokens,
    private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!access) throw forbidden();

    request.tenant = await this.tenants.resolve(request);
    if (access.kind === 'public') return true;

    const tenant = request.tenant;
    if (!tenant) throw notFound();

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    const claims = await this.tokens.verify(header.slice(7));
    // The session's tenant must match the subdomain the request arrived on.
    if (claims.tenantId !== tenant.id) throw unauthenticated();

    const principal = await this.db.withTenant(tenant.id, (tx) =>
      loadPrincipal(tx, tenant.id, claims.userId, claims.sessionFamilyId),
    );
    if (!principal) throw unauthenticated();
    request.staff = principal;

    if (access.kind === 'permission' && !principal.permissions[access.permission]) {
      throw forbidden();
    }
    return true;
  }
}
