// Child process for crash.test.ts: writes and syncs against a SQLite file until it is killed.
// Prints "C <id>" after a create resolved and "U <id> <v>" after an update resolved (both committed
// locally by then). With FINAL=1 it syncs until nothing is pending and prints the local state.
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { sqliteAdapter } from '@offline-sync/sqlite';
import { nodeSqliteDriver } from '@offline-sync/sqlite/node';

const { DB, URL: url, FINAL, SEED } = process.env;
const schema = defineSchema({ version: 1, entities: { items: entity({ indexes: ['v'] }) } });
const sync = createOfflineSync({
  schema,
  storage: sqliteAdapter({ driver: nodeSqliteDriver(DB) }),
  transport: httpTransport({ url, project: 'test', getAuthToken: () => 'u' }),
  scopes: ['ws:1'],
  options: { debounceMs: 5, intervalMs: 0 },
});
await sync.start();
const items = sync.collection('items');

if (FINAL) {
  for (let i = 0; i < 50; i++) {
    const r = await sync.syncNow();
    const s = sync.status.get();
    if (r.ok && s.pendingCount === 0) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  const s = sync.status.get();
  const all = await items.find({});
  await sync.stop();
  // Exit only after the pipe took the whole line (stdout to a pipe is asynchronous).
  const line = JSON.stringify({
    pending: s.pendingCount,
    failed: s.failedCount,
    conflicts: s.conflictCount,
    items: all,
  });
  await new Promise((res) => process.stdout.write(line + '\n', res));
  process.exit(0);
}

let rnd = Number(SEED) >>> 0 || 1;
const next = () => (rnd = (rnd * 1103515245 + 12345) >>> 0) / 2 ** 32;
const mine = (await items.find({})).map((d) => d.id);
for (;;) {
  if (mine.length > 0 && next() < 0.4) {
    const id = mine[Math.floor(next() * mine.length)];
    const cur = await items.get(id);
    if (cur) {
      const v = cur.v + 1;
      await items.update(id, { v });
      process.stdout.write(`U ${id} ${v}\n`);
    }
  } else {
    const d = await items.create({ v: 0, note: 'x'.repeat(Math.floor(next() * 200)) });
    mine.push(d.id);
    process.stdout.write(`C ${d.id}\n`);
  }
  if (next() < 0.2) void sync.syncNow();
  if (next() < 0.3) await new Promise((res) => setTimeout(res, Math.floor(next() * 10)));
}
