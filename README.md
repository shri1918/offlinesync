<div align="center">

# ⚡ OfflineSync

### Your app keeps working, even when the internet stops.

**Open-source, self-hosted offline-first sync for the apps you already have.**
Local storage, an operation queue, sync and conflict detection, all in a TypeScript SDK, plus a FastAPI + PostgreSQL server that you run yourself.

[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e.svg)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-8b5cf6.svg)](#-contributing)
[![TypeScript](https://img.shields.io/badge/SDK-TypeScript-3178c6.svg)](packages)
[![Server](https://img.shields.io/badge/server-FastAPI%20%2B%20PostgreSQL-009688.svg)](server/python)
[![Self-hosted](https://img.shields.io/badge/cloud-none%20required-f97316.svg)](#-why-offlinesync)

[Quick start](docs/guides/quick-start.md) · [Architecture](docs/architecture/02-system-architecture.md) · [Sync protocol](docs/architecture/05-sync-protocol.md) · [Status](docs/STATUS.md) · [Website code](https://github.com/shri1918/offlinesync/tree/feat/website)

</div>

---

## 🤔 The problem

A train goes into a tunnel. A warehouse has one bar of signal. A field worker is three hours from the nearest tower. Most apps show a spinner, then an error, and the work the user just did is gone.

**OfflineSync makes offline the normal case.** Reads and writes go to a local database first, so the UI responds instantly. Changes queue up safely, sync when the connection comes back, and conflicts are detected rather than silently overwritten.

## ✨ Why OfflineSync

|                               |                                                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 🏠 **You own everything**     | No paid tiers, no managed cloud, no mandatory external services. You host the server and keep your data.             |
| 🔌 **Fits your existing app** | Sync straight into your **existing PostgreSQL tables**. Your backend's own writes get synced too.                    |
| 🧠 **Data integrity first**   | Idempotent operations, field-level conflict detection, and tests that inject crashes, lost responses and duplicates. |
| 📱 **Web and mobile**         | IndexedDB in the browser, SQLite on React Native, and both survive being killed mid-sync.                            |
| ⚛️ **React-friendly**         | `useOfflineQuery` and `useOfflineMutation` hooks with live queries and sync status.                                  |
| 📊 **Ops dashboard**          | Optional self-hosted dashboard for devices, sync health, failed operations and conflicts, with recovery actions.     |
| 📜 **Open protocol**          | A public, backend-independent sync protocol with a conformance suite, so you can write your own server.              |

## 🧩 How it works

```mermaid
flowchart LR
    UI["Your app UI"] -->|read / write| SDK["OfflineSync SDK"]
    SDK --> DB[("Local DB<br/>IndexedDB · SQLite")]
    SDK --> Q["Operation queue"]
    Q -->|push when online| S["Your OfflineSync server<br/>FastAPI"]
    S -->|pull changes| SDK
    S --> PG[("Your PostgreSQL")]
    S --> D["Dashboard (optional)"]
```

## 🚀 A taste of the API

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

await create({ title: 'Works offline', status: 'open', projectId }); // instant, even with no signal
```

**Try it in 15 minutes →** [Quick start](docs/guides/quick-start.md)

## 📦 Install

```sh
# Web (React)
npm install @offline-sync/core @offline-sync/web @offline-sync/react

# React Native (Expo)
npx expo install expo-sqlite expo-crypto @react-native-community/netinfo
npm install @offline-sync/core @offline-sync/sqlite @offline-sync/react-native @offline-sync/react

# Server: Docker image ghcr.io/shri1918/offlinesync-server, or
pip install offlinesync-server
```

> [!NOTE]
> The npm scope is **`@offline-sync`**. Packages under `@offlinesync` belong to an unrelated project. Packages become available once 0.1.0 is released ([CHANGELOG](CHANGELOG.md)).

## 🗂️ What's inside

| Path                                             | What it is                                                                                     |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| [`packages/core`](packages/core)                 | Sync engine, collections and queries, operation queue, push/pull, conflicts, retry, migrations |
| [`packages/protocol`](packages/protocol)         | Wire types and validators for sync protocol v1                                                 |
| [`packages/web`](packages/web)                   | IndexedDB storage and browser platform (connectivity, Web Locks, BroadcastChannel)             |
| [`packages/react`](packages/react)               | Provider and hooks                                                                             |
| [`packages/sqlite`](packages/sqlite)             | SQLite storage (expo-sqlite, op-sqlite, `node:sqlite`)                                         |
| [`packages/react-native`](packages/react-native) | App lifecycle, NetInfo connectivity, background sync                                           |
| [`packages/testing`](packages/testing)           | Fault-injection tools, test server and storage conformance suite                               |
| [`server/python`](server/python)                 | Reference server: FastAPI + PostgreSQL, JWT/OIDC auth, row-level security, admin API           |
| [`dashboard`](dashboard)                         | Self-hosted Next.js operations dashboard                                                       |
| [`examples`](examples)                           | React (Vite), Next.js and React Native example apps                                            |
| [`docs`](docs)                                   | Guides, architecture, ADRs and security review                                                 |

## 📍 Status

All seven planned phases are complete and **release 0.1.0 is prepared**. The SDK and server work end to end in real browsers, and the React and Next.js examples are tested offline-to-online with Playwright against the real server. The React Native example has not been run on a physical device yet. See [docs/STATUS.md](docs/STATUS.md) for exactly what works and what doesn't.

## 🌿 Branches

This repo holds two things, each on its own branch:

| Branch                                                                      | What lives there                                                                     | Send PRs here for…                                      |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| [`main`](https://github.com/shri1918/offlinesync/tree/main)                 | **The product**: SDK packages, server, dashboard, examples, docs                     | New features, bug fixes, performance, tests, docs       |
| [`feat/website`](https://github.com/shri1918/offlinesync/tree/feat/website) | **The website**: landing page, docs pages, interactive demo (Next.js, in `website/`) | Design, copy, demos, SEO, accessibility, responsiveness |

Both branches are open source under MIT and **both are open to contributions**.

## 🤝 Contributing

OfflineSync is built in the open and **anyone can help**. Have an idea for a new feature, an improvement, or found a bug? You're welcome here, whether you write code, docs or design.

1. **Pick the right branch**: `main` for the product, `feat/website` for the website.
2. **Open an issue** to share your idea or bug (optional for small fixes, but helpful for bigger ones).
3. **Fork the repo and create a branch** from the one you're targeting:
   ```sh
   git checkout main            # or: git checkout feat/website
   git checkout -b my-improvement
   ```
4. **Make your change**, run the checks, and **open a pull request** against the same branch.

**Good places to start:**

- 📱 Run the React Native example on a real device and report what happens
- 🗄️ New storage adapters or platforms
- 🧪 More fault-injection and property tests
- 📝 Guides, examples and typo fixes
- 🎨 Website polish: animations, demos, mobile layout, accessibility
- 🔍 Reviews of the [sync protocol and conflict model](docs/architecture/05-sync-protocol.md)

Please read [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules (data integrity comes first) and [SECURITY.md](SECURITY.md) to report vulnerabilities privately.

## 🛠️ Development

**Requirements:** Node 22.12+ and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm build            # tsc -b, all packages
pnpm test             # unit, scenario, conformance and property tests
pnpm check            # build + typecheck + lint + format check + tests (what CI runs)
pnpm test:property    # longer property-based run
pnpm test:idb         # engine tests on the IndexedDB adapter
pnpm test:sqlite      # engine tests on SQLite files
pnpm test:browser     # IndexedDB + browser platform in real browsers (BROWSERS=chromium,firefox,webkit)
pnpm bench            # engine benchmarks (after build); pnpm bench:browser for IndexedDB in a browser
```

<details>
<summary><b>Server and end-to-end tests</b> (needs PostgreSQL and uv)</summary>

```sh
cd server/python && uv sync && uv run pytest   # OFFLINESYNC_TEST_ADMIN_URL=postgresql://postgres:…@localhost/postgres
pnpm test:e2e:server      # conformance + SDK end-to-end against the real server
pnpm test:e2e:web         # React example in a browser against the real server (Playwright)
pnpm test:e2e:nextjs      # Next.js example, with its own tables, against the real server
pnpm test:e2e:dashboard   # dashboard in a browser against the real server
```

These create a throwaway database. Set `OFFLINESYNC_TEST_ADMIN_URL` to a PostgreSQL superuser URL. Browser tests use Playwright's browsers (`pnpm exec playwright install`) or an installed Chrome with `PW_CHANNEL=chrome`.

</details>

<details>
<summary><b>Working on the website</b> (<code>feat/website</code> branch)</summary>

```sh
git checkout feat/website
pnpm install
pnpm --filter @offline-sync/website dev        # http://localhost:3200
pnpm --filter @offline-sync/website build      # static export to website/out
pnpm test:e2e:website                          # Playwright tests across viewports
```

</details>

## 📚 Learn more

- [Quick start and all guides](docs/guides/README.md)
- [System architecture](docs/architecture/02-system-architecture.md)
- [SDK API design](docs/architecture/04-sdk-api.md)
- [Sync protocol v1](docs/architecture/05-sync-protocol.md)
- [Architecture decision records](docs/adr/README.md)
- [Security review](docs/security-review.md)
- [Releasing](RELEASING.md)

## 📄 License

[MIT](LICENSE). Free to use, modify and ship, forever.

<div align="center">

**If OfflineSync helps you, give it a ⭐ so more people can find it.**

</div>
