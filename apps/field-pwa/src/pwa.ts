/** Installing and updating the app. */
import { useEffect, useState } from 'react';

interface InstallPrompt extends Event {
  prompt: () => Promise<unknown>;
}

let waiting: ServiceWorker | null = null;
let installer: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installer = event as InstallPrompt;
    tell();
  });
}

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('/field/sw.js', { scope: '/field/', updateViaCache: 'none' }).then((registration) => {
    const check = () => {
      // The first version just starts. A later one waits until the worker agrees.
      if (registration.waiting && navigator.serviceWorker.controller) {
        waiting = registration.waiting;
        tell();
      }
    };
    check();
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', check);
    });
  }).catch(() => undefined);
}

export function usePwa() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const listener = () => redraw((n) => n + 1);
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, []);
  return {
    /** Waiting work is stored, so changing the version loses nothing. */
    update: waiting && (() => {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
      waiting?.postMessage('activate');
    }),
    install: installer && (async () => {
      await installer?.prompt();
      installer = null;
      tell();
    }),
  };
}
