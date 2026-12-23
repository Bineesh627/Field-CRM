import { describe, expect, it } from 'vitest';
import type { FormField } from '../workflows/form-fields.js';
import { checkAnswers, detectType } from './execution.service.js';

const fields: FormField[] = [
  { key: 'note', type: 'text', label: 'Note', required: true },
  { key: 'psi', type: 'number', label: 'PSI', required: false },
  { key: 'clean', type: 'checkbox', label: 'Clean', required: false },
  { key: 'gas', type: 'select', label: 'Gas', required: false, options: ['R32', 'R410A'] },
  { key: 'photo', type: 'photo', label: 'Photo', required: false },
];

describe('form answers', () => {
  it('accepts values that fit their field', () => {
    expect(() => checkAnswers(fields, { note: 'ok', psi: 65.5, clean: false, gas: 'R32' })).not.toThrow();
  });

  it.each([{ note: '  ' }, { psi: '65' }, { psi: Number.NaN }, { gas: 'R22' }, { photo: 'x' }, { other: 1 }])(
    'refuses %o',
    (answers) => expect(() => checkAnswers(fields, answers)).toThrow(),
  );
});

describe('file type detection', () => {
  it('goes by the bytes, not the name', () => {
    expect(detectType(Buffer.from([0xff, 0xd8, 0xff, 0x00]))).toBe('image/jpeg');
    expect(detectType(Buffer.from('%PDF-1.7'))).toBe('application/pdf');
    expect(detectType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(detectType(Buffer.from('RIFF0000AVI '))).toBeNull();
  });
});
