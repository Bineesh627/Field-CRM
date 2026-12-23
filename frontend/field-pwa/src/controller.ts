/** Holds the app together: who is signed in, what is stored, and when to sync. */
import type { Me } from '@core-field/shared-types';
import { useSyncExternalStore } from 'react';
import { Api, NoAnswer, SessionEnded } from './engine/api.js';
import { Capture } from './engine/capture.js';
import { windowExpired } from './engine/rules.js';
import { type Account, currentAccount, eraseAccount, accountName, listAccounts, NEW_META, setCurrent, Store } from './engine/store.js';
import { type Outcome, SyncEngine } from './engine/sync.js';
import {
  type Catalog, type Hold, LocalError, type LocalJob, type Op, type Profile, type SyncMeta,
} from './engine/types.js';

export const CHANNEL = 'cf-field';
export const SYNC_TAG = 'cf-sync';
/** How often an open app looks for changes from the office. */
const REFRESH_MS = 60_000;

export interface State {
  phase: 'loading' | 'signed_out' | 'ready';
  profile: Profile | null;
  meta: SyncMeta;
  expired: boolean;
  jobs: LocalJob[];
  ops: Op[];
  holds: Hold[];
  catalog: Catalog;
  online: boolean;
  syncing: boolean;
  outcome: Outcome | null;
}

const EMPTY: State = {
  phase: 'loading', profile: null, meta: NEW_META, expired: false, jobs: [], ops: [], holds: [],
  catalog: { workflows: [], forms: [], reviews: [], van: null }, online: navigator.onLine, syncing: false, outcome: null,
};

export const deviceDescription = () => {
  const agent = navigator.userAgent;
  const platform = /android/i.test(agent) ? 'Android' : /iphone|ipad|ipod/i.test(agent) ? 'iOS'
    : /windows/i.test(agent) ? 'Windows' : /mac/i.test(agent) ? 'macOS' : 'Other';
  return { platform, label: `${platform} · ${/edg/i.test(agent) ? 'Edge' : /firefox/i.test(agent) ? 'Firefox' : /chrome|crios/i.test(agent) ? 'Chrome' : 'Safari'}` };
};

export class Controller {
  state: State = EMPTY;
  /** Belongs to the person signed in, and is replaced with them. */
  api = new Api();
  private readonly listeners = new Set<() => void>();
  private readonly channel = 'BroadcastChannel' in globalThis ? new BroadcastChannel(CHANNEL) : null;
  private store: Store | null = null;
  private engine: SyncEngine | null = null;
  private actions: Capture | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private reloading: Promise<void> | null = null;
  private stale = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }

  get capture(): Capture {
    if (!this.actions) throw new LocalError('SESSION_BLOCKED');
    return this.actions;
  }

  async start(): Promise<void> {
    window.addEventListener('online', () => {
      this.set({ online: true });
      void this.sync(true);
    });
    window.addEventListener('offline', () => this.set({ online: false }));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void this.sync();
    });
    // The service worker or another tab changed something.
    this.channel?.addEventListener('message', () => void this.reload());

    let account: Account | null;
    try {
      account = await currentAccount();
      if (!account) return this.set({ phase: 'signed_out' });
      await this.use(await Store.open(account), this.api);
    } catch (error) {
      // The browser refuses storage, as some private windows do.
      this.set({ phase: 'signed_out' });
      throw error;
    }
    void this.expireOthers(account.name);
    void this.sync(true).then(() => this.refreshProfile());
  }

  private async use(store: Store, api: Api): Promise<void> {
    if (this.store !== store) this.store?.close();
    this.store = store;
    this.api = api;
    this.engine = new SyncEngine(store, api, { device: deviceDescription() });
    this.actions = new Capture(store);
    store.onWrite = () => {
      void this.reload();
      this.channel?.postMessage('changed');
    };
    await this.engine.enforceWindow();
    await this.reload();
  }

  /** Someone else's jobs on a shared phone go when their period ends, too. */
  private async expireOthers(current: string): Promise<void> {
    for (const account of await listAccounts()) {
      if (account.name === current) continue;
      const store = await Store.open(account);
      await new SyncEngine(store, new Api()).enforceWindow();
      store.close();
    }
  }

  /** One read at a time; changes during it cause one more. */
  private reload(): Promise<void> {
    this.stale = true;
    this.reloading ??= (async () => {
      while (this.stale && this.store) {
        this.stale = false;
        const { store } = this;
        try {
          const [profile, meta, jobs, ops, holds, catalog] = await Promise.all([
            store.profile(), store.meta(), store.jobs(), store.ops(), store.holds(), store.catalog(),
          ]);
          if (store === this.store) {
            this.set({ phase: 'ready', profile, meta, jobs, ops, holds, catalog, expired: windowExpired(meta, Date.now()) });
          }
        } catch (error) {
          // Closed while reading, because the person signed out or changed.
          if (store === this.store) throw error;
        }
      }
    })().finally(() => (this.reloading = null));
    return this.reloading;
  }

  async signIn(email: string, password: string): Promise<void> {
    // A new connection: a sync still running for a colleague keeps theirs.
    const api = new Api();
    const claims = await api.signIn(email, password);
    const me = await api.call<Me>('GET', '/api/v1/me');
    if (!me.permissions['execution.edit']) {
      await api.signOut().catch(() => undefined);
      throw new LocalError('NOT_FIELD_ROLE');
    }
    const account = { name: accountName(claims.tenantId, claims.userId), tenantId: claims.tenantId, userId: claims.userId };
    const previous = this.store;
    if (previous && previous.account.name !== account.name) {
      // Their unsent work stays, encrypted and apart, until they sign in again.
      if ((await previous.ops()).length + (await previous.holds()).length) await this.engine!.purge();
      else {
        this.store = null;
        previous.close();
        await eraseAccount(previous.account.name);
      }
    }
    const store = previous && previous === this.store && previous.account.name === account.name ? previous : await Store.open(account);
    await store.write({ meta: { session: 'ok' }, profile: profileOf(me, claims) });
    await setCurrent(account);
    await this.use(store, api);
    // Asks the browser not to clear the outbox when space runs low.
    void navigator.storage?.persist?.();
    void this.sync(true);
  }

  private async refreshProfile(): Promise<void> {
    if (!this.store || this.state.outcome !== 'ok') return;
    const { store } = this;
    const claims = await this.api.identity().catch(() => null);
    const me = await this.api.call<Me>('GET', '/api/v1/me').catch(() => null);
    if (claims && me && claims.userId === store.account.userId && store === this.store) {
      await store.write({ profile: profileOf(me, claims) });
    }
  }

  get waiting(): number {
    return this.state.ops.length + this.state.holds.length;
  }

  /** Blocked while anything waits, because signing out clears this phone. */
  async signOut(): Promise<void> {
    const { store } = this;
    if (!store) return;
    if ((await store.ops()).length + (await store.holds()).length) throw new LocalError('WORK_WAITING');
    try {
      await this.api.signOut();
    } catch (error) {
      // An ended session needs no sign-out. Without a connection it could not be ended.
      if (!(error instanceof SessionEnded)) throw error instanceof NoAnswer ? new LocalError('NEEDS_CONNECTION') : error;
    }
    clearTimeout(this.timer);
    this.store = null;
    this.engine = null;
    this.actions = null;
    store.close();
    this.api = new Api();
    await eraseAccount(store.account.name);
    this.set({ ...EMPTY, phase: 'signed_out', online: navigator.onLine });
  }

  /** Stores an action first, then tries to send it. The caller never waits for the network. */
  async act<T>(work: (capture: Capture) => Promise<T>): Promise<T> {
    const result = await work(this.capture);
    await this.reload();
    void this.sync();
    return result;
  }

  sync(force = false): Promise<void> {
    if (this.running) {
      this.again ||= force;
      return this.running;
    }
    this.running = this.runSync(force).finally(() => {
      this.running = null;
      const { again } = this;
      this.again = false;
      if (again) void this.sync(true);
      else this.schedule();
    });
    return this.running;
  }

  private async runSync(force: boolean): Promise<void> {
    const { engine } = this;
    if (!engine || !this.store) return;
    await engine.enforceWindow();
    if (!navigator.onLine) {
      await this.reload();
      // Asked for now, so that the browser can send once there is a connection, app open or not.
      if (this.waiting) await this.requestBackgroundSync();
      return;
    }
    this.set({ syncing: true });
    try {
      const outcome = await engine.run({ force });
      if (engine === this.engine) this.set({ outcome });
    } catch (error) {
      // Stopped because the person changed: like a closed app, it goes on when they return.
      if (engine === this.engine) {
        console.error(error);
        this.set({ outcome: 'failed' });
      }
    } finally {
      this.set({ syncing: false });
      if (this.store) await this.reload();
      if (this.waiting) await this.requestBackgroundSync();
    }
  }

  /** The next look at the server: soon for work that is due, later after a failure. */
  private schedule(): void {
    clearTimeout(this.timer);
    const { outcome, ops, holds, meta } = this.state;
    if (!this.store || meta.session !== 'ok') return;
    this.failures = outcome === 'ok' ? 0 : this.failures + 1;
    let delay = REFRESH_MS;
    if (navigator.onLine && outcome !== 'ok') delay = 2_000 * 2 ** Math.min(this.failures, 5);
    else if (navigator.onLine) {
      // Work behind a conflict waits for the worker, not for time.
      const stuck = new Set(ops.filter((op) => op.state === 'conflict').map((op) => op.jobId));
      const due = [...ops.filter((op) => op.state !== 'local' && !stuck.has(op.jobId)), ...holds].map((x) => x.nextAttemptAt - Date.now());
      delay = Math.max(1_000, Math.min(...due, REFRESH_MS));
    }
    this.timer = setTimeout(() => void this.sync(), Math.min(delay, REFRESH_MS));
  }

  /** Lets the browser finish sending after the app is closed. Not every browser can. */
  private async requestBackgroundSync(): Promise<void> {
    try {
      const registration: (ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }) | undefined =
        await navigator.serviceWorker?.getRegistration();
      await registration?.sync?.register(SYNC_TAG);
    } catch {
      // Not allowed here: work is sent while the app is open.
    }
  }

  blob = (id: string) => this.store?.blob(id) ?? Promise.resolve(null);

  /** Everything not sent yet as one file, for when this phone may no longer send it. */
  async exportWork(): Promise<Blob> {
    const { ops, holds, profile } = this.state;
    const ids = [
      ...ops.flatMap((op) => (op.type === 'attachment' ? [op.payload.id] : [])), ...holds.flatMap((h) => h.files.map((f) => f.id)),
    ];
    const files: Record<string, string> = {};
    for (const id of ids) {
      const bytes = new Uint8Array((await this.blob(id)) ?? new ArrayBuffer(0));
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      files[id] = btoa(text);
    }
    return new Blob([JSON.stringify({
      exportedAt: new Date().toISOString(), worker: profile?.name,
      actions: ops.map(({ id, jobId, type, capturedAt, payload }) => ({ id, jobId, type, capturedAt, payload })),
      forSupervisor: holds.map((h) => h.body), files,
    }, null, 2)], { type: 'application/json' });
  }
}

const profileOf = (me: Me, claims: { tenantId: string; userId: string }): Profile => ({
  tenantId: claims.tenantId, userId: claims.userId, name: me.user.name, company: me.tenant.name,
  timezone: me.tenant.timezone, currency: me.tenant.currency, currencyDecimals: me.tenant.currencyDecimals,
  permissions: me.permissions,
});

export const field = new Controller();
export const useField = (): State => useSyncExternalStore(field.subscribe, () => field.state);
