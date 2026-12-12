# ADR-0009: ESM-only, strict TypeScript, zero-dependency core

Status: Accepted (Phase 2)

## Decision

- Packages are published as ESM with `.d.ts`; `exports` maps; no CommonJS build. Built with plain `tsc -b` (project references), no bundler.
- TypeScript is pinned to 6.0.x until typescript-eslint supports 7.x (checked 2026-12-11).
- `tsconfig`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`.
- `@offline-sync/protocol` and `@offline-sync/core` have no runtime dependencies. Schema validation accepts any Standard Schema–compatible validator, defined by a type-only interface, so users can bring Zod, Valibot or ArkType without OfflineSync depending on them.

## Consequences

- Smaller bundles and simpler builds; very old CommonJS-only toolchains are unsupported.
- UUIDv7, backoff and the query evaluator are implemented in-house (small, well-tested).
