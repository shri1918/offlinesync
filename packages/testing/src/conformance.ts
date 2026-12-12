import type { OperationRow, RecordRow, StorageAdapter, StorageLayout } from '@offline-sync/core';
import { buildLayout, defineSchema, entity } from '@offline-sync/core';

/** Minimal test-runner surface, so the suite works with Vitest, Jest, node:test or Mocha. */
export interface TestApi {
  describe(name: string, fn: () => void): void;
  it(name: string, fn: () => Promise<void>): void;
}

export interface AdapterUnderTest {
  adapter: StorageAdapter;
  /** A new adapter instance over the same persisted data (simulates an app restart). */
  reopen(): Promise<StorageAdapter>;
  dispose?(): Promise<void>;
}

class AssertionError extends Error {}
function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new AssertionError(message);
}
function eq(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${message}\n  expected: ${e}\n  actual:   ${a}`);
}
async function rejects(p: Promise<unknown>, message: string): Promise<void> {
  try {
    await p;
  } catch {
    return;
  }
  throw new AssertionError(message);
}

const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<{ title: string; rank: number }>({ indexes: ['title', 'rank'] }) },
});
export const CONFORMANCE_LAYOUT: StorageLayout = buildLayout(schema);

function rec(id: string, extra: Partial<RecordRow> = {}): RecordRow {
  return {
    scope: 's',
    entity: 'tasks',
    id,
    server: null,
    local: { title: `t-${id}` },
    localDeleted: 0,
    remoteDeleted: 0,
    pendingOps: 0,
    failedOps: 0,
    hasConflict: 0,
    resyncGen: null,
    updatedAt: 0,
    ...extra,
  };
}

function op(opId: string, localSeq: number, state: OperationRow['state']): OperationRow {
  return {
    opId,
    localSeq,
    scope: 's',
    entity: 'tasks',
    recordId: 'r',
    kind: 'update',
    baseVersion: 0,
    payload: { title: 'x' },
    schemaVersion: 1,
    state,
    attempts: 0,
    nextAttemptAt: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    lastError: null,
    result: null,
    outcome: null,
    createdAt: 0,
    ackedAt: null,
  };
}

/**
 * The StorageAdapter contract (see StorageAdapter in @offline-sync/core). Every adapter shipped by the
 * project must pass this suite, in every environment it supports.
 */
export function storageAdapterConformance(
  name: string,
  create: () => Promise<AdapterUnderTest>,
  t: TestApi,
): void {
  const withAdapter = (fn: (a: AdapterUnderTest) => Promise<void>) => async () => {
    const a = await create();
    await a.adapter.open(CONFORMANCE_LAYOUT);
    try {
      await fn(a);
    } finally {
      await a.adapter.close();
      await a.dispose?.();
    }
  };

  t.describe(`StorageAdapter conformance: ${name}`, () => {
    t.it(
      'put then get returns an equal copy; mutating it does not change storage',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['records'], (tx) => tx.put('records', rec('a')));
        const row = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.get('records', ['s', 'tasks', 'a']),
        );
        assert(row, 'row should exist');
        eq(row.local, { title: 't-a' }, 'data round-trips');
        row.local = { title: 'mutated' };
        const again = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.get('records', ['s', 'tasks', 'a']),
        );
        eq(again?.local, { title: 't-a' }, 'stored row is not affected by mutating a returned row');
      }),
    );

    t.it(
      'a transaction that throws writes nothing',
      withAdapter(async ({ adapter }) => {
        await rejects(
          adapter.transaction('readwrite', ['records', 'meta'], async (tx) => {
            await tx.put('records', rec('a'));
            await tx.put('meta', { key: 'k', value: 1 });
            throw new Error('boom');
          }),
          'transaction should reject',
        );
        const [row, meta] = await adapter.transaction('readonly', ['records', 'meta'], async (tx) => [
          await tx.get('records', ['s', 'tasks', 'a']),
          await tx.get('meta', 'k'),
        ]);
        assert(row === undefined && meta === undefined, 'nothing from the failed transaction is visible');
      }),
    );

    t.it(
      'writes are visible to later reads in the same transaction',
      withAdapter(async ({ adapter }) => {
        const n = await adapter.transaction('readwrite', ['records'], async (tx) => {
          await tx.put('records', rec('a'));
          await tx.put('records', rec('b'));
          await tx.delete('records', ['s', 'tasks', 'a']);
          return (await tx.query('records')).map((r) => r.id);
        });
        eq(n, ['b'], 'read-your-writes inside a transaction');
      }),
    );

    t.it(
      'concurrent readwrite transactions are serialized (no lost updates)',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['meta'], (tx) =>
          tx.put('meta', { key: 'counter', value: 0 }),
        );
        const inc = () =>
          adapter.transaction('readwrite', ['meta'], async (tx) => {
            const row = await tx.get('meta', 'counter');
            await tx.put('meta', { key: 'counter', value: (row?.value as number) + 1 });
          });
        await Promise.all(Array.from({ length: 20 }, inc));
        const v = await adapter.transaction('readonly', ['meta'], (tx) => tx.get('meta', 'counter'));
        eq(v?.value, 20, 'all increments applied');
      }),
    );

    t.it(
      'readers never observe uncommitted writes',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['meta'], (tx) => tx.put('meta', { key: 'x', value: 'old' }));
        let committed = false;
        const writer = adapter
          .transaction('readwrite', ['meta'], async (tx) => {
            await tx.put('meta', { key: 'x', value: 'new' });
            for (let i = 0; i < 5; i++) await tx.get('meta', 'x');
          })
          .then(() => {
            committed = true;
          });
        const seen = await adapter.transaction('readonly', ['meta'], (tx) => tx.get('meta', 'x'));
        const committedWhenRead = committed;
        await writer;
        assert(
          seen?.value === 'old' || (seen?.value === 'new' && committedWhenRead),
          'reader sees the old value, or the new one only after the writer committed',
        );
      }),
    );

    t.it(
      'prefix, range, direction, limit and count on indexes',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['records'], async (tx) => {
          for (const [id, title, rank] of [
            ['a', 'x', 3],
            ['b', 'y', 1],
            ['c', 'x', 2],
            ['d', 'z', 5],
          ] as const) {
            await tx.put('records', rec(id, { local: { title, rank }, idx_title: title, idx_rank: rank }));
          }
        });
        const ids = (rows: RecordRow[]) => rows.map((r) => r.id);
        const byX = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.query('records', { index: 'f:title', prefix: ['tasks', 'x'] }),
        );
        eq(ids(byX), ['a', 'c'], 'prefix on compound index, ordered by remaining key parts');
        const ranks = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.query('records', { index: 'f:rank', range: { lower: ['tasks', 2], upper: ['tasks', 3, []] } }),
        );
        eq(ids(ranks), ['c', 'a'], 'range on compound index');
        const desc = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.query('records', { index: 'f:rank', prefix: ['tasks'], direction: 'desc', limit: 2 }),
        );
        eq(ids(desc), ['d', 'a'], 'descending with limit');
        const count = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.count('records', { index: 'f:title', prefix: ['tasks', 'x'] }),
        );
        eq(count, 2, 'count with prefix');
      }),
    );

    t.it(
      'rows whose index key is missing or invalid are not in that index',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['records'], async (tx) => {
          await tx.put('records', rec('a', { idx_title: 'x' }));
          await tx.put('records', rec('b')); // no idx_title
          await tx.put('records', { ...rec('c'), idx_title: undefined });
        });
        const rows = await adapter.transaction('readonly', ['records'], (tx) =>
          tx.query('records', { index: 'f:title', prefix: ['tasks'] }),
        );
        eq(
          rows.map((r) => r.id),
          ['a'],
          'only rows with a valid key are indexed',
        );
        const all = await adapter.transaction('readonly', ['records'], (tx) => tx.count('records'));
        eq(all, 3, 'all rows are in the primary key');
      }),
    );

    t.it(
      'key order: numbers before strings; compound keys compare element-wise',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['operations'], async (tx) => {
          await tx.put('operations', op('o3', 10, 'pending'));
          await tx.put('operations', op('o1', 2, 'pending'));
          await tx.put('operations', op('o2', 9, 'retry'));
        });
        const bySeq = await adapter.transaction('readonly', ['operations'], (tx) =>
          tx.query('operations', { index: 'byLocalSeq' }),
        );
        eq(
          bySeq.map((o) => o.opId),
          ['o1', 'o2', 'o3'],
          'numeric order (2 < 9 < 10), not lexical',
        );
        const pending = await adapter.transaction('readonly', ['operations'], (tx) =>
          tx.query('operations', { index: 'byState', prefix: ['pending'] }),
        );
        eq(
          pending.map((o) => o.opId),
          ['o1', 'o3'],
          'prefix on [state, localSeq]',
        );
      }),
    );

    t.it(
      'writes in a readonly transaction are rejected',
      withAdapter(async ({ adapter }) => {
        await rejects(
          adapter.transaction('readonly', ['meta'], (tx) => tx.put('meta', { key: 'k', value: 1 })),
          'put in readonly transaction must fail',
        );
      }),
    );

    t.it(
      'committed data survives reopening',
      withAdapter(async (a) => {
        await a.adapter.transaction('readwrite', ['records', 'meta'], async (tx) => {
          await tx.put('records', rec('a'));
          await tx.put('meta', { key: 'deviceId', value: 'dev-1' });
        });
        await a.adapter.close();
        const reopened = await a.reopen();
        await reopened.open(CONFORMANCE_LAYOUT);
        const [row, meta] = await reopened.transaction('readonly', ['records', 'meta'], async (tx) => [
          await tx.get('records', ['s', 'tasks', 'a']),
          await tx.get('meta', 'deviceId'),
        ]);
        assert(row !== undefined, 'record survives');
        eq(meta?.value, 'dev-1', 'meta survives');
        await reopened.close();
        await a.adapter.open(CONFORMANCE_LAYOUT); // so the outer close() is valid
      }),
    );

    t.it(
      'large transactions are atomic',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['records'], async (tx) => {
          for (let i = 0; i < 1000; i++) await tx.put('records', rec(`r${String(i).padStart(4, '0')}`));
        });
        const n = await adapter.transaction('readonly', ['records'], (tx) => tx.count('records'));
        eq(n, 1000, 'all rows committed');
      }),
    );

    t.it(
      'destroy removes all data',
      withAdapter(async ({ adapter }) => {
        await adapter.transaction('readwrite', ['records'], (tx) => tx.put('records', rec('a')));
        await adapter.destroy();
        await adapter.open(CONFORMANCE_LAYOUT);
        const n = await adapter.transaction('readonly', ['records'], (tx) => tx.count('records'));
        eq(n, 0, 'no rows after destroy');
      }),
    );
  });
}
