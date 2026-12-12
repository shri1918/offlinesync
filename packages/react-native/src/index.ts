/**
 * React Native integration (ADR-0017). No native dependency of its own: pass in the modules your app
 * already uses, so it works with bare React Native and Expo alike.
 *
 *   import { AppState } from 'react-native';
 *   import NetInfo from '@react-native-community/netinfo';
 *   import * as Crypto from 'expo-crypto'; // or the global from react-native-get-random-values
 *
 *   platform: reactNativePlatform({ AppState, NetInfo, getRandomValues: Crypto.getRandomValues })
 */
import type { OfflineSync, Platform, Schema, SyncResult, Unsubscribe } from '@offline-sync/core';

/** The parts of React Native's `AppState` used here. */
export interface AppStateLike {
  addEventListener(type: 'change', listener: (state: string) => void): { remove(): void };
}

/** The parts of `@react-native-community/netinfo` used here (or any source of the same events). */
export interface NetInfoLike {
  addEventListener(listener: (state: NetInfoStateLike) => void): () => void;
}

export interface NetInfoStateLike {
  isConnected: boolean | null;
  isInternetReachable?: boolean | null;
}

export interface ReactNativePlatformOptions {
  AppState: AppStateLike;
  /** Without it, connectivity is "unknown" and failures are retried with backoff (still correct). */
  NetInfo?: NetInfoLike;
  /**
   * Cryptographically secure random bytes (ids are UUIDv7 with random bits). Defaults to
   * `globalThis.crypto.getRandomValues`, present with react-native-get-random-values or Expo.
   */
  getRandomValues?: <T extends Uint8Array>(array: T) => T;
}

/** Online unless NetInfo says otherwise; "no internet behind this Wi-Fi" counts as offline. */
export function isOnlineFrom(state: NetInfoStateLike): boolean | 'unknown' {
  if (state.isConnected === false || state.isInternetReachable === false) return false;
  if (state.isConnected === true) return true;
  return 'unknown';
}

export function reactNativePlatform(options: ReactNativePlatformOptions): Platform {
  type GetRandomValues = <T extends Uint8Array>(array: T) => T;
  const webCrypto = (globalThis as { crypto?: { getRandomValues?: GetRandomValues } }).crypto;
  const getRandomValues: GetRandomValues | undefined =
    options.getRandomValues ?? webCrypto?.getRandomValues?.bind(webCrypto);
  if (!getRandomValues) {
    throw new Error(
      'No secure random source: pass getRandomValues (expo-crypto) or install react-native-get-random-values',
    );
  }
  let online: boolean | 'unknown' = 'unknown';
  const connectivityListeners = new Set<(online: boolean) => void>();
  let stopNetInfo: Unsubscribe | null = null;
  const ensureNetInfo = (): void => {
    if (stopNetInfo || !options.NetInfo) return;
    stopNetInfo = options.NetInfo.addEventListener((state) => {
      const next = isOnlineFrom(state);
      const changed = next !== online;
      online = next;
      if (changed && next !== 'unknown') for (const cb of [...connectivityListeners]) cb(next);
    });
  };

  return {
    randomBytes: (n) => getRandomValues(new Uint8Array(n)),
    now: () => Date.now(),
    timers: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
    // One JavaScript context owns the database: leftovers of a killed run are reclaimed at startup.
    exclusive: true,
    isOnline: () => {
      ensureNetInfo();
      return online;
    },
    onConnectivityChange(cb) {
      ensureNetInfo();
      connectivityListeners.add(cb);
      return () => {
        connectivityListeners.delete(cb);
        if (connectivityListeners.size === 0 && stopNetInfo) {
          stopNetInfo();
          stopNetInfo = null;
        }
      };
    },
    onForeground(cb) {
      const sub = options.AppState.addEventListener('change', (s) => {
        if (s === 'active') cb();
      });
      return () => sub.remove();
    },
    onBackground(cb) {
      const sub = options.AppState.addEventListener('change', (s) => {
        if (s === 'background') cb();
      });
      return () => sub.remove();
    },
  };
}

export interface BackgroundSyncResult {
  result: SyncResult | null;
  /** The cycle did not finish within the time budget (the OS may suspend the app any moment). */
  timedOut: boolean;
}

/**
 * One sync cycle for a background task (expo-background-task, react-native-background-fetch …), which
 * the OS runs rarely and for a short time. Starts the client if needed and resolves within `timeoutMs`
 * either way. Nothing is lost if the OS suspends the app mid-cycle: unacknowledged changes are sent
 * again on the next run. Background execution is never guaranteed; sync also runs on start, resume and
 * reconnect.
 */
export async function runBackgroundSync<S extends Schema>(
  client: OfflineSync<S>,
  options: { timeoutMs?: number } = {},
): Promise<BackgroundSyncResult> {
  if (client.status.get().phase === 'stopped') await client.start();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), options.timeoutMs ?? 25_000);
  });
  try {
    const r = await Promise.race([client.syncNow(), timeout]);
    return r === 'timeout' ? { result: null, timedOut: true } : { result: r, timedOut: false };
  } finally {
    clearTimeout(timer);
  }
}
