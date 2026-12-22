import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { StaffTokens } from '../../kernel/auth/access-token.js';
import { type AuthTokenKind, consumeAuthToken } from '../../kernel/auth/auth-tokens.js';
import { hashPassword, randomToken, sha256, verifyPassword } from '../../kernel/auth/crypto.js';
import { type Cookies, deviceRevoked, presentedDevice, sessionEnd } from '../../kernel/auth/devices.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { revokeSessionFamily, revokeUserSessions } from '../../kernel/auth/sessions.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { AppError, unauthenticated } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import { RedisService } from '../../kernel/redis.js';
import type { RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';

export interface IssuedSession {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  refreshExpiresAt: Date;
}

const DAY = 86_400_000;
const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'The email or password is not correct.');
const invalidToken = () =>
  new AppError(400, 'INVALID_TOKEN', 'This link is not valid or has expired.');

@Injectable()
export class AuthService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: Database,
    private readonly redis: RedisService,
    private readonly tokens: StaffTokens,
    private readonly audit: AuditService,
  ) {}

  async login(
    tenant: ResolvedTenant,
    email: string,
    password: string,
    meta: RequestMeta,
    cookies?: Cookies,
  ): Promise<IssuedSession> {
    const account = `login:account:${tenant.id}:${sha256(email.toLowerCase())}`;
    await this.redis.consume(`login:ip:${meta.ip}`, 50, 900);
    await this.redis.consume(account, 10, 900);

    const user = await this.db.withTenant(tenant.id, (tx) =>
      tx
        .selectFrom('users')
        .select(['id', 'password_hash', 'active'])
        .where('email', '=', email)
        .executeTakeFirst(),
    );
    const matches = await verifyPassword(user?.password_hash, password);

    if (!user || !matches || !user.active) {
      await this.db.withTenant(tenant.id, (tx) =>
        this.audit.record(
          tx,
          tenant.id,
          { actor: { type: 'system' }, action: 'auth.login_failed', entity: 'user', entityId: user?.id },
          meta,
        ),
      );
      throw invalidCredentials();
    }

    const session = await this.db.withTenant(tenant.id, async (tx) => {
      // Re-checked under a lock so a deactivation in flight cannot be outrun.
      const current = await tx
        .selectFrom('users')
        .select('id')
        .where('id', '=', user.id)
        .where('active', '=', true)
        .forShare()
        .executeTakeFirst();
      if (!current) return null;
      // A right password does not bring a revoked device back.
      const device = await presentedDevice(tx, user.id, cookies);
      if (device?.revoked_at) return 'revoked' as const;
      const familyId = randomUUID();
      const familyExpiresAt = new Date(Date.now() + this.config.SESSION_ABSOLUTE_TTL_DAYS * DAY);
      const created = await this.createSession(
        tx, tenant.id, user.id, familyId, familyExpiresAt, meta, device?.id ?? null,
      );
      await this.audit.record(
        tx,
        tenant.id,
        { actor: { type: 'user', userId: user.id }, action: 'auth.login', entity: 'user', entityId: user.id },
        meta,
      );
      return { ...created, familyId };
    });
    if (!session) throw invalidCredentials();
    await this.redis.reset(account);
    if (session === 'revoked') throw deviceRevoked();

    return this.issue(tenant.id, user.id, session.familyId, session);
  }

  /** Rotates the refresh token. Presenting an already rotated one ends the whole session. */
  async refresh(
    tenant: ResolvedTenant,
    refreshToken: string | undefined,
    meta: RequestMeta,
    cookies?: Cookies,
  ): Promise<IssuedSession> {
    if (!refreshToken) throw unauthenticated();

    // Failures are returned, not thrown, so that revocations are committed.
    const rotated = await this.db.withTenant(tenant.id, async (tx) => {
      const session = await tx
        .selectFrom('sessions')
        .selectAll()
        .where('tenant_id', '=', tenant.id)
        .where('refresh_hash', '=', sha256(refreshToken))
        .forUpdate()
        .executeTakeFirst();
      if (!session) return null;

      if (session.revoked_at) {
        if (session.revoked_reason === 'rotated') {
          await revokeSessionFamily(tx, session.family_id, 'reuse');
          await this.audit.record(
            tx,
            tenant.id,
            {
              actor: { type: 'system' },
              action: 'auth.refresh_reuse_detected',
              entity: 'user',
              entityId: session.user_id,
            },
            meta,
          );
          return null;
        }
        return sessionEnd(tx, session.family_id);
      }
      // A session tied to a device is worth nothing without that device's credential.
      if (session.device_id) {
        const device = await presentedDevice(tx, session.user_id, cookies);
        if (device?.id !== session.device_id || device.revoked_at) return null;
        await tx.updateTable('user_devices').set({ last_seen_at: new Date() })
          .where('id', '=', session.device_id).execute();
      }
      if (session.expires_at <= new Date() || session.family_expires_at <= new Date()) return null;

      const user = await tx
        .selectFrom('users')
        .select('id')
        .where('id', '=', session.user_id)
        .where('active', '=', true)
        .executeTakeFirst();
      if (!user) {
        await revokeSessionFamily(tx, session.family_id, 'deactivated');
        return null;
      }

      const next = await this.createSession(
        tx,
        tenant.id,
        session.user_id,
        session.family_id,
        session.family_expires_at,
        meta,
        session.device_id,
      );
      await tx
        .updateTable('sessions')
        .set({ revoked_at: new Date(), revoked_reason: 'rotated', replaced_by: next.sessionId })
        .where('id', '=', session.id)
        .execute();
      return { ...next, userId: session.user_id, familyId: session.family_id };
    });

    if (!rotated) throw unauthenticated();
    if (rotated instanceof AppError) throw rotated;
    return this.issue(tenant.id, rotated.userId, rotated.familyId, rotated);
  }

  async logout(staff: Principal, meta: RequestMeta): Promise<void> {
    await this.db.withTenant(staff.tenantId, async (tx) => {
      await revokeSessionFamily(tx, staff.sessionFamilyId, 'logout');
      await this.audit.record(
        tx,
        staff.tenantId,
        { actor: { type: 'user', userId: staff.userId }, action: 'auth.logout', entity: 'user', entityId: staff.userId },
        meta,
      );
    });
  }

  /** Behaves the same whether or not the account exists. The worker sends the email. */
  async forgotPassword(tenant: ResolvedTenant, email: string, meta: RequestMeta): Promise<void> {
    await this.redis.consume(`forgot:ip:${meta.ip}`, 20, 3600);
    await this.redis.consume(`forgot:account:${tenant.id}:${sha256(email.toLowerCase())}`, 3, 3600);
    await this.db.withTenant(tenant.id, async (tx) => {
      const user = await tx
        .selectFrom('users')
        .select('id')
        .where('email', '=', email)
        .where('active', '=', true)
        .executeTakeFirst();
      if (!user) return;
      await addToOutbox(tx, tenant.id, 'auth.password_reset', { userId: user.id });
      await this.audit.record(
        tx,
        tenant.id,
        {
          actor: { type: 'system' },
          action: 'auth.password_reset_requested',
          entity: 'user',
          entityId: user.id,
        },
        meta,
      );
    });
  }

  /** Completes a password reset or an invitation. Either way every session ends. */
  async setPassword(
    tenant: ResolvedTenant,
    kind: AuthTokenKind,
    token: string,
    password: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.redis.consume(`set-password:ip:${meta.ip}`, 30, 3600);
    const hash = await hashPassword(password);
    await this.db.withTenant(tenant.id, async (tx) => {
      const userId = await consumeAuthToken(tx, tenant.id, token, kind);
      if (!userId) throw invalidToken();
      const updated = await tx
        .updateTable('users')
        .set({ password_hash: hash, email_verified_at: new Date() })
        .where('id', '=', userId)
        .where('active', '=', true)
        .returning('id')
        .executeTakeFirst();
      if (!updated) throw invalidToken();
      await revokeUserSessions(tx, userId, 'password_reset');
      await this.audit.record(
        tx,
        tenant.id,
        {
          actor: { type: 'user', userId },
          action: kind === 'invitation' ? 'auth.invitation_accepted' : 'auth.password_reset',
          entity: 'user',
          entityId: userId,
        },
        meta,
      );
    });
  }

  private async createSession(
    tx: Tx,
    tenantId: string,
    userId: string,
    familyId: string,
    familyExpiresAt: Date,
    meta: RequestMeta,
    deviceId: string | null,
  ) {
    const refreshToken = randomToken();
    const refreshExpiresAt = new Date(
      Math.min(Date.now() + this.config.REFRESH_TOKEN_TTL_DAYS * DAY, familyExpiresAt.getTime()),
    );
    const row = await tx
      .insertInto('sessions')
      .values({
        tenant_id: tenantId,
        user_id: userId,
        family_id: familyId,
        refresh_hash: sha256(refreshToken),
        expires_at: refreshExpiresAt,
        family_expires_at: familyExpiresAt,
        replaced_by: null,
        revoked_at: null,
        revoked_reason: null,
        user_agent: meta.userAgent,
        ip_address: meta.ip,
        device_id: deviceId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { sessionId: row.id, refreshToken, refreshExpiresAt };
  }

  private async issue(
    tenantId: string,
    userId: string,
    sessionFamilyId: string,
    session: { refreshToken: string; refreshExpiresAt: Date },
  ): Promise<IssuedSession> {
    return {
      accessToken: await this.tokens.sign({ tenantId, userId, sessionFamilyId }),
      expiresIn: this.config.ACCESS_TOKEN_TTL_SECONDS,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
    };
  }
}
