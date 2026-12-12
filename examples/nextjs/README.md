# Next.js example: offline editing in an existing app

An inventory app with its own login (signed cookie), its own PostgreSQL tables (`db/schema.sql`) and server-rendered pages, with OfflineSync added:

| File                                    | Role                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `app/api/sync-token/route.ts`           | Turns the app session into a 5-minute JWT for the sync server, listing the user's team scope.    |
| `offlinesync.toml`                      | Sync server config: JWT auth with a shared secret from the environment, `items` synced in place. |
| `lib/sync-client.ts`                    | The browser client: IndexedDB per user, token cache, typed hooks.                                |
| `app/inventory-client.tsx`              | The offline-capable UI (client component, loaded with `ssr: false`).                             |
| `app/report/page.tsx`, `app/actions.ts` | Unchanged-style app code: server-rendered report and a server action writing SQL directly.       |

Users: **ana** and **ben** (North warehouse) and **cy** (South warehouse). Walkthrough: [docs/guides/nextjs.md](../../docs/guides/nextjs.md).

## Run the tests

From the repository root (needs PostgreSQL, uv and a built SDK):

```sh
pnpm build
OFFLINESYNC_TEST_ADMIN_URL=postgresql://postgres:PASSWORD@127.0.0.1:5432/postgres pnpm test:e2e:nextjs
```

This creates a throwaway database with the app's schema, starts the sync server with `offlinesync.toml`, prepares the `items` table, builds and starts the app, and runs `e2e/inventory.spec.ts` in Chromium (`BROWSERS=firefox,webkit` for others).

## Run it by hand

```sh
# 1. Database (a role without superuser) and the app's schema
createuser --login --pwprompt inventory && createdb --owner inventory inventory
psql postgresql://inventory:PASSWORD@localhost/inventory -f examples/nextjs/db/schema.sql

# 2. Sync server
export INVENTORY_SYNC_JWT_SECRET=$(openssl rand -base64 32)
cd server/python
export OFFLINESYNC_DATABASE_URL=postgresql://inventory:PASSWORD@localhost/inventory
export OFFLINESYNC_ENV=development OFFLINESYNC_CONFIG=../../examples/nextjs/offlinesync.toml
uv run offlinesync-server migrate
uv run offlinesync-server table-setup --project inventory --entity items --apply
uv run offlinesync-server serve --port 8000 &
cd ../..

# 3. App
cd examples/nextjs
export APP_DATABASE_URL=postgresql://inventory:PASSWORD@localhost/inventory
export APP_SESSION_SECRET=$(openssl rand -base64 32)
export NEXT_PUBLIC_OFFLINESYNC_URL=http://localhost:8000/sync
pnpm dev
```

Open http://localhost:3000, sign in as Ana, then try: go offline in the developer tools, change quantities and add items, go back online, open **Stock report** (rendered from SQL), press **Restock** (an SQL update by the app) and watch the device pick it up.
