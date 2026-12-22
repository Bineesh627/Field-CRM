/** Writes to the lead tables that need nothing else, so the import worker can use them too. */
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Tx } from '../../kernel/database/database.js';
import { trimmed } from '../../kernel/patch.js';

export interface NewLead {
  name: string;
  phone?: string | null;
  email?: string | null;
  service?: string | null;
  notes?: string | null;
  source?: string | null;
  assignedTo?: string | null;
}

export interface Actor {
  tenantId: string;
  userId: string;
}

export type ActivityType =
  | 'created' | 'called' | 'email_sent' | 'message_sent' | 'note_added' | 'status_changed'
  | 'assigned' | 'follow_up_scheduled' | 'converted' | 'marked_lost';

@Injectable()
export class LeadRecords {
  async insert(tx: Tx, actor: Actor, input: NewLead): Promise<string> {
    const { id } = await tx.insertInto('leads')
      .values({
        tenant_id: actor.tenantId,
        name: input.name.trim(),
        phone: trimmed(input.phone),
        email: trimmed(input.email),
        service: trimmed(input.service),
        notes: trimmed(input.notes),
        source: trimmed(input.source),
        next_follow_up_at: null,
        assigned_to: input.assignedTo ?? null,
        customer_id: null,
        converted_at: null,
        converted_by: null,
        converted_job_id: null,
        conversion_source: null,
        lost_reason: null,
        created_by: actor.userId,
      })
      .returning('id').executeTakeFirstOrThrow();
    await this.activity(tx, actor, id, 'created', input.source ? { source: input.source } : {});
    return id;
  }

  async activity(
    tx: Tx, actor: Actor, leadId: string, type: ActivityType, details: Record<string, unknown> = {},
  ): Promise<string> {
    const { id } = await tx.insertInto('lead_activities')
      .values({
        tenant_id: actor.tenantId,
        lead_id: leadId,
        actor_id: actor.userId,
        activity_type: type,
        details: JSON.stringify(details),
      })
      .returning('id').executeTakeFirstOrThrow();
    return id;
  }

  async lockForDuplicateCheck(tx: Tx, tenantId: string): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`leads:${tenantId}`}, 0))`.execute(tx);
  }

  /** A lead with the same phone or email, or the same name and service when it has neither. */
  async findDuplicate(tx: Tx, input: NewLead): Promise<string | null> {
    const phone = input.phone?.trim() || null;
    const email = input.email?.trim() || null;
    let query = tx.selectFrom('leads').select('id').orderBy('created_at').limit(1);
    if (phone || email) {
      query = query.where((eb) => eb.or([
        ...(phone ? [eb('phone_normalized', '=', sql<string>`normalize_phone(${phone})`)] : []),
        ...(email ? [eb('email', '=', email)] : []),
      ]));
    } else {
      query = query
        .where(sql<string>`lower(name)`, '=', input.name.trim().toLowerCase())
        .where(sql<string>`lower(coalesce(service, ''))`, '=', (input.service ?? '').trim().toLowerCase());
    }
    return (await query.executeTakeFirst())?.id ?? null;
  }
}
