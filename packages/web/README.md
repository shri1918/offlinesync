# @offline-sync/web

Browser support for [OfflineSync](../../README.md): an IndexedDB storage adapter and the browser platform (connectivity, page lifecycle, leader election across tabs with Web Locks, cross-tab notifications with BroadcastChannel, storage persistence checks). No dependencies.

```ts
import { createOfflineSync } from '@offline-sync/core';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

const sync = createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: `my-app-${userId}`, onVersionChange: () => location.reload() }),
  platform: browserPlatform(),
  transport,
  scopes: ['workspace:42'],
});
```

Guide: [docs/guides/browser.md](../../docs/guides/browser.md). MIT licensed.
