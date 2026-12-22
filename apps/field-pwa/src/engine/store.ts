/**
 * The phone's database: one per company and person, so a shared phone never mixes their work.
 * Reads and writes of several records happen under one lock, because encrypting takes time and
 * an IndexedDB transaction does not wait for it.
 */
import { type DBSchema, deleteDB, type IDBPDatabase, openDB } from 'idb';
import { newKey, open, openBytes, seal, sealBytes, type Sealed } from './crypto.js';
import { withLock } from './locks.js';
import type { Catalog, Hold, LocalJob, Op, Profile, SyncMeta } from './types.js';

interface Row {
  id: string;
  sealed: Sealed;
}

interface Tables extends DBSchema {
  keys: { key: string; value: CryptoKey };
  meta: { key: string; value: SyncMeta };
  sealed: { key: string; value: Row };
  jobs: { key: string; value: Row };
  ops: { key: string; value: Row };
  holds: { key: string; value: Row };
  blobs: { key: string; value: Row };
}

interface GlobalTables extends DBSchema {
  accounts: { key: string; value: Account };
  current: { key: 'current'; value: string };
}

export interface Account {
  name: string;
  tenantId: string;
  userId: string;
}

/**
 * Versions only move forward, and each step keeps what is waiting: an app update must not
 * strand the outbox. Add a step; never change one that has shipped.
 */
export const STEPS: Array<(db: IDBPDatabase<Tables>) => void> = [
  (db) => {
    db.createObjectStore('keys');
    db.createObjectStore('meta');
    for (const name of ['sealed', 'jobs', 'ops', 'holds', 'blobs'] as const) db.createObjectStore(name, { keyPath: 'id' });
  },
];

const GLOBAL = 'cf-field';
const openGlobal = () =>
  openDB<GlobalTables>(GLOBAL, 1, {
    upgrade(db) {
      db.createObjectStore('accounts', { keyPath: 'name' });
      db.createObjectStore('current');
    },
  });

async function withGlobal<T>(work: (db: IDBPDatabase<GlobalTables>) => Promise<T>): Promise<T> {
  const db = await openGlobal();
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

export const accountName = (tenantId: string, userId: string) => `cf-field-${tenantId}-${userId}`;

/** Whose work this phone shows. It names records only and unlocks nothing on the server. */
export const currentAccount = () =>
  withGlobal(async (db) => {
    const name = await db.get('current', 'current');
    return name ? ((await db.get('accounts', name)) ?? null) : null;
  });

export const listAccounts = () => withGlobal((db) => db.getAll('accounts'));

export const setCurrent = (account: Account) =>
  withGlobal(async (db) => {
    const tx = db.transaction(['accounts', 'current'], 'readwrite');
    await tx.objectStore('accounts').put(account);
    await tx.objectStore('current').put(account.name, 'current');
    await tx.done;
  });

/** Removes a person's database. Callers have made sure that nothing waits in it. */
export async function eraseAccount(name: string): Promise<void> {
  await withGlobal(async (db) => {
    const tx = db.transaction(['accounts', 'current'], 'readwrite');
    await tx.objectStore('accounts').delete(name);
    if ((await tx.objectStore('current').get('current')) === name) await tx.objectStore('current').delete('current');
    await tx.done;
  });
  await deleteDB(name);
}

export const NEW_META: SyncMeta = {
  session: 'ok', registeredSession: null, lastSyncAt: null, highWater: 0, windowDays: 7, truncated: false,
  clockSkewMs: 0,
};

type Table = 'jobs' | 'ops' | 'holds';

/** The changes of one step. They are stored together or not at all. */
export interface Changes {
  jobs?: LocalJob[];
  ops?: Op[];
  holds?: Hold[];
  blobs?: Array<{ id: string; bytes: ArrayBuffer }>;
  meta?: Partial<SyncMeta>;
  profile?: Profile;
  catalog?: Catalog;
  remove?: { jobs?: string[]; ops?: string[]; holds?: string[]; blobs?: string[] };
}

export class Store {
  /** Told after every change, so that screens show what is stored and nothing else. */
  onWrite: () => void = () => undefined;

  private constructor(
    readonly account: Account,
    private readonly db: IDBPDatabase<Tables>,
    private readonly key: CryptoKey,
  ) {}

  static async open(account: Account): Promise<Store> {
    const db = await openDB<Tables>(account.name, STEPS.length, {
      upgrade(database, from) {
        STEPS.slice(from).forEach((step) => step(database));
      },
      // Another tab has a newer app version: let it upgrade.
      blocking(_current, _blocked, event) {
        (event.target as IDBDatabase).close();
      },
    });
    const key = await withLock(`${account.name}:key`, async () => {
      const existing = await db.get('keys', 'data');
      if (existing) return existing;
      const made = await newKey();
      await db.put('keys', made, 'data');
      return made;
    });
    return new Store(account, db, key);
  }

  close(): void {
    this.db.close();
  }

  /** For anything that reads and then writes. Never wait for the network inside. */
  exclusive<T>(work: () => Promise<T>): Promise<T> {
    return withLock(`${this.account.name}:data`, work);
  }

  private async all<T>(table: Table): Promise<T[]> {
    const rows = await this.db.getAll(table);
    return Promise.all(rows.map((row) => open<T>(this.key, `${table}:${row.id}`, row.sealed)));
  }

  private async one<T>(table: Table | 'sealed', id: string): Promise<T | null> {
    const row = await this.db.get(table, id);
    return row ? open<T>(this.key, `${table}:${id}`, row.sealed) : null;
  }

  jobs = () => this.all<LocalJob>('jobs');
  job = (id: string) => this.one<LocalJob>('jobs', id);
  op = (id: string) => this.one<Op>('ops', id);
  hold = (id: string) => this.one<Hold>('holds', id);
  holds = () => this.all<Hold>('holds');
  profile = () => this.one<Profile>('sealed', 'profile');

  async ops(jobId?: string): Promise<Op[]> {
    const ops = await this.all<Op>('ops');
    return ops.filter((op) => !jobId || op.jobId === jobId).sort((a, b) => a.seq - b.seq);
  }

  async catalog(): Promise<Catalog> {
    return (await this.one<Catalog>('sealed', 'catalog')) ?? { workflows: [], forms: [], reviews: [], van: null };
  }

  async meta(): Promise<SyncMeta> {
    return { ...NEW_META, ...(await this.db.get('meta', 'sync')) };
  }

  async blob(id: string): Promise<ArrayBuffer | null> {
    const row = await this.db.get('blobs', id);
    return row ? openBytes(this.key, `blobs:${id}`, row.sealed) : null;
  }

  async write(changes: Changes): Promise<void> {
    const row = async (table: string, id: string, value: unknown): Promise<Row> =>
      ({ id, sealed: await seal(this.key, `${table}:${id}`, value) });
    // Everything is encrypted first, so the transaction below never waits.
    const rows = {
      jobs: await Promise.all((changes.jobs ?? []).map((x) => row('jobs', x.id, x))),
      ops: await Promise.all((changes.ops ?? []).map((x) => row('ops', x.id, x))),
      holds: await Promise.all((changes.holds ?? []).map((x) => row('holds', x.id, x))),
      blobs: await Promise.all((changes.blobs ?? []).map(async (x) =>
        ({ id: x.id, sealed: await sealBytes(this.key, `blobs:${x.id}`, x.bytes) }))),
      sealed: [
        ...(changes.profile ? [await row('sealed', 'profile', changes.profile)] : []),
        ...(changes.catalog ? [await row('sealed', 'catalog', changes.catalog)] : []),
      ],
    };
    const tx = this.db.transaction(['jobs', 'ops', 'holds', 'blobs', 'sealed', 'meta'], 'readwrite', { durability: 'strict' });
    const work: Array<Promise<unknown>> = [];
    for (const table of ['jobs', 'ops', 'holds', 'blobs'] as const) {
      for (const id of changes.remove?.[table] ?? []) work.push(tx.objectStore(table).delete(id));
    }
    for (const table of ['jobs', 'ops', 'holds', 'blobs', 'sealed'] as const) {
      for (const value of rows[table]) work.push(tx.objectStore(table).put(value));
    }
    if (changes.meta) {
      const meta = tx.objectStore('meta');
      const current = await meta.get('sync');
      work.push(meta.put({ ...NEW_META, ...current, ...changes.meta }, 'sync'));
    }
    await Promise.all([...work, tx.done]);
    this.onWrite();
  }
}
