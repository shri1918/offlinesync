# Contributing

OfflineSync is early (core SDK done, server next). Reviews of the protocol and the conflict model in [docs/architecture](docs/architecture/README.md) are especially useful.

## Ground rules

- By contributing you agree your contributions are licensed under the MIT License.
- Data integrity comes first: no change may weaken the invariants in [docs/architecture/09-testing-strategy.md](docs/architecture/09-testing-strategy.md). Changes to sync logic need tests that exercise faults (lost responses, crashes, duplicates), not just the happy path.
- Major decisions get an ADR in `docs/adr/`.
- No paid services, no managed-cloud dependencies, no telemetry sent anywhere other than the developer's own server.
- Keep `@offline-sync/core` and `@offline-sync/protocol` free of runtime dependencies.
- Code inside a `StorageAdapter.transaction` callback must only await storage calls (ADR-0008).
- Update `docs/STATUS.md` when you add or change user-visible behaviour, including known limitations.

## Development setup

Node 22.12+ and pnpm 10 (`corepack enable`), then `pnpm install` and `pnpm check` (build, type-check, lint, format check, tests). Tests import packages from source, so `pnpm test` works without a build.

When a property-based test fails, it prints a seed and path. Reproduce it with:

```sh
FC_SEED=<seed> FC_PATH=<path> pnpm vitest run packages/core/test/property
```

Add the scenario as a regular test once fixed.
