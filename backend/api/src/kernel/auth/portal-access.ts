/**
 * The only two ways to declare a customer route. Each one sets the access rule and attaches the
 * portal guard together, so a route cannot be opened to customers without being guarded. The
 * staff guard steps aside only for routes marked by these.
 */
import { applyDecorators, createParamDecorator, type ExecutionContext, SetMetadata, UseGuards } from '@nestjs/common';
import type { AppRequest } from '../request.js';
import { ACCESS_KEY, type Access, type PortalActionName } from './access.js';
import { PortalGuard } from './portal.guard.js';

/** A signed-in customer doing one of a fixed list of things to their own records. */
export const PortalAction = (action: PortalActionName) =>
  applyDecorators(
    SetMetadata(ACCESS_KEY, { kind: 'portal', action } satisfies Access),
    UseGuards(PortalGuard),
  );

/** A portal route used before there is a session. */
export const PortalPublic = () =>
  applyDecorators(
    SetMetadata(ACCESS_KEY, { kind: 'portal-public' } satisfies Access),
    UseGuards(PortalGuard),
  );

export const Portal = createParamDecorator(
  (_: unknown, context: ExecutionContext) => context.switchToHttp().getRequest<AppRequest>().portal,
);
