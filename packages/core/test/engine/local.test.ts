import { describe, expect, it } from 'vitest';
import type { StandardSchemaV1 } from '@offlinesync/core';
import {
  NotStartedError,
  PendingChangesError,
  ReadOnlyFieldError,
  RecordExistsError,
  RecordNotFoundError,
  ScopeError,
  ValidationError,
  createMemoryDatabase,
  createOfflineSync,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
} from '@offlinesync/core';
import { MemoryServer, testPlatform } from '@offlinesync/testing';
import type { Task } from '../helpers.js';
import { makeDevice } from '../helpers.js';

const offline = () => {
  const d = makeDevice(new MemoryServer(), 'alice');
  return d.then((dev) => {
    dev.fault = () => ({ type: 'offline' });
    return dev;
  });
};

describe('local writes', () => {
  it('create/update/delete work offline and resolve with the local view', async () => {
    const d = await offline();
    const tasks = d.sync.collection('tasks');
    const t = await tasks.create({ title: 'a', status: 'open' });
    expect(t.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(await tasks.update(t.id, { status: 'done' })).toEqual({ id: t.id, title: 'a', status: 'done' });
    await tasks.delete(t.id);
    expect(await tasks.get(t.id)).toBeUndefined();
    const ops = await d.sync.operations.list();
    expect(ops.map((o) => o.kind)).toEqual(['create', 'update', 'delete']);
    expect(d.sync.status.get().pendingCount).toBe(3);
  });

  it('the write is durable when the promise resolves (survives an immediate crash)', async () => {
    const d = await offline();
    const t = await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    d.adapter.crashAtCall(1); // the very next storage call dies
    const d2 = await d.restart();
    expect(await d2.sync.collection('tasks').get(t.id)).toMatchObject({ title: 'x' });
    await d2.sync.syncNow(); // still offline: the op must survive the failed attempt too
    const ops = await d2.sync.operations.list();
    expect(ops).toHaveLength(1);
    expect(ops[0]?.state).toBe('retry');
  });

  it('a crash in the middle of a write leaves neither the record nor the op', async () => {
    const d = await offline();
    d.adapter.crashAtCall(3);
    await expect(d.sync.collection('tasks').create({ title: 'x', status: 'open' })).rejects.toThrow(/crash/i);
    const d2 = await d.restart();
    expect(await d2.sync.collection('tasks').find()).toEqual([]);
    expect(await d2.sync.operations.list()).toEqual([]);
  });

  it('rejects unknown ids, duplicate ids, empty patches and reserved fields', async () => {
    const d = await offline();
    const tasks = d.sync.collection('tasks');
    await expect(tasks.update('nope', { title: 'x' })).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(tasks.delete('nope')).rejects.toBeInstanceOf(RecordNotFoundError);
    const t = await tasks.create({ title: 'a', status: 'open' }, { id: 'fixed-id' });
    expect(t.id).toBe('fixed-id');
    await expect(tasks.create({ title: 'b', status: 'open' }, { id: 'fixed-id' })).rejects.toBeInstanceOf(
      RecordExistsError,
    );
    await expect(tasks.update(t.id, {})).rejects.toBeInstanceOf(ValidationError);
    await expect(tasks.update(t.id, { id: 'x' } as Partial<Task>)).rejects.toBeInstanceOf(ValidationError);
    await expect(
      tasks.create({ title: 'a', status: 'open', when: new Date() } as unknown as Task),
    ).rejects.toBeInstanceOf(ValidationError);
    await tasks.delete(t.id);
    await expect(tasks.update(t.id, { title: 'x' })).rejects.toBeInstanceOf(RecordNotFoundError);
    expect((await d.sync.operations.list()).length).toBe(2);
  });

  it('requires a scope when several are subscribed', async () => {
    const d = await makeDevice(new MemoryServer(), 'a', { scopes: ['ws:1', 'ws:2'] });
    const tasks = d.sync.collection('tasks');
    await expect(tasks.create({ title: 'a', status: 'open' })).rejects.toBeInstanceOf(ScopeError);
    await expect(tasks.create({ title: 'a', status: 'open' }, { scope: 'ws:9' })).rejects.toBeInstanceOf(
      ScopeError,
    );
    const t = await tasks.create({ title: 'a', status: 'open' }, { scope: 'ws:2' });
    expect((await tasks.getWithMeta(t.id))?.meta.scope).toBe('ws:2');
  });

  it('enforces read-only fields and Standard Schema validators', async () => {
    const validator: StandardSchemaV1 = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: (v) => {
          const t = v as { title?: unknown };
          return typeof t.title === 'string' && t.title.length > 0
            ? { value: v }
            : { issues: [{ message: 'title required', path: ['title'] }] };
        },
      },
    };
    const s = defineSchema({
      version: 1,
      entities: {
        tasks: entity<Task & { approvedBy?: string }>({
          validate: validator,
          readOnlyFields: ['approvedBy'],
        }),
      },
    });
    const d = await makeDevice(new MemoryServer(), 'a', { schema: s });
    const tasks = d.sync.collection('tasks');
    await expect(tasks.create({ title: 'x', status: 'open', approvedBy: 'me' })).rejects.toBeInstanceOf(
      ReadOnlyFieldError,
    );
    const err = await tasks.create({ title: '', status: 'open' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).issues).toEqual([{ path: 'title', message: 'title required' }]);
    const t = await tasks.create({ title: 'ok', status: 'open' });
    await expect(tasks.update(t.id, { title: '' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('throws NotStartedError before start()', async () => {
    const s = createOfflineSync({
      schema: defineSchema({ version: 1, entities: { tasks: entity<Task>() } }),
      storage: memoryAdapter(),
      transport: httpTransport({ url: 'https://x.test/sync', project: 'p' }),
      platform: testPlatform(),
      scopes: ['ws:1'],
    });
    await expect(s.collection('tasks').find()).rejects.toBeInstanceOf(NotStartedError);
  });

  it('keeps the same device id across restarts and refuses to reset with unsynced changes', async () => {
    const db = createMemoryDatabase();
    const d = await makeDevice(new MemoryServer(), 'a', { db });
    d.fault = () => ({ type: 'offline' });
    const id = d.sync.deviceId;
    await d.sync.collection('tasks').create({ title: 'x', status: 'open' });
    const d2 = await d.restart();
    expect(d2.sync.deviceId).toBe(id);
    await expect(d2.sync.resetLocalData()).rejects.toBeInstanceOf(PendingChangesError);
    await d2.sync.resetLocalData({ discardPending: true });
    expect(d2.sync.deviceId).not.toBe(id);
    expect(await d2.sync.collection('tasks').find()).toEqual([]);
  });
});

describe('queries', () => {
  it('filters with indexed and non-indexed conditions, sorts and paginates', async () => {
    const d = await offline();
    const tasks = d.sync.collection('tasks');
    const mk = (title: string, status: Task['status'], rank: number, projectId: string | null = null) =>
      tasks.create({ title, status, rank, projectId });
    await mk('a', 'open', 3, 'p1');
    await mk('b', 'done', 1, 'p1');
    await mk('c', 'open', 2, 'p2');
    await mk('d', 'open', 5);
    const titles = (docs: { title: string }[]) => docs.map((x) => x.title);

    expect(titles(await tasks.find({ where: { status: 'open' }, orderBy: { field: 'rank' } }))).toEqual([
      'c',
      'a',
      'd',
    ]);
    expect(
      titles(await tasks.find({ where: { projectId: { in: ['p1', 'p2'] } }, orderBy: { field: 'title' } })),
    ).toEqual(['a', 'b', 'c']);
    expect(
      titles(
        await tasks.find({
          where: { rank: { gte: 2, lt: 5 } },
          orderBy: { field: 'rank', direction: 'desc' },
        }),
      ),
    ).toEqual(['a', 'c']);
    expect(titles(await tasks.find({ where: { projectId: null } }))).toEqual(['d']);
    expect(
      titles(
        await tasks.find({ where: { title: { ne: 'a' } }, orderBy: { field: 'title' }, limit: 2, offset: 1 }),
      ),
    ).toEqual(['c', 'd']);
    expect(titles(await tasks.find({ filter: (t) => t.title > 'b', orderBy: { field: 'title' } }))).toEqual([
      'c',
      'd',
    ]);
    expect(await tasks.count({ where: { status: 'open' } })).toBe(3);
  });

  it('subscriptions emit current results and every change', async () => {
    const d = await offline();
    const tasks = d.sync.collection('tasks');
    const seen: string[][] = [];
    const off = tasks.subscribe({ where: { status: 'open' }, orderBy: { field: 'title' } }, (docs) =>
      seen.push(docs.map((x) => x.title)),
    );
    await new Promise((r) => setTimeout(r, 5));
    const t = await tasks.create({ title: 'a', status: 'open' });
    await tasks.create({ title: 'b', status: 'done' });
    await new Promise((r) => setTimeout(r, 5));
    await tasks.update(t.id, { status: 'done' });
    await new Promise((r) => setTimeout(r, 5));
    off();
    await tasks.create({ title: 'c', status: 'open' });
    await new Promise((r) => setTimeout(r, 5));
    expect(seen).toEqual([[], ['a'], []]);
  });
});
