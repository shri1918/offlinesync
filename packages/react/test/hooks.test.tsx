// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createOfflineSync,
  createMemoryDatabase,
  defineSchema,
  entity,
  httpTransport,
  memoryAdapter,
  type OfflineSync,
} from '@offline-sync/core';
import { MemoryServer, testPlatform } from '@offline-sync/testing';
import {
  OfflineSyncProvider,
  createOfflineSyncHooks,
  useConflicts,
  useOfflineReady,
  useOperations,
  useSyncStatus,
} from '@offline-sync/react';

interface Task {
  title: string;
  done: boolean;
}
const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<Task>({ indexes: ['done'] }) },
});
const { useOfflineQuery, useOfflineMutation, useOfflineRecord } = createOfflineSyncHooks<typeof schema>();

let seed = 1;
function makeClient(
  server: MemoryServer,
  opts: { online?: () => boolean; user?: string } = {},
): OfflineSync<typeof schema> {
  const database = createMemoryDatabase();
  return createOfflineSync({
    schema,
    storage: memoryAdapter({ database }),
    platform: testPlatform({ seed: seed++ }), // distinct seeds: distinct device ids
    transport: httpTransport({
      url: 'https://x.test/sync',
      project: 'test',
      fetch: (u, i) =>
        (opts.online?.() ?? true) ? server.fetch(u, i) : Promise.reject(new TypeError('offline')),
      getAuthToken: () => opts.user ?? 'u',
    }),
    scopes: ['ws:1'],
    options: { intervalMs: 0 },
  });
}

afterEach(cleanup);

function TaskList(): React.ReactNode {
  const { data, loading } = useOfflineQuery('tasks', { where: { done: false }, orderBy: { field: 'title' } });
  const { create, update } = useOfflineMutation('tasks');
  const status = useSyncStatus();
  const ready = useOfflineReady();
  const [n, setN] = useState(0);
  if (loading) return <p>loading</p>;
  return (
    <div>
      <p data-testid="ready">{String(ready)}</p>
      <p data-testid="pending">{status.pendingCount}</p>
      <ul>
        {data.map((t) => (
          <li key={t.id}>
            {t.title}
            <button onClick={() => void update(t.id, { done: true })}>done {t.title}</button>
          </li>
        ))}
      </ul>
      <button
        onClick={() => {
          setN(n + 1);
          void create({ title: `task ${n}`, done: false });
        }}
      >
        add
      </button>
    </div>
  );
}

describe('@offline-sync/react', () => {
  it('live queries follow local writes, sync status and remote changes (StrictMode)', async () => {
    const server = new MemoryServer();
    let online = false;
    const client = makeClient(server, { online: () => online });
    render(
      <StrictMode>
        <OfflineSyncProvider client={client}>
          <TaskList />
        </OfflineSyncProvider>
      </StrictMode>,
    );
    await screen.findByText('add');
    expect(screen.getByTestId('ready').textContent).toBe('true');
    act(() => screen.getByText('add').click());
    await screen.findByText('task 0');
    await waitFor(() => expect(screen.getByTestId('pending').textContent).toBe('1'));
    act(() => screen.getByText('done task 0').click());
    await waitFor(() => expect(screen.queryByText('task 0')).toBeNull());

    online = true;
    await act(async () => {
      await client.syncNow();
    });
    await waitFor(() => expect(screen.getByTestId('pending').textContent).toBe('0'));

    // A change made by another device arrives through pull and re-renders the list.
    const other = makeClient(server);
    await other.start();
    await other.collection('tasks').create({ title: 'remote', done: false });
    await other.syncNow();
    await act(async () => {
      await client.syncNow();
    });
    await screen.findByText('remote');
    await other.stop();
  });

  it('useOfflineRecord exposes sync metadata; useConflicts lists and resolves conflicts', async () => {
    const server = new MemoryServer({ entities: { tasks: { conflict: 'manual' } } });
    const a = makeClient(server);
    const b = makeClient(server);
    await b.start();
    let id = '';
    function View(): React.ReactNode {
      const rec = useOfflineRecord('tasks', id || null);
      const { data: conflicts, resolve } = useConflicts('tasks');
      return (
        <div>
          <p data-testid="title">{rec.data?.title ?? '-'}</p>
          <p data-testid="conflict">{String(rec.meta?.hasConflict ?? false)}</p>
          {conflicts.map((c) => (
            <button key={c.id} onClick={() => void resolve(c.id, { keep: 'local' })}>
              resolve {c.fields.join(',')}
            </button>
          ))}
        </div>
      );
    }
    await a.start();
    id = (await a.collection('tasks').create({ title: 'base', done: false })).id;
    await a.syncNow();
    await b.syncNow();
    render(
      <OfflineSyncProvider client={a} manageLifecycle={false}>
        <View />
      </OfflineSyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('title').textContent).toBe('base'));
    await b.collection('tasks').update(id, { title: 'from b' });
    await b.syncNow();
    await act(async () => {
      await a.collection('tasks').update(id, { title: 'from a' });
      await a.syncNow();
    });
    const button = await screen.findByText('resolve title');
    expect(screen.getByTestId('conflict').textContent).toBe('true');
    await act(async () => {
      button.click();
      await new Promise((r) => setTimeout(r, 10));
      await a.syncNow();
    });
    await waitFor(() => expect(screen.queryByText('resolve title')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('conflict').textContent).toBe('false'));
    await b.syncNow();
    expect((await b.collection('tasks').get(id))?.title).toBe('from a');
    await Promise.all([a.stop(), b.stop()]);
  });

  it('useOperations shows failed operations and can discard them', async () => {
    const server = new MemoryServer({
      validate: (_e, data) => (data['title'] === 'bad' ? 'title is bad' : null),
    });
    const client = makeClient(server);
    function Failed(): React.ReactNode {
      const { data, discard } = useOperations('failed');
      return (
        <ul>
          {data.map((op) => (
            <li key={op.opId}>
              failed {op.lastError?.code}
              <button onClick={() => void discard(op.opId)}>discard</button>
            </li>
          ))}
        </ul>
      );
    }
    render(
      <OfflineSyncProvider client={client}>
        <Failed />
      </OfflineSyncProvider>,
    );
    await waitFor(() => expect(client.status.get().phase).not.toBe('stopped'));
    await act(async () => {
      await client.collection('tasks').create({ title: 'bad', done: false });
      await client.syncNow();
    });
    await screen.findByText(/failed VALIDATION_FAILED/);
    await act(async () => {
      screen.getByText('discard').click();
      await new Promise((r) => setTimeout(r, 10));
    });
    await waitFor(() => expect(screen.queryByText(/failed/)).toBeNull());
  });

  it('re-subscribes when the query data or the filter function changes, not on every render', async () => {
    const server = new MemoryServer();
    const client = makeClient(server);
    let renders = 0;
    function Filtered({ min, filter }: { min: number; filter?: (t: Task) => boolean }): React.ReactNode {
      renders++;
      const { data } = useOfflineQuery('tasks', { where: { done: false }, ...(filter ? { filter } : {}) });
      return (
        <p data-testid="titles">
          {data
            .filter((t) => t.title.length >= min)
            .map((t) => t.title)
            .join(',')}
        </p>
      );
    }
    const startsWithA = (t: Task) => t.title.startsWith('a');
    const view = render(
      <OfflineSyncProvider client={client}>
        <Filtered min={0} />
      </OfflineSyncProvider>,
    );
    await waitFor(() => expect(client.status.get().phase).not.toBe('stopped'));
    await act(async () => {
      await client.collection('tasks').create({ title: 'apple', done: false });
      await client.collection('tasks').create({ title: 'banana', done: false });
    });
    await waitFor(() => expect(screen.getByTestId('titles').textContent).toBe('apple,banana'));
    const before = renders;
    view.rerender(
      <OfflineSyncProvider client={client}>
        <Filtered min={0} />
      </OfflineSyncProvider>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(renders - before).toBe(1); // a re-render with an equal inline query does not re-query
    view.rerender(
      <OfflineSyncProvider client={client}>
        <Filtered min={0} filter={startsWithA} />
      </OfflineSyncProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('titles').textContent).toBe('apple'));
    await client.stop();
  });

  it('hooks outside the provider fail loudly', () => {
    function Bad(): React.ReactNode {
      useSyncStatus();
      return null;
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs the error too
    try {
      expect(() => render(<Bad />)).toThrow(/OfflineSyncProvider/);
    } finally {
      spy.mockRestore();
    }
  });
});
