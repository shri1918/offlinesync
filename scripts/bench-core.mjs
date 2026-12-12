// Benchmarks of @offline-sync/core against the in-process test server and the in-memory adapter.
// Run after `pnpm build`:  pnpm bench
//
// These numbers measure the engine's own overhead (no real network, no real disk). They are NOT the
// performance of IndexedDB or SQLite; adapter benchmarks are added with those adapters (Phases 4 and 6).
import { cpus, totalmem } from 'node:os';
import {
  createOfflineSync,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
} from '../packages/core/dist/index.js';
import { MemoryServer } from '../packages/testing/dist/index.js';

const schema = defineSchema({ version: 1, entities: { tasks: entity({ indexes: ['status'] }) } });

function client(server, scope = 'ws:1') {
  return createOfflineSync({
    schema,
    storage: memoryAdapter(),
    transport: httpTransport({
      url: 'https://bench.test/sync',
      project: 'test',
      fetch: server.fetch,
      getAuthToken: () => 'u',
    }),
    scopes: [scope],
    options: { intervalMs: 0, debounceMs: 60_000, pushBatchSize: 500, pullPageSize: 1000 },
  });
}

async function time(label, n, fn) {
  const start = performance.now();
  await fn();
  const ms = performance.now() - start;
  console.log(
    `${label.padEnd(44)} ${ms.toFixed(1).padStart(9)} ms  (${((ms * 1000) / n).toFixed(1)} µs/item, n=${n})`,
  );
}

console.log(
  `OfflineSync core benchmark — Node ${process.version}, ${cpus()[0]?.model ?? 'cpu'} × ${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GiB`,
);

const server = new MemoryServer({ maxPushOperations: 500 });
const a = client(server);
await a.start();
await a.syncNow();
const tasks = a.collection('tasks');
const N = Number(process.env.BENCH_N ?? 2000);

await time('local create (write + op, one transaction)', N, async () => {
  for (let i = 0; i < N; i++) await tasks.create({ title: `t${i}`, status: i % 2 ? 'open' : 'done' });
});
await time('indexed query (status = open)', 100, async () => {
  for (let i = 0; i < 100; i++) await tasks.find({ where: { status: 'open' }, limit: 50 });
});
await time('push all pending ops', N, async () => {
  await a.syncNow();
});
const b = client(server);
await b.start();
await time('initial pull into a new device', N, async () => {
  await b.syncNow();
});
await a.stop();
await b.stop();
