import { describe, expect, it } from 'vitest';
import { csv, csvCell } from './csv.js';

describe('CSV', () => {
  it.each([
    ['plain', 'plain'],
    [null, ''],
    ['Al Noor, LLC', '"Al Noor, LLC"'],
    ['the "big" one', '"the ""big"" one"'],
    ['two\nlines', '"two\nlines"'],
    ['12.500', '12.500'],
    ['-12.500', '-12.500'],
    ['=HYPERLINK("http://x")', `"'=HYPERLINK(""http://x"")"`],
    ['+971 50 000', "'+971 50 000"],
    ['-1+2', "'-1+2"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=1', "'\t=1"],
  ])('writes %j as %j', (value, expected) => expect(csvCell(value)).toBe(expected));

  it('starts with the UTF-8 mark and ends each row', () => {
    expect(csv(['a', 'b'], [['مرحبا', 1]])).toBe('\uFEFFa,b\r\nمرحبا,1\r\n');
  });
});
