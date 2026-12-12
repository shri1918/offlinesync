# Browser: IndexedDB, persistence, tabs and offline start

`@offline-sync/web` contains the browser storage adapter and the browser platform. It has no dependencies.

```ts
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: `my-app-${userId}`, onVersionChange: () => location.reload() }),
  platform: browserPlatform(),
  transport,
  scopes,
});
```

Design notes: [ADR-0016](../adr/0016-browser-packages.md).

## `indexedDBAdapter(options)`

| Option                  | Meaning                                                                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                  | IndexedDB database name. Use one per app **and per user** when people can share a browser profile.                                                                                                                                      |
| `onVersionChange`       | Another tab loaded a newer version of your app whose schema needs different indexes. This tab's connection is closed first; reload the page here. Without it, this tab's local operations fail with `STORAGE_UNAVAILABLE` until reload. |
| `indexedDB`, `keyRange` | Inject an implementation (tests, e.g. `fake-indexeddb`).                                                                                                                                                                                |

- **Durability.** Writes use `durability: 'strict'`: a `create`/`update`/`remove` resolves after the browser has flushed the transaction where it supports the option.
- **Versions are automatic.** You never number IndexedDB versions. When your schema adds an entity or an index, the adapter upgrades the database on the next start and keeps all data. Record shape changes are schema migrations (`defineSchema({ version, migrations })`, see the [SDK API](../architecture/04-sdk-api.md)).
- **Errors.** A full disk or exhausted quota becomes `StorageError` with code `QUOTA_EXCEEDED` on the write that hit it; nothing partial is stored.
- **Deleting local data** (e.g. on sign-out): `client.resetLocalData()` deletes the database and starts over with a new device id. It refuses with `PendingChangesError` while changes are unsynced; pass `{ discardPending: true }` to delete them anyway.

## `browserPlatform(options)`

| Behaviour           | How                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connectivity        | `online`/`offline` events. `navigator.onLine === false` is trusted; `true` only means a network interface is up, so failed requests still count as offline-ish and are retried with backoff.                                            |
| When sync runs      | On start, after local writes (debounced), when the connection returns, when the tab becomes visible again or is restored from the back/forward cache, on an interval (default 1 min), and on `syncNow()`.                               |
| Background sync     | Not used. Browsers do not guarantee it (Safari and Firefox do not have it), so nothing depends on it.                                                                                                                                   |
| Multiple tabs       | One tab per database is the leader and talks to the server (Web Locks). All tabs read and write the shared database; writes in one tab update queries in the others (BroadcastChannel). When the leader closes, another tab takes over. |
| Storage persistence | Checked on start; see below.                                                                                                                                                                                                            |

Option: `requestPersistentStorage` (default `false`) — see below.

## Storage persistence and eviction

Browsers may delete an origin's storage under disk pressure unless the origin has **persistent** storage. Unsynced changes would be lost with it. On start the SDK checks and emits `storageWarning`:

- `{ kind: 'notPersistent' }` — storage is best-effort.
- `{ kind: 'quotaLow' }` — more than 80 % of the quota is used.

What to do:

- Pass `browserPlatform({ requestPersistentStorage: true })` to call `navigator.storage.persist()` on start. Chromium grants it silently to sites the user engages with (installed PWAs, bookmarked sites); Safari grants it to installed web apps; **Firefox may show a permission prompt**, which is why it is not the default. You can also call `navigator.storage.persist()` yourself after a user action, such as enabling "work offline" in your settings.
- Keep unsynced data small: sync runs whenever the connection allows, so eviction is only a risk for long offline periods.
- Safari deletes storage of sites not visited for 7 days unless the web app is installed to the home screen. For field use on iOS, have users install the app.

## Opening the app without a network

IndexedDB keeps the data, but the browser also needs your app's HTML, JavaScript and CSS to open it offline. That needs a **service worker**. OfflineSync does not ship one, because caching depends on your build and deployment; the React example has a small hand-written one you can copy: [`examples/react-web/public/sw.js`](../../examples/react-web/public/sw.js), with the Vite plugin in [`vite.config.ts`](../../examples/react-web/vite.config.ts) that lists the files to precache.

It precaches the build, serves navigations network-first (so new deployments arrive) with the cached page as the offline fallback, and serves content-hashed assets cache-first. Two details that matter:

- It ignores requests to other origins and non-GET requests, so sync traffic always reaches the network (the SDK must see real failures).
- It matches cached assets with `ignoreVary: true`. Many servers send `Vary: Origin`, and module scripts are requested with an `Origin` header the precache requests did not have — without it, assets miss the cache offline and the app starts blank.

Register it in production builds only. Workbox or a framework plugin (`vite-plugin-pwa`, `@serwist/next`) are good alternatives if you already use them.

## Testing in browsers

- `pnpm test:browser` runs the storage adapter conformance suite and platform tests in real browsers (`BROWSERS=chromium,firefox,webkit`).
- `OFFLINESYNC_TEST_STORAGE=indexeddb pnpm test` runs every engine and property test on the IndexedDB adapter (fake-indexeddb in Node).
- The examples have Playwright suites against the real server: offline writes, reload while offline, reconnect, conflicts between users, two tabs (`pnpm test:e2e:web`, `pnpm test:e2e:nextjs`).
