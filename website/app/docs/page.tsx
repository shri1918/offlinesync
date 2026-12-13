import type { Metadata } from 'next';
import Link from 'next/link';
import { CodeBlock } from '@/components/code-block';
import { Footer } from '@/components/footer';
import { ArrowRightIcon, CheckIcon } from '@/components/icons';
import { Navbar } from '@/components/navbar';
import { OG_IMAGE_PATH, SITE_URL } from '@/lib/seo';

export const metadata: Metadata = {
  title: 'Developer Documentation & Quick Start',
  description:
    'Step-by-step guides to integrate OfflineSync with React, Next.js existing PostgreSQL tables, React Native SQLite, self-hosted FastAPI, and Protocol v1.',
  alternates: { canonical: '/docs/' },
  openGraph: {
    title: 'Developer Documentation | OfflineSync',
    description:
      'Integrate OfflineSync in 15 minutes with React, Next.js, React Native SQLite, and self-hosted FastAPI + PostgreSQL.',
    url: `${SITE_URL}/docs/`,
    images: [{ url: OG_IMAGE_PATH, width: 1200, height: 900, alt: 'OfflineSync developer docs' }],
  },
};

const sections = [
  {
    id: 'quick-start',
    badge: '15-Minute Setup',
    title: '1. Quick Start: Run Server + React Example',
    description:
      'Clone OfflineSync, boot PostgreSQL + FastAPI with Docker Compose, and open two browser windows as alice and bob to watch offline writes and field-level conflict resolution live.',
    codeTitle: 'Terminal — Local Development Stack',
    language: 'bash',
    code: `git clone https://github.com/shri1918/offlinesync.git
cd offlinesync

# Terminal 1: PostgreSQL + FastAPI sync server (http://localhost:8000/sync)
docker compose -f docker/compose.yml up --build
curl http://localhost:8000/readyz   # {"status":"ok"}

# Terminal 2: Install, build SDK packages, and start the React example
pnpm install && pnpm build
pnpm --dir examples/react-web dev`,
  },
  {
    id: 'react-hooks',
    badge: 'Web SDK',
    title: '2. React Provider & Schema-Typed Hooks',
    description:
      'Wrap your app with StrictMode-safe <OfflineSyncProvider> and query or mutate local records instantaneously. create() resolves as soon as the IndexedDB transaction commits.',
    codeTitle: 'React Hooks API (@offline-sync/react)',
    language: 'tsx',
    code: `import {
  OfflineSyncProvider,
  createOfflineSyncHooks,
  useOfflineSync,
  useSyncStatus,
  useOperations,
} from '@offline-sync/react';

export const { useOfflineQuery, useOfflineRecord, useOfflineMutation, useConflicts } =
  createOfflineSyncHooks<typeof schema>();

function TaskControls() {
  const client = useOfflineSync();
  const { data: tasks, loading } = useOfflineQuery('tasks', { where: { done: false } });
  const { create, update, remove } = useOfflineMutation('tasks');
  const { connection, phase, pendingCount } = useSyncStatus();
  const { conflicts, resolve } = useConflicts();
  const { data: failedOps, retry, discard } = useOperations('failed');
  // Call client.syncNow() when triggering a manual sync
}`,
  },
  {
    id: 'nextjs-tables',
    badge: 'Next.js',
    title: '3. Next.js: Sync Straight Into Your Existing Tables',
    description:
      'Keep your Server Components, server actions, and PostgreSQL schema unchanged. Add /api/sync-token to mint short-lived HS256 or OIDC tokens and run table-setup to attach change-tracking triggers.',
    codeTitle: 'Existing PostgreSQL Table Mapping',
    language: 'bash',
    code: `# Preview and apply non-destructive bookkeeping columns + trigger
offlinesync-server table-setup --project inventory --entity items --print
offlinesync-server table-setup --project inventory --entity items --apply

# Server-rendered pages and server actions continue using SQL directly:
# Browser IndexedDB ⇄ /sync ⇄ public.items ⇄ Next.js Server Components`,
  },
  {
    id: 'mobile-sqlite',
    badge: 'React Native',
    title: '4. React Native & Expo SQLite (Crash-Safe)',
    description:
      'Uses SQLite WAL mode with synchronous = FULL and ASCII key encoding. Survives mid-sync SIGKILL process termination and automatically resumes via AppState + NetInfo.',
    codeTitle: 'Expo / React Native Setup',
    language: 'ts',
    code: `import * as SQLite from 'expo-sqlite';
import * as Crypto from 'expo-crypto';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { createOfflineSync, httpTransport } from '@offline-sync/core';
import { expoSqliteDriver, sqliteAdapter } from '@offline-sync/sqlite';
import { reactNativePlatform, runBackgroundSync } from '@offline-sync/react-native';

export const mobileSync = createOfflineSync({
  schema,
  storage: sqliteAdapter({ driver: expoSqliteDriver(SQLite, 'offlinesync.db') }),
  platform: reactNativePlatform({ AppState, NetInfo, getRandomValues: (a) => Crypto.getRandomValues(a) }),
  transport: httpTransport({ url: 'https://sync.example.com/sync', project: 'my-app', getAuthToken }),
  scopes: ['workspace:42'],
});`,
  },
  {
    id: 'protocol-extensibility',
    badge: 'Protocol v1 & Adapters',
    title: '5. Backend-Independent Sync Protocol & StorageAdapter',
    description:
      'PostgreSQL (reference server), IndexedDB, and SQLite ship built in. Because Protocol v1 (POST /sync/push, GET /sync/pull, GET /sync/status) and StorageAdapter are open contracts, any custom storage or backend can be verified with the conformance suite.',
    codeTitle: 'StorageAdapter & Protocol Validation',
    language: 'ts',
    code: `import type { StorageAdapter } from '@offline-sync/core';
import { validatePushRequest, validatePullResponse } from '@offline-sync/protocol';

export function customStorageAdapter(): StorageAdapter {
  return {
    name: 'custom-db',
    capabilities: { durableCommit: true, sharedAcrossContexts: false },
    async open(layout) { /* create stores and indexes from layout.stores */ },
    async transaction(mode, stores, fn) { /* execute StorageTx atomically */ throw new Error('impl'); },
    async close() { /* close handle */ },
    async destroy() { /* wipe local stores */ },
  };
}`,
  },
];

export default function DocsPage() {
  return (
    <div className="min-h-screen bg-[#07111F] text-[#F4F8FC]">
      <Navbar />

      <main className="mx-auto max-w-5xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8">
          <span className="inline-flex rounded border border-[#36E0C0]/40 bg-[#112238] px-3 py-1 font-mono text-xs font-semibold uppercase tracking-wider text-[#36E0C0]">
            Developer Documentation
          </span>
          <h1 className="font-display mt-4 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
            How to Use OfflineSync in Your App
          </h1>
          <p className="mt-3 max-w-2xl text-base leading-relaxed text-[#9BAFC2]">
            Step-by-step guides for React, Next.js existing PostgreSQL tables, React Native SQLite, and
            self-hosted FastAPI + PostgreSQL deployment.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            {sections.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="rounded-md border border-[#203750] bg-[#112238] px-3 py-1 font-mono text-xs font-semibold text-[#F4F8FC] transition hover:border-[#36E0C0] hover:text-[#36E0C0]"
              >
                {s.badge}
              </a>
            ))}
          </div>
        </div>

        <div className="mt-12 space-y-12">
          {sections.map((section) => (
            <section key={section.id} id={section.id} className="scroll-mt-24 space-y-4">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded border border-[#203750] bg-[#112238] px-2.5 py-0.5 font-mono text-xs font-semibold text-[#35BFFF]">
                  {section.badge}
                </span>
                <h2 className="font-display text-xl font-bold text-[#F4F8FC] sm:text-2xl">{section.title}</h2>
              </div>
              <p className="text-sm leading-relaxed text-[#9BAFC2] sm:text-base">{section.description}</p>
              <CodeBlock title={section.codeTitle} language={section.language} code={section.code} />
            </section>
          ))}
        </div>

        <div className="mt-14 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#203750] bg-[#0B1728] p-6">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-md bg-[#36E0C0]/15 text-[#36E0C0]">
              <CheckIcon className="h-5 w-5" />
            </span>
            <div>
              <p className="font-display text-sm font-bold text-[#F4F8FC]">Want to inspect the internals?</p>
              <p className="text-xs text-[#9BAFC2]">
                Read the 10-point architecture invariants and Sync Protocol v1 endpoints.
              </p>
            </div>
          </div>
          <Link
            href="/architecture/"
            className="inline-flex items-center gap-2 rounded-md bg-[#36E0C0] px-4 py-2.5 text-xs font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
          >
            <span>Explore Architecture</span>
            <ArrowRightIcon className="h-3.5 w-3.5" />
          </Link>
        </div>
      </main>

      <Footer />
    </div>
  );
}
