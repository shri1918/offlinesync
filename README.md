# OfflineSync

> Your application keeps working, even when the internet stops.

OfflineSync is an open-source (MIT) offline-first synchronization platform for existing applications: a TypeScript SDK with local storage, an operation queue, sync and conflict detection; a self-hosted reference server (FastAPI + PostgreSQL); an optional self-hosted dashboard; and a public, backend-independent sync protocol.

No paid tiers, no managed cloud, no mandatory external services. You host the server and own your data.

## Status

**Phase 2 complete: core SDK.** `@offlinesync/protocol`, `@offlinesync/core` and `@offlinesync/testing` are implemented and tested (140 tests plus a property-based fault-injection test). There is **no production server yet** (Phase 3), no IndexedDB adapter or React hooks yet (Phase 4). See [docs/STATUS.md](docs/STATUS.md) for exactly what works and what does not.

## Development

Requirements: Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm build        # tsc -b, all packages
pnpm test         # unit, scenario, conformance and property tests
pnpm check        # build + typecheck + lint + format check + tests (what CI runs)
pnpm test:property  # longer property-based run
pnpm bench        # engine benchmarks (after build)
```

## Start here

- [Architecture overview](docs/architecture/README.md) — the whole design in one page, with links to each part
- [SDK API design](docs/architecture/04-sdk-api.md)
- [Sync protocol v1 (draft)](docs/architecture/05-sync-protocol.md)
- [Open questions for review](docs/architecture/open-questions.md)
- [Architecture decision records](docs/adr/README.md)

## A taste of the proposed API

```ts
const sync = createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: 'my-app' }),
  transport: httpTransport({ url: 'https://api.example.com/sync', project: 'my-app', getAuthToken }),
  scopes: ['workspace:42'],
});
await sync.start();

const { data: tasks } = useOfflineQuery('tasks', { where: { status: 'open' } });
const { create, update, remove } = useOfflineMutation('tasks');
await create({ title: 'Works offline', status: 'open', projectId });
```

(The core API is implemented; `indexedDBAdapter` and the React hooks arrive in Phase 4.)

## License

[MIT](LICENSE)
