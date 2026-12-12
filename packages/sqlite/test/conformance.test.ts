import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLayout, createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { expoSqliteDriver, opSqliteDriver, sqliteAdapter } from '@offline-sync/sqlite';
import { nodeSqliteDriver } from '@offline-sync/sqlite/node';
import { MemoryServer, storageAdapterConformance, testPlatform } from '@offline-sync/testing';
import { fakeExpoSqlite, fakeOpSqliteOpen } from './fakes.js';

const dir = mkdtempSync(join(tmpdir(), 'offlinesync-sqlite-'));
let n = 0;

storageAdapterConformance(
  'sqliteAdapter (node:sqlite file)',
  () => {
    const path = join(dir, `conf-${n++}.db`);
    return Promise.resolve({
      adapter: sqliteAdapter({ driver: nodeSqliteDriver(path) }),
      reopen: () => Promise.resolve(sqliteAdapter({ driver: nodeSqliteDriver(path) })),
    });
  },
  { describe, it },
);

storageAdapterConformance(
  'sqliteAdapter (expo-sqlite driver)',
  () => {
    const name = `expo-${n++}.db`;
    const expo = fakeExpoSqlite(dir);
    return Promise.resolve({
      adapter: sqliteAdapter({ driver: expoSqliteDriver(expo, name) }),
      reopen: () => Promise.resolve(sqliteAdapter({ driver: expoSqliteDriver(expo, name) })),
    });
  },
  { describe, it },
);

storageAdapterConformance(
  'sqliteAdapter (op-sqlite driver)',
  () => {
    const open = fakeOpSqliteOpen(dir, `op-${n++}.db`);
    return Promise.resolve({
      adapter: sqliteAdapter({ driver: opSqliteDriver(open) }),
      reopen: () => Promise.resolve(sqliteAdapter({ driver: opSqliteDriver(open) })),
    });
  },
  { describe, it },
);

interface Task {
  title: string;
  status?: string;
}

describe('sqliteAdapter specifics', () => {
  it('adds an index for a new schema version and backfills existing rows', async () => {
    const path = join(dir, `idx-${n++}.db`);
    const v1 = buildLayout(defineSchema({ version: 1, entities: { tasks: entity<Task>() } }));
    const v2 = buildLayout(
      defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } }),
    );
    const recordsDef = v2.stores.find((s) => s.name === 'records')!;
    const a = sqliteAdapter({ driver: nodeSqliteDriver(path) });
    await a.open(v1);
    const row = { scope: 's', entity: 'tasks', id: 'x', local: { title: 't', status: 'open' } };
    // Write a records row directly through the adapter in the shape the index key path reads.
    const sample = Object.fromEntries(
      [recordsDef.keyPath, ...recordsDef.indexes.map((i) => i.keyPath)]
        .flat()
        .map((f) => [f, (row as Record<string, unknown>)[f] ?? 'v']),
    );
    await a.transaction('readwrite', ['records'], (tx) => tx.put('records', sample as never));
    await a.close();
    const b = sqliteAdapter({ driver: nodeSqliteDriver(path) });
    await b.open(v2);
    const idx = recordsDef.indexes.find((i) => i.name.includes('status'))!;
    expect(
      await b.transaction('readonly', ['records'], (tx) => tx.count('records', { index: idx.name })),
    ).toBe(1);
    await b.close();
  });

  it('runs the sync engine and keeps unsynced writes across restarts', async () => {
    const path = join(dir, `engine-${n++}.db`);
    const server = new MemoryServer();
    const schema = defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } });
    let online = false;
    const make = () =>
      createOfflineSync({
        schema,
        storage: sqliteAdapter({ driver: nodeSqliteDriver(path) }),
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
    await s2.resetLocalData();
    expect(await s2.collection('tasks').count()).toBe(0); // a fresh, empty database…
    await s2.syncNow();
    expect(await s2.collection('tasks').count()).toBe(1); // …filled again from the server
    await s2.stop();
  });
});
