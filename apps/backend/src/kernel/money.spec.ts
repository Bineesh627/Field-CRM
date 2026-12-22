import { describe, expect, it } from 'vitest';
import { addMoney, divideRounded, fitsCurrency, fromUnits, type LineInput, type MoneyRules, priceDocument, shareOf, toUnits } from './money.js';

const rules = (changes: Partial<MoneyRules> = {}): MoneyRules => ({
  currencyDecimals: 2, priceIncludesTax: false, roundingMode: 'half_up', roundingLevel: 'line', cashIncrement: '0', ...changes,
});
const line = (unitPrice: string, rates: string[] = [], quantity = '1', discountAmount = '0'): LineInput => ({
  quantity, unitPrice, discountAmount, parts: rates.map((ratePercent, i) => ({ name: `Part ${i + 1}`, ratePercent })),
});
const head = ({ subtotal, tax, roundingAdjustment, total }: ReturnType<typeof priceDocument>) => [subtotal, tax, roundingAdjustment, total];

describe('decimals', () => {
  it('convert without floating point', () => {
    expect(toUnits('0.1') + toUnits('0.2')).toBe(toUnits('0.3'));
    expect(fromUnits(toUnits('-0.005'))).toBe('-0.005');
    expect(toUnits('99999999999.999')).toBe(99999999999999n);
    expect(() => toUnits('1.2345')).toThrow();
    expect(() => toUnits('1e3')).toThrow();
    expect(fitsCurrency('10.500', 1)).toBe(true);
    expect(fitsCurrency('10.55', 1)).toBe(false);
  });

  it('round halves as chosen, and the same way below zero', () => {
    const halves = [5n, 15n, 25n, -5n, -15n, 24n, 26n];
    expect(halves.map((n) => divideRounded(n, 10n, 'half_up'))).toEqual([1n, 2n, 3n, -1n, -2n, 2n, 3n]);
    expect(halves.map((n) => divideRounded(n, 10n, 'half_even'))).toEqual([0n, 2n, 2n, -0n, -2n, 2n, 3n]);
  });
});

describe('a priced document', () => {
  it('adds tax to prices without it', () => {
    expect(head(priceDocument([line('100', ['5'], '2', '10')], rules()))).toEqual(['190.000', '9.500', '0.000', '199.500']);
  });

  it('takes tax out of prices with it, and keeps the printed price', () => {
    const result = priceDocument([line('105', ['5']), line('9.99', ['5'])], rules({ priceIncludesTax: true }));
    expect(head(result)).toEqual(['109.510', '5.480', '0.000', '114.990']);
    expect(result.lines.map((l) => l.gross)).toEqual(['105.000', '9.990']);
  });

  it('rounds and shows each part of a rate by itself', () => {
    const [only] = priceDocument([line('99.99', ['9', '9'])], rules()).lines;
    expect(only).toEqual({
      net: '99.990', tax: '18.000', gross: '117.990',
      taxes: [{ name: 'Part 1', ratePercent: '9', amount: '9.000' }, { name: 'Part 2', ratePercent: '9', amount: '9.000' }],
    });
  });

  it.each([[0, '3.000'], [1, '3.500'], [2, '3.450'], [3, '3.450']])('respects %i decimals', (currencyDecimals, tax) => {
    expect(priceDocument([line('69', ['5'])], rules({ currencyDecimals })).tax).toBe(tax);
  });

  it('differs between rounding per line and per document, and both add up', () => {
    const lines = Array.from({ length: 3 }, () => line('0.30', ['5'])); // 0.015 of tax on each
    expect(head(priceDocument(lines, rules()))).toEqual(['0.900', '0.060', '0.000', '0.960']);
    const whole = priceDocument(lines, rules({ roundingLevel: 'document' }));
    expect(head(whole)).toEqual(['0.900', '0.050', '0.000', '0.950']);
    expect(whole.lines.map((l) => l.tax)).toEqual(['0.020', '0.020', '0.010']);
  });

  it('uses the chosen way to round halves', () => {
    expect(priceDocument([line('0.50', ['5'])], rules()).tax).toBe('0.030');
    expect(priceDocument([line('0.50', ['5'])], rules({ roundingMode: 'half_even' })).tax).toBe('0.020');
  });

  it('keeps the smallest-coin difference apart from the tax', () => {
    expect(head(priceDocument([line('10.13')], rules({ cashIncrement: '0.25' })))).toEqual(['10.130', '0.000', '0.120', '10.250']);
    expect(head(priceDocument([line('10.12')], rules({ cashIncrement: '0.05' })))).toEqual(['10.120', '0.000', '-0.020', '10.100']);
  });

  it('refuses a discount above the line', () => {
    expect(() => priceDocument([line('5', [], '1', '6')], rules())).toThrow();
  });

  it('always reconciles, whatever the settings', () => {
    let seed = 7;
    const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;
    const rates = [[], ['5'], ['2.5', '2.5'], ['9', '9'], ['18'], ['14', '14', '12.125'], ['0'], ['33.3333']];
    for (let run = 0; run < 3000; run++) {
      const settings = rules({
        currencyDecimals: random(4), priceIncludesTax: random(2) === 0, roundingMode: random(2) ? 'half_up' : 'half_even',
        roundingLevel: random(2) ? 'line' : 'document', cashIncrement: ['0', '0.05', '0.25', '1'][random(4)]!,
      });
      const document = priceDocument(Array.from({ length: 1 + random(12) }, () =>
        line(fromUnits(BigInt(1000 + random(5_000_000))), rates[random(rates.length)], fromUnits(BigInt(1000 + random(20_000))), fromUnits(BigInt(random(1000))))), settings);
      const label = JSON.stringify(settings);
      const sum = (pick: (l: (typeof document.lines)[number]) => string) => addMoney(...document.lines.map(pick));
      expect(sum((l) => l.net), label).toBe(document.subtotal);
      expect(sum((l) => l.tax), label).toBe(document.tax);
      expect(addMoney(document.subtotal, document.tax, document.roundingAdjustment), label).toBe(document.total);
      for (const l of document.lines) {
        expect(addMoney(l.net, l.tax)).toBe(l.gross);
        expect(addMoney('0', ...l.taxes.map((x) => x.amount))).toBe(l.tax);
        expect(l.net.startsWith('-') || l.tax.startsWith('-')).toBe(false);
        for (const value of [l.net, l.tax]) expect(fitsCurrency(value, settings.currencyDecimals)).toBe(true);
      }
    }
  });
});

describe('a share of a line', () => {
  it('leaves nothing over once every part has been taken', () => {
    const money = { currencyDecimals: 2, roundingMode: 'half_up' as const };
    const upTo = ['1', '2', '3'].map((q) => shareOf('100.000', q, '3', money));
    expect(upTo).toEqual(['33.330', '66.670', '100.000']);
  });
});
