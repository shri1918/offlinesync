/**
 * The critical scenarios of the project brief (§16), at engine level: real SDK + real HTTP transport,
 * against the in-process protocol server, with injected network faults and simulated crashes.
 * Server-side scenarios (real PostgreSQL, real tenant isolation) are covered again in Phase 3.
 */
import { describe, expect, it } from 'vitest';
import type { Collection } from '@offline-sync/core';
import { defineSchema, entity } from '@offline-sync/core';
import { MemoryServer } from '@offline-sync/testing';
import type { Device } from '../helpers.js';
import { makeDevice, syncAll } from '../helpers.js';

const pending = (d: Device) => d.sync.status.get().pendingCount;

describe('1. create 100 records offline, then reconnect', () => {
  it('uploads each record exactly once, in batches', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice', { pushBatchSize: 30 });
    a.fault = () => ({ type: 'offline' });
    const tasks = a.sync.collection('tasks');
    const ids: string[] = [];
    for (let i = 0; i < 100; i++)
      ids.push((await tasks.create({ title: `t${i}`, status: 'open', rank: i })).id);
    await a.sync.syncNow();
    expect(server.records()).toHaveLength(0);
    expect(pending(a)).toBe(100);

    a.fault = () => null;
    const r = await a.sync.syncNow();
    expect(r.ok).toBe(true);
    expect(r.pushed).toBe(100);
    expect(pending(a)).toBe(0);
    expect(server.records('ws:1')).toHaveLength(100);
    expect(server.records().every((rec) => rec.version === 1)).toBe(true);
    expect(server.requests.push).toBeGreaterThanOrEqual(4); // 30+30+30+10

    const b = await makeDevice(server, 'bob', { pullPageSize: 7 });
    await b.sync.syncNow();
    expect((await b.sync.collection('tasks').find()).map((t) => t.id).sort()).toEqual([...ids].sort());
  });

  it('splits batches when the server says the payload is too large', async () => {
    const server = new MemoryServer({ maxPushOperations: 8 });
    const a = await makeDevice(server, 'alice', { pushBatchSize: 50 });
    a.fault = () => ({ type: 'offline' });
    for (let i = 0; i < 20; i++) await a.sync.collection('tasks').create({ title: `t${i}`, status: 'open' });
    a.fault = () => null;
    const r = await a.sync.syncNow();
    expect(r.ok).toBe(true);
    expect(server.records()).toHaveLength(20);
  });
});

describe('2. the same record updated on two devices', () => {
  async function twoDevices(entities?: ConstructorParameters<typeof MemoryServer>[0]) {
    const server = new MemoryServer(entities);
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const t = await a.sync.collection('tasks').create({ title: 'A', status: 'open' });
    await syncAll([a, b]);
    a.fault = b.fault = () => ({ type: 'offline' });
    return { server, a, b, id: t.id };
  }

  it('merges changes to different fields (title on A, status on B)', async () => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: 'A2' });
    await b.sync.collection('tasks').update(id, { status: 'done' });
    a.fault = b.fault = () => null;
    await syncAll([a, b]);
    expect(server.record('tasks', id)?.data).toEqual({ title: 'A2', status: 'done' });
    for (const d of [a, b])
      expect(await d.sync.collection('tasks').get(id)).toEqual({ id, title: 'A2', status: 'done' });
    expect(server.conflicts()).toHaveLength(0);
  });

  it('reports a conflict when both change the same field, keeping the local intent visible', async () => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: 'from A' });
    await b.sync.collection('tasks').update(id, { title: 'from B', notes: 'n' });
    a.fault = b.fault = () => null;
    await a.sync.syncNow();
    const r = await b.sync.syncNow();
    expect(r.conflicts).toBe(1);
    expect(b.sync.status.get().conflictCount).toBe(1);
    const [c] = await b.sync.conflicts.list();
    expect(c).toMatchObject({
      kind: 'update_update',
      fields: ['title'],
      base: { title: 'A', status: 'open' },
      local: { title: 'from B', notes: 'n' },
      remote: { title: 'from A', status: 'open' },
      remoteVersion: 2,
    });
    expect(b.events.conflict).toHaveLength(1);
    // Local view still shows B's edit; server keeps A's.
    expect(await b.sync.collection('tasks').get(id)).toMatchObject({ title: 'from B' });
    expect(server.record('tasks', id)?.data?.['title']).toBe('from A');
    expect((await b.sync.collection('tasks').getWithMeta(id))?.meta.hasConflict).toBe(true);
  });

  it.each([
    ['keep local', { keep: 'local' } as const, 'from B'],
    ['keep remote', { keep: 'remote' } as const, 'from A'],
    ['merge', { merge: { title: 'A + B' } }, 'A + B'],
  ])('resolves a conflict: %s', async (_n, resolution, expected) => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: 'from A' });
    await b.sync.collection('tasks').update(id, { title: 'from B' });
    a.fault = b.fault = () => null;
    await syncAll([a, b], 1);
    const [c] = await b.sync.conflicts.list();
    await b.sync.conflicts.resolve(c!.id, resolution);
    expect(await b.sync.collection('tasks').get(id)).toMatchObject({ title: expected });
    await syncAll([b, a]);
    expect(server.record('tasks', id)?.data?.['title']).toBe(expected);
    expect(await a.sync.collection('tasks').get(id)).toMatchObject({ title: expected });
    expect(b.sync.status.get()).toMatchObject({ conflictCount: 0, pendingCount: 0 });
  });

  it('later edits held behind a conflict are sent after resolution without a second conflict', async () => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: 'from A' });
    await b.sync.collection('tasks').update(id, { title: 'from B' });
    await b.sync.collection('tasks').update(id, { status: 'done' });
    a.fault = b.fault = () => null;
    await syncAll([a, b], 1);
    const held = await b.sync.operations.list({ state: ['pending', 'retry'] });
    expect(held).toHaveLength(1);
    expect(held[0]?.blockedBy).not.toBeNull();
    const [c] = await b.sync.conflicts.list();
    await b.sync.conflicts.resolve(c!.id, { keep: 'remote' });
    await syncAll([b, a]);
    expect(server.record('tasks', id)?.data).toEqual({ title: 'from A', status: 'done' });
    expect(server.conflicts()).toHaveLength(1);
  });

  it('delete versus update: the update is reported, then can resurrect the record', async () => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').delete(id);
    await b.sync.collection('tasks').update(id, { status: 'done' });
    a.fault = b.fault = () => null;
    await a.sync.syncNow();
    await b.sync.syncNow();
    const [c] = await b.sync.conflicts.list();
    expect(c?.kind).toBe('delete_update');
    expect(c?.remote).toBeNull();
    // The user's edit is still visible on B, flagged as deleted remotely.
    const withMeta = await b.sync.collection('tasks').getWithMeta(id);
    expect(withMeta?.doc).toMatchObject({ status: 'done' });
    expect(withMeta?.meta.remoteDeleted).toBe(true);
    await b.sync.conflicts.resolve(c!.id, { keep: 'local' });
    await syncAll([b, a]);
    expect(server.record('tasks', id)).toMatchObject({
      deleted: false,
      data: { title: 'A', status: 'done' },
    });
    expect(await a.sync.collection('tasks').get(id)).toMatchObject({ title: 'A', status: 'done' });
  });

  it('update versus delete: keeping the remote update cancels the local delete', async () => {
    const { server, a, b, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: 'edited' });
    await b.sync.collection('tasks').delete(id);
    a.fault = b.fault = () => null;
    await syncAll([a, b], 1);
    const [c] = await b.sync.conflicts.list();
    expect(c?.kind).toBe('update_delete');
    expect(await b.sync.collection('tasks').get(id)).toBeUndefined(); // local intent visible
    await b.sync.conflicts.resolve(c!.id, { keep: 'remote' });
    expect(await b.sync.collection('tasks').get(id)).toMatchObject({ title: 'edited' });
    await syncAll([b]);
    expect(server.record('tasks', id)?.deleted).toBe(false);
  });

  it('lastWriteWins (explicitly selected) applies the later push and keeps the loser in the conflict log', async () => {
    const { server, a, b, id } = await twoDevices({
      entities: { tasks: { conflict: 'lastWriteWins' }, projects: {} },
    });
    await a.sync.collection('tasks').update(id, { title: 'from A' });
    await b.sync.collection('tasks').update(id, { title: 'from B' });
    a.fault = b.fault = () => null;
    await syncAll([a, b]);
    expect(server.record('tasks', id)?.data?.['title']).toBe('from B');
    expect(await a.sync.collection('tasks').get(id)).toMatchObject({ title: 'from B' });
    const [logged] = server.conflicts();
    expect(logged).toMatchObject({
      status: 'auto_resolved',
      serverValues: { title: 'from A' },
      incoming: { title: 'from B' },
    });
    expect(b.sync.status.get().conflictCount).toBe(0);
  });

  it('a device never conflicts with its own unacknowledged earlier writes', async () => {
    const { server, a, id } = await twoDevices();
    await a.sync.collection('tasks').update(id, { title: '1' });
    await a.sync.collection('tasks').update(id, { title: '2' });
    await a.sync.collection('tasks').update(id, { title: '3' });
    a.fault = () => null;
    await a.sync.syncNow();
    expect(server.record('tasks', id)).toMatchObject({ version: 4, data: { title: '3' } });
    expect(server.conflicts()).toHaveLength(0);
  });
});

describe('3. disconnect during push', () => {
  it('the response is lost after the server applied the batch; the retry is deduplicated', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await a.sync.collection('tasks').update(t.id, { status: 'done' });
    let dropped = false;
    a.fault = (req) =>
      req.path.endsWith('/push') && !dropped ? ((dropped = true), { type: 'dropResponse' }) : null;
    const first = await a.sync.syncNow();
    expect(first.ok).toBe(false);
    expect(server.record('tasks', t.id)?.version).toBe(2); // applied although the client did not hear back
    expect(pending(a)).toBe(2);
    const second = await a.sync.syncNow();
    expect(second.ok).toBe(true);
    expect(server.record('tasks', t.id)).toMatchObject({ version: 2, data: { title: 'x', status: 'done' } });
    expect(server.operations().filter((o) => o.changed)).toHaveLength(2);
    expect(pending(a)).toBe(0);
  });

  it('a change acknowledged by a replayed result stays visible until the pull brings it', async () => {
    // Found by the SQLite kill -9 test: the device showed its stale server copy between the duplicate
    // acknowledgement and the next pull, and the app wrote over the user's change from that stale view.
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await a.sync.syncNow();
    await a.sync.collection('tasks').update(t.id, { status: 'done' });
    let pushes = 0;
    a.fault = (req) => {
      if (req.path.endsWith('/push') && ++pushes === 1) return { type: 'dropResponse' };
      if (req.path.endsWith('/pull')) return { type: 'offline' };
      return null;
    };
    await a.sync.syncNow(); // applied on the server, response lost
    await a.sync.syncNow(); // resent: the server replays its result; the pull then fails
    expect(server.record('tasks', t.id)?.version).toBe(2);
    expect(pending(a)).toBe(0);
    expect((await a.sync.collection('tasks').get(t.id))?.status).toBe('done');
    // The next pull catches the shadow up; the view is unchanged and nothing is replayed twice.
    a.fault = () => null;
    expect((await a.sync.syncNow()).ok).toBe(true);
    expect((await a.sync.collection('tasks').getWithMeta(t.id))?.meta.version).toBe(2);
    expect((await a.sync.collection('tasks').get(t.id))?.status).toBe('done');
  });

  it('an acknowledged create whose record is gone on the server does not come back', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const t = await a.sync.collection('tasks').create({ title: 'short-lived', status: 'open' });
    let pushes = 0;
    a.fault = (req) => (req.path.endsWith('/push') && ++pushes === 1 ? { type: 'dropResponse' } : null);
    await a.sync.syncNow(); // created on the server, response lost
    await b.sync.syncNow();
    await b.sync.collection('tasks').delete(t.id);
    await b.sync.syncNow();
    server.collectTombstones('ws:1'); // the tombstone is gone too: only a resync can tell
    a.fault = (req) => (req.path.endsWith('/pull') ? { type: 'offline' } : null);
    await a.sync.syncNow(); // duplicate ack; the record stays visible meanwhile
    expect(await a.sync.collection('tasks').get(t.id)).toBeDefined();
    a.fault = () => null;
    await a.sync.syncNow();
    expect(await a.sync.collection('tasks').get(t.id)).toBeUndefined();
  });

  it('field names like __proto__ and constructor are ordinary fields everywhere', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const evil = JSON.parse(
      '{"title":"t","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}',
    ) as Record<string, unknown>;
    const t = await a.sync.collection('tasks').create(evil as never);
    await a.sync.collection('tasks').update(t.id, JSON.parse('{"__proto__":{"polluted":"again"}}') as never);
    await a.sync.syncNow();
    await b.sync.syncNow();
    for (const d of [a, b]) {
      const doc = (await d.sync.collection('tasks').get(t.id)) as Record<string, unknown>;
      expect(Object.getPrototypeOf(doc)).toBe(Object.prototype);
      expect(Object.hasOwn(doc, '__proto__')).toBe(true);
      expect(JSON.stringify(doc)).toContain('"__proto__":{"polluted":"again"}');
    }
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('a commit failure on the server applies nothing and is retried', async () => {
    const server = new MemoryServer();
    let fail = true;
    server.faults.failCommit = () => fail;
    const a = await makeDevice(server, 'alice');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    expect((await a.sync.syncNow()).ok).toBe(false);
    expect(server.records()).toHaveLength(0);
    fail = false;
    expect((await a.sync.syncNow()).ok).toBe(true);
    expect(server.record('tasks', t.id)?.version).toBe(1);
  });

  it('a crash after the server applied but before the ack was stored is recovered by idempotency', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    // Crash at the first storage call after the push response arrives (inside the ack transaction).
    a.fault = (req) => {
      if (req.path.endsWith('/push')) a.adapter.crashAtCall(1);
      return null;
    };
    await a.sync.syncNow().catch(() => undefined);
    expect(server.record('tasks', t.id)?.version).toBe(1);
    a.fault = () => null;
    const a2 = await a.restart();
    await a2.sync.syncNow();
    expect(server.record('tasks', t.id)?.version).toBe(1);
    expect(server.operations().find((o) => o.recordId === t.id)?.changed).toBe(true);
    expect(pending(a2)).toBe(0);
  });

  it('times out hung requests and retries later', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice', { requestTimeoutMs: 50 });
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    a.fault = (req) => (req.path.endsWith('/push') ? { type: 'hang' } : null);
    const r = await a.sync.syncNow();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('TIMEOUT');
    expect(a.sync.status.get().connection).toBe('offline');
    a.fault = () => null;
    expect((await a.sync.syncNow()).ok).toBe(true);
    expect(server.record('tasks', t.id)?.version).toBe(1);
  });
});

describe('4. disconnect during pull', () => {
  it('a failed page does not advance the cursor; the next pull completes the download', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    for (let i = 0; i < 25; i++) await a.sync.collection('tasks').create({ title: `t${i}`, status: 'open' });
    await a.sync.syncNow();

    let pulls = 0;
    const b = await makeDevice(server, 'bob', {
      pullPageSize: 10,
      fault: (req) => (req.path.endsWith('/pull') && ++pulls === 2 ? { type: 'dropResponse' } : null),
    });
    await b.sync.syncNow();
    expect(await b.sync.collection('tasks').count()).toBe(25);
    expect(pulls).toBeGreaterThanOrEqual(4);
  });

  it('a crash while applying a pull page loses the page and its cursor together', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    for (let i = 0; i < 12; i++) await a.sync.collection('tasks').create({ title: `t${i}`, status: 'open' });
    await a.sync.syncNow();
    const b = await makeDevice(server, 'bob', { pullPageSize: 5, fault: () => ({ type: 'offline' }) });
    let crashed = false;
    b.fault = (req) => {
      if (req.path.endsWith('/pull') && !crashed) {
        crashed = true;
        b.adapter.crashAtCall(4); // inside the page transaction
      }
      return null;
    };
    await b.sync.syncNow().catch(() => undefined);
    const b2 = await b.restart();
    await b2.sync.syncNow();
    expect(await b2.sync.collection('tasks').count()).toBe(12);
  });

  it('corrupt responses (e.g. a captive portal) are retried, not applied', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await a.sync.syncNow();
    const b = await makeDevice(server, 'bob', { fault: () => ({ type: 'corrupt' }) });
    const r = await b.sync.syncNow();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('PROTOCOL');
    b.fault = () => null;
    await b.sync.syncNow();
    expect(await b.sync.collection('tasks').count()).toBe(1);
  });
});

describe('5. restart with pending operations', () => {
  it('ops written offline survive restarts and are sent afterwards', async () => {
    const server = new MemoryServer();
    let d = await makeDevice(server, 'alice', { fault: () => ({ type: 'offline' }) });
    const t = await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await d.sync.collection('tasks').update(t.id, { status: 'done' });
    for (let i = 0; i < 3; i++) d = await d.restart();
    expect(pending(d)).toBe(2);
    d.fault = () => null;
    await d.sync.syncNow();
    expect(server.record('tasks', t.id)?.data).toEqual({ title: 'x', status: 'done' });
  });

  it('in-flight ops of a killed run are reclaimed (exclusive platforms at startup)', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'alice');
    const t = await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    d.fault = (req) => {
      if (req.path.endsWith('/push')) d.adapter.crashAtCall(1);
      return { type: 'offline' };
    };
    await d.sync.syncNow().catch(() => undefined);
    const d2 = await d.restart();
    d2.fault = () => null;
    await d2.sync.syncNow();
    expect(server.record('tasks', t.id)?.version).toBe(1);
  });

  it('on shared storage, a live lease is respected and an expired one is taken over', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice', { exclusive: false });
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    a.fault = (req) => {
      if (req.path.endsWith('/push')) a.adapter.crashAtCall(1);
      return { type: 'offline' };
    };
    await a.sync.syncNow().catch(() => undefined);
    const a2 = await a.restart();
    a2.fault = () => null;
    await a2.sync.syncNow();
    if (!a2.adapter.capabilities.sharedAcrossContexts) {
      // Storage no other context can open (SQLite): the lease can only be a dead run's, so it is
      // reclaimed at startup and the op is sent at once.
      expect(server.record('tasks', t.id)?.version).toBe(1);
      return;
    }
    expect(server.records()).toHaveLength(0); // lease still valid: another tab might be sending it
    await a2.clock.advance(61_000); // lease = 2 × request timeout (30 s)
    await a2.sync.syncNow();
    expect(server.record('tasks', t.id)?.version).toBe(1);
  });
});

describe('6. the same operation sent twice', () => {
  it('a duplicated request has a single effect and both responses agree', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    a.fault = (req) => (req.path.endsWith('/push') ? { type: 'duplicate' } : null);
    await a.sync.syncNow();
    await a.sync.collection('tasks').update(t.id, { rank: 1 });
    await a.sync.syncNow();
    expect(server.record('tasks', t.id)?.version).toBe(2);
    expect(server.operations()).toHaveLength(2);
    expect(pending(a)).toBe(0);
  });
});

describe('7. authentication expires during sync', () => {
  it('refreshes the token once and continues', async () => {
    const valid = new Set(['fresh']);
    const server = new MemoryServer({ authenticate: (tok) => (tok && valid.has(tok) ? 'alice' : null) });
    let refreshes = 0;
    const d = await makeDevice(server, 'alice', {
      token: 'stale',
      refreshAuth: () => {
        refreshes++;
        d.token = 'fresh';
      },
    });
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    const r = await d.sync.syncNow();
    expect(r.ok).toBe(true);
    expect(refreshes).toBeGreaterThanOrEqual(1);
    expect(server.records()).toHaveLength(1);
  });

  it('keeps ops and reports authRequired when the refresh does not help', async () => {
    const server = new MemoryServer({ authenticate: (tok) => (tok === 'good' ? 'alice' : null) });
    const d = await makeDevice(server, 'alice', { token: 'bad' });
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    const r = await d.sync.syncNow();
    expect(r.ok).toBe(false);
    expect(d.sync.status.get().blockedReason).toBe('authRequired');
    expect(d.events.authRequired?.length).toBeGreaterThan(0);
    expect((await d.sync.operations.list({ state: 'pending' })).length).toBe(1);
    d.token = 'good';
    expect((await d.sync.syncNow()).ok).toBe(true);
    expect(d.sync.status.get().blockedReason).toBeNull();
    expect(server.records()).toHaveLength(1);
  });
});

describe('8. tenant isolation (client side of the contract)', () => {
  it('a write to a scope the user cannot write fails permanently and is not applied', async () => {
    const server = new MemoryServer({
      scopeAccess: (p, s) => (s === 'ws:1' ? 'readwrite' : p === 'alice' ? 'read' : 'none'),
    });
    const d = await makeDevice(server, 'alice', { scopes: ['ws:1', 'ws:2'] });
    const t = await d.sync.collection('tasks').create({ title: 'x', status: 'open' }, { scope: 'ws:2' });
    await d.sync.syncNow();
    const [failed] = await d.sync.operations.list({ state: 'failed' });
    expect(failed?.lastError?.code).toBe('FORBIDDEN');
    expect(d.events.operationFailed).toHaveLength(1);
    expect(await d.sync.collection('tasks').get(t.id)).toBeUndefined(); // failed create is not shown
    expect(server.records()).toHaveLength(0);
    await d.sync.operations.discard(failed!.opId);
    expect(d.sync.status.get().failedCount).toBe(0);
  });

  it('losing read access removes the scope locally but keeps unsynced work', async () => {
    let access: 'readwrite' | 'none' = 'readwrite';
    const server = new MemoryServer({ scopeAccess: () => access });
    const a = await makeDevice(server, 'alice');
    await a.sync.collection('tasks').create({ title: 'synced', status: 'open' });
    await a.sync.syncNow();
    access = 'none';
    a.fault = () => ({ type: 'offline' });
    const local = await a.sync.collection('tasks').create({ title: 'unsynced', status: 'open' });
    a.fault = (req) => (req.path.endsWith('/push') ? { type: 'offline' } : null);
    await a.sync.syncNow();
    // push failed (offline) → pull skipped; now let push through (it will be rejected) and pull (403)
    a.fault = () => null;
    await a.sync.syncNow();
    expect(a.events.scopeAccessLost?.[0]).toMatchObject({ scope: 'ws:1', removedRecords: 1 });
    const remaining = await a.sync.collection('tasks').find();
    expect(remaining).toEqual([]); // the unsynced create was rejected (FORBIDDEN) and is now a failed op
    expect((await a.sync.operations.list({ state: 'failed' }))[0]?.recordId).toBe(local.id);
  });
});

describe('9. deletion and tombstones', () => {
  it('deletes replicate as tombstones', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const t = await a.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await syncAll([a, b]);
    await b.sync.collection('tasks').delete(t.id);
    await syncAll([b, a]);
    expect(server.record('tasks', t.id)).toMatchObject({ deleted: true, data: null, version: 2 });
    expect(await a.sync.collection('tasks').get(t.id)).toBeUndefined();
    const c = await makeDevice(server, 'carol');
    await c.sync.syncNow();
    expect(await c.sync.collection('tasks').count()).toBe(0);
    expect(server.lastSeq('ws:1')).toBe(2); // the tombstone was in the feed but skipped on first sync
  });

  it('after tombstone collection, stale devices get 410 and resync to the correct state', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const keep = await a.sync.collection('tasks').create({ title: 'keep', status: 'open' });
    const gone = await a.sync.collection('tasks').create({ title: 'gone', status: 'open' });
    await syncAll([a, b]);
    b.fault = () => ({ type: 'offline' });
    const offlineEdit = await b.sync.collection('tasks').update(keep.id, { notes: 'b was offline' });
    await a.sync.collection('tasks').delete(gone.id);
    await a.sync.collection('tasks').create({ title: 'new', status: 'open' });
    await a.sync.syncNow();
    server.collectTombstones('ws:1');
    b.fault = () => null;
    await b.sync.syncNow();
    expect(b.events.resyncRequired).toEqual([{ scope: 'ws:1' }]);
    const titles = (await b.sync.collection('tasks').find({ orderBy: { field: 'title' } })).map(
      (x) => x.title,
    );
    expect(titles).toEqual(['keep', 'new']);
    expect(server.record('tasks', keep.id)?.data?.['notes']).toBe(offlineEdit.notes);
  });
});

describe('10. schema migration with pending operations', () => {
  it('migrates records and unsynced op payloads together; ops push in the new shape', async () => {
    interface V1 {
      title: string;
      done: boolean;
    }
    interface V2 {
      title: string;
      status: 'open' | 'done';
    }
    const v1 = defineSchema({ version: 1, entities: { tasks: entity<V1>() } });
    const v2 = defineSchema({
      version: 2,
      entities: { tasks: entity<V2>({ indexes: ['status'] }) },
      migrations: {
        2: (m) => {
          const convert = (d: Record<string, unknown>) => {
            if (!('done' in d)) return d;
            const { done, ...rest } = d;
            return { ...rest, status: done ? 'done' : 'open' };
          };
          m.records('tasks').update((d) => convert(d) as typeof d);
          m.operations('tasks').updatePayload((p) => convert(p) as typeof p);
        },
      },
    });
    const server = new MemoryServer();
    const d1 = await makeDevice(server, 'alice', { schema: v1 });
    const synced = await d1.sync.collection('tasks').create({ title: 'synced', done: true });
    await d1.sync.syncNow();
    d1.fault = () => ({ type: 'offline' });
    const offline = await d1.sync.collection('tasks').create({ title: 'offline', done: false });
    await d1.sync.collection('tasks').update(synced.id, { done: false });

    const d2 = await d1.restart({ schema: v2 });
    // The device helper is typed with the schema it was created with; the app now runs v2.
    const tasks = d2.sync.collection('tasks') as unknown as Collection<V2>;
    expect(await tasks.get(offline.id)).toEqual({ id: offline.id, title: 'offline', status: 'open' });
    expect(await tasks.get(synced.id)).toEqual({ id: synced.id, title: 'synced', status: 'open' });
    expect((await tasks.find({ where: { status: 'open' } })).length).toBe(2); // new index is populated
    d2.fault = () => null;
    await d2.sync.syncNow();
    expect(server.record('tasks', offline.id)?.data).toEqual({ title: 'offline', status: 'open' });
    expect(server.record('tasks', synced.id)?.data?.['status']).toBe('open');
  });

  it('refuses to open data written by a newer schema version', async () => {
    const server = new MemoryServer();
    const v2 = defineSchema({ version: 2, entities: { tasks: entity<{ t: string }>() } });
    const v1 = defineSchema({ version: 1, entities: { tasks: entity<{ t: string }>() } });
    const d = await makeDevice(server, 'a', { schema: v2 });
    await expect(d.restart({ schema: v1 })).rejects.toMatchObject({ code: 'SCHEMA_DOWNGRADE' });
  });

  it('holds ops (never drops them) while the server requires a newer client schema', async () => {
    const server = new MemoryServer({ minClientSchemaVersion: 2 });
    const d = await makeDevice(server, 'a');
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await d.sync.syncNow();
    expect(d.sync.status.get().blockedReason).toBe('upgradeRequired');
    expect(d.events.upgradeRequired?.[0]?.reason).toBe('schema');
    expect(pending(d)).toBe(1);
  });
});

describe('retry behaviour', () => {
  it('respects Retry-After and recovers when the server is back', async () => {
    const server = new MemoryServer();
    const d = await makeDevice(server, 'a');
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    d.fault = () => ({ type: 'status', status: 429, code: 'RATE_LIMITED', retryAfterSeconds: 120 });
    await d.sync.syncNow();
    const [op] = await d.sync.operations.list();
    expect(op?.state).toBe('retry');
    expect(d.sync.status.get().phase).toBe('backoff');
    d.fault = () => null;
    expect((await d.sync.syncNow()).ok).toBe(true); // manual sync skips the backoff wait
  });

  it('device clocks have no influence on ordering or conflicts', async () => {
    const server = new MemoryServer();
    const past = await makeDevice(server, 'past', { clockOffsetMs: -86_400_000 });
    const future = await makeDevice(server, 'future', { clockOffsetMs: 86_400_000 });
    const t = await future.sync.collection('tasks').create({ title: 'x', status: 'open' });
    await syncAll([future, past]);
    await future.sync.collection('tasks').update(t.id, { title: 'future' });
    await future.sync.syncNow();
    await past.sync.syncNow();
    await past.sync.collection('tasks').update(t.id, { title: 'past (later in real order)' });
    await syncAll([past, future]);
    expect(server.record('tasks', t.id)?.data?.['title']).toBe('past (later in real order)');
    expect(await future.sync.collection('tasks').get(t.id)).toMatchObject({
      title: 'past (later in real order)',
    });
  });
});
