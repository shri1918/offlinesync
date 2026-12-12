# ADR-0001: Monorepo with pnpm workspaces

Status: Accepted

## Context

The SDK is several packages (protocol, core, web, react, sqlite, react-native, testing) that change together, plus a Python server, a dashboard and examples. Cross-package changes (e.g. a protocol field) must land atomically with tests.

## Decision

One repository. TypeScript packages managed with pnpm workspaces; no Turborepo/Nx until CI time justifies it. The Python server uses `uv` inside `server/python`. Wire types live in a separate zero-dependency `@offline-sync/protocol` package so third-party TypeScript backends can use them without the sync engine.

## Consequences

- Atomic changes across SDK, server tests and docs.
- pnpm's strict `node_modules` catches undeclared dependencies, which keeps packages independently reusable.
- CI must run both Node and Python toolchains.
