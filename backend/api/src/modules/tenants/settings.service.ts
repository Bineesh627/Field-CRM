import type { AuditAction } from '@core-field/validation';
import { Injectable } from '@nestjs/common';
import type { TaxRate, TenantSettings } from '@core-field/shared-types';
import type { Principal } from '../../kernel/auth/principal.js';
import type { Tx } from '../../kernel/database/database.js';
import { AppError, invalid, notFound } from '../../kernel/errors.js';
import { toUnits } from '../../kernel/money.js';
import { trimmed } from '../../kernel/patch.js';
import type { RequestMeta } from '../../kernel/request.js';
import { AuditService } from '../audit/audit.service.js';
import type { CreateTaxRateDto, UpdateSettingsDto, UpdateTaxRateDto } from './dto.js';

@Injectable()
export class SettingsService {
  constructor(private readonly audit: AuditService) {}

  async get(tx: Tx, tenantId: string): Promise<TenantSettings> {
    const row = await tx
      .selectFrom('tenants')
      .selectAll()
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    return {
      slug: row.slug,
      name: row.name,
      currency: row.currency,
      currencyDecimals: row.currency_decimals,
      priceIncludesTax: row.price_includes_tax,
      roundingMode: row.rounding_mode,
      roundingLevel: row.rounding_level,
      cashIncrement: row.cash_increment,
      currencyDisplay: row.currency_display,
      timezone: row.timezone,
      locale: row.locale,
      documentDetails: row.document_details,
      messageRetentionMonths: row.message_retention_months,
      invoiceBuyerYears: row.invoice_buyer_years,
    };
  }

  async update(
    tx: Tx,
    actor: Principal,
    dto: UpdateSettingsDto,
    meta: RequestMeta,
  ): Promise<TenantSettings> {
    const before = await this.get(tx, actor.tenantId);
    const changes = {
      name: dto.name?.trim(),
      currency: dto.currency,
      currency_decimals: dto.currencyDecimals,
      price_includes_tax: dto.priceIncludesTax,
      rounding_mode: dto.roundingMode,
      rounding_level: dto.roundingLevel,
      cash_increment: dto.cashIncrement,
      currency_display: dto.currencyDisplay,
      timezone: dto.timezone,
      locale: dto.locale,
      document_details: dto.documentDetails === undefined ? undefined : trimmed(dto.documentDetails),
      message_retention_months: dto.messageRetentionMonths,
    };
    const set = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length === 0) return before;

    await tx.updateTable('tenants').set(set).where('id', '=', actor.tenantId).execute();
    const after = await this.get(tx, actor.tenantId);
    const changed = (Object.keys(after) as Array<keyof TenantSettings>).filter(
      (key) => before[key] !== after[key],
    );
    await this.audit.record(
      tx,
      actor.tenantId,
      {
        actor: { type: 'user', userId: actor.userId },
        action: 'tenant.settings_updated',
        entity: 'tenant',
        entityId: actor.tenantId,
        changes: {
          before: Object.fromEntries(changed.map((key) => [key, before[key]])),
          after: Object.fromEntries(changed.map((key) => [key, after[key]])),
        },
      },
      meta,
    );
    return after;
  }

  async listTaxRates(tx: Tx, id?: string): Promise<TaxRate[]> {
    let query = tx
      .selectFrom('tax_rates')
      .select(['id', 'name', 'rate_percent', 'is_default', 'active'])
      .orderBy('name')
      .orderBy('id');
    if (id) query = query.where('id', '=', id);
    const parts = await tx.selectFrom('tax_rate_components').select(['tax_rate_id', 'name', 'rate_percent'])
      .orderBy('position').execute();
    return (await query.execute()).map((row) => ({
      id: row.id,
      name: row.name,
      ratePercent: row.rate_percent,
      isDefault: row.is_default,
      active: row.active,
      components: parts.filter((p) => p.tax_rate_id === row.id).map((p) => ({ name: p.name, ratePercent: p.rate_percent })),
    }));
  }

  /** For the people who write quotations and invoices and may not open the settings. */
  async activeTaxRates(tx: Tx): Promise<TaxRate[]> {
    return (await this.listTaxRates(tx)).filter((rate) => rate.active);
  }

  async createTaxRate(
    tx: Tx,
    actor: Principal,
    dto: CreateTaxRateDto,
    meta: RequestMeta,
  ): Promise<TaxRate> {
    const parts = dto.components ?? [];
    if (parts.length) {
      const sum = parts.reduce((total, p) => total + toUnits(p.ratePercent, 4), 0n);
      if (sum !== toUnits(dto.ratePercent, 4)) throw invalid('The parts must add up to the rate.');
      if (new Set(parts.map((p) => p.name.trim())).size !== parts.length) throw invalid('Give each part its own name.');
    }
    if (dto.isDefault) await this.clearDefault(tx, actor.tenantId);
    const { id } = await tx
      .insertInto('tax_rates')
      .values({
        tenant_id: actor.tenantId,
        name: dto.name.trim(),
        rate_percent: dto.ratePercent,
        is_default: dto.isDefault ?? false,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    if (parts.length) {
      await tx.insertInto('tax_rate_components').values(parts.map((p, i) => ({
        tenant_id: actor.tenantId, tax_rate_id: id, position: i + 1, name: p.name.trim(), rate_percent: p.ratePercent,
      }))).execute();
    }
    const [created] = await this.listTaxRates(tx, id);
    await this.recordTax(tx, actor, 'tax_rate.created', created!, meta);
    return created!;
  }

  async updateTaxRate(
    tx: Tx,
    actor: Principal,
    id: string,
    dto: UpdateTaxRateDto,
    meta: RequestMeta,
  ): Promise<TaxRate> {
    const [existing] = await this.listTaxRates(tx, id);
    if (!existing) throw notFound();
    const active = dto.active ?? existing.active;
    if (dto.ratePercent && existing.components.length) {
      throw new AppError(409, 'TAX_RATE_HAS_PARTS', 'A rate made of parts keeps its percentage. Add a new rate instead.');
    }
    if (dto.isDefault && !active) {
      throw new AppError(400, 'VALIDATION_FAILED', 'An inactive tax rate cannot be the default.');
    }
    const isDefault = active && (dto.isDefault ?? existing.isDefault);
    if (isDefault) await this.clearDefault(tx, actor.tenantId);
    await tx
      .updateTable('tax_rates')
      .set({
        name: dto.name?.trim() ?? existing.name,
        rate_percent: dto.ratePercent ?? existing.ratePercent,
        is_default: isDefault,
        active,
      })
      .where('id', '=', id)
      .execute();
    const [updated] = await this.listTaxRates(tx, id);
    await this.recordTax(tx, actor, 'tax_rate.updated', updated!, meta);
    return updated!;
  }

  /** The tenant row lock keeps two requests from both becoming the one default. */
  private async clearDefault(tx: Tx, tenantId: string): Promise<void> {
    await tx.selectFrom('tenants').select('id').where('id', '=', tenantId).forNoKeyUpdate().execute();
    await tx.updateTable('tax_rates').set({ is_default: false }).where('is_default', '=', true).execute();
  }

  private recordTax(tx: Tx, actor: Principal, action: AuditAction, rate: TaxRate, meta: RequestMeta) {
    return this.audit.record(
      tx,
      actor.tenantId,
      {
        actor: { type: 'user', userId: actor.userId },
        action,
        entity: 'tax_rate',
        entityId: rate.id,
        changes: { ...rate },
      },
      meta,
    );
  }
}
