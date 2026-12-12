import type { BroadcastPort, Platform, StorageEstimateInfo, Unsubscribe } from '@offline-sync/core';
import { webCryptoRandomBytes } from '@offline-sync/core';

export interface BrowserPlatformOptions {
  /**
   * Ask the browser to make this origin's storage persistent (`navigator.storage.persist()`), so it is not
   * evicted under storage pressure — evicted storage loses unsynced changes. Chromium and Safari decide
   * silently; Firefox may show a permission prompt, which is why this is opt-in. Default false: the
   * state is only checked, and a `storageWarning` event reports non-persistent storage.
   */
  requestPersistentStorage?: boolean;
}

interface BrowserGlobals {
  window?: Window;
  document?: Document;
  navigator?: Navigator;
  BroadcastChannel?: typeof BroadcastChannel;
}

/** Browser integration for the sync engine: connectivity, page lifecycle, tab leadership, persistence. */
export function browserPlatform(options: BrowserPlatformOptions = {}): Platform {
  const g = globalThis as BrowserGlobals;
  const win = g.window;
  const doc = g.document;
  const nav = g.navigator;

  const listen = (target: EventTarget | undefined, type: string, fn: () => void): Unsubscribe => {
    target?.addEventListener(type, fn);
    return () => target?.removeEventListener(type, fn);
  };

  const platform: Platform = {
    randomBytes: webCryptoRandomBytes,
    now: () => Date.now(),
    timers: {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
    },
    // navigator.onLine === false is reliable; true only means "a network interface is up".
    isOnline: () => (nav ? nav.onLine : 'unknown'),
    onConnectivityChange(cb) {
      const offA = listen(win, 'online', () => cb(true));
      const offB = listen(win, 'offline', () => cb(false));
      return () => {
        offA();
        offB();
      };
    },
    onForeground(cb) {
      const offA = listen(doc, 'visibilitychange', () => {
        if (doc?.visibilityState === 'visible') cb();
      });
      // Restored from the back/forward cache.
      const offB = listen(win, 'pageshow', () => cb());
      return () => {
        offA();
        offB();
      };
    },
    onBackground(cb) {
      const offA = listen(doc, 'visibilitychange', () => {
        if (doc?.visibilityState === 'hidden') cb();
      });
      const offB = listen(win, 'pagehide', () => cb());
      return () => {
        offA();
        offB();
      };
    },
    async checkStorage(): Promise<StorageEstimateInfo> {
      const storage = nav?.storage;
      if (!storage) return { persisted: null, usage: null, quota: null };
      let persisted: boolean | null;
      try {
        persisted = options.requestPersistentStorage ? await storage.persist() : await storage.persisted();
      } catch {
        persisted = null;
      }
      let usage: number | null = null;
      let quota: number | null = null;
      try {
        const estimate = await storage.estimate();
        usage = estimate.usage ?? null;
        quota = estimate.quota ?? null;
      } catch {
        // not available (e.g. some private modes)
      }
      return { persisted, usage, quota };
    },
  };

  // Leader election with the Web Locks API: the lock is held until the tab closes or the SDK stops.
  if (nav?.locks) {
    const locks = nav.locks;
    platform.acquireLeadership = (name, onAcquired, onWaiting) => {
      const abort = new AbortController();
      let release: (() => void) | null = null;
      let stopped = false;
      const hold = (): Promise<void> => {
        onAcquired();
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      };
      // Try without waiting first, to learn at once whether another tab leads; then queue for the lock.
      locks
        .request(name, { ifAvailable: true }, (lock) => {
          if (stopped) return undefined;
          if (lock) return hold();
          onWaiting?.();
          void locks.request(name, { signal: abort.signal }, hold).catch(() => undefined); // aborted while queued
          return undefined;
        })
        .catch(() => undefined);
      return () => {
        stopped = true;
        if (release) release();
        else abort.abort();
      };
    };
  }

  if (g.BroadcastChannel) {
    const BC = g.BroadcastChannel;
    platform.broadcast = (name): BroadcastPort => {
      const channel = new BC(name);
      return {
        post: (message) => channel.postMessage(message),
        onMessage(cb) {
          const handler = (e: MessageEvent): void => cb(e.data);
          channel.addEventListener('message', handler);
          return () => channel.removeEventListener('message', handler);
        },
        close: () => channel.close(),
      };
    };
  }
  return platform;
}
