import { describe, expect, it } from 'vitest';
import { MESSAGES } from './messages.js';

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort().join();
const files = import.meta.glob<string>(['./**/*.{ts,tsx}', '!./**/*.test.*'], { query: '?raw', import: 'default', eager: true });
const source = Object.values(files).join('\n');

describe('messages', () => {
  it('exist in both languages with the same placeholders', () => {
    const broken = Object.entries(MESSAGES).filter(([, [en, ar]]) => !en.trim() || !ar.trim() || placeholders(en) !== placeholders(ar));
    expect(broken.map(([key]) => key)).toEqual([]);
  });

  it('explain every refusal the app itself can give', () => {
    const codes = [...new Set([...source.matchAll(/new LocalError\(\s*'([A-Z_]+)'/g)].map((m) => m[1]!))];
    expect(codes.length).toBeGreaterThan(10);
    // The screens never offer a choice where there is nothing to choose.
    expect(codes.filter((code) => !Object.hasOwn(MESSAGES, `error.${code}`))).toEqual(['NOTHING_TO_RESOLVE']);
  });
});
