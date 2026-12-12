import { describe, expect, it } from 'vitest';
import type { BroadcastPort, Platform } from '@offline-sync/core';
import { createMemoryDatabase, createOfflineSync, httpTransport, memoryAdapter } from '@offline-sync/core';
import { MemoryServer, manualClock, testPlatform } from '@offline-sync/testing';
import type { TestSchema } from '../helpers.js';
import { makeDevice, schema } from '../helpers.js';

describe('sync triggers', () => {
  it('pushes automatically after the write debounce', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    await d.sync.syncNow();
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    expect(server.records()).toHaveLength(0);
    await d.clock.advance(10);
    await d.sync.syncNow(); // waits for the debounced cycle that is already queued
    expect(server.records()).toHaveLength(1);
  });

  it('retries on its own after backoff, and immediately when connectivity returns', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    d.fault = () => ({ type: 'offline' });
    await d.sync.syncNow();
    expect(d.sync.status.get().phase).toBe('backoff');
    d.fault = () => null;
    await d.clock.advance(400_000); // beyond the maximum backoff
    await d.sync.syncNow();
    expect(server.records()).toHaveLength(1);

    await d.sync.collection('tasks').create({ title: 'y', status: 'open' });
    d.fault = () => ({ type: 'offline' });
    await d.sync.syncNow();
    d.fault = () => null;
    d.platform.setOnline(true);
    await d.clock.advance(0);
    await d.sync.syncNow();
    expect(server.records()).toHaveLength(2);
    expect(d.sync.status.get().connection).toBe('online');
  });

  it('does not attempt requests while the platform reports offline', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    d.platform.setOnline(false);
    const r = await d.sync.syncNow();
    expect(r.skipped).toBe('offline');
    expect(d.sync.status.get().connection).toBe('offline');
  });

  it('syncs on foreground and on the interval; the interval stops in the background', async () => {
    const server = new MemoryServer();
    const clock = manualClock();
    const platform = testPlatform({ clock });
    const sync = createOfflineSync({
      schema,
      storage: memoryAdapter(),
      platform,
      transport: httpTransport({
        url: 'https://x.test/sync',
        project: 'test',
        fetch: server.fetch,
        getAuthToken: () => 'u',
      }),
      scopes: ['ws:1'],
      options: { intervalMs: 1000, debounceMs: 999_999 },
    });
    await sync.start();
    await sync.syncNow();
    const pulls = () => server.requests.pull;
    const before = pulls();
    await clock.advance(1000);
    await sync.syncNow();
    expect(pulls()).toBeGreaterThan(before);
    platform.background();
    const bg = pulls();
    await clock.advance(5000);
    expect(pulls()).toBe(bg);
    platform.foreground();
    await clock.advance(0);
    await sync.syncNow();
    expect(pulls()).toBeGreaterThan(bg);
    await sync.stop();
    expect(sync.status.get().phase).toBe('stopped');
  });

  it('pause stops automatic and manual syncing until resume', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    d.sync.pause();
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    expect((await d.sync.syncNow()).skipped).toBe('paused');
    expect(d.sync.status.get().phase).toBe('paused');
    d.sync.resume();
    await d.sync.syncNow();
    expect(server.records()).toHaveLength(1);
  });

  it('emits syncStalled after repeated failures, without dropping anything', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    d.fault = () => ({ type: 'status', status: 503 });
    for (let i = 0; i < 11; i++) await d.sync.syncNow();
    expect(d.events.syncStalled?.length).toBeGreaterThan(0);
    expect(d.sync.status.get().pendingCount).toBe(1);
    expect(d.sync.status.get().lastError?.status).toBe(503);
  });
});

describe('scopes', () => {
  it('subscribing to a new scope downloads it; queries only show subscribed scopes', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'a', { scopes: ['ws:2'] });
    await a.sync.collection('tasks').create({ title: 'in ws2', status: 'open' });
    await a.sync.syncNow();
    const b = await makeDevice(server, 'b', { scopes: ['ws:1'] });
    expect(await b.sync.collection('tasks').count()).toBe(0);
    await b.sync.setScopes(['ws:1', 'ws:2']);
    await b.sync.syncNow();
    expect(await b.sync.collection('tasks').count()).toBe(1);
    await b.sync.setScopes(['ws:1']);
    expect(await b.sync.collection('tasks').count()).toBe(0);
    await expect(b.sync.setScopes(['bad scope'])).rejects.toMatchObject({ code: 'INVALID_SCOPE' });
  });
});

describe('failed operations', () => {
  it('a server validation failure can be fixed and retried, or discarded', async () => {
    let strict = true;
    const server = new MemoryServer({
      validate: (_e, data) => {
        const title = data['title'];
        return strict && typeof title === 'string' && title.length < 3 ? 'title too short' : null;
      },
    });
    const d = await makeDevice(server, 'a');
    const t = await d.sync.collection('tasks').create({ title: 'ab', status: 'open' });
    await d.sync.collection('tasks').create({ title: 'fine', status: 'open' });
    await d.sync.syncNow();
    const [failed] = await d.sync.operations.list({ state: 'failed' });
    expect(failed?.lastError).toMatchObject({ code: 'VALIDATION_FAILED', retryable: false });
    expect(d.sync.status.get().failedCount).toBe(1);
    expect(await d.sync.collection('tasks').get(t.id)).toBeUndefined();
    expect((await d.sync.collection('tasks').getWithMeta(t.id))?.meta.failedOps).toBe(1);
    strict = false; // e.g. the server rule changed, or the app corrected the data
    await d.sync.operations.retry(failed!.opId);
    await d.sync.syncNow();
    expect(server.record('tasks', t.id)?.data?.['title']).toBe('ab');
    await expect(d.sync.operations.retry(failed!.opId)).rejects.toMatchObject({
      code: 'OPERATION_NOT_FAILED',
    }); // replaced by a new id
    await expect(d.sync.operations.discard(failed!.opId)).rejects.toMatchObject({
      code: 'OPERATION_NOT_DISCARDABLE',
    });
  });

  it('discarding a conflicted op closes its conflict', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'a');
    const b = await makeDevice(server, 'b');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await a.sync.syncNow();
    await b.sync.syncNow();
    await a.sync.collection('tasks').update(t.id, { title: 'A' });
    await b.sync.collection('tasks').update(t.id, { title: 'B' });
    await a.sync.syncNow();
    await b.sync.syncNow();
    const [op] = await b.sync.operations.list({ state: 'conflict' });
    await b.sync.operations.discard(op!.opId);
    expect(await b.sync.conflicts.list()).toEqual([]);
    expect(await b.sync.collection('tasks').get(t.id)).toMatchObject({ title: 'A' });
    await expect(b.sync.conflicts.resolve('c_1', { keep: 'local' })).rejects.toMatchObject({
      code: 'CONFLICT_NOT_OPEN',
    });
  });
});

describe('events and status', () => {
  it('status subscribers see changes; listener errors are reported, not swallowed', async () => {
    const server = new MemoryServer();
    const reported: unknown[] = [];
    const sync = createOfflineSync({
      schema,
      storage: memoryAdapter(),
      platform: testPlatform(),
      transport: httpTransport({
        url: 'https://x.test/sync',
        project: 'test',
        fetch: server.fetch,
        getAuthToken: () => 'u',
      }),
      scopes: ['ws:1'],
      options: { intervalMs: 0 },
      onListenerError: (e) => reported.push(e),
    });
    const phases: string[] = [];
    const off = sync.status.subscribe((s) => phases.push(s.phase));
    const errors: string[] = [];
    sync.on('syncError', (e) => errors.push(e.code));
    sync.on('change', () => {
      throw new Error('listener bug');
    });
    await sync.start();
    await sync.collection('tasks').create({ title: 'x', status: 'open' });
    await sync.syncNow();
    off();
    expect(phases).toContain('pushing');
    expect(phases).toContain('idle');
    expect(errors).toContain('LISTENER_ERROR');
    expect(reported.length).toBeGreaterThan(0);
  });
});

/** In-memory stand-in for Web Locks + BroadcastChannel, shared by "tabs" of one origin. */
function tabBus() {
  const lockQueue: (() => void)[] = [];
  let held = false;
  const channels = new Map<string, Set<(m: unknown) => void>>();
  const grant = () => {
    if (held) return;
    const next = lockQueue.shift();
    if (next) {
      held = true;
      next();
    }
  };
  return (clockPlatform: Platform): Platform => ({
    ...clockPlatform,
    exclusive: false,
    acquireLeadership(_name, onAcquired, onWaiting) {
      let mine = false;
      const request = () => {
        mine = true;
        onAcquired();
      };
      lockQueue.push(request);
      grant();
      if (!mine) onWaiting?.();
      return () => {
        const i = lockQueue.indexOf(request);
        if (i >= 0) lockQueue.splice(i, 1);
        if (mine) {
          held = false;
          grant();
        }
      };
    },
    broadcast(name): BroadcastPort {
      let set = channels.get(name);
      if (!set) channels.set(name, (set = new Set()));
      const listeners = new Set<(m: unknown) => void>();
      const deliver = (m: unknown) => listeners.forEach((l) => l(m));
      set.add(deliver);
      return {
        post: (m) => {
          for (const other of set) if (other !== deliver) queueMicrotask(() => other(m));
        },
        onMessage: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        close: () => set.delete(deliver),
      };
    },
  });
}

describe('multiple tabs on one storage', () => {
  it('only the leader syncs; other tabs delegate and see each other’s writes; leadership moves on close', async () => {
    const server = new MemoryServer();
    const db = createMemoryDatabase();
    const bus = tabBus();
    const tab = async () => {
      const clock = manualClock();
      const sync = createOfflineSync<TestSchema>({
        schema,
        storage: memoryAdapter({ database: db }),
        platform: bus(testPlatform({ clock })),
        transport: httpTransport({
          url: 'https://x.test/sync',
          project: 'test',
          fetch: server.fetch,
          getAuthToken: () => 'u',
        }),
        scopes: ['ws:1'],
        options: { intervalMs: 0, debounceMs: 5 },
      });
      await sync.start();
      return { sync, clock };
    };
    const t1 = await tab();
    const t2 = await tab();
    expect(t1.sync.status.get().isLeader).toBe(true);
    expect(t2.sync.status.get().isLeader).toBe(false);

    const otherTab: string[] = [];
    t1.sync.on('change', (e) => {
      if (e.origin === 'otherTab') otherTab.push(...e.ids);
    });
    const created = await t2.sync.collection('tasks').create({ title: 'from tab 2', status: 'open' });
    expect((await t2.sync.syncNow()).skipped).toBe('notLeader');
    await new Promise((r) => setTimeout(r, 5));
    expect(otherTab).toContain(created.id);
    await t1.sync.syncNow();
    expect(server.record('tasks', created.id)).toBeDefined();
    expect(await t1.sync.collection('tasks').get(created.id)).toMatchObject({ title: 'from tab 2' });

    await t1.sync.stop();
    await new Promise((r) => setTimeout(r, 5));
    expect(t2.sync.status.get().isLeader).toBe(true);
    await t2.sync.collection('tasks').update(created.id, { status: 'done' });
    await t2.sync.syncNow();
    expect(server.record('tasks', created.id)?.data?.['status']).toBe('done');
    await t2.sync.stop();
  });
});
