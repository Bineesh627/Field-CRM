import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PortalMe } from '@core-field/shared-types';
import { sha256 } from '../../kernel/auth/crypto.js';
import { type PortalPrincipal, PortalTokens } from '../../kernel/auth/portal-token.js';
import { CONFIG, type Config } from '../../kernel/config.js';
import { Database, type Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import { RedisService } from '../../kernel/redis.js';
import type { RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';

/** One answer for a link that is unknown, expired or revoked, so none can be told apart. */
const linkRefused = () =>
  new AppError(401, 'PORTAL_LINK_INVALID', 'This link is not valid any more. Ask the company for a new one.');

@Injectable()
export class PortalSessionService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly db: Database,
    private readonly redis: RedisService,
    private readonly tokens: PortalTokens,
    private readonly audit: AuditService,
  ) {}

  /** Exchanges a magic link for a short session. The link itself stays usable until it ends. */
  async exchange(tenant: ResolvedTenant, linkToken: string, meta: RequestMeta) {
    await this.redis.consume(`portal-link:${tenant.id}:${meta.ip}`, 30, 900);
    return this.db.withTenant(tenant.id, async (tx) => {
      const now = new Date();
      const link = await tx.selectFrom('portal_links as l')
        .innerJoin('customers as c', (join) => join
          .onRef('c.tenant_id', '=', 'l.tenant_id')
          .onRef('c.id', '=', 'l.customer_id'))
        .select(['l.id', 'l.customer_id', 'l.expires_at'])
        // The tenant as well as the hash (SEC-15): the subdomain decides which company this is.
        .where('l.tenant_id', '=', tenant.id)
        .where('l.token_hash', '=', sha256(linkToken))
        .where('l.revoked_at', 'is', null)
        .where('l.expires_at', '>', now)
        .where('c.archived_at', 'is', null)
        // Orders this against a revocation of the same link.
        .forShare('l')
        .executeTakeFirst();
      if (!link) throw linkRefused();

      const sessionId = randomUUID();
      const expiresAt = new Date(Math.min(
        now.getTime() + this.config.PORTAL_SESSION_TTL_MINUTES * 60_000,
        link.expires_at.getTime(),
      ));
      const token = await this.tokens.sign(
        { tenantId: tenant.id, customerId: link.customer_id, sessionId }, expiresAt,
      );
      await tx.insertInto('portal_sessions')
        .values({
          id: sessionId,
          tenant_id: tenant.id,
          customer_id: link.customer_id,
          link_id: link.id,
          token_hash: sha256(token),
          expires_at: expiresAt,
          revoked_at: null,
          ip_address: meta.ip,
          user_agent: meta.userAgent,
        })
        .execute();
      await tx.updateTable('portal_links').set({ last_used_at: now })
        .where('tenant_id', '=', tenant.id).where('id', '=', link.id).execute();
      await this.audit.record(tx, tenant.id, {
        actor: { type: 'customer', customerId: link.customer_id },
        action: 'portal.signed_in', entity: 'portal_link', entityId: link.id,
      }, meta);
      return { token, expiresAt };
    });
  }

  async me(tx: Tx, who: PortalPrincipal): Promise<PortalMe> {
    const row = await tx.selectFrom('customers')
      .innerJoin('tenants', 'tenants.id', 'customers.tenant_id')
      .select([
        'customers.name as customer', 'tenants.name as company', 'tenants.currency',
        'tenants.timezone', 'tenants.locale',
      ])
      .where('customers.tenant_id', '=', who.tenantId)
      .where('customers.id', '=', who.customerId)
      .executeTakeFirstOrThrow();
    return {
      customerName: row.customer,
      companyName: row.company,
      currency: row.currency,
      timezone: row.timezone,
      locale: row.locale,
      sessionExpiresAt: who.expiresAt.toISOString(),
    };
  }

  async end(tx: Tx, who: PortalPrincipal, meta: RequestMeta): Promise<void> {
    await tx.updateTable('portal_sessions').set({ revoked_at: new Date() })
      .where('tenant_id', '=', who.tenantId)
      .where('customer_id', '=', who.customerId)
      .where('id', '=', who.sessionId)
      .execute();
    await this.audit.record(tx, who.tenantId, {
      actor: { type: 'customer', customerId: who.customerId },
      action: 'portal.signed_out', entity: 'portal_session', entityId: who.sessionId,
    }, meta);
  }
}
