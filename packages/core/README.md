# @offline-sync/core

The OfflineSync sync engine: local collections and queries, a durable operation queue, push/pull synchronization with idempotent operations and gap-free cursors, field-level conflict detection with an app-facing resolution API, retry with backoff, schema migrations and multi-tab coordination. Zero runtime dependencies besides `@offline-sync/protocol`; storage and platform integration are pluggable.

```ts
import { createOfflineSync, defineSchema, entity, httpTransport, memoryAdapter } from '@offline-sync/core';

interface Task {
  title: string;
  status: 'open' | 'done';
}

const sync = createOfflineSync({
  schema: defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } }),
  storage: memoryAdapter(), // IndexedDB: @offline-sync/web, SQLite: @offline-sync/sqlite (upcoming)
  transport: httpTransport({ url: 'https://api.example.com/sync', project: 'my-app', getAuthToken }),
  scopes: ['workspace:42'],
});
await sync.start();

const tasks = sync.collection('tasks');
const t = await tasks.create({ title: 'Works offline', status: 'open' }); // durable when it resolves
await tasks.update(t.id, { status: 'done' });
tasks.subscribe({ where: { status: 'open' } }, (open) => render(open));

sync.on('conflict', (c) => showConflictUi(c)); // then: sync.conflicts.resolve(c.id, { keep: 'local' })
sync.status.subscribe((s) => setBadge(s.pendingCount)); // online/offline, syncing, pending, failed, conflicts
```

API design: [docs/architecture/04-sdk-api.md](../../docs/architecture/04-sdk-api.md). Status and limitations: [docs/STATUS.md](../../docs/STATUS.md). MIT licensed.
