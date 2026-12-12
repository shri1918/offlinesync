# Quick start

Run a sync server on your machine, open the example task manager in two browsers, and watch offline edits sync. Then add OfflineSync to your own React app. About 15 minutes.

You need Node 22.12+, pnpm 10 (`corepack enable`), Docker with Compose, and git.

> The packages are published to npm as `@offline-sync/*` from version 0.1.0 (the `@offlinesync` scope is an unrelated project). To use an unreleased change, build this repository (`pnpm build`) and depend on the packages from your app with `pnpm add ../offlinesync/packages/core` (and `web`, `react`).

## 1. Start the server

```sh
git clone https://github.com/shri1918/offlinesync.git
cd offlinesync
docker compose -f docker/compose.yml up --build
```

This starts PostgreSQL, runs the migrations, and serves the sync API at `http://localhost:8000/sync`. It uses the development configuration in `server/python/dev/offlinesync.toml`: the bearer token is simply the user name, and users `alice` and `bob` may read and write every `ws:*` scope. That is only for development: [server.md](server.md) shows a production configuration with real authentication.

Check it: `curl http://localhost:8000/readyz` prints `{"status":"ok"}`.

No Docker? Run the server with uv against PostgreSQL 16: see [server.md](server.md#quick-start-local-development).

## 2. Run the example

In a second terminal:

```sh
pnpm install
pnpm build
pnpm --dir examples/react-web dev
```

Open http://localhost:5173 and continue as **alice**. Add a few tasks.

Now open the same address in a private window (or another browser) and continue as **bob**. Bob sees Alice's tasks.

## 3. Go offline

In Alice's window, open the developer tools, go to the Network panel and pick **Offline** from the throttling menu. The status bar turns amber.

- Add, edit, tick and delete tasks. Everything works; the pending counter goes up.
- Reload the page. In `pnpm dev` mode there is no service worker, so the reload needs a network: switch back online for the reload, then offline again. Your pending changes are still there — they are in IndexedDB. (A production build, `pnpm --dir examples/react-web build && pnpm --dir examples/react-web preview`, adds a service worker so the app also reopens offline. The preview runs on port 4173; add `http://localhost:4173` to `cors_origins` in `server/python/dev/offlinesync.toml` and restart the server.)
- Go back online. The counter drops to 0 within a second; Bob's window shows the changes after his next sync (click **Sync now**, or wait for the one-minute background interval).

## 4. Make a conflict

1. Alice goes offline and renames a task to "Alice's title".
2. Bob renames the same task to "Bob's title".
3. Bob ticks the task as done (a different field).
4. Alice goes online.

Alice sees a **Conflicting edits** panel for the title only — the done flag merged on its own because nobody else changed it. She picks **Keep mine** or **Keep theirs**; nothing was silently overwritten. The server's conflict policy for `tasks` is `manual` (see the TOML file); `lastWriteWins` and `serverWins` are the alternatives.

## 5. Add it to your own React app

Install (from npm once published; from this repository until then):

```sh
pnpm add @offline-sync/core @offline-sync/web @offline-sync/react
```

Describe your local data and create one client per signed-in user:

```ts
// sync.ts
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

export interface Task {
  title: string;
  done: boolean;
}

export const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<Task>({ indexes: ['done'] }) },
});

export function createClient(userId: string, getToken: () => Promise<string | null>) {
  return createOfflineSync({
    schema,
    storage: indexedDBAdapter({ name: `my-app-${userId}`, onVersionChange: () => location.reload() }),
    platform: browserPlatform(),
    transport: httpTransport({ url: 'http://localhost:8000/sync', project: 'dev', getAuthToken: getToken }),
    scopes: ['ws:demo'],
  });
}

export const { useOfflineQuery, useOfflineMutation } = createOfflineSyncHooks<typeof schema>();
```

Wrap the part of your app that uses it:

```tsx
import { OfflineSyncProvider, useSyncStatus } from '@offline-sync/react';

function App({ user }: { user: { id: string } }) {
  const client = useMemo(
    () => createClient(user.id, async () => user.id /* dev server: token = user name */),
    [user.id],
  );
  return (
    <OfflineSyncProvider client={client}>
      <Tasks />
    </OfflineSyncProvider>
  );
}

function Tasks() {
  const { data, loading } = useOfflineQuery('tasks', { where: { done: false } });
  const { create, update } = useOfflineMutation('tasks');
  const { pendingCount, connection } = useSyncStatus();
  if (loading) return null;
  return (
    <>
      <p>
        {connection === 'offline' ? 'Offline' : 'Online'} · {pendingCount} unsynced
      </p>
      <button onClick={() => create({ title: 'New task', done: false })}>Add</button>
      <ul>
        {data.map((t) => (
          <li key={t.id} onClick={() => update(t.id, { done: true })}>
            {t.title}
          </li>
        ))}
      </ul>
    </>
  );
}
```

`create` resolves once the task is stored on the device; it never waits for the network. The list updates by itself — after local writes, after sync brings changes from other devices, and when another tab of your app writes.

Your app's own origin must be in the server's `cors_origins` (the development config allows ports 5173 and 3000 on localhost).

## Next steps

- [React guide](react.md) — every hook, conflict and error UI, StrictMode and SSR notes.
- [Browser guide](browser.md) — IndexedDB, storage persistence, multiple tabs, opening your app offline with a service worker.
- [Next.js guide](nextjs.md) — add offline editing to an existing Next.js app with its own login and database tables.
- [Server guide](server.md) — production configuration, authentication, authorization, syncing into your existing tables.
- [Troubleshooting](troubleshooting.md).
