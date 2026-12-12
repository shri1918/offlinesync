/**
 * The TypeScript SDK end to end against a REAL server (e.g. the Python reference server with PostgreSQL),
 * over real HTTP. Skipped unless OFFLINESYNC_SERVER_URL is set; see scripts/test-python-server.sh.
 *
 * Expects the dev configuration (server/python/dev/offlinesync.toml): users alice/bob (read+write on e2e:*),
 * rita (read-only on conf:*). Set OFFLINESYNC_ADMIN_TOKEN to also run the admin-driven scenarios.
 */
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MemoryDatabase, OfflineSync } from '@offline-sync/core';
import {
  createMemoryDatabase,
  createOfflineSync,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
} from '@offline-sync/core';
import type { CrashingAdapter, Fault, FaultRequest } from '@offline-sync/testing';
import { crashingAdapter, faultyFetch, manualClock, testPlatform } from '@offline-sync/testing';

const URL_ = process.env['OFFLINESYNC_SERVER_URL'];
const PROJECTS = (
  process.env['OFFLINESYNC_SERVER_PROJECTS'] ??
  process.env['OFFLINESYNC_SERVER_PROJECT'] ??
  'dev'
)
  .split(',')
  .map((p) => p.trim())
  .filter(Boolean);
/** Project of the describe block currently running (blocks in one file run one after another). */
let PROJECT = PROJECTS[0] ?? 'dev';
const ADMIN_TOKEN = process.env['OFFLINESYNC_ADMIN_TOKEN'];

interface Task {
  title: string;
  status?: string;
  notes?: string;
}
const schema = defineSchema({ version: 1, entities: { tasks: entity<Task>({ indexes: ['status'] }) } });

interface Dev {
  sync: OfflineSync<typeof schema>;
  db: MemoryDatabase;
  adapter: CrashingAdapter;
  fault: (r: FaultRequest) => Fault | null;
  token: string;
  restart(): Promise<Dev>;
  stop(): Promise<void>;
}

let n = 0;
const uniq = (p: string) => `${p}-${Date.now().toString(36)}-${(n++).toString(36)}`;

async function device(
  scope: string,
  user = 'alice',
  db = createMemoryDatabase(),
  init: Partial<Dev> = {},
): Promise<Dev> {
  const adapter = crashingAdapter(memoryAdapter({ database: db }));
  const d = { db, adapter, fault: init.fault ?? (() => null), token: init.token ?? user } as Dev;
  const sync = createOfflineSync({
    schema,
    storage: adapter,
    // Real start time and random seed: ids must be unique across runs against a persistent server.
    platform: testPlatform({
      clock: manualClock(Date.now()),
      seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
    }),
    transport: httpTransport({
      url: URL_!,
      project: PROJECT,
      fetch: faultyFetch(
        (i, r) => globalThis.fetch(i, r),
        (req) => d.fault(req),
      ),
      getAuthToken: () => d.token,
      timeoutMs: 10_000,
    }),
    scopes: [scope],
    options: { intervalMs: 0, debounceMs: 60_000, pullPageSize: 50 },
    onListenerError: (e) => {
      throw e;
    },
  });
  d.sync = sync;
  d.stop = async () => {
    await sync.stop().catch(() => undefined);
  };
  d.restart = async () => {
    await d.stop();
    return device(scope, user, db, { fault: d.fault, token: d.token });
  };
  await sync.start();
  return d;
}

async function admin(path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${URL_!.replace(/\/sync\/?$/, '')}/admin/v1${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  expect(res.status).toBe(200);
  return res.json();
}

const sorted = <T extends { id: string }>(docs: T[]): T[] => [...docs].sort((a, b) => (a.id < b.id ? -1 : 1));

for (const project of PROJECTS)
  describe.skipIf(!URL_)(`SDK end-to-end against ${URL_ ?? '(no server)'} (project ${project})`, () => {
    beforeAll(() => {
      PROJECT = project;
    });

    it('scenario 1: 100 records created offline upload once and reach another device', async () => {
      const scope = uniq('e2e:s1');
      const a = await device(scope);
      a.fault = () => ({ type: 'offline' });
      for (let i = 0; i < 100; i++)
        await a.sync.collection('tasks').create({ title: `t${i}`, status: i % 2 ? 'open' : 'done' });
      await a.sync.syncNow();
      expect(a.sync.status.get().pendingCount).toBe(100);
      a.fault = () => null;
      const r = await a.sync.syncNow();
      expect(r).toMatchObject({ ok: true, pushed: 100 });
      const b = await device(scope, 'bob');
      await b.sync.syncNow();
      expect(await b.sync.collection('tasks').count()).toBe(100);
      expect(await b.sync.collection('tasks').count({ where: { status: 'open' } })).toBe(50);
      await a.stop();
      await b.stop();
    });

    it('scenario 2: field merge across devices, conflict on the same field, resolution converges', async () => {
      const scope = uniq('e2e:s2');
      const a = await device(scope);
      const b = await device(scope, 'bob');
      const t = await a.sync.collection('tasks').create({ title: 'A', status: 'open' });
      await a.sync.syncNow();
      await b.sync.syncNow();
      await a.sync.collection('tasks').update(t.id, { title: 'A2' });
      await b.sync.collection('tasks').update(t.id, { status: 'done' });
      await a.sync.syncNow();
      await b.sync.syncNow();
      await a.sync.syncNow();
      expect(await a.sync.collection('tasks').get(t.id)).toMatchObject({
        id: t.id,
        title: 'A2',
        status: 'done',
      });

      await a.sync.collection('tasks').update(t.id, { title: 'from A' });
      await b.sync.collection('tasks').update(t.id, { title: 'from B' });
      await a.sync.syncNow();
      const rb = await b.sync.syncNow();
      expect(rb.conflicts).toBe(1);
      const [c] = await b.sync.conflicts.list();
      expect(c).toMatchObject({ kind: 'update_update', fields: ['title'], remote: { title: 'from A' } });
      await b.sync.conflicts.resolve(c!.id, { merge: { title: 'A+B' } });
      await b.sync.syncNow();
      await a.sync.syncNow();
      expect(await a.sync.collection('tasks').get(t.id)).toMatchObject({ title: 'A+B', status: 'done' });
      await a.stop();
      await b.stop();
    });

    it('scenarios 3 and 6: lost and duplicated responses never double-apply', async () => {
      const scope = uniq('e2e:s3');
      const a = await device(scope);
      const t = await a.sync.collection('tasks').create({ title: 'x' });
      let dropped = false;
      a.fault = (r) =>
        r.path.endsWith('/push') && !dropped ? ((dropped = true), { type: 'dropResponse' }) : null;
      expect((await a.sync.syncNow()).ok).toBe(false);
      a.fault = (r) => (r.path.endsWith('/push') ? { type: 'duplicate' } : null);
      expect((await a.sync.syncNow()).ok).toBe(true);
      await a.sync.collection('tasks').update(t.id, { status: 'done' });
      await a.sync.syncNow();
      expect((await a.sync.collection('tasks').getWithMeta(t.id))?.meta.version).toBe(2);
      await a.stop();
    });

    it('scenario 5: a crash after the server applied a push is recovered after restart', async () => {
      const scope = uniq('e2e:s5');
      let a = await device(scope);
      const t = await a.sync.collection('tasks').create({ title: 'x' });
      a.fault = (r) => {
        if (r.path.endsWith('/push')) a.adapter.crashAtCall(1);
        return null;
      };
      await a.sync.syncNow().catch(() => undefined);
      a.fault = () => null;
      a = await a.restart();
      await a.sync.syncNow();
      expect(a.sync.status.get().pendingCount).toBe(0);
      expect((await a.sync.collection('tasks').getWithMeta(t.id))?.meta.version).toBe(1);
      await a.stop();
    });

    it('scenario 7: invalid credentials block sync without losing changes', async () => {
      const scope = uniq('e2e:s7');
      const a = await device(scope);
      a.token = '';
      await a.sync.collection('tasks').create({ title: 'x' });
      const r = await a.sync.syncNow();
      expect(r.ok).toBe(false);
      expect(a.sync.status.get().blockedReason).toBe('authRequired');
      a.token = 'alice';
      expect((await a.sync.syncNow()).ok).toBe(true);
      expect(a.sync.status.get().pendingCount).toBe(0);
      await a.stop();
    });

    it('scenario 8: the server enforces scope permissions on the SDK', async () => {
      const reader = await device('conf:a', 'rita');
      await reader.sync.collection('tasks').create({ title: 'not allowed' });
      await reader.sync.syncNow();
      const [failed] = await reader.sync.operations.list({ state: 'failed' });
      expect(failed?.lastError?.code).toBe('FORBIDDEN');
      const outsider = await device(uniq('e2e:none'), 'otto');
      await outsider.sync.syncNow();
      expect(outsider.sync.status.get().blockedReason).toBe('forbidden');
      await reader.stop();
      await outsider.stop();
    });

    it.skipIf(!ADMIN_TOKEN)(
      'scenario 9: tombstone collection → 410 → resync converges; admin resync works',
      async () => {
        const scope = uniq('e2e:s9');
        const a = await device(scope);
        const b = await device(scope, 'bob');
        const keep = await a.sync.collection('tasks').create({ title: 'keep' });
        const gone = await a.sync.collection('tasks').create({ title: 'gone' });
        await a.sync.syncNow();
        await b.sync.syncNow();
        await a.sync.collection('tasks').delete(gone.id);
        await a.sync.syncNow();
        await admin(`/projects/${PROJECT}/maintenance/gc`, { tombstoneRetentionDays: 0 });
        await b.sync.syncNow();
        expect(sorted(await b.sync.collection('tasks').find()).map((x) => x.title)).toEqual(['keep']);
        // Admin-requested resync of a device.
        await admin(`/projects/${PROJECT}/devices/${b.sync.deviceId}/resync`, {});
        await b.sync.syncNow();
        expect((await b.sync.collection('tasks').find()).map((x) => x.id)).toEqual([keep.id]);
        await a.stop();
        await b.stop();
      },
    );

    it('random workloads on three devices with faults and crashes converge to the server state', async () => {
      type A =
        | { t: 'create'; d: number }
        | { t: 'update'; d: number; pick: number; field: 'title' | 'status' | 'notes'; v: string }
        | { t: 'delete'; d: number; pick: number }
        | { t: 'sync'; d: number; fault: 'none' | 'offline' | 'drop' | 'dup' | 'corrupt' }
        | { t: 'crash'; d: number; at: number };
      const dv = fc.integer({ min: 0, max: 2 });
      const action: fc.Arbitrary<A> = fc.oneof(
        fc.record({ t: fc.constant('create' as const), d: dv }),
        fc.record({
          t: fc.constant('update' as const),
          d: dv,
          pick: fc.nat(),
          field: fc.constantFrom('title' as const, 'status' as const, 'notes' as const),
          v: fc.constantFrom('a', 'b', 'c'),
        }),
        fc.record({ t: fc.constant('delete' as const), d: dv, pick: fc.nat() }),
        fc.record({
          t: fc.constant('sync' as const),
          d: dv,
          fault: fc.constantFrom(
            'none' as const,
            'offline' as const,
            'drop' as const,
            'dup' as const,
            'corrupt' as const,
          ),
        }),
        fc.record({ t: fc.constant('crash' as const), d: dv, at: fc.integer({ min: 1, max: 30 }) }),
      );
      await fc.assert(
        fc.asyncProperty(fc.array(action, { minLength: 5, maxLength: 30 }), async (actions) => {
          const scope = uniq('e2e:rand');
          const devs = [await device(scope), await device(scope, 'bob'), await device(scope)];
          const pick = async (d: Dev, i: number) => {
            const docs = await d.sync.collection('tasks').find();
            return docs.length ? docs[i % docs.length]!.id : undefined;
          };
          const ignoreMissing = (e: unknown) => {
            if ((e as { code?: string }).code !== 'RECORD_NOT_FOUND') throw e;
          };
          for (const a of actions) {
            const d = devs[a.d]!;
            d.fault = () => ({ type: 'offline' });
            if (a.t === 'create') await d.sync.collection('tasks').create({ title: 'n', status: 'open' });
            if (a.t === 'update') {
              const id = await pick(d, a.pick);
              if (id)
                await d.sync
                  .collection('tasks')
                  .update(id, { [a.field]: a.v })
                  .catch(ignoreMissing);
            }
            if (a.t === 'delete') {
              const id = await pick(d, a.pick);
              if (id) await d.sync.collection('tasks').delete(id).catch(ignoreMissing);
            }
            if (a.t === 'sync') {
              let first = true;
              const once = (f: Fault): Fault | null => (first ? ((first = false), f) : null);
              d.fault = {
                none: () => null,
                offline: () => ({ type: 'offline' }) as Fault,
                drop: () => once({ type: 'dropResponse' }),
                dup: () => ({ type: 'duplicate' }) as Fault,
                corrupt: () => once({ type: 'corrupt' }),
              }[a.fault];
              await d.sync.syncNow();
            }
            if (a.t === 'crash') {
              d.fault = () => null;
              d.adapter.crashAtCall(a.at);
              await d.sync.syncNow().catch(() => undefined);
              if (d.adapter.crashed) devs[a.d] = await d.restart();
              else d.adapter.crashAtCall(1_000_000);
            }
          }
          for (const d of devs) d.fault = () => null;
          for (let round = 0; round < 10; round++) {
            let work = false;
            for (const d of devs) {
              await d.sync.syncNow();
              for (const c of await d.sync.conflicts.list()) {
                await d.sync.conflicts.resolve(c.id, round % 2 ? { keep: 'remote' } : { keep: 'local' });
                work = true;
              }
              const s = d.sync.status.get();
              if (s.pendingCount + s.conflictCount + s.failedCount > 0) work = true;
            }
            if (!work) break;
          }
          for (const d of devs) await d.sync.syncNow();
          const fresh = await device(scope, 'bob');
          await fresh.sync.syncNow();
          const truth = sorted(await fresh.sync.collection('tasks').find());
          for (const d of devs) {
            const st = d.sync.status.get();
            if (st.pendingCount + st.conflictCount + st.failedCount > 0) {
              const detail = { status: st, ops: await d.sync.operations.list() };
              throw new Error(`device not settled: ${JSON.stringify(detail)}`);
            }
            expect(sorted(await d.sync.collection('tasks').find())).toEqual(truth);
          }
          for (const d of [...devs, fresh]) await d.stop();
        }),
        { numRuns: Number(process.env['OFFLINESYNC_E2E_RUNS'] ?? 15), endOnFailure: true },
      );
    }, 600_000);
  });
