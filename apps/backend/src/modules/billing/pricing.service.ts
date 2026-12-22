/** Turns the lines a person entered into priced lines, by the company's own rates and rules. */
import { Injectable } from '@nestjs/common';
import type { DocumentLine, TaxAmount } from '@core-field/shared-types';
import type { Tx } from '../../kernel/database/database.js';
import { invalid } from '../../kernel/errors.js';
import { compareMoney, fromUnits, type LineInput, type MoneyRules, priceDocument, toUnits } from '../../kernel/money.js';
import type { LineDto } from './dto.js';

export interface PricedLines {
  currency: string;
  priceIncludesTax: boolean;
  subtotal: string;
  tax: string;
  roundingAdjustment: string;
  total: string;
  lines: DocumentLine[];
}

@Injectable()
export class PricingService {
  async rules(tx: Tx, tenantId: string): Promise<MoneyRules & { currency: string }> {
    const t = await tx.selectFrom('tenants')
      .select(['currency', 'currency_decimals', 'price_includes_tax', 'rounding_mode', 'rounding_level', 'cash_increment'])
      .where('id', '=', tenantId).executeTakeFirstOrThrow();
    return {
      currency: t.currency, currencyDecimals: t.currency_decimals, priceIncludesTax: t.price_includes_tax,
      roundingMode: t.rounding_mode, roundingLevel: t.rounding_level, cashIncrement: t.cash_increment,
    };
  }

  async price(tx: Tx, tenantId: string, lines: readonly LineDto[]): Promise<PricedLines> {
    const rules = await this.rules(tx, tenantId);
    const rates = await this.rates(tx, [...new Set(lines.flatMap((l) => l.taxRateId ?? []))]);
    await this.assertItems(tx, [...new Set(lines.flatMap((l) => l.itemId ?? []))]);
    const input: LineInput[] = lines.map((line, i) => {
      const discountAmount = line.discountAmount ?? '0';
      // Compared exactly: quantity x price has six decimals.
      if (toUnits(discountAmount) * 1000n > toUnits(line.quantity) * toUnits(line.unitPrice)) {
        throw invalid('A discount cannot be more than its line.', { line: i + 1 });
      }
      return {
        quantity: line.quantity, unitPrice: line.unitPrice, discountAmount,
        parts: line.taxRateId ? rates.get(line.taxRateId)!.parts : [],
      };
    });
    const priced = priceDocument(input, rules);
    if (compareMoney(priced.total, '99999999999.999') > 0) throw invalid('The total is too large.');
    return {
      currency: rules.currency,
      priceIncludesTax: rules.priceIncludesTax,
      subtotal: priced.subtotal,
      tax: priced.tax,
      roundingAdjustment: priced.roundingAdjustment,
      total: priced.total,
      lines: lines.map((line, i) => {
        const rate = line.taxRateId ? rates.get(line.taxRateId)! : null;
        return {
          lineNumber: i + 1,
          description: line.description.trim(),
          itemId: line.itemId ?? null,
          quantity: fromUnits(toUnits(line.quantity)),
          unitPrice: fromUnits(toUnits(line.unitPrice)),
          discountAmount: fromUnits(toUnits(input[i]!.discountAmount)),
          taxRateId: rate?.id ?? null,
          taxName: rate?.name ?? null,
          taxRatePercent: rate?.percent ?? '0',
          ...priced.lines[i]!,
        };
      }),
    };
  }

  /** A rate without parts is its own single part. */
  private async rates(tx: Tx, ids: string[]) {
    if (!ids.length) return new Map<string, never>() as Map<string, { id: string; name: string; percent: string; parts: Array<Omit<TaxAmount, 'amount'>> }>;
    const rows = await tx.selectFrom('tax_rates').select(['id', 'name', 'rate_percent', 'active']).where('id', 'in', ids).execute();
    if (rows.length !== ids.length || rows.some((r) => !r.active)) throw invalid('Choose tax rates that are in use.');
    const parts = await tx.selectFrom('tax_rate_components').select(['tax_rate_id', 'name', 'rate_percent'])
      .where('tax_rate_id', 'in', ids).orderBy('position').execute();
    return new Map(rows.map((r) => {
      const own = parts.filter((p) => p.tax_rate_id === r.id).map((p) => ({ name: p.name, ratePercent: p.rate_percent }));
      return [r.id, {
        id: r.id, name: r.name, percent: r.rate_percent,
        parts: own.length ? own : [{ name: r.name, ratePercent: r.rate_percent }],
      }];
    }));
  }

  private async assertItems(tx: Tx, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const rows = await tx.selectFrom('items').select('id').where('id', 'in', ids).where('archived_at', 'is', null).execute();
    if (rows.length !== ids.length) throw invalid('Choose items that are in use.');
  }
}

/** The columns that quotation lines and invoice lines share. */
export const lineColumns = (line: DocumentLine) => ({
  line_number: line.lineNumber,
  description: line.description,
  item_id: line.itemId,
  quantity: line.quantity,
  unit_price: line.unitPrice,
  discount_amount: line.discountAmount,
  tax_rate_id: line.taxRateId,
  tax_name: line.taxName,
  tax_rate_percent: line.taxRatePercent,
  net_amount: line.net,
  tax_amount: line.tax,
  gross_amount: line.gross,
});

export const lineView = (r: {
  line_number: number; description: string; item_id: string | null; quantity: string; unit_price: string; discount_amount: string;
  tax_rate_id: string | null; tax_name: string | null; tax_rate_percent: string; net_amount: string; tax_amount: string;
  gross_amount: string;
}, taxes: TaxAmount[]): DocumentLine => ({
  lineNumber: r.line_number, description: r.description, itemId: r.item_id, quantity: r.quantity, unitPrice: r.unit_price,
  discountAmount: r.discount_amount, taxRateId: r.tax_rate_id, taxName: r.tax_name, taxRatePercent: r.tax_rate_percent,
  net: r.net_amount, tax: r.tax_amount, gross: r.gross_amount, taxes,
});
