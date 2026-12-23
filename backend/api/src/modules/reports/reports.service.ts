/**
 * Reports read the same records as the screens and never keep figures of their own. Every metric
 * has one definition, given in docs/API_CONTRACT.md and shown next to the figure. The windows used
 * here are defaults that the company has not yet confirmed (PO-27).
 *
 * The finance and stock reports check themselves: each figure that can be reached in two ways is,
 * and any difference is reported rather than hidden.
 */
import { Injectable } from '@nestjs/common';
import type {
  DocumentTotalsOnly, FinanceReport, Metric, OperationsReport, Reconciliation, SalesReport, StockReport, TechnicianMetrics,
} from '@core-field/shared-types';
import { ARRIVAL_TOLERANCE_MINUTES, MAX_REPORT_DAYS, type MovementReason, REVISIT_WINDOW_DAYS } from '@core-field/validation';
import { type RawBuilder, sql } from 'kysely';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { forbidden, invalid, notFound } from '../../kernel/errors.js';
import { fromUnits, toUnits } from '../../kernel/money.js';

export interface Period {
  from: string;
  to: string;
}
interface Bounds {
  tenant: string;
  start: Date;
  end: Date;
}

const REVISIT = sql.lit(REVISIT_WINDOW_DAYS);
const TOLERANCE = sql.lit(ARRIVAL_TOLERANCE_MINUTES);

/** The moments at which the period starts and ends, by the company's clock. */
export async function boundsOf(tx: Tx, tenantId: string, period: Period): Promise<Bounds> {
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000;
  if (days < 0) throw invalid('The end must not be before the start.');
  if (days >= MAX_REPORT_DAYS) throw invalid(`A period can cover at most ${MAX_REPORT_DAYS} days.`);
  const { rows } = await sql<{ start: Date; end: Date }>`
    select ${period.from}::date::timestamp at time zone timezone as start,
           (${period.to}::date + 1)::timestamp at time zone timezone as "end"
    from tenants where id = ${tenantId}`.execute(tx);
  return { tenant: tenantId, ...rows[0]! };
}

@Injectable()
export class ReportsService {
  async operations(tx: Tx, staff: Principal, period: Period): Promise<OperationsReport> {
    const b = await boundsOf(tx, staff.tenantId, period);
    const [flow] = (await sql<{ created: string; cancelled: string; visits: string }>`
      select (select count(*) from jobs where tenant_id = ${b.tenant} and created_at >= ${b.start} and created_at < ${b.end}) as created,
        (select count(*) from jobs where tenant_id = ${b.tenant} and cancelled_at >= ${b.start} and cancelled_at < ${b.end}) as cancelled,
        (select count(*) from contract_visits v join jobs j on j.tenant_id = v.tenant_id and j.id = v.job_id
          where v.tenant_id = ${b.tenant} and v.released_at is null
            and j.actual_completed_at >= ${b.start} and j.actual_completed_at < ${b.end}) as visits`.execute(tx)).rows;
    const [all] = await this.jobFigures(tx, b, null, false);
    return {
      ...period,
      metrics: [
        count('jobs_created', flow!.created), ...jobMetrics(all!), count('jobs_cancelled', flow!.cancelled),
        count('contract_visits_used', flow!.visits),
      ],
      technicians: await this.technicians(tx, b, null),
    };
  }

  /** One person's own figures. Somebody else's need the wider permission. */
  async personal(tx: Tx, staff: Principal, period: Period, userId = staff.userId): Promise<TechnicianMetrics> {
    if (staff.permissions['report.view.personal'] !== 'all' && userId !== staff.userId) throw forbidden();
    const b = await boundsOf(tx, staff.tenantId, period);
    const user = await tx.selectFrom('users').select('name').where('id', '=', userId).executeTakeFirst();
    if (!user) throw notFound();
    const [own] = await this.technicians(tx, b, userId);
    return own ?? { userId, name: user.name, metrics: [...jobMetrics(NOTHING), ...timeMetrics({ worked: '0', open: '0', booked: '0' })] };
  }

  /** Everyone booked on a job is credited with it, so these do not add up to the company's total. */
  private async technicians(tx: Tx, b: Bounds, userId: string | null): Promise<TechnicianMetrics[]> {
    const jobs = await this.jobFigures(tx, b, userId, true);
    const only = userId ? sql`and user_id = ${userId}` : sql``;
    const { rows: time } = await sql<{ user_id: string; worked: string; open: string; booked: string }>`
      select user_id, sum(worked)::numeric(14,0) as worked, sum(open) as open, sum(booked)::numeric(14,0) as booked from (
        select user_id, coalesce(extract(epoch from check_out_at - check_in_at) / 60, 0) as worked,
          (check_out_at is null)::int as open, 0 as booked
        from staff_attendance where tenant_id = ${b.tenant} and check_in_at >= ${b.start} and check_in_at < ${b.end} ${only}
        union all
        select user_id, 0, 0, extract(epoch from upper(during) - lower(during)) / 60
        from job_assignments where tenant_id = ${b.tenant} and active and lower(during) >= ${b.start} and lower(during) < ${b.end} ${only}
      ) t group by user_id`.execute(tx);
    const ids = [...new Set([...jobs.map((j) => j.user_id!), ...time.map((t) => t.user_id)])];
    if (!ids.length) return [];
    const people = await tx.selectFrom('users').select(['id', 'name']).where('id', 'in', ids).orderBy('name').orderBy('id').execute();
    return people.map((p) => ({
      userId: p.id,
      name: p.name,
      metrics: [
        ...jobMetrics(jobs.find((j) => j.user_id === p.id) ?? NOTHING),
        ...timeMetrics(time.find((t) => t.user_id === p.id) ?? { worked: '0', open: '0', booked: '0' }),
      ],
    }));
  }

  private async jobFigures(tx: Tx, b: Bounds, userId: string | null, perPerson: boolean): Promise<JobFigures[]> {
    const who = perPerson
      ? sql`join job_assignments a on a.tenant_id = d.tenant_id and a.job_id = d.id and a.active ${userId ? sql`and a.user_id = ${userId}` : sql``}`
      : sql``;
    const { rows } = await sql<JobFigures>`
      with d as (
        select j.*, exists (select 1 from jobs r where r.tenant_id = j.tenant_id and r.parent_job_id = j.id
            and r.created_at >= j.actual_completed_at
            and r.created_at < j.actual_completed_at + ${REVISIT} * interval '1 day') as came_back,
          c.id as clock, c.response_breached_at, c.resolution_breached_at, f.rating
        from jobs j
        left join job_sla_instances c on c.tenant_id = j.tenant_id and c.job_id = j.id and c.status in ('met','breached')
        left join job_feedback f on f.tenant_id = j.tenant_id and f.job_id = j.id
        where j.tenant_id = ${b.tenant} and j.actual_completed_at >= ${b.start} and j.actual_completed_at < ${b.end})
      select ${perPerson ? sql`a.user_id` : sql`null::uuid as user_id`},
        count(*) as completed,
        count(*) filter (where d.parent_job_id is null) as first_visits,
        count(*) filter (where d.parent_job_id is null and not d.came_back) as fixed_first,
        count(*) filter (where d.parent_job_id is null and d.actual_completed_at + ${REVISIT} * interval '1 day' > now()) as still_open,
        count(*) filter (where d.parent_job_id is not null) as revisits,
        count(d.actual_started_at) as timed,
        (avg(extract(epoch from d.actual_completed_at - d.actual_started_at)) / 60)::numeric(14,1) as minutes,
        count(*) filter (where d.starts_at is not null and d.actual_started_at is not null) as planned,
        count(*) filter (where d.actual_started_at <= d.starts_at + ${TOLERANCE} * interval '1 minute') as on_time,
        count(d.clock) as clocks,
        count(d.clock) filter (where d.response_breached_at is null) as responded,
        count(d.clock) filter (where d.resolution_breached_at is null) as resolved,
        count(d.rating) as ratings, avg(d.rating)::numeric(4,2) as rating
      from d ${who} ${perPerson ? sql`group by a.user_id` : sql``}`.execute(tx);
    return rows;
  }

  async sales(tx: Tx, staff: Principal, period: Period): Promise<SalesReport> {
    const b = await boundsOf(tx, staff.tenantId, period);
    const within = (column: string) => sql`${sql.ref(column)} >= ${b.start} and ${sql.ref(column)} < ${b.end}`;
    const { rows: leads } = await sql<{ status: string; count: string }>`
      select status, count(*) from leads where tenant_id = ${b.tenant} and ${within('created_at')} group by status order by status`.execute(tx);
    const { rows: [q] } = await sql<{ sent: string; approved: string; rejected: string; contracts: string; renewals: string }>`
      select (select count(*) from quotation_revisions where tenant_id = ${b.tenant} and ${within('sent_at')}) as sent,
        (select count(*) from quotation_revisions where tenant_id = ${b.tenant} and status = 'approved' and ${within('decided_at')}) as approved,
        (select count(*) from quotation_revisions where tenant_id = ${b.tenant} and status = 'rejected' and ${within('decided_at')}) as rejected,
        (select count(*) from contracts where tenant_id = ${b.tenant} and ${within('created_at')}) as contracts,
        (select count(*) from contracts where tenant_id = ${b.tenant} and renews_contract_id is not null and ${within('created_at')}) as renewals`.execute(tx);
    const { rows: values } = await sql<{ currency: string; value: string }>`
      select currency, sum(total)::numeric(14,3) as value from quotation_revisions
      where tenant_id = ${b.tenant} and status = 'approved' and ${within('decided_at')} group by currency order by currency`.execute(tx);
    const created = leads.reduce((sum, l) => sum + Number(l.count), 0);
    const converted = Number(leads.find((l) => l.status === 'converted')?.count ?? 0);
    const decided = Number(q!.approved) + Number(q!.rejected);
    return {
      ...period,
      metrics: [
        count('leads_created', created), percent('lead_conversion', converted, created),
        count('quotations_sent', q!.sent), count('quotations_approved', q!.approved), count('quotations_rejected', q!.rejected),
        percent('quotation_approval', Number(q!.approved), decided),
        ...values.map((v): Metric => ({ key: 'quotations_value', value: v.value, unit: 'money', currency: v.currency })),
        count('contracts_created', q!.contracts), count('contracts_renewed', q!.renewals),
      ],
      leads: leads.map((l) => ({ status: l.status, count: Number(l.count) })),
    };
  }

  async finance(tx: Tx, staff: Principal, period: Period): Promise<FinanceReport> {
    const b = await boundsOf(tx, staff.tenantId, period);
    type Totals = { currency: string; kind: 'invoiced' | 'voided' | 'credited'; count: string; subtotal: string; tax: string; rounding: string; total: string };
    const { rows: documents } = await sql<Totals>`
      select currency, kind, count(*) as count, sum(subtotal)::numeric(14,3) as subtotal, sum(tax)::numeric(14,3) as tax,
        sum(rounding_adjustment)::numeric(14,3) as rounding, sum(total)::numeric(14,3) as total
      from (${financeDocuments(b)}) d group by currency, kind`.execute(tx);
    const { rows: taxes } = await sql<{ currency: string; name: string; rate: string; invoiced: string; voided: string; credited: string; net: string }>`
      select currency, name, rate_percent as rate, sum(amount) filter (where kind = 'invoiced')::numeric(14,3) as invoiced,
        coalesce(sum(amount) filter (where kind = 'voided'), 0)::numeric(14,3) as voided,
        coalesce(sum(amount) filter (where kind = 'credited'), 0)::numeric(14,3) as credited,
        sum(case kind when 'invoiced' then amount else -amount end)::numeric(14,3) as net
      from (
        select d.currency, d.kind, t.name, t.rate_percent, t.amount from (${financeDocuments(b)}) d
          join invoice_line_taxes t on t.tenant_id = d.tenant_id and t.invoice_id = d.id where d.kind <> 'credited'
        union all
        select d.currency, d.kind, x.name, x."ratePercent", x.amount from (${financeDocuments(b)}) d
          join credit_note_lines l on l.tenant_id = d.tenant_id and l.credit_note_id = d.id
          cross join lateral jsonb_to_recordset(l.taxes) as x(name text, "ratePercent" numeric(7,4), amount numeric(14,3))
          where d.kind = 'credited'
      ) t group by currency, name, rate_percent order by currency, name, rate_percent`.execute(tx);
    const { rows: money } = await sql<{ currency: string; received: string; refunded: string }>`
      select currency, sum(received)::numeric(14,3) as received, sum(refunded)::numeric(14,3) as refunded from (
        select i.currency, p.amount as received, 0 as refunded from payments p
          join invoices i on i.tenant_id = p.tenant_id and i.id = p.invoice_id
          where p.tenant_id = ${b.tenant} and p.paid_at >= ${b.start} and p.paid_at < ${b.end}
        union all
        select i.currency, 0, r.amount from refunds r join invoices i on i.tenant_id = r.tenant_id and i.id = r.invoice_id
          where r.tenant_id = ${b.tenant} and r.refunded_at >= ${b.start} and r.refunded_at < ${b.end}
      ) m group by currency`.execute(tx);
    type Owed = { currency: string; opening: string; outstanding: string; overdue: string; not_due: string; d30: string; d60: string; d90: string; older: string };
    const late = sql`(${period.to}::date - due_on)`;
    const { rows: owed } = await sql<Owed>`
      select currency, sum(opening)::numeric(14,3) as opening, sum(closing)::numeric(14,3) as outstanding,
        coalesce(sum(closing) filter (where closing > 0 and ${late} > 0), 0)::numeric(14,3) as overdue,
        coalesce(sum(closing) filter (where ${late} <= 0), 0)::numeric(14,3) as not_due,
        coalesce(sum(closing) filter (where ${late} between 1 and 30), 0)::numeric(14,3) as d30,
        coalesce(sum(closing) filter (where ${late} between 31 and 60), 0)::numeric(14,3) as d60,
        coalesce(sum(closing) filter (where ${late} between 61 and 90), 0)::numeric(14,3) as d90,
        coalesce(sum(closing) filter (where ${late} > 90), 0)::numeric(14,3) as older
      from (select i.currency, i.due_on, ${balanceAt(b.start)} as opening, ${balanceAt(b.end)} as closing
        from invoices i where i.tenant_id = ${b.tenant} and i.document_status in ('issued','void')) x
      group by currency`.execute(tx);

    const currencies = [...new Set([...documents, ...money, ...owed].map((r) => r.currency))].sort();
    const result: FinanceReport['currencies'] = currencies.map((currency) => {
      const of = (kind: Totals['kind']) => documents.find((d) => d.currency === currency && d.kind === kind);
      const m = money.find((r) => r.currency === currency);
      const o = owed.find((r) => r.currency === currency);
      const invoiced = totals(of('invoiced'));
      const voided = totals(of('voided'));
      const credited = totals(of('credited'));
      const less = (field: 'subtotal' | 'tax' | 'rounding' | 'total') => fromUnits(toUnits(invoiced[field]) - toUnits(voided[field]) - toUnits(credited[field]));
      return {
        currency, invoiced, voided, credited,
        net: {
          count: invoiced.count - voided.count, subtotal: less('subtotal'), tax: less('tax'), rounding: less('rounding'), total: less('total'),
        },
        received: m?.received ?? ZERO, refunded: m?.refunded ?? ZERO, outstanding: o?.outstanding ?? ZERO, overdue: o?.overdue ?? ZERO,
        ageing: { notDue: o?.not_due ?? ZERO, days30: o?.d30 ?? ZERO, days60: o?.d60 ?? ZERO, days90: o?.d90 ?? ZERO, older: o?.older ?? ZERO },
        taxes: taxes.filter((t) => t.currency === currency).map((t) => ({
          name: t.name, ratePercent: t.rate, invoiced: t.invoiced ?? ZERO, voided: t.voided, credited: t.credited, net: t.net,
        })),
      };
    });

    const opening = (currency: string) => toUnits(owed.find((o) => o.currency === currency)?.opening ?? ZERO);
    const checks = await this.financeChecks(tx, b);
    checks.push(
      // What was owed before, with everything that happened since, is what is owed after.
      compare('outstanding_rolls_forward', result, (c) =>
        opening(c.currency) + toUnits(c.net.total) - toUnits(c.received) + toUnits(c.refunded) === toUnits(c.outstanding)),
      compare('ageing_equals_outstanding', result, (c) =>
        Object.values(c.ageing).reduce((sum, v) => sum + toUnits(v), 0n) === toUnits(c.outstanding)),
      compare('tax_by_rate_equals_tax', result, (c) => c.taxes.reduce((sum, t) => sum + toUnits(t.net), 0n) === toUnits(c.net.tax)),
      compare('net_adds_up', result, (c) => toUnits(c.net.subtotal) + toUnits(c.net.tax) + toUnits(c.net.rounding) === toUnits(c.net.total)),
    );
    return { ...period, currencies: result, reconciliation: reconciliation(checks) };
  }

  /** Each compares two sets of stored records. A period's documents, and all payments on them. */
  private async financeChecks(tx: Tx, b: Bounds): Promise<Check[]> {
    const { rows } = await sql<{ key: string; compared: string; differences: string }>`
      with i as (select * from invoices where tenant_id = ${b.tenant} and issued_at >= ${b.start} and issued_at < ${b.end}),
      c as (select * from credit_notes where tenant_id = ${b.tenant} and issued_at >= ${b.start} and issued_at < ${b.end})
      select 'invoice_lines_equal_invoice' as key, count(*) as compared, count(*) filter (where s.net is distinct from i.subtotal
          or s.tax is distinct from i.tax or i.subtotal + i.tax + i.rounding_adjustment <> i.total) as differences
        from i cross join lateral (select sum(net_amount) as net, sum(tax_amount) as tax from invoice_lines l
          where l.tenant_id = i.tenant_id and l.invoice_id = i.id) s
      union all
      select 'line_taxes_equal_line_tax', count(*), count(*) filter (where l.tax_amount <> coalesce(t.tax, 0))
        from i join invoice_lines l on l.tenant_id = i.tenant_id and l.invoice_id = i.id
        cross join lateral (select sum(amount) as tax from invoice_line_taxes t where t.tenant_id = l.tenant_id and t.line_id = l.id) t
      union all
      select 'credit_lines_equal_credit_note', count(*), count(*) filter (where s.net is distinct from c.subtotal
          or s.tax is distinct from c.tax or c.subtotal + c.tax + c.rounding_adjustment <> c.total)
        from c cross join lateral (select sum(net_amount) as net, sum(tax_amount) as tax from credit_note_lines l
          where l.tenant_id = c.tenant_id and l.credit_note_id = c.id) s
      union all
      select 'balances_equal_records', count(*), count(*) filter (where s.balance <>
          case when i.document_status = 'void' then 0 else i.total
            - coalesce((select sum(total) from credit_notes x where x.tenant_id = i.tenant_id and x.invoice_id = i.id), 0)
            - coalesce((select sum(amount) from payments x where x.tenant_id = i.tenant_id and x.invoice_id = i.id), 0)
            + coalesce((select sum(amount) from refunds x where x.tenant_id = i.tenant_id and x.invoice_id = i.id), 0) end)
        from i join invoice_settlement s on s.tenant_id = i.tenant_id and s.invoice_id = i.id
      union all
      select 'refunds_within_payments', count(*), count(*) filter (where p.amount <
          coalesce((select sum(amount) from refunds r where r.tenant_id = p.tenant_id and r.payment_id = p.id), 0))
        from payments p where p.tenant_id = ${b.tenant} and p.paid_at >= ${b.start} and p.paid_at < ${b.end}
      union all
      select 'invoice_numbers_unbroken', count(*), coalesce(max(number), 0) - count(*) from invoices
        where tenant_id = ${b.tenant} and number is not null
      union all
      select 'provider_events_equal_payments', count(*), count(*) filter (where p.id is null or p.amount <> e.amount or p.invoice_id <> e.invoice_id)
        from payment_events e left join payments p on p.tenant_id = e.tenant_id and p.id = e.payment_id
        where e.tenant_id = ${b.tenant} and e.outcome = 'recorded' and e.received_at >= ${b.start} and e.received_at < ${b.end}`.execute(tx);
    return rows.map((r) => ({ key: r.key, compared: Number(r.compared), differences: Number(r.differences) }));
  }

  async stock(tx: Tx, staff: Principal, period: Period): Promise<StockReport> {
    const b = await boundsOf(tx, staff.tenantId, period);
    const { rows: low } = await sql<{ id: string; sku: string; name: string; unit: string; on_hand: string; min_qty: string }>`
      select i.id, i.sku, i.name, i.unit, coalesce(sum(s.on_hand), 0)::numeric(14,3) as on_hand, i.min_qty
      from items i left join stock_balances s on s.tenant_id = i.tenant_id and s.item_id = i.id
      where i.tenant_id = ${b.tenant} and i.archived_at is null and i.min_qty > 0
      group by i.id having coalesce(sum(s.on_hand), 0) < i.min_qty order by i.name limit 200`.execute(tx);
    const { rows: movements } = await sql<{ reason: MovementReason; count: string; qty: string }>`
      select reason, count(*), sum(qty)::numeric(14,3) as qty from stock_movements
      where tenant_id = ${b.tenant} and at >= ${b.start} and at < ${b.end} group by reason order by reason`.execute(tx);
    const { rows: [now] } = await sql<{ items: string; stocked: string; orders: string; held: string }>`
      select (select count(*) from items where tenant_id = ${b.tenant} and archived_at is null) as items,
        (select count(distinct item_id) from stock_balances where tenant_id = ${b.tenant} and on_hand > 0) as stocked,
        (select count(*) from purchase_orders where tenant_id = ${b.tenant} and status in ('ordered','partial')) as orders,
        (select count(*) from stock_use_holds where tenant_id = ${b.tenant} and status = 'held') as held`.execute(tx);
    const { rows: checks } = await sql<{ key: string; compared: string; differences: string }>`
      select 'balances_equal_movements' as key, count(*) as compared, count(*) filter (where coalesce(s.on_hand, 0) <> coalesce(m.qty, 0)) as differences
        from (select * from stock_balances where tenant_id = ${b.tenant}) s
        full join (select item_id, location, sum(qty) as qty from (
            select item_id, to_location as location, qty from stock_movements where tenant_id = ${b.tenant} and to_location is not null
            union all select item_id, from_location, -qty from stock_movements where tenant_id = ${b.tenant} and from_location is not null) x
          group by item_id, location) m on m.item_id = s.item_id and m.location = s.location_id
      union all
      select 'reserved_equals_reservations', count(*), count(*) filter (where coalesce(s.reserved, 0) <> coalesce(r.qty, 0))
        from (select * from stock_balances where tenant_id = ${b.tenant}) s
        full join (select item_id, stock_location_id, sum(qty) as qty from stock_reservations
          where tenant_id = ${b.tenant} and status = 'reserved' group by item_id, stock_location_id) r
          on r.item_id = s.item_id and r.stock_location_id = s.location_id
      union all
      select 'received_equals_receipts', count(*), count(*) filter (where l.received_qty <> coalesce(g.qty, 0))
        from purchase_order_lines l left join (select purchase_order_line_id, sum(qty) as qty from goods_receipt_lines
          where tenant_id = ${b.tenant} group by purchase_order_line_id) g on g.purchase_order_line_id = l.id
        where l.tenant_id = ${b.tenant}
      union all
      select 'receipts_equal_movements', count(*), count(*) filter (where g.qty is distinct from m.qty)
        from (select goods_receipt_id, item_id, sum(qty) as qty from goods_receipt_lines where tenant_id = ${b.tenant}
          group by goods_receipt_id, item_id) g
        full join (select goods_receipt_id, item_id, sum(qty) as qty from stock_movements
          where tenant_id = ${b.tenant} and reason = 'grn' group by goods_receipt_id, item_id) m
          on m.goods_receipt_id = g.goods_receipt_id and m.item_id = g.item_id`.execute(tx);
    return {
      ...period,
      metrics: [
        count('stock_items', now!.items), count('stock_items_available', now!.stocked), count('stock_items_low', low.length),
        count('purchase_orders_open', now!.orders), count('stock_uses_held', now!.held),
      ],
      low: low.map((r) => ({ itemId: r.id, sku: r.sku, name: r.name, unit: r.unit, onHand: r.on_hand, minQty: r.min_qty })),
      movements: movements.map((r) => ({ reason: r.reason, count: Number(r.count), qty: r.qty })),
      reconciliation: reconciliation(checks.map((r) => ({ key: r.key, compared: Number(r.compared), differences: Number(r.differences) }))),
    };
  }
}

/** Everything that changed what customers owe, by the day it happened. */
const financeDocuments = (b: Bounds): RawBuilder<unknown> => sql`
  select tenant_id, id, currency, 'invoiced' as kind, subtotal, tax, rounding_adjustment, total from invoices
    where tenant_id = ${b.tenant} and issued_at >= ${b.start} and issued_at < ${b.end}
  union all
  select tenant_id, id, currency, 'voided', subtotal, tax, rounding_adjustment, total from invoices
    where tenant_id = ${b.tenant} and voided_at >= ${b.start} and voided_at < ${b.end}
  union all
  select tenant_id, id, currency, 'credited', subtotal, tax, rounding_adjustment, total from credit_notes
    where tenant_id = ${b.tenant} and issued_at >= ${b.start} and issued_at < ${b.end}`;

/** What was owed on invoice i just before a moment. */
const balanceAt = (at: Date): RawBuilder<unknown> => sql`(
  case when i.issued_at < ${at} and (i.voided_at is null or i.voided_at >= ${at}) then i.total else 0 end
  - coalesce((select sum(total) from credit_notes x where x.tenant_id = i.tenant_id and x.invoice_id = i.id and x.issued_at < ${at}), 0)
  - coalesce((select sum(amount) from payments x where x.tenant_id = i.tenant_id and x.invoice_id = i.id and x.paid_at < ${at}), 0)
  + coalesce((select sum(amount) from refunds x where x.tenant_id = i.tenant_id and x.invoice_id = i.id and x.refunded_at < ${at}), 0))`;

interface JobFigures {
  user_id: string | null;
  completed: string; first_visits: string; fixed_first: string; still_open: string; revisits: string; timed: string;
  minutes: string | null; planned: string; on_time: string; clocks: string; responded: string; resolved: string; ratings: string;
  rating: string | null;
}
const NOTHING: JobFigures = {
  user_id: null, completed: '0', first_visits: '0', fixed_first: '0', still_open: '0', revisits: '0', timed: '0', minutes: null,
  planned: '0', on_time: '0', clocks: '0', responded: '0', resolved: '0', ratings: '0', rating: null,
};

const count = (key: string, value: string | number): Metric => ({ key, value: String(value), unit: 'count' });
const percent = (key: string, part: string | number, whole: string | number): Metric => ({
  key, unit: 'percent', outOf: Number(whole),
  value: Number(whole) === 0 ? null : ((Number(part) / Number(whole)) * 100).toFixed(1),
});

const jobMetrics = (f: JobFigures): Metric[] => [
  count('jobs_completed', f.completed),
  percent('first_time_fix', f.fixed_first, f.first_visits),
  // Their time to come back is not over, so the rate above can still fall.
  count('first_time_fix_open', f.still_open),
  percent('revisits', f.revisits, f.completed),
  { key: 'job_duration', value: f.minutes, unit: 'minutes', outOf: Number(f.timed) },
  percent('on_time_arrival', f.on_time, f.planned),
  percent('sla_response', f.responded, f.clocks),
  percent('sla_resolution', f.resolved, f.clocks),
  { key: 'rating', value: f.rating, unit: 'rating', outOf: Number(f.ratings) },
];

const timeMetrics = (t: { worked: string; open: string; booked: string }): Metric[] => [
  { key: 'attendance', value: t.worked, unit: 'minutes' },
  count('attendance_open', t.open),
  { key: 'booked', value: t.booked, unit: 'minutes' },
];

type Check = Reconciliation['checks'][number];
const reconciliation = (checks: Check[]): Reconciliation => ({ balanced: checks.every((c) => c.differences === 0), checks });
const compare = <T>(key: string, rows: T[], same: (row: T) => boolean): Check => ({
  key, compared: rows.length, differences: rows.filter((r) => !same(r)).length,
});

const ZERO = '0.000';
const totals = (row?: { count: string; subtotal: string; tax: string; rounding: string; total: string }): DocumentTotalsOnly =>
  row
    ? { count: Number(row.count), subtotal: row.subtotal, tax: row.tax, rounding: row.rounding, total: row.total }
    : { count: 0, subtotal: ZERO, tax: ZERO, rounding: ZERO, total: ZERO };
