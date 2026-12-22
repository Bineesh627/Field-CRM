// @vitest-environment node
import 'fake-indexeddb/auto';
import { expect, it } from 'vitest';
import { STEPS, Store } from './store.js';
import type { Op } from './types.js';

it('keeps waiting work when a new app version changes the database', async () => {
  const account = { name: 'cf-field-t-u', tenantId: 't', userId: 'u' };
  const op = { id: 'o1', jobId: 'j', seq: 1, type: 'reading', state: 'queued', payload: { id: 'r', name: 'Pressure', value: 68.5 } } as Op;
  const old = await Store.open(account);
  await old.write({ ops: [op], blobs: [{ id: 'b', bytes: new Uint8Array([1, 2, 3]).buffer }] });
  old.close();

  STEPS.push((db) => void db.createObjectStore('later' as 'ops', { keyPath: 'id' }));
  try {
    const updated = await Store.open(account);
    expect(await updated.ops()).toEqual([op]);
    expect(new Uint8Array((await updated.blob('b'))!)).toEqual(new Uint8Array([1, 2, 3]));
    updated.close();
  } finally {
    STEPS.pop();
  }
});
