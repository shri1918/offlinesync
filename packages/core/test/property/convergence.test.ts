/**
 * Property-based test of the sync engine's integrity invariants (docs/architecture/09-testing-strategy.md).
 *
 * Random programs run three devices against the in-process protocol server: local writes, syncs under
 * random network faults (lost requests, lost responses, duplicates, server errors, corrupt bodies, failed
 * commits) and crashes at random storage calls followed by restarts. Invariants are checked during the run
 * and after a final fault-free phase in which all conflicts are resolved.
 *
 * Runs: OFFLINESYNC_PROPERTY_RUNS (default 40; CI nightly uses 300).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CursorRow, RecordRow } from '@offline-sync/core';
import { RecordNotFoundError } from '@offline-sync/core';
import type { Fault, FaultRequest } from '@offline-sync/testing';
import { MemoryServer } from '@offline-sync/testing';
import type { Device } from '../helpers.js';
import { makeDevice } from '../helpers.js';

type SyncFault =
  'none' | 'offline' | 'dropFirst' | 'duplicate' | 'error503First' | 'corruptFirst' | 'commitFailFirst';

type Action =
  | { t: 'create'; d: number; title: string }
  | { t: 'update'; d: number; pick: number; field: 'title' | 'status' | 'notes'; value: string }
  | { t: 'delete'; d: number; pick: number }
  | { t: 'sync'; d: number; fault: SyncFault }
  | { t: 'crashDuringSync'; d: number; at: number };

const device = fc.integer({ min: 0, max: 2 });
const action: fc.Arbitrary<Action> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      t: fc.constant('create' as const),
      d: device,
      title: fc.string({ maxLength: 4 }),
    }),
  },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('update' as const),
      d: device,
      pick: fc.nat(),
      field: fc.constantFrom('title' as const, 'status' as const, 'notes' as const),
      value: fc.constantFrom('a', 'b', 'c', 'open', 'done'),
    }),
  },
  { weight: 1, arbitrary: fc.record({ t: fc.constant('delete' as const), d: device, pick: fc.nat() }) },
  {
    weight: 4,
    arbitrary: fc.record({
      t: fc.constant('sync' as const),
      d: device,
      fault: fc.constantFrom<SyncFault>(
        'none',
        'none',
        'offline',
        'dropFirst',
        'duplicate',
        'error503First',
        'corruptFirst',
        'commitFailFirst',
      ),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('crashDuringSync' as const),
      d: device,
      at: fc.integer({ min: 1, max: 40 }),
    }),
  },
);

function faultFor(kind: SyncFault, server: MemoryServer): (req: FaultRequest) => Fault | null {
  let first = true;
  const once = (f: Fault): Fault | null => {
    if (!first) return null;
    first = false;
    return f;
  };
  switch (kind) {
    case 'none':
      return () => null;
    case 'offline':
      return () => ({ type: 'offline' });
    case 'dropFirst':
      return () => once({ type: 'dropResponse' });
    case 'duplicate':
      return () => ({ type: 'duplicate' });
    case 'error503First':
      return () => once({ type: 'status', status: 503, code: 'UNAVAILABLE' });
    case 'corruptFirst':
      return () => once({ type: 'corrupt' });
    case 'commitFailFirst': {
      let armed = true;
      server.faults.failCommit = () => {
        const r = armed;
        armed = false;
        return r;
      };
      return () => null;
    }
  }
}

async function rows<T>(d: Device, store: 'records' | 'cursors' | 'operations'): Promise<T[]> {
  return (await d.adapter.transaction('readonly', [store], (tx) => tx.query(store))) as T[];
}

function cursorSeq(c: CursorRow | undefined): number {
  if (!c?.cursor) return 0;
  const b64 = c.cursor.replace(/-/g, '+').replace(/_/g, '/');
  return Number((JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as { s: string }).s);
}

/** I3: every server change at or below the device's cursor is reflected in its shadow. */
async function checkCursorSafety(server: MemoryServer, d: Device): Promise<void> {
  const cursor = (await rows<CursorRow>(d, 'cursors')).find((c) => c.scope === 'ws:1');
  if (!cursor || cursor.resync) return;
  const seq = cursorSeq(cursor);
  const local = new Map((await rows<RecordRow>(d, 'records')).map((r) => [`${r.entity}/${r.id}`, r]));
  for (const rec of server.records('ws:1')) {
    if (rec.lastSeq > seq) continue;
    const row = local.get(`${rec.entity}/${rec.id}`);
    if (!row?.server || row.server.deleted) {
      // Knowing a record is deleted is enough; after a resync its exact tombstone version is unknown.
      expect(rec.deleted, `device ${d.name} misses ${rec.id} at/below its cursor`).toBe(true);
      continue;
    }
    expect(row.server.version, `stale shadow for ${rec.id} on ${d.name}`).toBeGreaterThanOrEqual(rec.version);
  }
}

/** I2: each record's version equals the number of state-changing ops applied to it (no double effects). */
function checkAtMostOnce(server: MemoryServer): void {
  const changed = new Map<string, number>();
  for (const op of server.operations()) {
    if (op.changed)
      changed.set(`${op.entity}/${op.recordId}`, (changed.get(`${op.entity}/${op.recordId}`) ?? 0) + 1);
  }
  for (const rec of server.records()) {
    expect(rec.version, `version of ${rec.id}`).toBe(changed.get(`${rec.entity}/${rec.id}`) ?? 0);
  }
}

function notFoundOk(e: unknown): void {
  if (!(e instanceof RecordNotFoundError)) throw e;
}

async function runProgram(
  serverOptions: ConstructorParameters<typeof MemoryServer>[0],
  actions: Action[],
  seed: number,
): Promise<void> {
  const server = new MemoryServer(serverOptions);
  const devices: Device[] = [];
  for (const name of ['d0', 'd1', 'd2'])
    devices.push(await makeDevice(server, name, { seed: seed + devices.length }));
  /** Ops each device must still hold (none are pruned or discarded in this test). */
  const expectedOps = [0, 0, 0];
  const opCount = async (d: Device) => (await rows(d, 'operations')).length;

  const pickRecord = async (d: Device, pick: number): Promise<string | undefined> => {
    const docs = await d.sync.collection('tasks').find();
    return docs.length ? docs[pick % docs.length]?.id : undefined;
  };

  for (const a of actions) {
    let d = devices[a.d]!;
    d.fault = () => ({ type: 'offline' }); // writes never trigger network by themselves in the test clock
    const before = await opCount(d);
    switch (a.t) {
      case 'create':
        await d.sync.collection('tasks').create({ title: a.title, status: 'open' });
        break;
      case 'update': {
        const id = await pickRecord(d, a.pick);
        // A background sync may delete the record between find() and update(): a legitimate race.
        if (id)
          await d.sync
            .collection('tasks')
            .update(id, { [a.field]: a.value })
            .catch(notFoundOk);
        break;
      }
      case 'delete': {
        const id = await pickRecord(d, a.pick);
        if (id) await d.sync.collection('tasks').delete(id).catch(notFoundOk);
        break;
      }
      case 'sync':
        d.fault = faultFor(a.fault, server);
        await d.sync.syncNow();
        server.faults.failCommit = () => false;
        break;
      case 'crashDuringSync':
        d.fault = () => null;
        d.adapter.crashAtCall(a.at);
        await d.sync.syncNow().catch(() => undefined);
        if (d.adapter.crashed) {
          d = devices[a.d] = await d.restart();
        } else {
          d.adapter.crashAtCall(1_000_000); // disarm
        }
        break;
    }
    if (a.t === 'create' || a.t === 'update' || a.t === 'delete') {
      const delta = (await opCount(d)) - before;
      expect([0, 1], 'a local write adds exactly one op, or none if it was rejected').toContain(delta);
      if (a.t === 'create') expect(delta).toBe(1);
      expectedOps[a.d]! += delta;
    }
    // I1 (continuous): ops are never lost, whatever happened.
    expect(await opCount(d), `ops on ${d.name}`).toBe(expectedOps[a.d]);
    checkAtMostOnce(server);
    if (a.t === 'sync' && a.fault === 'none') await checkCursorSafety(server, d);
  }

  // Quiescence: no faults; sync and resolve conflicts until nothing is left to do.
  for (const d of devices) d.fault = () => null;
  let rng = seed;
  for (let round = 0; round < 12; round++) {
    let work = false;
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i]!;
      await d.sync.syncNow();
      for (const c of await d.sync.conflicts.list()) {
        rng = (rng * 1103515245 + 12345) >>> 0;
        const choice = rng % 3;
        const before = await opCount(d);
        await d.sync.conflicts.resolve(
          c.id,
          choice === 0
            ? { keep: 'local' }
            : choice === 1
              ? { keep: 'remote' }
              : { merge: { notes: `merged-${c.id}` } },
        );
        expectedOps[i]! += (await opCount(d)) - before;
        work = true;
      }
      const s = d.sync.status.get();
      if (s.pendingCount + s.conflictCount + s.failedCount > 0) work = true;
    }
    if (!work) break;
  }
  for (const d of devices) await d.sync.syncNow();

  // Final invariants.
  checkAtMostOnce(server);
  const serverDocs = server
    .records('ws:1')
    .filter((r) => !r.deleted)
    .map((r) => ({ id: r.id, ...r.data }))
    .sort((x, y) => (x.id < y.id ? -1 : 1));
  const applied = new Map(server.operations().map((o) => [o.opId, o]));
  for (let i = 0; i < devices.length; i++) {
    const d = devices[i]!;
    expect(d.sync.status.get(), `${d.name} settled`).toMatchObject({
      pendingCount: 0,
      conflictCount: 0,
      failedCount: 0,
    });
    // I1: every op is held, and every acknowledged non-superseded op was applied on the server exactly once.
    const ops = await rows<{ opId: string; state: string; outcome: string | null }>(d, 'operations');
    expect(ops.length).toBe(expectedOps[i]);
    for (const op of ops) {
      expect(op.state, `op ${op.opId} on ${d.name}`).toBe('acknowledged');
      if (op.outcome !== 'superseded') {
        expect(['applied', 'merged']).toContain(applied.get(op.opId)?.result.status);
      }
    }
    // I4: convergence.
    const docs = (await d.sync.collection('tasks').find()).sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(docs, `${d.name} converged to the server state`).toEqual(serverDocs);
    await checkCursorSafety(server, d);
  }
  for (const d of devices) await d.stop();
}

const RUNS = Number(process.env['OFFLINESYNC_PROPERTY_RUNS'] ?? 40);

describe.each([
  ['manual conflict resolution (default)', {}],
  ['lastWriteWins', { entities: { tasks: { conflict: 'lastWriteWins' as const }, projects: {} } }],
  [
    'serverWins + deleteWins',
    {
      entities: {
        tasks: { conflict: 'serverWins' as const, onDeleteUpdate: 'deleteWins' as const },
        projects: {},
      },
    },
  ],
])('property: integrity under faults, crashes and concurrent edits — %s', (_name, serverOptions) => {
  it('never loses or duplicates writes, never advances cursors past unapplied changes, and converges', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(action, { minLength: 5, maxLength: 60 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (actions, seed) => runProgram(serverOptions, actions, seed),
      ),
      {
        numRuns: RUNS,
        endOnFailure: true,
        ...(process.env['FC_SEED']
          ? { seed: Number(process.env['FC_SEED']), path: process.env['FC_PATH'] ?? '' }
          : {}),
      },
    );
  }, 600_000);
});
