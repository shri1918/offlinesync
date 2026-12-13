/**
 * Comprehensive 10-scenario integration test suite verifying real SDK clients backed by on-disk
 * SQLite databases (`node:sqlite`) communicating over real HTTP (`node:http` + `httpTransport`)
 * with the Protocol v1 reference test server (`MemoryServer`).
 *
 * Explicitly verifies record IDs, server versions, `lastSyncedAt` timestamps, absence of duplicates,
 * server stop/restart resilience, authentication/scope isolation, 500-record pagination, and network faults.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OfflineSync } from '@offline-sync/core';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import type { Fault, FaultRequest } from '@offline-sync/testing';
import { MemoryServer, faultyFetch, manualClock, testPlatform } from '@offline-sync/testing';
import { sqliteAdapter } from '../src/adapter.js';
import { nodeSqliteDriver } from '../src/node.js';

interface Task {
  title: string;
  status: string;
  notes?: string;
  rank?: number;
}

const schema = defineSchema({
  version: 1,
  entities: {
    tasks: entity<Task>({ indexes: ['status'] }),
  },
});

interface HttpHarness {
  memory: MemoryServer;
  port: number;
  url: string;
  stopHttp(): Promise<void>;
  startHttp(): Promise<void>;
  destroy(): Promise<void>;
}

async function createHttpHarness(
  options?: ConstructorParameters<typeof MemoryServer>[0],
): Promise<HttpHarness> {
  const memory = new MemoryServer(options);
  let server: Server | null = null;
  let port = 0;

  const listen = (requestedPort: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const s = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === 'string') headers[k] = v;
          }
          void memory
            .fetch(`http://127.0.0.1${req.url ?? '/'}`, {
              method: req.method ?? 'GET',
              headers,
              ...(chunks.length ? { body: Buffer.concat(chunks).toString() } : {}),
            })
            .then(async (r) => {
              res.writeHead(r.status, Object.fromEntries(r.headers.entries()));
              res.end(await r.text());
            })
            .catch((err: unknown) => {
              res.statusCode = 500;
              res.end(String(err));
            });
        });
      });
      s.on('error', reject);
      s.listen(requestedPort, '127.0.0.1', () => {
        server = s;
        port = (s.address() as AddressInfo).port;
        resolve();
      });
    });

  await listen(0);

  return {
    memory,
    get port() {
      return port;
    },
    get url() {
      return `http://127.0.0.1:${port}/sync`;
    },
    stopHttp: () =>
      new Promise((resolve) => {
        if (!server) return resolve();
        const s = server;
        server = null;
        s.close(() => resolve());
      }),
    startHttp: () => listen(port),
    destroy: async () => {
      if (server) {
        await new Promise<void>((resolve) => {
          server!.close(() => resolve());
          server = null;
        });
      }
    },
  };
}

interface SqliteDevice {
  sync: OfflineSync<typeof schema>;
  dbPath: string;
  fault: (req: FaultRequest) => Fault | null;
  token: string;
  restart(): Promise<SqliteDevice>;
  stop(): Promise<void>;
}

const tempDirs: string[] = [];
let seedCounter = 100;

async function makeSqliteDevice(
  url: string,
  user: string,
  opts: {
    scope?: string;
    dbPath?: string;
    pushBatchSize?: number;
    pullPageSize?: number;
    requestTimeoutMs?: number;
    fault?: (req: FaultRequest) => Fault | null;
  } = {},
): Promise<SqliteDevice> {
  const dir = opts.dbPath ? undefined : mkdtempSync(join(tmpdir(), 'os-10s-'));
  if (dir) tempDirs.push(dir);
  const dbPath = opts.dbPath ?? join(dir!, `${user}.db`);

  const dev: SqliteDevice = {
    sync: undefined as unknown as OfflineSync<typeof schema>,
    dbPath,
    fault: opts.fault ?? (() => null),
    token: user,
    stop: async () => {
      await dev.sync.stop().catch(() => undefined);
    },
    restart: async () => {
      await dev.stop();
      return makeSqliteDevice(url, dev.token, { ...opts, dbPath });
    },
  };

  dev.sync = createOfflineSync({
    schema,
    storage: sqliteAdapter({ driver: nodeSqliteDriver(dbPath) }),
    platform: testPlatform({
      clock: manualClock(1_700_000_000_000),
      seed: ++seedCounter,
    }),
    transport: httpTransport({
      url,
      project: 'test',
      fetch: faultyFetch(
        (input, init) => globalThis.fetch(input, init),
        (req) => dev.fault(req),
      ),
      getAuthToken: () => dev.token,
      timeoutMs: opts.requestTimeoutMs ?? 10_000,
    }),
    scopes: [opts.scope ?? 'ws:1'],
    options: {
      intervalMs: 0,
      debounceMs: 60_000,
      pushBatchSize: opts.pushBatchSize ?? 100,
      pullPageSize: opts.pullPageSize ?? 100,
    },
    onListenerError: (err) => {
      throw err;
    },
  });

  await dev.sync.start();
  return dev;
}

const sortedIds = (docs: readonly { id: string }[]): string[] => docs.map((d) => d.id).sort();

describe('Mandatory 10 synchronization scenarios (SQLite + real HTTP)', () => {
  let harness: HttpHarness;

  beforeAll(async () => {
    harness = await createHttpHarness();
  });

  afterAll(async () => {
    await harness.destroy();
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('1. Online sync: create data on Client A and verify IDs, versions, and timestamps on Server and Client B', async () => {
    const scope = 'ws:online';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope });
    const b = await makeSqliteDevice(harness.url, 'bob', { scope });

    const created = await a.sync.collection('tasks').create({ title: 'Online Task', status: 'open' });
    const pushRes = await a.sync.syncNow();
    expect(pushRes.ok).toBe(true);
    expect(a.sync.status.get().lastSyncedAt).toBeTypeOf('number');

    const serverRec = harness.memory.record('tasks', created.id);
    expect(serverRec).toMatchObject({
      id: created.id,
      version: 1,
      deleted: false,
      data: { title: 'Online Task', status: 'open' },
    });

    const pullRes = await b.sync.syncNow();
    expect(pullRes.ok).toBe(true);
    expect(b.sync.status.get().lastSyncedAt).toBeTypeOf('number');

    const bWithMeta = await b.sync.collection('tasks').getWithMeta(created.id);
    expect(bWithMeta?.doc).toEqual({ id: created.id, title: 'Online Task', status: 'open' });
    expect(bWithMeta?.meta.version).toBe(1);

    await a.stop();
    await b.stop();
  });

  it('2 & 3. Offline create/update/delete and auto-sync on reconnect with exact data convergence', async () => {
    const scope = 'ws:offline-reconnect';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope });
    const b = await makeSqliteDevice(harness.url, 'bob', { scope });

    const seed = await a.sync.collection('tasks').create({ title: 'Seed', status: 'open' });
    await a.sync.syncNow();
    await b.sync.syncNow();

    // Disconnect internet on Client A
    a.fault = () => ({ type: 'offline' });
    const tKeep = await a.sync.collection('tasks').create({ title: 'Offline Keep', status: 'open' });
    const tEdit = await a.sync.collection('tasks').create({ title: 'Offline Draft', status: 'open' });
    await a.sync.collection('tasks').update(tEdit.id, { title: 'Offline Final', status: 'done' });
    await a.sync.collection('tasks').delete(seed.id);

    const failedSync = await a.sync.syncNow();
    expect(failedSync.ok).toBe(false);
    expect(a.sync.status.get().pendingCount).toBeGreaterThanOrEqual(3);
    expect(harness.memory.records(scope)).toHaveLength(1); // Server still only has seed

    // Local queries on Client A reflect create/update/delete immediately
    const localA = await a.sync.collection('tasks').find();
    expect(sortedIds(localA)).toEqual([tEdit.id, tKeep.id].sort());

    // Restore internet and sync
    a.fault = () => null;
    const reconnectRes = await a.sync.syncNow();
    expect(reconnectRes.ok).toBe(true);
    expect(a.sync.status.get().pendingCount).toBe(0);

    await b.sync.syncNow();
    const docsB = await b.sync.collection('tasks').find();
    expect(sortedIds(docsB)).toEqual([tEdit.id, tKeep.id].sort());
    expect(await b.sync.collection('tasks').get(seed.id)).toBeUndefined();
    expect(await b.sync.collection('tasks').get(tEdit.id)).toMatchObject({
      title: 'Offline Final',
      status: 'done',
    });
    expect(harness.memory.record('tasks', seed.id)).toMatchObject({ deleted: true, version: 2 });

    await a.stop();
    await b.stop();
  });

  it('4. Duplicate prevention: repeated reconnects and replayed HTTP pushes never duplicate records', async () => {
    const scope = 'ws:dedup';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope });
    const t = await a.sync.collection('tasks').create({ title: 'Idempotent', status: 'open' });

    // First push succeeds on server, response dropped before client receives it
    let droppedOnce = false;
    a.fault = (req) =>
      req.path.endsWith('/push') && !droppedOnce ? ((droppedOnce = true), { type: 'dropResponse' }) : null;
    expect((await a.sync.syncNow()).ok).toBe(false);
    expect(harness.memory.record('tasks', t.id)?.version).toBe(1);

    // Reconnect multiple times with duplicate HTTP deliveries
    a.fault = (req) => (req.path.endsWith('/push') ? { type: 'duplicate' } : null);
    expect((await a.sync.syncNow()).ok).toBe(true);
    a.fault = () => null;
    expect((await a.sync.syncNow()).ok).toBe(true);
    expect((await a.sync.syncNow()).ok).toBe(true);

    expect(harness.memory.records(scope)).toHaveLength(1);
    expect(harness.memory.record('tasks', t.id)?.version).toBe(1);
    expect(await a.sync.collection('tasks').count()).toBe(1);

    await a.stop();
  });

  it('5. Conflict handling: offline concurrent edits verify manual and lastWriteWins resolution', async () => {
    const scope = 'ws:conflicts';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope });
    const b = await makeSqliteDevice(harness.url, 'bob', { scope });

    const shared = await a.sync.collection('tasks').create({ title: 'Initial', status: 'open' });
    await a.sync.syncNow();
    await b.sync.syncNow();

    a.fault = b.fault = () => ({ type: 'offline' });
    await a.sync.collection('tasks').update(shared.id, { title: 'Alice Title' });
    // Separate non-overlapping update on `notes` + overlapping update on `title`
    await b.sync.collection('tasks').update(shared.id, { notes: 'B note' });
    await b.sync.collection('tasks').update(shared.id, { title: 'Bob Title' });

    a.fault = b.fault = () => null;
    await a.sync.syncNow();
    const resB = await b.sync.syncNow();
    expect(resB.conflicts).toBe(1);

    const [conflict] = await b.sync.conflicts.list();
    expect(conflict).toMatchObject({
      kind: 'update_update',
      fields: ['title'],
      remote: { title: 'Alice Title' },
    });

    await b.sync.conflicts.resolve(conflict!.id, { merge: { title: 'Merged Title' } });
    await b.sync.syncNow();
    await a.sync.syncNow();

    expect(harness.memory.record('tasks', shared.id)).toMatchObject({
      version: 4,
      data: { title: 'Merged Title', status: 'open', notes: 'B note' },
    });
    expect(await a.sync.collection('tasks').get(shared.id)).toEqual(
      await b.sync.collection('tasks').get(shared.id),
    );

    await a.stop();
    await b.stop();

    // Also verify explicit lastWriteWins strategy over real HTTP
    const lwwHarness = await createHttpHarness({
      entities: { tasks: { conflict: 'lastWriteWins' } },
    });
    const la = await makeSqliteDevice(lwwHarness.url, 'alice', { scope: 'ws:lww' });
    const lb = await makeSqliteDevice(lwwHarness.url, 'bob', { scope: 'ws:lww' });
    const lwwRec = await la.sync.collection('tasks').create({ title: 'Start', status: 'open' });
    await la.sync.syncNow();
    await lb.sync.syncNow();
    la.fault = lb.fault = () => ({ type: 'offline' });
    await la.sync.collection('tasks').update(lwwRec.id, { title: 'Alice LWW' });
    await lb.sync.collection('tasks').update(lwwRec.id, { title: 'Bob LWW' });
    la.fault = lb.fault = () => null;
    await la.sync.syncNow();
    await lb.sync.syncNow();
    await la.sync.syncNow();
    expect(lwwHarness.memory.record('tasks', lwwRec.id)?.data?.['title']).toBe('Bob LWW');
    expect(await la.sync.collection('tasks').get(lwwRec.id)).toMatchObject({ title: 'Bob LWW' });
    expect(lwwHarness.memory.conflicts()).toHaveLength(1);

    await la.stop();
    await lb.stop();
    await lwwHarness.destroy();
  });

  it('6. Server restart: stopping and restarting the HTTP sync server preserves pending changes and state', async () => {
    const scope = 'ws:server-restart';
    const restartHarness = await createHttpHarness();
    const a = await makeSqliteDevice(restartHarness.url, 'alice', { scope });
    const b = await makeSqliteDevice(restartHarness.url, 'bob', { scope });

    const rec = await a.sync.collection('tasks').create({ title: 'Before Restart', status: 'open' });
    await a.sync.syncNow();
    expect(restartHarness.memory.record('tasks', rec.id)?.version).toBe(1);

    // Stop the HTTP server completely
    await restartHarness.stopHttp();

    await a.sync.collection('tasks').update(rec.id, { title: 'Queued While Server Down', status: 'done' });
    const downRes = await a.sync.syncNow();
    expect(downRes.ok).toBe(false);
    expect(a.sync.status.get().pendingCount).toBe(1);

    // Restart client from disk AND restart HTTP server on the same port
    const aRestarted = await a.restart();
    await restartHarness.startHttp();

    const upRes = await aRestarted.sync.syncNow();
    expect(upRes.ok).toBe(true);
    expect(aRestarted.sync.status.get().pendingCount).toBe(0);
    expect(restartHarness.memory.record('tasks', rec.id)).toMatchObject({
      version: 2,
      data: { title: 'Queued While Server Down', status: 'done' },
    });

    await b.sync.syncNow();
    expect(await b.sync.collection('tasks').get(rec.id)).toMatchObject({
      title: 'Queued While Server Down',
      status: 'done',
    });

    await aRestarted.stop();
    await b.stop();
    await restartHarness.destroy();
  });

  it('7. Multiple clients: three independent SQLite devices synchronize and converge', async () => {
    const scope = 'ws:three-clients';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope });
    const b = await makeSqliteDevice(harness.url, 'bob', { scope });
    const c = await makeSqliteDevice(harness.url, 'carol', { scope });

    const ta = await a.sync.collection('tasks').create({ title: 'From A', status: 'open' });
    const tb = await b.sync.collection('tasks').create({ title: 'From B', status: 'open' });
    const tc = await c.sync.collection('tasks').create({ title: 'From C', status: 'done' });

    for (let i = 0; i < 2; i++) {
      await a.sync.syncNow();
      await b.sync.syncNow();
      await c.sync.syncNow();
    }

    const expected = [ta.id, tb.id, tc.id].sort();
    expect(sortedIds(await a.sync.collection('tasks').find())).toEqual(expected);
    expect(sortedIds(await b.sync.collection('tasks').find())).toEqual(expected);
    expect(sortedIds(await c.sync.collection('tasks').find())).toEqual(expected);

    await a.stop();
    await b.stop();
    await c.stop();
  });

  it('8. Authentication: unauthorized users cannot access or mutate protected scopes', async () => {
    const authHarness = await createHttpHarness({
      authenticate: (tok) => (tok === 'alice' || tok === 'rita' || tok === 'otto' ? tok : null),
      scopeAccess: (principal, scope) => {
        if (principal === 'alice') return 'readwrite';
        if (principal === 'rita' && scope === 'ws:shared') return 'read';
        return 'none';
      },
    });

    const alice = await makeSqliteDevice(authHarness.url, 'alice', { scope: 'ws:shared' });
    await alice.sync.collection('tasks').create({ title: 'Authorized Record', status: 'open' });
    expect((await alice.sync.syncNow()).ok).toBe(true);

    // Invalid token -> blocked without losing pending write
    const bad = await makeSqliteDevice(authHarness.url, 'invalid-token', { scope: 'ws:shared' });
    await bad.sync.collection('tasks').create({ title: 'Held Until Auth', status: 'open' });
    const badRes = await bad.sync.syncNow();
    expect(badRes.ok).toBe(false);
    expect(bad.sync.status.get().blockedReason).toBe('authRequired');
    expect(bad.sync.status.get().pendingCount).toBe(1);

    // Read-only user rita cannot push writes (rejected FORBIDDEN)
    const rita = await makeSqliteDevice(authHarness.url, 'rita', { scope: 'ws:shared' });
    await rita.sync.syncNow();
    expect(await rita.sync.collection('tasks').count()).toBe(1);
    await rita.sync.collection('tasks').create({ title: 'Unauthorized Write', status: 'open' });
    await rita.sync.syncNow();
    expect((await rita.sync.operations.list({ state: 'failed' }))[0]?.lastError?.code).toBe('FORBIDDEN');

    // Outsider otto gets 403 forbidden on pull
    const otto = await makeSqliteDevice(authHarness.url, 'otto', { scope: 'ws:shared' });
    await otto.sync.syncNow();
    expect(otto.sync.status.get().blockedReason).toBe('forbidden');
    expect(await otto.sync.collection('tasks').count()).toBe(0);

    await alice.stop();
    await bad.stop();
    await rita.stop();
    await otto.stop();
    await authHarness.destroy();
  });

  it('9. Large datasets: 500 records batch-push, paginate on pull, and preserve data integrity', async () => {
    const scope = 'ws:large-500';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope, pushBatchSize: 75 });
    const b = await makeSqliteDevice(harness.url, 'bob', { scope, pullPageSize: 50 });

    const createdIds: string[] = [];
    for (let i = 0; i < 500; i++) {
      const doc = await a.sync.collection('tasks').create({
        title: `Bulk item #${i}`,
        status: i % 2 === 0 ? 'open' : 'done',
        rank: i,
      });
      createdIds.push(doc.id);
    }

    const startMs = Date.now();
    const pushRes = await a.sync.syncNow();
    expect(pushRes.ok).toBe(true);
    expect(pushRes.pushed).toBe(500);
    expect(harness.memory.records(scope)).toHaveLength(500);

    const pullRes = await b.sync.syncNow();
    const elapsedMs = Date.now() - startMs;
    expect(pullRes.ok).toBe(true);
    expect(elapsedMs).toBeLessThan(15_000);

    const docsB = await b.sync.collection('tasks').find();
    expect(docsB).toHaveLength(500);
    expect(sortedIds(docsB)).toEqual([...createdIds].sort());
    expect(await b.sync.collection('tasks').count({ where: { status: 'done' } })).toBe(250);

    await a.stop();
    await b.stop();
  });

  it('10. Network failures: slow timeout, temporary 503 errors, and dropped responses recover cleanly', async () => {
    const scope = 'ws:network-faults';
    const a = await makeSqliteDevice(harness.url, 'alice', { scope, requestTimeoutMs: 60 });
    const t1 = await a.sync.collection('tasks').create({ title: 'Timeout Recovery', status: 'open' });

    // Slow network triggers timeout
    a.fault = () => ({ type: 'delay', ms: 160, inner: { type: 'pass' } });
    const timeoutRes = await a.sync.syncNow();
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.error?.code).toBe('TIMEOUT');

    // Temporary 503 server error
    a.fault = () => ({ type: 'status', status: 503, code: 'TEMPORARY_FAILURE', retryable: true });
    const err503 = await a.sync.syncNow();
    expect(err503.ok).toBe(false);
    expect(a.sync.status.get().pendingCount).toBe(1);

    // Network stabilizes
    a.fault = () => null;
    const okRes = await a.sync.syncNow();
    expect(okRes.ok).toBe(true);
    expect(harness.memory.record('tasks', t1.id)).toMatchObject({
      id: t1.id,
      version: 1,
      data: { title: 'Timeout Recovery', status: 'open' },
    });

    await a.stop();
  });
});
