# @offline-sync/testing

Tools for testing OfflineSync integrations and adapters:

- `MemoryServer` — an in-process implementation of protocol v1 (field-level conflicts, idempotency, tombstones, scopes, auth hooks). **For tests only**; it is not a production server.
- `faultyFetch` — injects lost requests, lost responses, duplicates, hangs, HTTP errors and corrupt bodies into any `fetch`.
- `crashingAdapter` — wraps a `StorageAdapter` to simulate the app being killed at an exact storage call or right after a commit.
- `storageAdapterConformance` — the contract every storage adapter must pass; works with Vitest, Jest, Mocha or `node:test`.
- `manualClock`, `testPlatform` — deterministic time, timers, connectivity and lifecycle events.

```ts
import { describe, it } from 'vitest';
import { storageAdapterConformance } from '@offline-sync/testing';

storageAdapterConformance(
  'my adapter',
  async () => ({ adapter: myAdapter(), reopen: async () => myAdapter() }),
  { describe, it },
);
```

MIT licensed.
