/**
 * Payment reminders by email (PO-22). A reminder is a row, written in the same transaction as the
 * message that sends it, and one rule can only have one row for each invoice. So however often the
 * sweep runs, or runs twice at once, each reminder goes out once.
 */
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError } from '../../kernel/errors.js';
import { compareMoney } from '../../kernel/money.js';
import { addToOutbox } from '../../kernel/outbox.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import { InvoicesService, lockInvoice, notIssued, settlement } from './invoices.service.js';

/** A day the worker was down is caught up, but a new rule does not write to everyone at once. */
const CATCH_UP_DAYS = 3;

@Injectable()
export class RemindersService {
  constructor(
    private readonly audit: AuditService,
    private readonly invoices: InvoicesService,
  ) {}

  async rules(tx: Tx): Promise<{ offsetDays: number[] }> {
    const rows = await tx.selectFrom('payment_reminder_rules').select('offset_days').orderBy('offset_days').execute();
    return { offsetDays: rows.map((r) => r.offset_days) };
  }

  async setRules(tx: Tx, staff: Principal, offsetDays: number[], meta: RequestMeta) {
    await tx.deleteFrom('payment_reminder_rules').execute();
    if (offsetDays.length) {
      await tx.insertInto('payment_reminder_rules')
        .values(offsetDays.map((offset_days) => ({ tenant_id: staff.tenantId, offset_days }))).execute();
    }
    await this.audit.byStaff(tx, staff, 'reminder_rules.updated', 'reminder_rules', staff.tenantId, meta, { offsetDays });
    return this.rules(tx);
  }

  /** Asked for by a person, for one invoice. */
  async send(tx: Tx, staff: Principal, id: string, meta: RequestMeta) {
    const invoice = await lockInvoice(tx, id);
    if (invoice.document_status !== 'issued') throw notIssued();
    if (compareMoney((await settlement(tx, id)).balance, '0') <= 0) {
      throw new AppError(409, 'NOTHING_OWED', 'Nothing is owed on this invoice.');
    }
    const customer = await tx.selectFrom('customers').select(['email', 'archived_at']).where('id', '=', invoice.customer_id).executeTakeFirstOrThrow();
    if (!customer.email) throw new AppError(409, 'CUSTOMER_HAS_NO_EMAIL', 'This customer has no email address.');
    const reminder = await tx.insertInto('invoice_reminders').values({
      tenant_id: staff.tenantId, invoice_id: id, customer_id: invoice.customer_id, offset_days: null,
      sent_to: customer.email, requested_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await addToOutbox(tx, staff.tenantId, 'invoice.reminder', { reminderId: reminder.id });
    await this.audit.byStaff(tx, staff, 'invoice.reminder_sent', 'invoice', id, meta, { number: String(invoice.number) });
    return this.invoices.get(tx, id);
  }

  /** Run by the worker for one company. Returns how many were queued. */
  async sweep(tx: Tx, tenantId: string): Promise<number> {
    // For each open invoice only the newest rule that has come due: nobody gets three at once.
    const { rows } = await sql<{ id: string }>`
      insert into invoice_reminders (tenant_id, invoice_id, customer_id, offset_days, sent_to)
      select distinct on (s.invoice_id) s.tenant_id, s.invoice_id, s.customer_id, r.offset_days, c.email
      from invoice_settlement s
      join payment_reminder_rules r on r.tenant_id = s.tenant_id
      join customers c on c.tenant_id = s.tenant_id and c.id = s.customer_id
      where s.tenant_id = ${tenantId} and s.document_status = 'issued' and s.balance > 0
        and s.due_on + r.offset_days between s.today - ${sql.lit(CATCH_UP_DAYS)} and s.today
        and c.email is not null and c.archived_at is null
        and not exists (select 1 from invoice_reminders x where x.tenant_id = s.tenant_id
          and x.invoice_id = s.invoice_id and x.offset_days >= r.offset_days)
      order by s.invoice_id, r.offset_days desc
      on conflict (tenant_id, invoice_id, offset_days) where offset_days is not null do nothing
      returning id`.execute(tx);
    for (const { id } of rows) await addToOutbox(tx, tenantId, 'invoice.reminder', { reminderId: id });
    return rows.length;
  }

  /** Null once nothing is owed any more: a reminder that waited must not chase a paid invoice. */
  async mailFor(tx: Tx, reminderId: string) {
    const row = await tx.selectFrom('invoice_reminders as m')
      .innerJoin('invoice_settlement as s', (join) => join.onRef('s.tenant_id', '=', 'm.tenant_id').onRef('s.invoice_id', '=', 'm.invoice_id'))
      .innerJoin('invoices as i', (join) => join.onRef('i.tenant_id', '=', 'm.tenant_id').onRef('i.id', '=', 'm.invoice_id'))
      .innerJoin('tenants as t', 't.id', 'm.tenant_id')
      .select(['m.sent_to', 'i.number', 'i.currency', 's.balance', 's.due_on', 's.state', 't.name', 't.currency_decimals'])
      .where('m.id', '=', reminderId).where('s.document_status', '=', 'issued').where('s.balance', '>', '0')
      .executeTakeFirst();
    return row
      ? {
          to: row.sent_to, company: row.name, number: String(row.number), dueOn: row.due_on!, overdue: row.state === 'overdue',
          amount: `${row.currency} ${withDecimals(row.balance, row.currency_decimals)}`,
        }
      : null;
  }
}

/** "12.500" with two decimals is "12.50". The digits dropped are always zeros. */
const withDecimals = (value: string, decimals: number) =>
  decimals === 0 ? value.split('.')[0]! : value.slice(0, value.length - (3 - decimals));
