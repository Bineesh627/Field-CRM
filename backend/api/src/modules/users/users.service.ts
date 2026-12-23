import type { AuditAction } from '@core-field/validation';
import { Injectable } from '@nestjs/common';
import { type Permission, resolvePermissions, type StaffRole, type UserSummary } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import { revokeUserSessions } from '../../kernel/auth/sessions.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateUserDto, UpdateUserDto } from './dto.js';

@Injectable()
export class UsersService {
  constructor(private readonly audit: AuditService) {}

  async list(tx: Tx, userId?: string): Promise<UserSummary[]> {
    let query = tx
      .selectFrom('users')
      .select(['id', 'name', 'email', 'phone', 'active', 'password_hash'])
      .orderBy('name')
      .orderBy('id');
    if (userId) query = query.where('id', '=', userId);
    const users = await query.execute();
    const roles = await tx.selectFrom('user_roles').select(['user_id', 'role']).orderBy('role').execute();
    return users.map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email ?? '',
      phone: user.phone,
      active: user.active,
      invited: user.password_hash === null,
      roles: roles.filter((r) => r.user_id === user.id).map((r) => r.role as StaffRole),
    }));
  }

  async get(tx: Tx, userId: string): Promise<UserSummary> {
    const [user] = await this.list(tx, userId);
    if (!user) throw notFound();
    return user;
  }

  /** For other modules: an active user of this company whose roles include the permission. */
  async requireWithPermission(tx: Tx, userId: string, permission: Permission): Promise<void> {
    const user = await this.get(tx, userId);
    if (!user.active || !resolvePermissions(user.roles)[permission]) {
      throw new AppError(409, 'USER_NOT_ELIGIBLE', 'This user cannot be given that work.');
    }
  }

  /** The new user sets their own password through an emailed invitation. */
  async invite(tx: Tx, actor: Principal, dto: CreateUserDto, meta: RequestMeta): Promise<UserSummary> {
    const { id } = await tx
      .insertInto('users')
      .values({
        tenant_id: actor.tenantId,
        name: dto.name.trim(),
        email: dto.email,
        phone: dto.phone ?? null,
        password_hash: null,
        email_verified_at: null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.insertRoles(tx, actor.tenantId, id, dto.roles);
    await addToOutbox(tx, actor.tenantId, 'user.invited', { userId: id });
    await this.record(tx, actor, 'user.created', id, { roles: dto.roles }, meta);
    return this.get(tx, id);
  }

  async update(
    tx: Tx,
    actor: Principal,
    userId: string,
    dto: UpdateUserDto,
    meta: RequestMeta,
  ): Promise<UserSummary> {
    const changes = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
    };
    if (Object.keys(changes).length === 0) return this.get(tx, userId);
    const updated = await tx
      .updateTable('users')
      .set(changes)
      .where('id', '=', userId)
      .returning('id')
      .executeTakeFirst();
    if (!updated) throw notFound();
    await this.record(tx, actor, 'user.updated', userId, { fields: Object.keys(changes) }, meta);
    return this.get(tx, userId);
  }

  async setRoles(
    tx: Tx,
    actor: Principal,
    userId: string,
    roles: StaffRole[],
    meta: RequestMeta,
  ): Promise<UserSummary> {
    await this.lockTenant(tx, actor.tenantId);
    const before = await this.get(tx, userId);
    await tx.deleteFrom('user_roles').where('user_id', '=', userId).execute();
    await this.insertRoles(tx, actor.tenantId, userId, roles);
    await this.assertAdminRemains(tx);
    await this.record(tx, actor, 'user.roles_changed', userId, { from: before.roles, to: roles }, meta);
    return this.get(tx, userId);
  }

  async setActive(
    tx: Tx,
    actor: Principal,
    userId: string,
    active: boolean,
    meta: RequestMeta,
  ): Promise<UserSummary> {
    await this.lockTenant(tx, actor.tenantId);
    const before = await this.get(tx, userId);
    if (before.active === active) return before;
    await tx.updateTable('users').set({ active }).where('id', '=', userId).execute();
    if (!active) {
      await this.assertAdminRemains(tx);
      await revokeUserSessions(tx, userId, 'deactivated');
      await tx
        .updateTable('auth_tokens')
        .set({ used_at: new Date() })
        .where('user_id', '=', userId)
        .where('used_at', 'is', null)
        .execute();
    }
    await this.record(tx, actor, active ? 'user.activated' : 'user.deactivated', userId, {}, meta);
    return this.get(tx, userId);
  }

  /** One stable row per tenant serialises admin changes, so two cannot remove each other. */
  private async lockTenant(tx: Tx, tenantId: string): Promise<void> {
    await tx.selectFrom('tenants').select('id').where('id', '=', tenantId).forNoKeyUpdate().execute();
  }

  /** Only an active administrator who can actually sign in counts. */
  private async assertAdminRemains(tx: Tx): Promise<void> {
    const admin = await tx
      .selectFrom('users')
      .innerJoin('user_roles', 'user_roles.user_id', 'users.id')
      .select('users.id')
      .where('user_roles.role', '=', 'tenant_admin')
      .where('users.active', '=', true)
      .where('users.password_hash', 'is not', null)
      .limit(1)
      .executeTakeFirst();
    if (!admin) {
      throw new AppError(409, 'LAST_ADMIN_PROTECTED', 'The last administrator cannot be removed.');
    }
  }

  private async insertRoles(tx: Tx, tenantId: string, userId: string, roles: StaffRole[]) {
    await tx
      .insertInto('user_roles')
      .values(roles.map((role) => ({ tenant_id: tenantId, user_id: userId, role })))
      .execute();
  }

  private record(
    tx: Tx,
    actor: Principal,
    action: AuditAction,
    userId: string,
    changes: Record<string, unknown>,
    meta: RequestMeta,
  ) {
    return this.audit.record(
      tx,
      actor.tenantId,
      { actor: { type: 'user', userId: actor.userId }, action, entity: 'user', entityId: userId, changes },
      meta,
    );
  }
}
