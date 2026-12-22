import type { AuditAction } from '@core-field/validation';
import { Injectable } from '@nestjs/common';
import type { AuditEntry, Page } from '@core-field/shared-types';
import type { Tx } from '../../kernel/database/database.js';
import type { RequestMeta } from '../../kernel/request.js';

export type Actor =
  | { type: 'user'; userId: string }
  | { type: 'customer'; customerId: string }
  | { type: 'system' };

export interface AuditRecord {
  actor: Actor;
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  changes?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  /** Written in the caller's transaction, so an event exists only if its change does. */
  async record(tx: Tx, tenantId: string, record: AuditRecord, meta: RequestMeta): Promise<void> {
    await tx
      .insertInto('audit_log')
      .values({
        tenant_id: tenantId,
        actor_type: record.actor.type,
        user_id: record.actor.type === 'user' ? record.actor.userId : null,
        customer_id: record.actor.type === 'customer' ? record.actor.customerId : null,
        action: record.action,
        entity: record.entity,
        entity_id: record.entityId ?? null,
        changes: record.changes ? JSON.stringify(record.changes) : null,
        request_id: meta.requestId,
        source: 'api',
        ip_address: meta.ip,
        user_agent: meta.userAgent,
      })
      .execute();
  }

  /** The common case: a signed-in member of staff changed one record. */
  byStaff(
    tx: Tx,
    staff: { tenantId: string; userId: string },
    action: AuditAction,
    entity: string,
    entityId: string,
    meta: RequestMeta,
    changes: Record<string, unknown> = {},
  ): Promise<void> {
    return this.record(
      tx,
      staff.tenantId,
      { actor: { type: 'user', userId: staff.userId }, action, entity, entityId, changes },
      meta,
    );
  }

  /** Newest first. The cursor is the last ID of the previous page. */
  async list(
    tx: Tx, limit: number, cursor?: string,
    filter: { entity?: string; action?: string; userId?: string } = {},
  ): Promise<Page<AuditEntry>> {
    let query = tx
      .selectFrom('audit_log')
      .select([
        'id',
        'at',
        'actor_type',
        'user_id',
        'action',
        'entity',
        'entity_id',
        'changes',
        'request_id',
      ])
      .orderBy('id', 'desc')
      .limit(limit + 1);
    if (cursor) query = query.where('id', '<', cursor);
    if (filter.entity) query = query.where('entity', '=', filter.entity);
    if (filter.action) query = query.where('action', 'like', `${filter.action.replace(/[\\%_]/g, '\\$&')}%`);
    if (filter.userId) query = query.where('user_id', '=', filter.userId);
    const rows = await query.execute();
    const items = rows.slice(0, limit).map((row) => ({
      id: String(row.id),
      at: row.at.toISOString(),
      actorType: row.actor_type,
      userId: row.user_id,
      action: row.action,
      entity: row.entity,
      entityId: row.entity_id,
      changes: row.changes,
      requestId: row.request_id,
    }));
    return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
  }
}
