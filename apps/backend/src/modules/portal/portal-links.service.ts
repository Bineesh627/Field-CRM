/** Staff issuing, listing and revoking the links that let a customer in. */
import { Inject, Injectable } from '@nestjs/common';
import type { IssuedPortalLink, PortalLink } from '@core-field/shared-types';
import { PORTAL_LINK_DEFAULT_DAYS } from '@core-field/validation';
import { randomToken, sha256 } from '../../kernel/auth/crypto.js';
import type { Principal } from '../../kernel/auth/principal.js';
import { CONFIG, type Config, portalUrl } from '../../kernel/config.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, notFound } from '../../kernel/errors.js';
import { addToOutbox } from '../../kernel/outbox.js';
import type { RequestMeta, ResolvedTenant } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreatePortalLinkDto } from './dto.js';

@Injectable()
export class PortalLinksService {
  constructor(
    @Inject(CONFIG) private readonly config: Config,
    private readonly audit: AuditService,
  ) {}

  /**
   * With "copy", the address is returned once and never stored. With "email", the worker makes
   * the token when it sends, so no raw token passes through the database or the queue.
   */
  async issue(
    tx: Tx, staff: Principal, tenant: ResolvedTenant, customerId: string, dto: CreatePortalLinkDto,
    meta: RequestMeta,
  ): Promise<IssuedPortalLink> {
    const customer = await tx.selectFrom('customers').select(['email', 'archived_at'])
      .where('tenant_id', '=', staff.tenantId).where('id', '=', customerId)
      .forShare().executeTakeFirst();
    if (!customer) throw notFound();
    if (customer.archived_at) {
      throw new AppError(409, 'CUSTOMER_ARCHIVED', 'Restore the customer before giving portal access.');
    }
    const sentTo = dto.delivery === 'email' ? customer.email : null;
    if (dto.delivery === 'email' && !sentTo) {
      throw new AppError(409, 'CUSTOMER_HAS_NO_EMAIL', 'This customer has no email address.');
    }

    const token = randomToken();
    const expiresAt = new Date(Date.now() + (dto.days ?? PORTAL_LINK_DEFAULT_DAYS) * 86_400_000);
    const { id } = await tx.insertInto('portal_links')
      .values({
        tenant_id: staff.tenantId,
        customer_id: customerId,
        // For email this hash matches nothing anyone holds until the worker replaces it.
        token_hash: sha256(token),
        expires_at: expiresAt,
        revoked_at: null,
        revoked_by: null,
        sent_to: sentTo,
        created_by: staff.userId,
        last_used_at: null,
      })
      .returning('id').executeTakeFirstOrThrow();
    if (sentTo) await addToOutbox(tx, staff.tenantId, 'portal.link_requested', { linkId: id });
    await this.audit.byStaff(tx, staff, 'portal_link.created', 'portal_link', id, meta, {
      customerId, delivery: dto.delivery, expiresAt: expiresAt.toISOString(),
    });
    return {
      id,
      expiresAt: expiresAt.toISOString(),
      ...(sentTo ? { sentTo } : { url: portalUrl(this.config, tenant.slug, token) }),
    };
  }

  async list(tx: Tx, staff: Principal, customerId: string): Promise<PortalLink[]> {
    const customer = await tx.selectFrom('customers').select('id')
      .where('tenant_id', '=', staff.tenantId).where('id', '=', customerId).executeTakeFirst();
    if (!customer) throw notFound();
    const rows = await linkQuery(tx, staff.tenantId)
      .where('l.customer_id', '=', customerId)
      .orderBy('l.created_at', 'desc').orderBy('l.id').limit(50).execute();
    return rows.map(view);
  }

  /** Ends the link and every session it opened. Revoking twice changes nothing. */
  async revoke(tx: Tx, staff: Principal, id: string, meta: RequestMeta): Promise<PortalLink> {
    const link = await tx.selectFrom('portal_links').select(['customer_id', 'revoked_at'])
      .where('tenant_id', '=', staff.tenantId).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!link) throw notFound();
    const now = new Date();
    if (!link.revoked_at) {
      await tx.updateTable('portal_links').set({ revoked_at: now, revoked_by: staff.userId })
        .where('tenant_id', '=', staff.tenantId).where('id', '=', id).execute();
      await this.audit.byStaff(tx, staff, 'portal_link.revoked', 'portal_link', id, meta, {
        customerId: link.customer_id,
      });
    }
    await tx.updateTable('portal_sessions').set({ revoked_at: now })
      .where('tenant_id', '=', staff.tenantId).where('link_id', '=', id).where('revoked_at', 'is', null)
      .execute();
    return view(await linkQuery(tx, staff.tenantId).where('l.id', '=', id).executeTakeFirstOrThrow());
  }
}

function linkQuery(tx: Tx, tenantId: string) {
  return tx.selectFrom('portal_links as l')
    .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'l.tenant_id').onRef('u.id', '=', 'l.created_by'))
    .select(['l.id', 'l.created_at', 'l.expires_at', 'l.revoked_at', 'l.last_used_at', 'l.sent_to', 'u.name as created_by_name'])
    .where('l.tenant_id', '=', tenantId);
}

function view(row: Awaited<ReturnType<ReturnType<typeof linkQuery>['executeTakeFirstOrThrow']>>): PortalLink {
  return {
    id: row.id,
    state: row.revoked_at ? 'revoked' : row.expires_at <= new Date() ? 'expired' : 'active',
    createdAt: row.created_at.toISOString(),
    createdBy: row.created_by_name,
    expiresAt: row.expires_at.toISOString(),
    revokedAt: row.revoked_at?.toISOString() ?? null,
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    sentTo: row.sent_to,
  };
}
