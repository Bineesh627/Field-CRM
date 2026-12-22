import { describe, expect, it } from 'vitest';
import { open, seal } from '../../kernel/secret-box.js';
import { consentWord, nextStep } from './bot.js';
import { retryDelayMs } from './delivery.service.js';
import { fillTemplate } from './meta.provider.js';

describe('the bot', () => {
  it('understands digits and words in both languages', () => {
    for (const text of ['1', '١', ' Status. ', 'الحالة']) expect(nextStep(null, text, true)?.action, text).toBe('show_jobs');
    expect(nextStep(null, '٢', true)).toMatchObject({ state: 'describe_request' });
    expect(nextStep(null, 'خدمة', true)?.language).toBe('ar');
    expect(consentWord('Stop!')).toBe('opt_out');
    expect(consentWord('please stop by tomorrow')).toBeNull();
  });

  it('takes the next words as the request, unless they go back or say nothing', () => {
    const session = { state: 'describe_request', language: 'en' } as const;
    expect(nextStep(session, '1 unit is leaking', true)).toMatchObject({ state: 'menu', action: 'create_request' });
    expect(nextStep(session, '0', true)).toMatchObject({ state: 'menu', say: ['menu'] });
    expect(nextStep(session, null, true)).toMatchObject({ state: 'describe_request', say: ['text_only'] });
  });

  it('keeps out of a talk between people until it is asked for', () => {
    const session = { state: 'person', language: 'en' } as const;
    for (const text of ['hello', 'ok thanks', '1', 'مرحبا']) expect(nextStep(session, text, true), text).toBeNull();
    for (const text of ['0', 'menu', 'القائمة']) expect(nextStep(session, text, true), text).toMatchObject({ state: 'menu', say: ['menu'] });
  });

  it('gives a stranger no way to anything', () => {
    for (const text of ['1', '2', '3', '0', 'hello', null]) {
      expect(nextStep(null, text, false)).toMatchObject({ action: 'fetch_person', say: ['unknown_sender'] });
      expect(nextStep({ state: 'person', language: 'en' }, text, false)).toBeNull();
    }
  });
});

it('waits longer after each failure', () => {
  expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([30_000, 120_000, 480_000, 1_920_000]);
});

it('fills a template as written, whatever the values hold', () => {
  expect(fillTemplate('{{1}} and {{ 2 }}, {{1}}', ['1', '2'], ['$&', '{{1}}'])).toBe('$& and {{1}}, $&');
});

describe('a sealed secret', () => {
  const config = { CREDENTIALS_KEY: 'a-key-of-more-than-thirty-two-characters' };
  it('opens only in its own place, with its own key, unchanged', () => {
    const sealed = seal(config, 'token', 'a');
    expect(open(config, sealed, 'a')).toBe('token');
    expect(seal(config, 'token', 'a')).not.toBe(sealed);
    expect(() => open(config, sealed, 'b')).toThrow();
    expect(() => open({ CREDENTIALS_KEY: `${config.CREDENTIALS_KEY}x` }, sealed, 'a')).toThrow();
    expect(() => open(config, `${sealed.slice(0, -2)}AA`, 'a')).toThrow();
    expect(() => seal({ CREDENTIALS_KEY: undefined }, 'x', 'a')).toThrow('cannot store');
  });
});
