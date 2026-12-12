export type Unsubscribe = () => void;

export interface BroadcastPort {
  post(message: unknown): void;
  onMessage(cb: (message: unknown) => void): Unsubscribe;
  close(): void;
}

export interface StorageEstimateInfo {
  /** null when the platform cannot tell. */
  persisted: boolean | null;
  usage: number | null;
  quota: number | null;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * Everything the sync core needs from its runtime. Browser and React Native implementations live in
 * @offline-sync/web and @offline-sync/react-native; `minimalPlatform()` works anywhere with WebCrypto.
 */
export interface Platform {
  /** `true`/`false` when the platform knows; `'unknown'` otherwise. Treated as a hint only. */
  onConnectivityChange?(cb: (online: boolean | 'unknown') => void): Unsubscribe;
  isOnline?(): boolean | 'unknown';
  onForeground?(cb: () => void): Unsubscribe;
  onBackground?(cb: () => void): Unsubscribe;
  /**
   * Leader election across tabs/processes sharing the same storage. `onAcquired` is called when this
   * context becomes the leader; it stays leader until the returned function is called or it dies.
   * `onWaiting`, if the platform can tell, is called when another context holds leadership right now
   * (this one is queued); `start()` waits for one of the two so `isLeader` is settled when it returns.
   * Platforms without this capability make every context a leader (correctness does not depend on it).
   */
  acquireLeadership?(name: string, onAcquired: () => void, onWaiting?: () => void): Unsubscribe;
  broadcast?(channel: string): BroadcastPort;
  /**
   * True when only one context can use the storage at a time (e.g. a React Native app). In-flight leases
   * left by a previous run are then reclaimed at startup instead of waiting for them to expire.
   */
  exclusive?: boolean;
  /**
   * Storage durability check, called once on start. Browsers may evict non-persistent storage (and with
   * it unsynced changes); the engine emits `storageWarning` when storage is not persistent or nearly full.
   */
  checkStorage?(): Promise<StorageEstimateInfo>;
  randomBytes(n: number): Uint8Array;
  now(): number;
  timers: Timers;
}

interface CryptoLike {
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

export function webCryptoRandomBytes(n: number): Uint8Array {
  const c = (globalThis as { crypto?: CryptoLike }).crypto;
  if (!c?.getRandomValues) {
    throw new Error('No secure random source: globalThis.crypto.getRandomValues is unavailable');
  }
  return c.getRandomValues(new Uint8Array(n));
}

/** Platform with no lifecycle events, global timers and WebCrypto randomness (Node 20+, browsers, workers). */
export function minimalPlatform(overrides: Partial<Platform> = {}): Platform {
  return {
    randomBytes: webCryptoRandomBytes,
    now: () => Date.now(),
    timers: {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof globalThis.setTimeout>),
    },
    ...overrides,
  };
}
