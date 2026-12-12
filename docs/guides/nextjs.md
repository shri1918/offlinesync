# Next.js: add offline editing to an existing app

This guide follows [`examples/nextjs`](../../examples/nextjs): an existing inventory app with its own login, its own PostgreSQL tables and server-rendered pages. Adding offline editing takes four pieces, and the existing code keeps working unchanged:

1. A route that gives signed-in users a short-lived **sync token**.
2. The OfflineSync server, configured to sync the app's **existing table**.
3. One **client component** that edits the data through OfflineSync.
4. Nothing else: server components, server actions and SQL keep using the table directly.

```
Browser                                   Your Next.js app                 OfflineSync server
IndexedDB ⇄ OfflineSync client ── token ─▶ /api/sync-token (session → JWT)
                     └──── push/pull ───────────────────────────────────▶ /sync ⇄ PostgreSQL (your `items` table)
Server components / actions ──────────── SQL ───────────────────────────────────────▶ same table
```

## 1. Issue sync tokens from your session

The sync server must know who is calling and what they may sync. Your app already knows: it has a session. Add a route that turns the session into a short JWT for the sync server:

```ts
// app/api/sync-token/route.ts
export async function GET() {
  const user = await currentUser(); // your existing session lookup
  if (!user) return NextResponse.json({ error: 'not signed in' }, { status: 401 });
  const now = Math.floor(Date.now() / 1000);
  const token = signHs256(
    {
      iss: 'inventory-app',
      aud: 'offlinesync',
      sub: user.id,
      exp: now + 300,
      offlinesync_scopes: { [`team:${user.teamId}`]: 'readwrite' }, // what this user may sync
    },
    process.env.INVENTORY_SYNC_JWT_SECRET!,
  );
  return NextResponse.json(
    { token, expiresAt: (now + 300) * 1000 },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
```

- The token is the authorization decision: the server enforces the listed scopes on every request, so a user can never pull or push another team's data, whatever the client sends.
- Keep it short-lived (minutes). The SDK asks for a token before each request; cache it until shortly before expiry, and drop it on `401` (see step 3).
- Using an identity provider (Auth0, Keycloak, Entra ID, Clerk, Auth.js with JWTs)? Configure the server with its `jwks_url` and send the provider's access token instead; put the scopes in a claim or decide them in a custom authorizer.

`signHs256` is a few lines of `node:crypto` in the example ([`lib/jwt.ts`](../../examples/nextjs/lib/jwt.ts)); any JWT library works.

## 2. Configure the server for your table

```toml
# examples/nextjs/offlinesync.toml
[[projects]]
id = "inventory"
name = "Inventory"
cors_origins = ["https://inventory.example.com"]

[projects.auth]
type = "jwt"
secret_env = "INVENTORY_SYNC_JWT_SECRET"   # same secret as the app; read from the environment
issuer = "inventory-app"
audience = "offlinesync"

[projects.authorization]
type = "claims"
claim = "offlinesync_scopes"

[projects.entities.items]
conflict = "manual"

[projects.entities.items.table]
name = "public.items"
id_column = "id"
scope_column = "team_id"
scope_prefix = "team:"
fields = { name = "name", quantity = "quantity", location = "location", checked = "checked" }
```

Only the listed columns are synced; `unit_cost` stays on the server. Prepare the table once (adds three bookkeeping columns, an index and a trigger, and versions existing rows):

```sh
offlinesync-server table-setup --project inventory --entity items --print   # review the SQL
offlinesync-server table-setup --project inventory --entity items --apply
```

Requirements: the table lives in the same PostgreSQL database as the OfflineSync tables, and its id column is `text` or `uuid` (devices create ids offline). Details: [server.md](server.md#syncing-into-your-existing-tables).

## 3. Edit through OfflineSync in one client component

```ts
// lib/sync-client.ts (browser only)
export function createInventoryClient(userId: string, teamId: string) {
  const tokens = tokenSource(); // fetch('/api/sync-token'), cached until 30 s before expiry
  return createOfflineSync({
    schema,
    storage: indexedDBAdapter({ name: `inventory-${userId}`, onVersionChange: () => location.reload() }),
    platform: browserPlatform(),
    transport: httpTransport({
      url: process.env.NEXT_PUBLIC_OFFLINESYNC_URL!,
      project: 'inventory',
      getAuthToken: () => tokens.get(),
      refreshAuth: () => tokens.clear(), // called once on 401, then the request is retried
    }),
    scopes: [`team:${teamId}`],
  });
}
```

Render it on the client only — the client needs IndexedDB:

```tsx
// app/inventory.tsx
'use client';
export const Inventory = dynamic(() => import('./inventory-client').then((m) => m.InventoryClient), {
  ssr: false,
  loading: () => <p>Loading local data…</p>,
});
```

```tsx
// app/page.tsx (server component)
const user = await currentUser();
if (!user) redirect('/login');
return <Inventory userId={user.id} teamId={user.teamId} />;
```

`InventoryClient` wraps its tree in `<OfflineSyncProvider>` and uses `useOfflineQuery('items')` and `useOfflineMutation('items')` like any React component ([React guide](react.md)).

## 4. What the rest of the app sees

- **Device edits land in your table.** When a device syncs, its creates, updates and deletes are applied to `items` with ordinary SQL inside the server's transaction. Your server-rendered pages, reports and APIs read them without changes; a deleted row is really deleted.
- **Your own writes reach devices.** A server action that runs `UPDATE items SET quantity = quantity + 10 …` is picked up by the trigger. Devices receive it on their next sync, with field-level conflict detection against their offline edits: if a device changed `quantity` offline at the same time, the user gets a conflict to resolve; if it changed `checked`, both changes are kept.
- **Constraints still hold.** A device write that violates a `CHECK`, `NOT NULL` or foreign key is refused for that operation only, and shows up in the app as a failed operation the user can fix or discard.

## Running the example

```sh
pnpm install && pnpm build
pnpm test:e2e:nextjs      # PostgreSQL + server + app + Playwright, all set up and torn down
```

To run it by hand: create a database, load `examples/nextjs/db/schema.sql`, start the server with `OFFLINESYNC_CONFIG=examples/nextjs/offlinesync.toml` and `INVENTORY_SYNC_JWT_SECRET` set, run `table-setup --apply` as above, then in `examples/nextjs` set `APP_DATABASE_URL`, `APP_SESSION_SECRET`, `INVENTORY_SYNC_JWT_SECRET` and `NEXT_PUBLIC_OFFLINESYNC_URL` and run `pnpm dev`. See the example's README.

## Limits

- Opening the app with no network at all needs a service worker for your Next.js pages; this example does not include one (see the [browser guide](browser.md#opening-the-app-without-a-network)). Once loaded, it keeps working offline.
- Server components render from the database, so they show device edits only after those devices sync.
