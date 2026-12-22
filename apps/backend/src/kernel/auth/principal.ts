import type { Permission, PermissionScopes, Scope, StaffRole } from '@core-field/shared-types';
import type { Tx } from '../database/database.js';

export interface Principal {
  userId: string;
  tenantId: string;
  sessionFamilyId: string;
  /** Set when the session belongs to a registered field device. */
  deviceId: string | null;
  name: string;
  email: string;
  roles: StaffRole[];
  permissions: PermissionScopes;
}

const RANK: Record<Scope, number> = { own: 0, assigned: 1, all: 2 };

/**
 * Read on every request, so deactivation, logout and role changes apply at once and nothing
 * about permissions is trusted from the token.
 */
export async function loadPrincipal(
  tx: Tx,
  tenantId: string,
  userId: string,
  sessionFamilyId: string,
): Promise<Principal | null> {
  const user = await tx
    .selectFrom('users')
    .innerJoin('sessions', 'sessions.user_id', 'users.id')
    .select(['users.id', 'users.name', 'users.email', 'sessions.device_id'])
    .where('users.id', '=', userId)
    .where('users.active', '=', true)
    .where('sessions.family_id', '=', sessionFamilyId)
    .where('sessions.revoked_at', 'is', null)
    .where('sessions.expires_at', '>', new Date())
    .limit(1)
    .executeTakeFirst();
  if (!user) return null;

  const granted = await tx
    .selectFrom('user_roles')
    .leftJoin('role_permissions', 'role_permissions.role', 'user_roles.role')
    .select(['user_roles.role', 'role_permissions.permission', 'role_permissions.scope'])
    .where('user_roles.user_id', '=', userId)
    .execute();

  const roles = new Set<StaffRole>();
  const permissions: PermissionScopes = {};
  for (const row of granted) {
    roles.add(row.role as StaffRole);
    if (!row.permission || !row.scope) continue;
    const name = row.permission as Permission;
    const current = permissions[name];
    if (!current || RANK[row.scope] > RANK[current]) permissions[name] = row.scope;
  }

  return {
    userId: user.id,
    tenantId,
    sessionFamilyId,
    deviceId: user.device_id,
    name: user.name,
    email: user.email ?? '',
    roles: [...roles],
    permissions,
  };
}
