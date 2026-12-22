import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@core-field/shared-types';
import { notFound } from '../errors.js';
import { type AppRequest, requestMeta } from '../request.js';

export const ACCESS_KEY = 'corefield:access';

export type Access =
  | { kind: 'public' }
  | { kind: 'authenticated' }
  | { kind: 'permission'; permission: Permission };

/** Every route declares one of these three. The guard denies a route that declares none. */
export const Public = () => SetMetadata(ACCESS_KEY, { kind: 'public' } satisfies Access);
export const Authenticated = () =>
  SetMetadata(ACCESS_KEY, { kind: 'authenticated' } satisfies Access);
export const Requires = (permission: Permission) =>
  SetMetadata(ACCESS_KEY, { kind: 'permission', permission } satisfies Access);

const request = (context: ExecutionContext) => context.switchToHttp().getRequest<AppRequest>();

export const CurrentStaff = createParamDecorator(
  (_: unknown, context: ExecutionContext) => request(context).staff,
);

export const CurrentTenant = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const tenant = request(context).tenant;
  if (!tenant) throw notFound();
  return tenant;
});

export const Meta = createParamDecorator((_: unknown, context: ExecutionContext) =>
  requestMeta(request(context)),
);
