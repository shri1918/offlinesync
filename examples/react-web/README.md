# React example: offline task manager

A Vite + React task list using `@offline-sync/core`, `@offline-sync/web` and `@offline-sync/react`:

- create, edit, tick and delete tasks — online or offline;
- status bar: online/offline, syncing, pending count, last sync, pause and sync-now;
- conflict panel (keep mine / keep theirs) and refused-changes panel (retry / discard);
- storage warnings (non-persistent storage, low quota);
- a hand-written service worker (`public/sw.js`) so the production build reopens without a network;
- one IndexedDB database per user; several tabs share it, and one tab syncs.

The UI is all in [`src/App.tsx`](src/App.tsx); the SDK setup is [`src/sync.ts`](src/sync.ts).

## Run

Start the development server first (`docker compose -f docker/compose.yml up --build` from the repository root), then:

```sh
pnpm install && pnpm build          # repository root
pnpm --dir examples/react-web dev   # http://localhost:5173
```

Sign in as `alice` in one browser and `bob` in another. Step-by-step: [docs/guides/quick-start.md](../../docs/guides/quick-start.md).

Environment: `VITE_OFFLINESYNC_URL` (default `http://localhost:8000/sync`), `VITE_OFFLINESYNC_PROJECT` (default `dev`).

## Tests

`pnpm test:e2e:web` (repository root; needs PostgreSQL and uv) builds the app, starts a throwaway sync server, and runs [`e2e/tasks.spec.ts`](e2e/tasks.spec.ts) in Chromium: offline writes and a reload while offline, reconnect, a conflict between two users, and two tabs.
