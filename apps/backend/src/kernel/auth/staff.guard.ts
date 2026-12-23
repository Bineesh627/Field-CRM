import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { forbidden } from '../errors.js';
import type { AppRequest } from '../request.js';
import { TenantResolver } from '../tenant-resolver.js';
import { ACCESS_KEY, type Access } from './access.js';
import { StaffAuthenticator } from './staff-authenticator.js';

/** Registered globally: resolves the tenant, authenticates staff and checks permissions. */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tenants: TenantResolver,
    private readonly staff: StaffAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AppRequest>();
    const access = this.reflector.getAllAndOverride<Access | undefined>(ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!access) throw forbidden();
    // Customer routes carry their own guard, attached by the decorator that marks them. No
    // staff token is read and no staff principal is ever set for them.
    if (access.kind === 'portal' || access.kind === 'portal-public') return true;

    if (access.kind === 'public') {
      request.tenant = await this.tenants.resolve(request);
      return true;
    }

    const principal = (request.staff = await this.staff.authenticate(request));
    if (access.kind === 'permission' && !principal.permissions[access.permission]) {
      throw forbidden();
    }
    return true;
  }
}
