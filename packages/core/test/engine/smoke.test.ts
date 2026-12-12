import { MemoryServer } from '@offline-sync/testing';
import { describe, expect, it } from 'vitest';
import { makeDevice } from '../helpers.js';

describe('smoke', () => {
  it('creates offline, syncs, and a second device receives the record', async () => {
    const server = new MemoryServer();
    const a = await makeDevice(server, 'alice');
    const b = await makeDevice(server, 'bob');
    const tasks = a.sync.collection('tasks');
    const t = await tasks.create({ title: 'Write docs', status: 'open' });
    expect(a.sync.status.get().pendingCount).toBe(1);
    const r = await a.sync.syncNow();
    expect(r.ok).toBe(true);
    expect(r.pushed).toBe(1);
    expect(server.record('tasks', t.id)?.data).toEqual({ title: 'Write docs', status: 'open' });
    await b.sync.syncNow();
    expect(await b.sync.collection('tasks').get(t.id)).toEqual({
      id: t.id,
      title: 'Write docs',
      status: 'open',
    });
    expect(a.sync.status.get().pendingCount).toBe(0);
  });
});
