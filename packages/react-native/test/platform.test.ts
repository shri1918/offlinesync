import { mkdtempSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import {
  isOnlineFrom,
  reactNativePlatform,
  runBackgroundSync,
  type AppStateLike,
  type NetInfoLike,
  type NetInfoStateLike,
} from '@offline-sync/react-native';
import { sqliteAdapter } from '@offline-sync/sqlite';
import { nodeSqliteDriver } from '@offline-sync/sqlite/node';
import { MemoryServer } from '@offline-sync/testing';

/** Stand-ins with the event semantics of React Native's AppState and NetInfo. */
function fakeAppState() {
  const listeners = new Set<(s: string) => void>();
  const api: AppStateLike & { set(s: string): void; count(): number } = {
    addEventListener: (_t, l) => {
      listeners.add(l);
      return { remove: () => listeners.delete(l) };
    },
    set(s) {
      for (const l of [...listeners]) l(s);
    },
    count: () => listeners.size,
  };
  return api;
}

function fakeNetInfo(initial: NetInfoStateLike) {
  let state = initial;
  const listeners = new Set<(s: NetInfoStateLike) => void>();
  const api: NetInfoLike & { set(s: NetInfoStateLike): void; count(): number } = {
    addEventListener(l) {
      listeners.add(l);
      queueMicrotask(() => l(state)); // NetInfo reports the current state right after subscribing
      return () => listeners.delete(l);
    },
    set(s) {
      state = s;
      for (const l of [...listeners]) l(s);
    },
    count: () => listeners.size,
  };
  return api;
}

const getRandomValues = <T extends Uint8Array>(a: T): T => webcrypto.getRandomValues(a);
const tick = () => new Promise((r) => setTimeout(r, 30));

describe('reactNativePlatform', () => {
  it('maps NetInfo states: no connection or no internet behind it is offline', () => {
    expect(isOnlineFrom({ isConnected: true, isInternetReachable: true })).toBe(true);
    expect(isOnlineFrom({ isConnected: true, isInternetReachable: null })).toBe(true);
    expect(isOnlineFrom({ isConnected: true, isInternetReachable: false })).toBe(false);
    expect(isOnlineFrom({ isConnected: false })).toBe(false);
    expect(isOnlineFrom({ isConnected: null })).toBe('unknown');
  });

  it('needs a secure random source', () => {
    const g = globalThis as { crypto?: unknown };
    const saved = g.crypto;
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    try {
      expect(() => reactNativePlatform({ AppState: fakeAppState() })).toThrow(/random/);
    } finally {
      Object.defineProperty(globalThis, 'crypto', { value: saved, configurable: true });
    }
  });

  it('drives the engine: syncs on resume and on reconnect, and unsubscribes on stop', async () => {
    const server = new MemoryServer();
    const appState = fakeAppState();
    const netInfo = fakeNetInfo({ isConnected: true, isInternetReachable: true });
    let reachable = true;
    const sync = createOfflineSync({
      schema: defineSchema({ version: 1, entities: { tasks: entity<{ title: string }>() } }),
      storage: sqliteAdapter({
        driver: nodeSqliteDriver(join(mkdtempSync(join(tmpdir(), 'rn-')), 'app.db')),
      }),
      platform: reactNativePlatform({ AppState: appState, NetInfo: netInfo, getRandomValues }),
      transport: httpTransport({
        url: 'https://x.test/sync',
        project: 'test',
        fetch: (u, i) =>
          reachable ? server.fetch(u, i) : Promise.reject(new TypeError('Network request failed')),
        getAuthToken: () => 'u',
      }),
      scopes: ['ws:1'],
      options: { intervalMs: 0, debounceMs: 10_000 }, // only the lifecycle triggers below cause syncs
    });
    await sync.start();
    await tick();
    expect(sync.status.get().connection).toBe('online');

    // Offline: NetInfo reports it; a write stays pending.
    reachable = false;
    netInfo.set({ isConnected: true, isInternetReachable: false });
    expect(sync.status.get().connection).toBe('offline');
    const t = await sync.collection('tasks').create({ title: 'written on the train' });
    expect(sync.status.get().pendingCount).toBe(1);

    // Connectivity returns: sync runs without anyone calling syncNow().
    reachable = true;
    netInfo.set({ isConnected: true, isInternetReachable: true });
    await expect.poll(() => server.record('tasks', t.id)).toBeDefined();

    // Background, then resume: a change made elsewhere arrives on resume.
    appState.set('background');
    server.serverWrite('ws:1', 'tasks', 'from-elsewhere', { title: 'from the office' });
    appState.set('active');
    await expect
      .poll(async () => (await sync.collection('tasks').get('from-elsewhere'))?.title)
      .toBe('from the office');

    await sync.stop();
    expect(appState.count()).toBe(0);
    expect(netInfo.count()).toBe(0);
  });

  it('runBackgroundSync starts the client, syncs once, and respects its time budget', async () => {
    const server = new MemoryServer();
    let hang = false;
    const make = () =>
      createOfflineSync({
        schema: defineSchema({ version: 1, entities: { tasks: entity<{ title: string }>() } }),
        storage: sqliteAdapter({
          driver: nodeSqliteDriver(join(mkdtempSync(join(tmpdir(), 'rn-bg-')), 'app.db')),
        }),
        platform: reactNativePlatform({ AppState: fakeAppState(), getRandomValues }),
        transport: httpTransport({
          url: 'https://x.test/sync',
          project: 'test',
          fetch: (u, i) =>
            hang
              ? new Promise<Response>((_, reject) =>
                  i?.signal?.addEventListener('abort', () =>
                    reject(new DOMException('Aborted', 'AbortError')),
                  ),
                )
              : server.fetch(u, i),
          getAuthToken: () => 'u',
        }),
        scopes: ['ws:1'],
        options: { intervalMs: 0 },
      });
    server.serverWrite('ws:1', 'tasks', 'a', { title: 'pulled in the background' });
    const client = make();
    const ok = await runBackgroundSync(client, { timeoutMs: 5_000 });
    expect(ok.timedOut).toBe(false);
    expect(ok.result?.ok).toBe(true);
    expect((await client.collection('tasks').get('a'))?.title).toBe('pulled in the background');
    hang = true;
    const slow = await runBackgroundSync(client, { timeoutMs: 50 });
    expect(slow).toEqual({ result: null, timedOut: true });
    await client.stop();
  });
});
