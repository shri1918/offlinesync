import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { buildLayout, createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { MemoryServer, storageAdapterConformance, testPlatform } from '@offline-sync/testing';
import { indexedDBAdapter } from '@offline-sync/web';

let n = 0;
storageAdapterConformance(
  'indexedDBAdapter (fake-indexeddb)',
  () => {
    const factory = new IDBFactory();
    const name = `conf-${n++}`;
    const make = () => indexedDBAdapter({ name, indexedDB: factory, keyRange: IDBKeyRange });
    return Promise.resolve({ adapter: make(), reopen: () => Promise.resolve(make()) });
  },
  { describe, it },
);

interface Task {
  title: string;
  status?: string;
}

describe('indexedDBAdapter specifics', () => {
  it('upgrades the database when the app adds an index, keeping data', async () => {
    const factory = new IDBFactory();
    const v1 = defineSchema({ version: 1, entities: { tasks: entity<Task>() } });
    const v2 = defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } });
    const a = indexedDBAdapter({ name: 'up', indexedDB: factory, keyRange: IDBKeyRange });
    await a.open(buildLayout(v1));
    await a.transaction('readwrite', ['meta'], (tx) => tx.put('meta', { key: 'k', value: 1 }));
    await a.close();
    const b = indexedDBAdapter({ name: 'up', indexedDB: factory, keyRange: IDBKeyRange });
    await b.open(buildLayout(v2));
    expect(await b.transaction('readonly', ['meta'], (tx) => tx.get('meta', 'k'))).toEqual({
      key: 'k',
      value: 1,
    });
    // the new index exists and is queryable
    expect(
      await b.transaction('readonly', ['records'], (tx) => tx.query('records', { index: 'f:status' })),
    ).toEqual([]);
    await b.close();
  });

  it('an open connection in another tab is told to close when a newer app version upgrades', async () => {
    const factory = new IDBFactory();
    let notified = false;
    const old = indexedDBAdapter({
      name: 'vc',
      indexedDB: factory,
      keyRange: IDBKeyRange,
      onVersionChange: () => {
        notified = true;
      },
    });
    await old.open(buildLayout(defineSchema({ version: 1, entities: { tasks: entity<Task>() } })));
    const next = indexedDBAdapter({ name: 'vc', indexedDB: factory, keyRange: IDBKeyRange });
    await next.open(
      buildLayout(defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } })),
    );
    expect(notified).toBe(true);
    await expect(old.transaction('readonly', ['meta'], (tx) => tx.get('meta', 'x'))).rejects.toMatchObject({
      code: 'STORAGE_UNAVAILABLE',
    });
    await next.close();
  });

  it('runs the sync engine end to end and keeps unsynced writes across restarts', async () => {
    const factory = new IDBFactory();
    const server = new MemoryServer();
    const schema = defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } });
    let online = false;
    const make = () =>
      createOfflineSync({
        schema,
        storage: indexedDBAdapter({ name: 'app', indexedDB: factory, keyRange: IDBKeyRange }),
        platform: testPlatform(),
        transport: httpTransport({
          url: 'https://x.test/sync',
          project: 'test',
          fetch: (u, i) => (online ? server.fetch(u, i) : Promise.reject(new TypeError('offline'))),
          getAuthToken: () => 'u',
        }),
        scopes: ['ws:1'],
        options: { intervalMs: 0 },
      });
    const s1 = make();
    await s1.start();
    const t = await s1.collection('tasks').create({ title: 'offline', status: 'open' });
    await s1.collection('tasks').update(t.id, { status: 'done' });
    await s1.stop();
    const s2 = make();
    await s2.start();
    expect(await s2.collection('tasks').find({ where: { status: 'done' } })).toEqual([
      { id: t.id, title: 'offline', status: 'done' },
    ]);
    online = true;
    expect((await s2.syncNow()).ok).toBe(true);
    expect(server.record('tasks', t.id)?.data).toEqual({ title: 'offline', status: 'done' });
    expect(s2.status.get().pendingCount).toBe(0);
    await s2.stop();
  });
});
