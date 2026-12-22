import { describe, expect, it } from 'vitest';
import { translate } from './index.js';
import { MESSAGES } from './messages.js';

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

describe('translations', () => {
  it('gives every message in both languages with the same placeholders', () => {
    const broken = Object.entries(MESSAGES).filter(
      ([, [en, ar]]) => !en.trim() || !ar.trim() || placeholders(en).join() !== placeholders(ar).join(),
    );
    expect(broken.map(([key]) => key)).toEqual([]);
  });

  it('fills placeholders', () => {
    expect(translate('en', 'dashboard.welcome', { name: 'Sam' })).toBe('Welcome, Sam');
    expect(translate('ar', 'dashboard.welcome', { name: 'Sam' })).toBe('مرحبًا، Sam');
  });
});
