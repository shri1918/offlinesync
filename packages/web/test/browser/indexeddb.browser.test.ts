import { describe, expect, it } from 'vitest';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { MemoryServer, storageAdapterConformance } from '@offline-sync/testing';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

let n = 0;
const runId = crypto.randomUUID();
storageAdapterConformance(
  'indexedDBAdapter (real browser)',
  () => {
    const name = `conf-${runId}-${n++}`;
    return Promise.resolve({
      adapter: indexedDBAdapter({ name }),
      reopen: () => Promise.resolve(indexedDBAdapter({ name })),
    });
  },
  { describe, it },
);

describe('browserPlatform (real browser)', () => {
  it('reports connectivity, storage state and provides tab coordination primitives', async () => {
    const p = browserPlatform();
    expect(p.isOnline?.()).toBe(navigator.onLine);
    const info = await p.checkStorage!();
    expect(typeof info.persisted === 'boolean' || info.persisted === null).toBe(true);
    expect(info.quota === null || info.quota > 0).toBe(true);
    expect(p.randomBytes(16)).toHaveLength(16);
    // Web Locks: a second contender acquires only after the first releases.
    const order: string[] = [];
    const name = `lock-${crypto.randomUUID()}`;
    const releaseA = p.acquireLeadership!(name, () => order.push('a'));
    const releaseB = p.acquireLeadership!(name, () => order.push('b'));
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(['a']);
    releaseA();
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual(['a', 'b']);
    releaseB();
    // BroadcastChannel delivers to other instances, not the sender.
    const a = p.broadcast!(`bc-${runId}`);
    const b = p.broadcast!(`bc-${runId}`);
    const got = new Promise((r) => b.onMessage(r));
    a.post({ hello: 1 });
    expect(await got).toEqual({ hello: 1 });
    a.close();
    b.close();
  });

  it('clients on different databases (e.g. two users in two tabs) each sync; same database coordinates', async () => {
    const server = new MemoryServer();
    const schema = defineSchema({ version: 1, entities: { tasks: entity<{ title: string }>() } });
    const make = (db: string, user: string) =>
      createOfflineSync({
        schema,
        storage: indexedDBAdapter({ name: db }),
        platform: browserPlatform(),
        transport: httpTransport({
          url: 'https://x.test/sync',
          project: 'test',
          fetch: (u, i) => server.fetch(u, i),
          getAuthToken: () => user,
        }),
        scopes: ['ws:1'],
        options: { intervalMs: 0 },
      });
    const id = crypto.randomUUID();
    const alice = make(`alice-${id}`, 'alice');
    const bob = make(`bob-${id}`, 'bob');
    const bob2 = make(`bob-${id}`, 'bob');
    await alice.start();
    await bob.start();
    await bob2.start();
    // Settled when start() resolves: no waiting needed before syncNow().
    expect(alice.status.get().isLeader).toBe(true);
    expect(bob.status.get().isLeader).toBe(true);
    expect(bob2.status.get().isLeader).toBe(false); // same database as `bob`
    await bob.collection('tasks').create({ title: 'by bob' });
    expect((await bob.syncNow()).pushed).toBe(1);
    // When the leading tab closes, the waiting one takes over.
    await bob.stop();
    await expect.poll(() => bob2.status.get().isLeader).toBe(true);
    await Promise.all([alice.stop(), bob2.stop()]);
  });

  it('runs the sync engine in two "tabs" sharing one database', async () => {
    const server = new MemoryServer();
    const schema = defineSchema({ version: 1, entities: { tasks: entity<{ title: string }>() } });
    const name = `app-${crypto.randomUUID()}`;
    const make = () =>
      createOfflineSync({
        schema,
        storage: indexedDBAdapter({ name }),
        platform: browserPlatform(),
        transport: httpTransport({
          url: 'https://x.test/sync',
          project: 'test',
          fetch: (u, i) => server.fetch(u, i),
          getAuthToken: () => 'u',
        }),
        scopes: ['ws:1'],
        options: { intervalMs: 0 },
      });
    const tab1 = make();
    const tab2 = make();
    await Promise.all([tab1.start(), tab2.start()]);
    const seen = new Promise<void>((resolve) => {
      const off = tab2.collection('tasks').subscribe({}, (rows) => {
        if (rows.length === 1) {
          off();
          resolve();
        }
      });
    });
    const t = await tab1.collection('tasks').create({ title: 'from tab 1' });
    await seen; // tab 2 learns about the write through BroadcastChannel
    await tab1.syncNow();
    await tab2.syncNow();
    expect(server.record('tasks', t.id)?.data).toEqual({ title: 'from tab 1' });
    await Promise.all([tab1.stop(), tab2.stop()]);
  });
});
