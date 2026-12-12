# React Native

Local storage in SQLite, sync on start, resume and reconnect, optional background sync, and the same React hooks as on the web. Works with Expo and bare React Native. Example: [`examples/react-native`](../../examples/react-native) (Expo).

```sh
npx expo install expo-sqlite expo-crypto @react-native-community/netinfo
npm install @offline-sync/core @offline-sync/sqlite @offline-sync/react-native @offline-sync/react
```

(Published from version 0.1.0; see the [quick start](quick-start.md) for using unreleased changes from this repository.)

## Create the client

```ts
// sync.ts
import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';
import { AppState } from 'react-native';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { reactNativePlatform } from '@offline-sync/react-native';
import { expoSqliteDriver, sqliteAdapter } from '@offline-sync/sqlite';

export const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<{ title: string; done: boolean }>({ indexes: ['done'] }) },
});

export function createClient(userId: string, getToken: () => Promise<string | null>) {
  return createOfflineSync({
    schema,
    storage: sqliteAdapter({ driver: expoSqliteDriver(SQLite, `offlinesync-${userId}.db`) }),
    platform: reactNativePlatform({ AppState, NetInfo, getRandomValues: Crypto.getRandomValues }),
    transport: httpTransport({
      url: 'https://api.example.com/sync',
      project: 'my-app',
      getAuthToken: getToken,
    }),
    scopes: [`workspace:${userId}`],
  });
}

export const { useOfflineQuery, useOfflineMutation, useConflicts } = createOfflineSyncHooks<typeof schema>();
```

Then wrap your screens in `<OfflineSyncProvider client={client}>` and use the hooks exactly as on the web ([React guide](react.md)).

- **One database per user**, used only by OfflineSync (its transactions own the connection).
- **op-sqlite instead of expo-sqlite:** `sqliteAdapter({ driver: opSqliteDriver(() => open({ name: 'offlinesync.db' })) })`. Another library needs a driver of five functions (`open`, `exec`, `run`, `all`, `close`, `destroy`); see [`packages/sqlite/src/driver.ts`](../../packages/sqlite/src/driver.ts).
- **Random values:** ids use `crypto.getRandomValues`. Pass `expo-crypto`'s, or install `react-native-get-random-values` and import it first; without either, `reactNativePlatform` throws instead of using a weak source.
- **HTTP during development:** the SDK refuses plain `http://` except to `localhost`. The Android emulator reaches your computer at `10.0.2.2`, and phones at a LAN address, so pass `allowInsecure: __DEV__` to `httpTransport` while developing. Release builds must use HTTPS.

## When it syncs

| Event                                   | Source                                        |
| --------------------------------------- | --------------------------------------------- |
| App start                               | `start()` (the provider calls it)             |
| After local changes                     | debounced (250 ms)                            |
| Connection back                         | NetInfo: connected **and** internet reachable |
| App comes to the foreground             | `AppState` → `active`                         |
| Every minute while in the foreground    | `intervalMs` (stops in the background)        |
| `client.syncNow()`                      | e.g. pull-to-refresh                          |
| Background task, when the OS allows one | `runBackgroundSync` — optional, see below     |

Captive portals and "Wi-Fi without internet" count as offline when NetInfo can tell (`isInternetReachable === false`); otherwise requests fail and are retried with backoff.

## The app being killed

Mobile apps are suspended and killed without warning. Every change is committed to SQLite (WAL, `synchronous = FULL`) before `create`/`update`/`remove` resolves, so it survives a kill or a power cut. On the next start:

- changes that were being sent when the app died are sent again at once (with the same operation ids, so the server applies them only once);
- a change the server had already applied stays visible until the device pulls it back — the user never sees their own edit revert;
- a pull interrupted halfway resumes from the last page that was fully stored.

`packages/sqlite/test/crash.test.ts` checks this by killing a real process with SIGKILL dozens of times while it writes and syncs, then checking that nothing it reported as saved was lost or applied twice.

## Background sync (optional)

The OS decides if and when background tasks run (at most every 15 minutes on both platforms, often much less, never after the user force-quits on iOS). The app must not depend on them; they only shorten the time until data is fresh.

```ts
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { runBackgroundSync } from '@offline-sync/react-native';

TaskManager.defineTask('offlinesync-sync', async () => {
  const { result, timedOut } = await runBackgroundSync(client, { timeoutMs: 25_000 });
  return result?.ok && !timedOut
    ? BackgroundTask.BackgroundTaskResult.Success
    : BackgroundTask.BackgroundTaskResult.Failed;
});
await BackgroundTask.registerTaskAsync('offlinesync-sync', { minimumInterval: 15 });
```

`defineTask` must run at module load (outside components), with a client created at module level too. `runBackgroundSync` starts the client if needed and returns within the time budget; a cycle cut short by the OS loses nothing.

## Signing out

`await client.resetLocalData()` deletes the user's database. It refuses while changes are unsynced (`PendingChangesError`); sync first, or pass `{ discardPending: true }` after asking the user.

## Limits

- Tested: the adapter in Node with `node:sqlite` and with stand-ins for the expo-sqlite and op-sqlite APIs; the platform with simulated `AppState`/NetInfo; the example app type-checked against the real libraries and bundled for Android and iOS. **Not yet run on a device or emulator in CI.**
- One JavaScript context per database (no sharing between the app and a separate JS runtime such as a widget extension).
