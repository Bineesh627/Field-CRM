import { describe, expect, it } from 'vitest';
import { readCsv } from './csv.js';

describe('readCsv', () => {
  it('reads quoted fields, a byte order mark and headers in any case', () => {
    const rows = readCsv('customers', '\uFEFFName,Phone,Address\n"Ali, Sons",+971 50 1234567,"Line 1\nLine 2"\n\n');
    expect(rows).toEqual([
      { number: 2, values: { name: 'Ali, Sons', phone: '+971 50 1234567', address: 'Line 1\nLine 2' } },
    ]);
  });

  it('marks bad rows without rejecting the file', () => {
    const rows = readCsv('leads', `name,phone\n,1234567\nA,12\n${'n'.repeat(201)},\nB,1234567,extra`);
    expect(rows.map((r) => r.error)).toEqual([
      'name is missing', 'phone is not a phone number', 'name is too long', 'wrong number of columns',
    ]);
  });

  it('refuses columns that do not belong to the kind', () => {
    expect(() => readCsv('customers', 'name,service\nA,B')).toThrow(/columns/);
    expect(() => readCsv('leads', 'name,name\nA,B')).toThrow(/columns/);
  });
});
