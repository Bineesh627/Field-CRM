import { Injectable } from '@nestjs/common';
import { Database } from '../database/database.js';
import { notFound, unauthenticated } from '../errors.js';
import type { AppRequest } from '../request.js';
import { TenantResolver } from '../tenant-resolver.js';
import { StaffTokens } from './access-token.js';
import { sessionEnd } from './devices.js';
import { loadPrincipal, type Principal } from './principal.js';

/** Finds out who a staff request comes from. Used by the guard, and before a large body is read. */
@Injectable()
export class StaffAuthenticator {
  constructor(
    private readonly tenants: TenantResolver,
    private readonly tokens: StaffTokens,
    private readonly db: Database,
  ) {}

  async authenticate(request: AppRequest): Promise<Principal> {
    const tenant = (request.tenant = await this.tenants.resolve(request));
    if (!tenant) throw notFound();

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthenticated();
    const claims = await this.tokens.verify(header.slice(7));
    // The session's tenant must match the subdomain the request arrived on.
    if (claims.tenantId !== tenant.id) throw unauthenticated();

    return this.db.withTenant(tenant.id, async (tx) => {
      const current = await loadPrincipal(tx, tenant.id, claims.userId, claims.sessionFamilyId);
      if (current) return current;
      // The token is genuine, so its holder may know why it stopped working.
      throw (await sessionEnd(tx, claims.sessionFamilyId)) ?? unauthenticated();
    });
  }
}
