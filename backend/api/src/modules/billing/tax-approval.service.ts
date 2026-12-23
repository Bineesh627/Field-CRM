/**
 * Whether invoices with tax may be issued (condition 2 of the acceptance of Phase 6). An administrator
 * records that an accountant has approved the company's tax configuration. The database compares it
 * with the configuration at every issue (migration 016). Nothing here judges the rates themselves.
 */
import { Injectable } from '@nestjs/common';
import type { TaxApproval } from '@core-field/shared-types';
import { sql } from 'kysely';
import { sha256 } from '../../kernel/auth/crypto.js';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid } from '../../kernel/errors.js';
import { canonicalJson } from '../../kernel/idempotency.js';
import { priceDocument, toUnits } from '../../kernel/money.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { ApproveTaxDto, WithdrawTaxDto } from './dto.js';
import { PricingService } from './pricing.service.js';

export const taxLinesOutdated = () =>
  new AppError(409, 'TAX_LINES_OUTDATED', 'The tax settings have changed since this draft was written. Edit and save it, then check the amounts.');

@Injectable()
export class TaxApprovalService {
  constructor(
    private readonly audit: AuditService,
    private readonly pricing: PricingService,
  ) {}

  async get(tx: Tx, tenantId: string): Promise<TaxApproval> {
    const { rows: [now] } = await sql<{ state: TaxApproval['state']; configuration: unknown }>`
      select tax_invoicing_state(${tenantId}) as state, tax_configuration(${tenantId}) as configuration`.execute(tx);
    const newest = await tx.selectFrom('tax_approvals as a')
      .innerJoin('users as u', (join) => join.onRef('u.tenant_id', '=', 'a.tenant_id').onRef('u.id', '=', 'a.recorded_by'))
      .select(['a.accountant_name', 'a.country', 'a.approved_on', 'a.note', 'a.recorded_at', 'u.name'])
      .where('a.decision', '=', 'approved').orderBy('a.seq', 'desc').limit(1).executeTakeFirst();
    return {
      state: now!.state,
      configurationId: sha256(canonicalJson(now!.configuration)),
      approval: newest ? {
        accountantName: newest.accountant_name!, country: newest.country!, approvedOn: newest.approved_on!, note: newest.note,
        recordedBy: newest.name, recordedAt: newest.recorded_at.toISOString(),
      } : null,
    };
  }

  async approve(tx: Tx, staff: Principal, dto: ApproveTaxDto, meta: RequestMeta): Promise<TaxApproval> {
    const { today } = await tx.selectFrom('tenants').select(sql<string>`(now() at time zone timezone)::date::text`.as('today'))
      .where('id', '=', staff.tenantId).executeTakeFirstOrThrow();
    if (dto.approvedOn > today) throw invalid('The approval cannot be in the future.', { fields: ['approvedOn'] });
    if (!(await tx.selectFrom('tax_rates').select('id').where('active', '=', true).limit(1).executeTakeFirst())) {
      throw new AppError(409, 'NO_TAX_RATES', 'Add the tax rates first, so that there is something to approve.');
    }
    // What the person read on the screen has to be what is there now.
    if ((await this.get(tx, staff.tenantId)).configurationId !== dto.configurationId) {
      throw new AppError(409, 'TAX_CONFIGURATION_CHANGED', 'The tax settings have changed meanwhile. Check them again.');
    }
    const { id, configuration } = await tx.insertInto('tax_approvals').values({
      tenant_id: staff.tenantId, decision: 'approved', accountant_name: dto.accountantName.trim(), country: dto.country, approved_on: dto.approvedOn,
      note: trimmed(dto.note), configuration: '{}', recorded_by: staff.userId,
    }).returning(['id', 'configuration']).executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'tax_approval.recorded', 'tax_approval', id, meta, {
      accountantName: dto.accountantName.trim(), country: dto.country, approvedOn: dto.approvedOn, configuration,
    });
    return this.get(tx, staff.tenantId);
  }

  async withdraw(tx: Tx, staff: Principal, dto: WithdrawTaxDto, meta: RequestMeta): Promise<TaxApproval> {
    const { state } = await this.get(tx, staff.tenantId);
    if (state === 'never_approved' || state === 'withdrawn') throw new AppError(409, 'NOT_APPROVED', 'There is no approval to withdraw.');
    const { id } = await tx.insertInto('tax_approvals').values({
      tenant_id: staff.tenantId, decision: 'withdrawn', accountant_name: null, country: null, approved_on: null, note: trimmed(dto.note),
      configuration: '{}', recorded_by: staff.userId,
    }).returning('id').executeTakeFirstOrThrow();
    await this.audit.byStaff(tx, staff, 'tax_approval.withdrawn', 'tax_approval', id, meta, { note: trimmed(dto.note) });
    return this.get(tx, staff.tenantId);
  }

  /**
   * The database refuses the same at the moment of issuing. Here the draft is also worked out once
   * more: rounding leaves no trace on its lines, so only the amounts can tell that it has changed.
   */
  async assertMayIssue(tx: Tx, tenantId: string, invoice: { id: string; currency: string; price_includes_tax: boolean; subtotal: string; tax: string; total: string }) {
    const lines = await tx.selectFrom('invoice_lines').selectAll().where('invoice_id', '=', invoice.id).orderBy('line_number').execute();
    if (toUnits(invoice.tax) === 0n && lines.every((l) => l.tax_rate_id === null && Number(l.tax_rate_percent) === 0)) return;
    const { state } = await this.get(tx, tenantId);
    if (state !== 'open') {
      throw new AppError(409, 'TAX_INVOICING_LOCKED', 'Invoices with tax cannot be issued until an accountant’s approval of the tax settings is recorded.', { state });
    }
    const parts = await tx.selectFrom('invoice_line_taxes').select(['line_id', 'name', 'rate_percent']).where('invoice_id', '=', invoice.id).orderBy('position').execute();
    const rules = await this.pricing.rules(tx, tenantId);
    const again = priceDocument(lines.map((l) => ({
      quantity: l.quantity, unitPrice: l.unit_price, discountAmount: l.discount_amount,
      parts: parts.filter((p) => p.line_id === l.id).map((p) => ({ name: p.name, ratePercent: p.rate_percent })),
    })), rules);
    const same = (['subtotal', 'tax', 'total'] as const).every((key) => toUnits(again[key]) === toUnits(invoice[key]));
    if (!same || invoice.currency !== rules.currency || invoice.price_includes_tax !== rules.priceIncludesTax) throw taxLinesOutdated();
  }
}
