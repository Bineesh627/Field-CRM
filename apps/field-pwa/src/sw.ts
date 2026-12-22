/// <reference lib="webworker" />
/** Keeps the app itself available offline and finishes sending after it was closed. */
import { Api } from './engine/api.js';
import { currentAccount, Store } from './engine/store.js';
import { SyncEngine } from './engine/sync.js';

declare const self: ServiceWorkerGlobalScope;
/** Filled in by the build: every file of this version. */
declare const __PRECACHE__: string[];
declare const __VERSION__: string;

const CACHE = `cf-field-app-${__VERSION__}`;
const INDEX = '/field/index.html';

self.addEventListener('install', (event) => {
  // All or nothing: a half-stored app would not open offline.
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(__PRECACHE__.map((url) => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('cf-field-app-') && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'activate') void self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Server data is never cached here. It lives encrypted in the app's own storage.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith('/field/')) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const wanted = event.request.mode === 'navigate' ? INDEX : url.pathname;
    return (await cache.match(wanted)) ?? fetch(event.request);
  })());
});

self.addEventListener('sync', (event) => {
  const sync = event as ExtendableEvent & { tag: string };
  if (sync.tag === 'cf-sync') sync.waitUntil(sendWaiting());
});

/** Fails when work is left because of the network, so the browser tries again later. */
async function sendWaiting(): Promise<void> {
  const account = await currentAccount();
  if (!account) return;
  const store = await Store.open(account);
  const channel = new BroadcastChannel('cf-field');
  store.onWrite = () => channel.postMessage('changed');
  try {
    const engine = new SyncEngine(store, new Api());
    await engine.enforceWindow();
    if (!(await store.ops()).length && !(await store.holds()).length) return;
    const outcome = await engine.run({ force: true });
    if (outcome === 'offline' || outcome === 'failed') throw new Error(`still waiting: ${outcome}`);
  } finally {
    channel.close();
    store.close();
  }
}
