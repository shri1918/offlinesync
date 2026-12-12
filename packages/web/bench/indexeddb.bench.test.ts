// Engine + IndexedDB timings in a real browser: `pnpm bench:browser` (PW_CHANNEL=chrome for installed Chrome).
// Prints one line per measurement; no assertions.
import { it } from 'vitest';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { MemoryServer } from '@offline-sync/testing';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

interface Task {
  title: string;
  done: boolean;
  n: number;
}
const schema = defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['done', 'n'] }) } });
const N = 2000;

function client(server: MemoryServer, name: string) {
  return createOfflineSync({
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
    options: { intervalMs: 0, pushBatchSize: 200 },
  });
}

const line = (what: string, ms: number, per: number, unit: string) =>
  console.log(`BENCH ${what}: ${ms.toFixed(0)} ms total, ${((ms / per) * 1000).toFixed(0)} µs/${unit}`);

it(`IndexedDB engine timings (${N} records)`, { timeout: 300_000 }, async () => {
  const server = new MemoryServer();
  const a = client(server, `bench-a-${crypto.randomUUID()}`);
  await a.start();
  a.pause();
  const tasks = a.collection('tasks');
  let t = performance.now();
  for (let i = 0; i < N; i++) await tasks.create({ title: `task ${i}`, done: i % 2 === 0, n: i });
  line('local create (one transaction each, durability strict)', performance.now() - t, N, 'record');

  t = performance.now();
  const open = await tasks.find({ where: { done: false } });
  line(`indexed query (${open.length} results)`, performance.now() - t, 1, 'query');
  t = performance.now();
  await tasks.find({ where: { n: { gte: 100, lt: 200 } } });
  line('indexed range query (100 results)', performance.now() - t, 1, 'query');

  a.resume();
  t = performance.now();
  const r = await a.syncNow();
  line(`push (${r.pushed} ops, batches of 200)`, performance.now() - t, N, 'op');

  const b = client(server, `bench-b-${crypto.randomUUID()}`);
  t = performance.now();
  await b.start();
  const pulled = await b.syncNow();
  const have = await b.collection('tasks').count();
  line(
    `initial pull into an empty device (${have} records, ${JSON.stringify(pulled)})`,
    performance.now() - t,
    N,
    'record',
  );
  await Promise.all([a.stop(), b.stop()]);
});
