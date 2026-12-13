import type { Metadata } from 'next';
import Link from 'next/link';
import { Footer } from '@/components/footer';
import { ArrowRightIcon, DatabaseIcon, LayersIcon, ShieldIcon } from '@/components/icons';
import { Navbar } from '@/components/navbar';
import { OG_IMAGE_PATH, SITE_URL } from '@/lib/seo';

export const metadata: Metadata = {
  title: 'System Architecture & Sync Protocol v1',
  description:
    'Explore OfflineSync’s 10 distributed-systems invariants: shadow + overlay local storage, PostgreSQL scope locks, idempotent UUIDv7 ops, and Protocol v1.',
  alternates: { canonical: '/architecture/' },
  openGraph: {
    title: 'System Architecture & Protocol v1 | OfflineSync',
    description:
      'Shadow + overlay local writes, gap-free PostgreSQL cursors, field-level conflict detection, and backend-independent Sync Protocol v1.',
    url: `${SITE_URL}/architecture/`,
    images: [{ url: OG_IMAGE_PATH, width: 1200, height: 900, alt: 'OfflineSync architecture' }],
  },
};

const principles = [
  {
    num: '01',
    title: 'Server-Assigned Versions, No Client Clocks',
    detail:
      'Every record carries an integer version incremented strictly by the server. Ordering and conflict detection never depend on unreliable device clocks.',
  },
  {
    num: '02',
    title: 'Sync Scopes = Replication + Authorization',
    detail:
      'A scope (e.g. workspace:42 or team:7) defines both what a device replicates and what the server verifies per request via JWT claims or custom authorizers.',
  },
  {
    num: '03',
    title: 'Gap-Free Cursors via PostgreSQL Scope Locks',
    detail:
      'Writes to a scope lock its scope row in sorted order, guaranteeing sequence allocation equals commit order so a pull cursor never skips a late commit.',
  },
  {
    num: '04',
    title: 'Latest-State Change Feed',
    detail:
      'Pull returns the latest state of every record with last_seq greater than the cursor, including tombstones — avoiding expensive replay of full server op logs.',
  },
  {
    num: '05',
    title: 'Shadow + Overlay on the Client',
    detail:
      'The SDK stores the last known server copy (shadow) separately from pending local operations. Visible data is shadow + pending ops replayed in order.',
  },
  {
    num: '06',
    title: 'Field-Level Conflict Detection',
    detail:
      'The server tracks version and device per top-level field. Non-overlapping edits merge automatically; overlapping edits trigger manual, lastWriteWins, or serverWins.',
  },
  {
    num: '07',
    title: 'Idempotent UUIDv7 Operations',
    detail:
      'Every mutation carries a client-generated UUIDv7 opId. The server stores results by (project, opId) so network retries never duplicate side effects.',
  },
  {
    num: '08',
    title: 'Transactional Local Writes',
    detail:
      'Record mutations and operation queue entries commit inside a single IndexedDB or SQLite transaction before the SDK promise resolves.',
  },
  {
    num: '09',
    title: 'Cursor-After-Apply Guarantee',
    detail:
      'Each pull page and its updated checkpoint cursor commit atomically in one local transaction guarded by compare-and-set on the previous cursor.',
  },
  {
    num: '10',
    title: 'Storage-Agnostic Core',
    detail:
      '@offline-sync/core relies solely on StorageAdapter and Platform interfaces. IndexedDB, SQLite, and in-memory adapters pass the identical conformance suite.',
  },
];

const endpoints = [
  {
    method: 'POST',
    path: '/sync/push',
    role: 'Apply batched idempotent ops with scope locks, field-level conflict checks, and JSON Schema validation.',
  },
  {
    method: 'GET',
    path: '/sync/pull',
    role: 'Fetch latest-state records and tombstones since opaque cursor under REPEATABLE READ isolation.',
  },
  {
    method: 'GET',
    path: '/sync/status',
    role: 'Return server health, schema version bounds (426 upgrade gate), and scope metadata.',
  },
  {
    method: 'GET/POST',
    path: '/admin/v1/*',
    role: 'Power @offline-sync/dashboard: hourly stats, device revocation, conflict dismissal, and audit logs.',
  },
];

export default function ArchitecturePage() {
  return (
    <div className="min-h-screen bg-[#07111F] text-[#F4F8FC]">
      <Navbar />

      <main className="mx-auto max-w-6xl px-4 py-14 sm:px-6 lg:px-8">
        <div className="grid items-center gap-8 rounded-xl border border-[#203750] bg-[#0B1728] p-5 sm:p-8 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <span className="inline-flex rounded border border-[#35BFFF]/40 bg-[#112238] px-3 py-1 font-mono text-xs font-semibold uppercase tracking-wider text-[#35BFFF]">
              System Architecture · Protocol v1
            </span>
            <h1 className="font-display mt-4 text-3xl font-bold tracking-tight text-[#F4F8FC] sm:text-4xl">
              How OfflineSync Guarantees Consistency Offline
            </h1>
            <p className="mt-3 text-base leading-relaxed text-[#9BAFC2]">
              Designed around 10 strict distributed-systems invariants: shadow + overlay local state, sorted
              PostgreSQL scope locks, idempotent UUIDv7 operations, and deterministic field-level merges.
            </p>
          </div>
          <div className="min-w-0 lg:col-span-5">
            <img
              src="/images/self-hosted-infra.jpg"
              alt="Self-hosted PostgreSQL and sync server architecture"
              className="h-auto w-full rounded-lg border border-[#203750] object-cover"
            />
          </div>
        </div>

        {/* 10 Architecture Principles */}
        <div className="mt-12 grid gap-5 md:grid-cols-2">
          {principles.map((p) => (
            <div key={p.num} className="rounded-xl border border-[#203750] bg-[#0B1728] p-5">
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-[#112238] font-mono text-xs font-bold text-[#36E0C0]">
                  {p.num}
                </span>
                <h2 className="font-display text-base font-bold text-[#F4F8FC]">{p.title}</h2>
              </div>
              <p className="mt-2.5 text-sm leading-relaxed text-[#9BAFC2]">{p.detail}</p>
            </div>
          ))}
        </div>

        {/* Protocol Endpoints */}
        <section className="mt-14 rounded-xl border border-[#203750] bg-[#0B1728] p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-md bg-[#112238] text-[#35BFFF]">
              <LayersIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-xl font-bold text-[#F4F8FC]">
                Public Sync Protocol v1 Surface
              </h2>
              <p className="text-xs text-[#9BAFC2]">
                Backend-independent HTTP+JSON contract verified by a black-box conformance suite.
              </p>
            </div>
          </div>

          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            {endpoints.map((ep) => (
              <div key={ep.path} className="rounded-lg border border-[#203750] bg-[#07111F] p-4">
                <div className="flex items-center gap-2">
                  <span className="rounded bg-[#36E0C0] px-2 py-0.5 font-mono text-[10px] font-bold text-[#07111F]">
                    {ep.method}
                  </span>
                  <span className="font-mono text-xs font-bold text-[#F4F8FC]">{ep.path}</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#9BAFC2]">{ep.role}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 grid gap-4 border-t border-[#203750] pt-6 sm:grid-cols-2">
            <div className="flex items-start gap-3">
              <ShieldIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#36E0C0]" />
              <div className="text-xs text-[#9BAFC2]">
                <p className="font-display font-bold text-[#F4F8FC]">Security & Tenant Isolation</p>
                <p className="mt-0.5">
                  Refuses PostgreSQL superuser/BYPASSRLS roles, blocks JWT alg:none confusion, enforces
                  per-device & per-user rate limits, and hides record values in the dashboard by default.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <DatabaseIcon className="mt-0.5 h-5 w-5 shrink-0 text-[#35BFFF]" />
              <div className="text-xs text-[#9BAFC2]">
                <p className="font-display font-bold text-[#F4F8FC]">Works With Existing PostgreSQL Tables</p>
                <p className="mt-0.5">
                  Map any entity to your existing PostgreSQL table via offlinesync-server table-setup with
                  automatic triggers and tombstone tracking.
                </p>
              </div>
            </div>
          </div>
        </section>

        <div className="mt-10 flex justify-center">
          <Link
            href="/docs/"
            className="inline-flex items-center gap-2 rounded-md bg-[#36E0C0] px-5 py-3 text-sm font-bold text-[#07111F] transition hover:bg-[#A2F5D8]"
          >
            <span>Go to Developer Quick Start</span>
            <ArrowRightIcon className="h-4 w-4" />
          </Link>
        </div>
      </main>

      <Footer />
    </div>
  );
}
