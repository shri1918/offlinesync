# OfflineSync

> Your application keeps working, even when the internet stops.

OfflineSync is an open-source (MIT) offline-first synchronization platform for existing applications: a TypeScript SDK with local storage, an operation queue, sync and conflict detection; a self-hosted reference server (FastAPI + PostgreSQL); an optional self-hosted dashboard; and a public, backend-independent sync protocol.

No paid tiers, no managed cloud, no mandatory external services. You host the server and own your data.

## Status

**All seven phases complete; release 0.1.0 is prepared** (core SDK, reference server, web, dashboard, mobile, security review, packaging). The TypeScript SDK (`@offline-sync/core`, `web` for IndexedDB and browsers, `react` for hooks) and the self-hosted FastAPI + PostgreSQL server work end to end in real browsers, including sync straight into your existing PostgreSQL tables. Two example apps (React and Next.js) are tested offline-to-online with Playwright against the real server. A self-hosted dashboard shows devices, sync health, failed operations and conflicts, with recovery actions. React Native apps store data in SQLite and survive being killed mid-sync (tested by killing real processes). Packages publish as **`@offline-sync/*`** on npm and `offlinesync-server` on PyPI when the release tag is pushed ([RELEASING.md](RELEASING.md)); the React Native example has not been run on a device yet. See [docs/STATUS.md](docs/STATUS.md) for exactly what works and what does not.

**Try it in 15 minutes: [quick start](docs/guides/quick-start.md).**

## Install

```sh
# Web (React)
npm install @offline-sync/core @offline-sync/web @offline-sync/react
# React Native (Expo)
npx expo install expo-sqlite expo-crypto @react-native-community/netinfo
npm install @offline-sync/core @offline-sync/sqlite @offline-sync/react-native @offline-sync/react
# Server: the Docker image ghcr.io/shri1918/offlinesync-server, or
pip install offlinesync-server
```

The npm scope is **`@offline-sync`** — packages under `@offlinesync` belong to an unrelated project. Available once 0.1.0 is released ([CHANGELOG](CHANGELOG.md)).

## Development

Requirements: Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm build        # tsc -b, all packages
pnpm test         # unit, scenario, conformance and property tests
pnpm check        # build + typecheck + lint + format check + tests (what CI runs)
pnpm test:property  # longer property-based run
pnpm test:idb     # engine tests on the IndexedDB adapter
pnpm test:sqlite  # engine tests on SQLite files
pnpm test:browser # IndexedDB + browser platform in real browsers (BROWSERS=chromium,firefox,webkit)
pnpm bench        # engine benchmarks (after build); pnpm bench:browser for IndexedDB in a browser
```

Server (needs PostgreSQL and [uv](https://docs.astral.sh/uv/)):

```sh
cd server/python && uv sync && uv run pytest     # OFFLINESYNC_TEST_ADMIN_URL=postgresql://postgres:…@localhost/postgres
pnpm test:e2e:server   # conformance + SDK end-to-end against the real server
pnpm test:e2e:web      # React example in a browser against the real server (Playwright)
pnpm test:e2e:nextjs   # Next.js example, with its own tables, against the real server
pnpm test:e2e:dashboard # dashboard in a browser against the real server
```

These create a throwaway database; set `OFFLINESYNC_TEST_ADMIN_URL` to a PostgreSQL superuser URL. Browser tests use Playwright's browsers (`pnpm exec playwright install`) or an installed Chrome with `PW_CHANNEL=chrome`.

## Start here

- [Quick start](docs/guides/quick-start.md) and [all guides](docs/guides/README.md)
- [Architecture overview](docs/architecture/README.md) — the whole design in one page, with links to each part
- [SDK API design](docs/architecture/04-sdk-api.md)
- [Sync protocol v1 (draft)](docs/architecture/05-sync-protocol.md)
- [Open questions for review](docs/architecture/open-questions.md)
- [Architecture decision records](docs/adr/README.md)

## A taste of the API

```ts
const sync = createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: `my-app-${userId}` }),
  platform: browserPlatform(),
  transport: httpTransport({ url: 'https://api.example.com/sync', project: 'my-app', getAuthToken }),
  scopes: ['workspace:42'],
});

// In React components, inside <OfflineSyncProvider client={sync}> (which starts it):
const { data: tasks } = useOfflineQuery('tasks', { where: { status: 'open' } });
const { create, update, remove } = useOfflineMutation('tasks');
await create({ title: 'Works offline', status: 'open', projectId });
```

## License

[MIT](LICENSE)
