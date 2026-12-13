'use client';

import { motion } from 'framer-motion';
import { CheckIcon } from './icons';

export function FeaturesEditorial() {
  return (
    <div className="space-y-16">
      {/* Band 1: Offline-First Operations + Data Synchronization (2-col asymmetric split) */}
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Offline-first operations */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45 }}
          className="flex min-w-0 flex-col justify-between rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:col-span-7"
        >
          <div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#36E0C0]">
              01 / OFFLINE-FIRST OPERATIONS
            </span>
            <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
              Shadow + Pending Overlay for zero-wait local reads and writes
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2] sm:text-base">
              Every mutation commits to IndexedDB (
              <code className="text-[#A2F5D8]">durability: &apos;strict&apos;</code>) or SQLite WAL in a
              single transaction alongside its queued operation. Your UI reads{' '}
              <strong className="text-[#F4F8FC]">shadow + pending ops replayed in order</strong>, so edits
              appear instantly and never wait on the network.
            </p>
          </div>

          {/* Custom technical Shadow+Overlay schematic */}
          <div className="mt-6 grid gap-3 rounded-lg border border-[#203750] bg-[#07111F] p-4 font-mono text-xs sm:grid-cols-3">
            <div className="rounded border border-[#203750] bg-[#112238] p-3">
              <p className="text-[10px] font-bold uppercase text-[#9BAFC2]">Server Shadow</p>
              <p className="mt-1.5 text-[#F4F8FC]">title: &quot;Audit pumps&quot;</p>
              <p className="text-[#9BAFC2]">done: false · v3</p>
            </div>
            <div className="rounded border border-[#35BFFF]/40 bg-[#112238] p-3">
              <p className="text-[10px] font-bold uppercase text-[#35BFFF]">+ Pending Queue</p>
              <p className="mt-1.5 text-[#F4F8FC]">opId: 0195a4…</p>
              <p className="text-[#36E0C0]">changes: &#123; done: true &#125;</p>
            </div>
            <div className="rounded border border-[#36E0C0]/50 bg-[#0B1728] p-3">
              <p className="text-[10px] font-bold uppercase text-[#A2F5D8]">= Visible Record</p>
              <p className="mt-1.5 text-[#F4F8FC]">title: &quot;Audit pumps&quot;</p>
              <p className="text-[#36E0C0]">done: true (0ms)</p>
            </div>
          </div>
        </motion.div>

        {/* Data synchronization */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45, delay: 0.08 }}
          className="flex min-w-0 flex-col justify-between rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:col-span-5"
        >
          <div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#35BFFF]">
              02 / DATA SYNCHRONIZATION
            </span>
            <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
              Gap-free cursors & idempotent retries
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2]">
              No trusted client clocks. The server increments integer record versions, serializes writes per
              scope via PostgreSQL row locks, and deduplicates retries by{' '}
              <code className="text-[#A2F5D8]">(project, opId)</code>.
            </p>
          </div>

          <div className="mt-6 space-y-2 rounded-lg border border-[#203750] bg-[#07111F] p-4 font-mono text-[11px]">
            <div className="flex items-center justify-between text-[#9BAFC2]">
              <span>POST /sync/push</span>
              <span className="text-[#36E0C0]">Idempotent UUIDv7</span>
            </div>
            <div className="h-px bg-[#203750]" />
            <div className="flex items-center justify-between text-[#9BAFC2]">
              <span>GET /sync/pull</span>
              <span className="text-[#35BFFF]">REPEATABLE READ</span>
            </div>
            <div className="h-px bg-[#203750]" />
            <div className="flex items-center justify-between text-[#9BAFC2]">
              <span>Cursor Checkpoint</span>
              <span className="text-[#A2F5D8]">Atomic CAS apply</span>
            </div>
          </div>
        </motion.div>
      </div>

      {/* Band 2: Conflict Handling + Developer Integration (Reversed asymmetric band) */}
      <div className="grid gap-8 lg:grid-cols-12">
        {/* Conflict handling */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45 }}
          className="min-w-0 rounded-xl border border-[#203750] bg-[#112238] p-5 sm:p-8 lg:col-span-5"
        >
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#36E0C0]">
            03 / CONFLICT HANDLING
          </span>
          <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
            Field-level merges instead of blind overwrites
          </h3>
          <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2]">
            The server tracks which version and device last modified each top-level field. Non-overlapping
            edits merge automatically; true same-field collisions follow per-entity policies:{' '}
            <code className="text-[#A2F5D8]">manual</code>,{' '}
            <code className="text-[#A2F5D8]">lastWriteWins</code>, or{' '}
            <code className="text-[#A2F5D8]">serverWins</code>.
          </p>

          <div className="mt-6 space-y-2 rounded-lg border border-[#203750] bg-[#07111F] p-4 font-mono text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-[#9BAFC2]">Device A → status: &quot;done&quot;</span>
              <span className="text-[#36E0C0]">Auto-merged</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9BAFC2]">Device B → notes: &quot;Checked&quot;</span>
              <span className="text-[#36E0C0]">Auto-merged</span>
            </div>
            <div className="flex items-center justify-between border-t border-[#203750] pt-2">
              <span className="text-amber-300">Same field (title)</span>
              <span className="text-[#35BFFF]">useConflicts()</span>
            </div>
          </div>
        </motion.div>

        {/* Developer-friendly integration */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45, delay: 0.08 }}
          className="flex min-w-0 flex-col justify-between rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:col-span-7"
        >
          <div>
            <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#35BFFF]">
              04 / DEVELOPER-FRIENDLY INTEGRATION
            </span>
            <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
              Typed client SDKs for React, Next.js, and React Native
            </h3>
            <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2] sm:text-base">
              Define your schema once with <code className="text-[#A2F5D8]">defineSchema()</code> and generate
              schema-checked React hooks via <code className="text-[#A2F5D8]">createOfflineSyncHooks</code>.
              Multi-tab Web Locks leadership, BroadcastChannel updates, and React StrictMode lifecycle
              queueing are built in.
            </p>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            {[
              { pkg: '@offline-sync/web', role: 'IndexedDB + Web Locks + BroadcastChannel' },
              { pkg: '@offline-sync/react', role: 'Provider, live queries, mutations & conflicts' },
              { pkg: '@offline-sync/sqlite', role: 'expo-sqlite, op-sqlite & node:sqlite WAL' },
            ].map((item) => (
              <div key={item.pkg} className="rounded-lg border border-[#203750] bg-[#07111F] p-3.5">
                <p className="font-mono text-xs font-semibold text-[#36E0C0]">{item.pkg}</p>
                <p className="mt-1 text-xs leading-relaxed text-[#9BAFC2]">{item.role}</p>
              </div>
            ))}
          </div>
        </motion.div>
      </div>

      {/* Band 3: Self-Hosted Infrastructure & Existing Tables + Control Over Infrastructure */}
      <div className="grid gap-8 lg:grid-cols-12">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45 }}
          className="min-w-0 rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:col-span-6"
        >
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#36E0C0]">
            05 / EXISTING POSTGRESQL TABLES
          </span>
          <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
            Sync directly into your existing application tables
          </h3>
          <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2]">
            Map entities straight onto existing PostgreSQL tables using{' '}
            <code className="text-[#A2F5D8]">offlinesync-server table-setup</code>. Change-tracking triggers
            keep backend SQL queries, Server Components, and offline mobile/web devices synchronized on the
            same tables.
          </p>
          <div className="mt-5 rounded-lg border border-[#203750] bg-[#07111F] p-4 font-mono text-[11.5px] text-[#A2F5D8]">
            Next.js Server SQL ⇄ public.items (Trigger) ⇄ /sync ⇄ IndexedDB
          </div>
        </motion.div>

        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, amount: 'some' }}
          transition={{ duration: 0.45, delay: 0.08 }}
          className="min-w-0 rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:col-span-6"
        >
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#35BFFF]">
            06 / INFRASTRUCTURE CONTROL
          </span>
          <h3 className="font-display mt-2 text-2xl font-bold text-[#F4F8FC]">
            Row-Level Security, JWT/OIDC auth & Operations Dashboard
          </h3>
          <p className="mt-3 text-sm leading-relaxed text-[#9BAFC2]">
            The reference server refuses superuser/BYPASSRLS roles at startup, validates JWKS/OIDC or custom
            session tokens, enforces per-device rate limits, and pairs with the self-hosted{' '}
            <code className="text-[#A2F5D8]">@offline-sync/dashboard</code>.
          </p>
          <ul className="mt-5 grid gap-2 text-xs text-[#F4F8FC] sm:grid-cols-2">
            {[
              'Device revocation & resync',
              'Hourly operation health charts',
              'Record privacy by default',
              'Crash-tested SQLite (SIGKILL)',
            ].map((bullet) => (
              <li key={bullet} className="flex items-center gap-2 font-mono text-[11px]">
                <CheckIcon className="h-3.5 w-3.5 shrink-0 text-[#36E0C0]" />
                <span>{bullet}</span>
              </li>
            ))}
          </ul>
        </motion.div>
      </div>
    </div>
  );
}
