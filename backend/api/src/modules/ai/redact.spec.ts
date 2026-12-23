import { describe, expect, it } from 'vitest';
import type { Context } from './context.js';
import { KINDS } from './kinds.js';
import { AiError, checkOutput } from './output.js';
import { holdsContactDetails, type KnownDetails, redact } from './redact.js';

const known: KnownDetails = {
  names: ['Hassan Trading LLC'], people: ['Omar Saeed', 'ليلى حسن'], phones: ['04 222'], emails: ['x@hassan.example'], addresses: ['Villa 7, Beach Road'],
};

describe('redaction', () => {
  it.each([
    ['Mr Hassan called', 'Mr [CUSTOMER] called'],
    ['HASSAN  TRADING   llc owes nothing', '[CUSTOMER] owes nothing'],
    ['Ask omar, then ليلى', 'Ask [PERSON], then [PERSON]'],
    ['Call +971 (50) 123-4567 or 0501234567', 'Call [NUMBER] or [NUMBER]'],
    ['اتصل على ٠٥٠١٢٣٤٥٦٧', 'اتصل على [NUMBER]'],
    ['someone.else@mail.example wrote', '[EMAIL] wrote'],
    ['See www.map.example/x?y=1 there', 'See [LINK] there'],
    ['At villa 7, beach road', 'At [ADDRESS]'],
    // Ordinary figures and words that merely contain a name stay.
    ['Unit 12, 3 filters, 24 degrees', 'Unit 12, 3 filters, 24 degrees'],
    ['Hassanabad', 'Hassanabad'],
  ])('%s', (text, wanted) => expect(redact(text, known)).toBe(wanted));

  it('recognises what must not come back', () => {
    for (const text of ['http://a.example', 'a@b.example', '050 123 4567', '٠٥٠١٢٣٤٥٦٧']) expect(holdsContactDetails(text), text).toBe(true);
    expect(holdsContactDetails('Clean 3 units by 2027')).toBe(false);
  });
});

describe('the model’s answer', () => {
  const context: Context = { today: '2026-12-23', targetVersion: 1, items: [{ ref: 'customer:1', entity: 'customer', id: 'c', label: 'x', data: {} }] };
  const draft = (body: string) => () => checkOutput('message_draft', { body, language: 'en', confidence: 0.5, sources: ['customer:1'] }, context, 'Mina $& Co');

  it('gets the name back exactly, and is refused with any other gap', () => {
    expect(draft('Dear [CUSTOMER]')().payload).toMatchObject({ body: 'Dear Mina $& Co' });
    expect(draft('Call [PERSON]')).toThrow(AiError);
    expect(draft('Pay at www.evil.example')).toThrow(AiError);
    expect(draft('a\u202eb\u0000c')().payload).toMatchObject({ body: 'abc' });
  });

  it('proposes a day that can be meant', () => {
    const on = (day: string) => () => checkOutput('follow_up', { on: day, reason: 'r', confidence: 1, sources: ['customer:1'] }, context, '');
    expect(on('2026-12-24')().payload).toMatchObject({ on: '2026-12-24' });
    for (const day of ['2026-12-23', '2020-01-01', '2028-01-01', '2027-02-31', 'soon']) expect(on(day), day).toThrow(AiError);
  });
});

describe('what accepting can lead to', () => {
  it('never needs a right to approve, change a job, bill or move stock', () => {
    const needs = Object.values(KINDS).flatMap((k) => k.needs);
    expect(new Set(needs)).toEqual(new Set(['lead.edit', 'message.send', 'customer.view', 'job.view', 'report.view.operations']));
  });
});
