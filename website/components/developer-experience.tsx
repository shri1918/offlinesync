'use client';

import { motion } from 'framer-motion';
import Link from 'next/link';
import { useState } from 'react';
import { CodeBlock } from './code-block';
import { ArrowRightIcon } from './icons';

type DevTabId = 'typescript' | 'javascript' | 'python';

interface DevTab {
  id: DevTabId;
  label: string;
  subtitle: string;
  installTitle: string;
  installLang: string;
  installCode: string;
  configTitle: string;
  configLang: string;
  configCode: string;
  usageTitle: string;
  usageLang: string;
  usageCode: string;
}

const tabs: DevTab[] = [
  {
    id: 'typescript',
    label: 'TypeScript',
    subtitle: 'Schema-typed React hooks + IndexedDB + browser tab coordination',
    installTitle: 'Install SDK Packages (React / Web)',
    installLang: 'bash',
    installCode: `npm install @offline-sync/core @offline-sync/web @offline-sync/react
# Or for React Native (Expo):
npx expo install expo-sqlite expo-crypto @react-native-community/netinfo
npm install @offline-sync/core @offline-sync/sqlite @offline-sync/react-native @offline-sync/react`,
    configTitle: 'src/sync.ts — Schema & Client Setup',
    configLang: 'ts',
    configCode: `import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

export interface Task {
  title: string;
  done: boolean;
}

export const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<Task>({ indexes: ['done'] }) },
});

export function createClient(userId: string, getAuthToken: () => Promise<string | null>) {
  return createOfflineSync({
    schema,
    storage: indexedDBAdapter({ name: \`my-app-\${userId}\`, onVersionChange: () => location.reload() }),
    platform: browserPlatform(),
    transport: httpTransport({ url: 'http://localhost:8000/sync', project: 'dev', getAuthToken }),
    scopes: ['ws:demo'],
  });
}

export const { useOfflineQuery, useOfflineMutation } = createOfflineSyncHooks<typeof schema>();`,
    usageTitle: 'src/App.tsx — Offline-First Component',
    usageLang: 'tsx',
    usageCode: `import { OfflineSyncProvider, useSyncStatus } from '@offline-sync/react';
import { useOfflineMutation, useOfflineQuery } from './sync';

export function App({ client }: { client: ReturnType<typeof createClient> }) {
  return (
    <OfflineSyncProvider client={client}>
      <Tasks />
    </OfflineSyncProvider>
  );
}

function Tasks() {
  const { data: tasks, loading } = useOfflineQuery('tasks', { where: { done: false } });
  const { create, update } = useOfflineMutation('tasks');
  const { connection, pendingCount } = useSyncStatus();
  if (loading) return null;

  return (
    <section>
      <p>{connection === 'offline' ? 'Offline' : 'Online'} · {pendingCount} unsynced</p>
      <button onClick={() => create({ title: 'Works offline', done: false })}>Add Task</button>
      {tasks.map((t) => (
        <div key={t.id} onClick={() => update(t.id, { done: true })}>{t.title}</div>
      ))}
    </section>
  );
}`,
  },
  {
    id: 'javascript',
    label: 'JavaScript',
    subtitle: 'Framework-free @offline-sync/core + IndexedDB client in plain JS',
    installTitle: 'Install Core + Web Adapter',
    installLang: 'bash',
    installCode: 'npm install @offline-sync/core @offline-sync/web',
    configTitle: 'sync-client.js — Plain JS Configuration',
    configLang: 'js',
    configCode: `import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

const schema = defineSchema({
  version: 1,
  entities: { tasks: entity({ indexes: ['done'] }) },
});

export const sync = createOfflineSync({
  schema,
  storage: indexedDBAdapter({ name: 'my-app-alice', onVersionChange: () => location.reload() }),
  platform: browserPlatform(),
  transport: httpTransport({
    url: 'http://localhost:8000/sync',
    project: 'dev',
    getAuthToken: async () => 'alice',
  }),
  scopes: ['ws:demo'],
});`,
    usageTitle: 'app.js — Local Subscriptions & Writes',
    usageLang: 'js',
    usageCode: `await sync.start();

const tasks = sync.collection('tasks');

// Live query updates on local writes, remote pulls, and other browser tabs
const unsubscribe = tasks.subscribe(
  { where: { done: false } },
  (docs) => console.info('Open tasks:', docs),
);

// Resolves once committed to IndexedDB (never waits on the network)
const created = await tasks.create({ title: 'Inspect equipment', done: false });
await tasks.update(created.id, { done: true });`,
  },
  {
    id: 'python',
    label: 'Python / Server',
    subtitle: 'Self-hosted FastAPI + PostgreSQL server via Docker Compose or PyPI',
    installTitle: 'Docker Compose or PyPI Server Install',
    installLang: 'bash',
    installCode: `# Option 1: Docker Compose (PostgreSQL + migrations + server on :8000)
git clone https://github.com/shri1918/offlinesync.git
cd offlinesync
docker compose -f docker/compose.yml up --build

# Option 2: Install Python server package directly
pip install offlinesync-server
offlinesync-server migrate
offlinesync-server serve --port 8000`,
    configTitle: 'offlinesync.toml — Production Project Configuration',
    configLang: 'toml',
    configCode: `[[projects]]
id = "my-app"
name = "My App"
min_client_schema_version = 1
current_schema_version = 2
cors_origins = ["https://app.example.com"]
admin_show_record_values = false

[projects.auth]
type = "jwt"
jwks_url = "https://auth.example.com/.well-known/jwks.json"
issuer = "https://auth.example.com/"
audience = "my-app-sync"

[projects.authorization]
type = "claims"
claim = "offlinesync_scopes"

[projects.entities.tasks]
conflict = "manual"
on_delete_update = "manual"`,
    usageTitle: 'Existing PostgreSQL Table Integration',
    usageLang: 'bash',
    usageCode: `# Review and apply bookkeeping columns + change-tracking trigger
offlinesync-server table-setup --project my-app --entity tasks --print
offlinesync-server table-setup --project my-app --entity tasks --apply

# Verify readiness
curl http://localhost:8000/readyz   # {"status":"ok"}`,
  },
];

export function DeveloperExperience() {
  const [activeId, setActiveId] = useState<DevTabId>('typescript');
  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;

  return (
    <div className="space-y-8">
      {/* Language / Integration Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#203750] pb-4">
        <div className="flex flex-wrap gap-2">
          {tabs.map((tab) => {
            const isSelected = tab.id === activeId;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveId(tab.id)}
                className={`cursor-pointer rounded-md border px-4 py-2 font-mono text-xs font-semibold transition ${
                  isSelected
                    ? 'border-[#36E0C0] bg-[#36E0C0] text-[#07111F]'
                    : 'border-[#203750] bg-[#0B1728] text-[#9BAFC2] hover:border-[#35BFFF]/60 hover:text-[#F4F8FC]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <p className="font-mono text-xs text-[#9BAFC2]">{active.subtitle}</p>
      </div>

      {/* Code Stack Grid */}
      <motion.div
        key={active.id}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28 }}
        className="grid gap-6 lg:grid-cols-12"
      >
        <div className="min-w-0 space-y-6 lg:col-span-5">
          <CodeBlock title={active.installTitle} language={active.installLang} code={active.installCode} />
          <CodeBlock title={active.configTitle} language={active.configLang} code={active.configCode} />
        </div>

        <div className="min-w-0 flex flex-col justify-between space-y-6 lg:col-span-7">
          <CodeBlock title={active.usageTitle} language={active.usageLang} code={active.usageCode} />

          <div className="flex flex-col items-start justify-between gap-4 rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:flex-row sm:items-center">
            <div>
              <p className="font-display text-base font-bold text-[#F4F8FC]">
                Ready to wire this into your stack?
              </p>
              <p className="mt-1 text-xs text-[#9BAFC2]">
                Follow the 15-minute Quick Start, Next.js existing-table guide, React Native SQLite guide, and
                server reference.
              </p>
            </div>
            <Link
              href="/docs/"
              className="inline-flex shrink-0 items-center gap-2 rounded-md bg-[#35BFFF] px-4 py-2.5 text-xs font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
            >
              <span>Read the documentation</span>
              <ArrowRightIcon className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
