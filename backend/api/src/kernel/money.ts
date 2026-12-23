/**
 * Money and tax arithmetic on whole numbers. Nothing here touches floating point: every decimal
 * string becomes a BigInt, so a total never drifts by a fraction.
 *
 * How a document is worked out:
 * - A line's amount is quantity x price less its discount, rounded to the currency.
 * - Prices without tax: the tax is added to that. Prices with tax: the tax is taken out of it, so
 *   the customer pays exactly the printed price.
 * - Each part of a rate is rounded by itself, because each is shown and reported by itself.
 * - Rounding per line rounds each part on each line. Rounding per document rounds the sum of each
 *   part once and shares it out over the lines, so the lines still add up to the total.
 * - The last step may round the total to the smallest coin. That difference is kept apart.
 * Which rates apply to what is the company's decision, never this file's (PO-01).
 */
export type RoundingMode = 'half_up' | 'half_even';

export interface MoneyRules {
  currencyDecimals: number;
  priceIncludesTax: boolean;
  roundingMode: RoundingMode;
  roundingLevel: 'line' | 'document';
  cashIncrement: string;
}

export interface TaxPart {
  name: string;
  ratePercent: string;
}

export interface LineInput {
  quantity: string;
  unitPrice: string;
  discountAmount: string;
  /** The parts of the line's rate. Empty when no tax applies. */
  parts: readonly TaxPart[];
}

export interface PricedLine {
  net: string;
  tax: string;
  gross: string;
  taxes: Array<TaxPart & { amount: string }>;
}

export interface PricedDocument {
  lines: PricedLine[];
  subtotal: string;
  tax: string;
  roundingAdjustment: string;
  total: string;
}

const SCALE = 3; // numeric(14,3)
const RATE_SCALE = 4; // numeric(7,4)

/** "12.5" at scale 3 becomes 12500n. Refuses more digits than the scale holds. */
export function toUnits(value: string, scale = SCALE): bigint {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) throw new Error(`not a decimal: ${value}`);
  const fraction = (match[3] ?? '').replace(/0+$/, '');
  if (fraction.length > scale) throw new Error(`more than ${scale} decimals: ${value}`);
  const units = BigInt(match[2]! + fraction.padEnd(scale, '0'));
  return match[1] ? -units : units;
}

export function fromUnits(units: bigint, scale = SCALE): string {
  const digits = (units < 0n ? -units : units).toString().padStart(scale + 1, '0');
  return `${units < 0n ? '-' : ''}${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

/** numerator / denominator as a whole number. The denominator is positive. */
export function divideRounded(numerator: bigint, denominator: bigint, mode: RoundingMode): bigint {
  const negative = numerator < 0n;
  const n = negative ? -numerator : numerator;
  const quotient = n / denominator;
  const twice = (n % denominator) * 2n;
  const up = twice > denominator || (twice === denominator && (mode === 'half_up' || quotient % 2n === 1n));
  const result = up ? quotient + 1n : quotient;
  return negative ? -result : result;
}

export const addMoney = (...values: string[]) => fromUnits(values.reduce((sum, v) => sum + toUnits(v), 0n));
export const subtractMoney = (a: string, b: string) => fromUnits(toUnits(a) - toUnits(b));
export const compareMoney = (a: string, b: string) => {
  const difference = toUnits(a) - toUnits(b);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};
/** Whether an amount can be paid in this currency at all. */
export const fitsCurrency = (value: string, decimals: number) =>
  (value.split('.')[1] ?? '').replace(/0+$/, '').length <= decimals;

/** The share of an amount that belongs to `part` out of `whole`, rounded to the currency. */
export function shareOf(amount: string, part: string, whole: string, rules: Pick<MoneyRules, 'currencyDecimals' | 'roundingMode'>): string {
  const step = 10n ** BigInt(SCALE - rules.currencyDecimals);
  return fromUnits(divideRounded(toUnits(amount) * toUnits(part), toUnits(whole) * step, rules.roundingMode) * step);
}

export function priceDocument(input: readonly LineInput[], rules: MoneyRules): PricedDocument {
  // The smallest amount of this currency, in thousandths: 10 for two decimals.
  const step = 10n ** BigInt(SCALE - rules.currencyDecimals);
  const mode = rules.roundingMode;
  const hundred = 100n * 10n ** BigInt(RATE_SCALE);

  // `priced` is the rounded line amount in smallest units: net without tax, gross with it.
  const lines = input.map((line) => {
    const exact = toUnits(line.quantity) * toUnits(line.unitPrice) - toUnits(line.discountAmount) * 1000n;
    if (exact < 0n) throw new Error('a discount cannot exceed its line');
    const rates = line.parts.map((p) => toUnits(p.ratePercent, RATE_SCALE));
    return {
      priced: divideRounded(exact, 1000n * step, mode),
      rates,
      // Tax on top is priced x rate / 100. Tax inside is priced x rate / (100 + all rates).
      base: rules.priceIncludesTax ? hundred + rates.reduce((sum, r) => sum + r, 0n) : hundred,
      parts: line.parts,
      taxes: rates.map(() => 0n),
    };
  });

  if (rules.roundingLevel === 'line') {
    for (const line of lines) {
      line.taxes = line.rates.map((rate) => divideRounded(line.priced * rate, line.base, mode));
    }
  } else {
    // Lines that carry the same part of the same rate are taxed together.
    const groups = new Map<string, Array<{ line: (typeof lines)[number]; index: number }>>();
    for (const line of lines) {
      const rate = JSON.stringify(line.parts.map((p, i) => [p.name, String(line.rates[i])]));
      line.parts.forEach((_, index) => {
        const key = `${index} ${rate}`;
        groups.set(key, [...(groups.get(key) ?? []), { line, index }]);
      });
    }
    for (const members of groups.values()) {
      const { base } = members[0]!.line;
      const exact = members.map(({ line, index }) => line.priced * line.rates[index]!);
      const total = divideRounded(exact.reduce((sum, e) => sum + e, 0n), base, mode);
      const shares = exact.map((e) => e / base);
      let left = total - shares.reduce((sum, s) => sum + s, 0n);
      // Whoever lost most to rounding down gets the next unit; the first line wins a tie.
      const order = exact.map((e, i) => ({ i, rest: e % base }))
        .sort((a, b) => (a.rest === b.rest ? a.i - b.i : a.rest > b.rest ? -1 : 1));
      for (const { i } of order) {
        if (left === 0n) break;
        shares[i]! += 1n;
        left -= 1n;
      }
      members.forEach(({ line, index }, i) => { line.taxes[index] = shares[i]!; });
    }
  }

  const money = (smallest: bigint) => fromUnits(smallest * step);
  let subtotal = 0n;
  let tax = 0n;
  const priced = lines.map((line) => {
    const lineTax = line.taxes.reduce((sum, t) => sum + t, 0n);
    const net = rules.priceIncludesTax ? line.priced - lineTax : line.priced;
    subtotal += net;
    tax += lineTax;
    return {
      net: money(net),
      tax: money(lineTax),
      gross: money(net + lineTax),
      taxes: line.parts.map((p, i) => ({ name: p.name, ratePercent: p.ratePercent, amount: money(line.taxes[i]!) })),
    };
  });
  const sum = (subtotal + tax) * step;
  const increment = toUnits(rules.cashIncrement);
  const total = increment > 0n ? divideRounded(sum, increment, mode) * increment : sum;
  return {
    lines: priced,
    subtotal: money(subtotal),
    tax: money(tax),
    roundingAdjustment: fromUnits(total - sum),
    total: fromUnits(total),
  };
}
