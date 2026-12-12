import { describe, expect, it } from 'vitest';
import type { OperationRow, Shadow } from '@offline-sync/core';
import { computeLocalView } from '@offline-sync/core';

let seq = 0;
const op = (kind: OperationRow['kind'], payload: Record<string, unknown> | null = null): OperationRow => ({
  opId: `o${++seq}`,
  localSeq: seq,
  scope: 's',
  entity: 'tasks',
  recordId: 'r',
  kind,
  baseVersion: 0,
  payload: payload as OperationRow['payload'],
  schemaVersion: 1,
  state: 'pending',
  attempts: 0,
  nextAttemptAt: null,
  leaseOwner: null,
  leaseExpiresAt: null,
  lastError: null,
  result: null,
  outcome: null,
  createdAt: 0,
  ackedAt: null,
});

const shadow = (data: Record<string, unknown> | null, version = 3, deleted = false): Shadow => ({
  data: data as Shadow['data'],
  version,
  deleted,
});

describe('computeLocalView (rebase)', () => {
  it('is the shadow when there are no ops', () => {
    expect(computeLocalView(shadow({ a: 1 }), [])).toEqual({
      data: { a: 1 },
      deleted: false,
      remoteDeleted: false,
    });
  });

  it('replays pending edits over a newer remote state', () => {
    const remote = shadow({ title: 'A', status: 'done' }, 4);
    const view = computeLocalView(remote, [op('update', { title: 'B' })]);
    expect(view.data).toEqual({ title: 'B', status: 'done' });
  });

  it('applies ops in order', () => {
    const view = computeLocalView(shadow({ n: 1 }), [op('update', { n: 2 }), op('update', { n: 3, m: 1 })]);
    expect(view.data).toEqual({ n: 3, m: 1 });
  });

  it('shows a locally created record before any server copy exists', () => {
    expect(computeLocalView(null, [op('create', { t: 'x' })]).data).toEqual({ t: 'x' });
  });

  it('hides a locally deleted record', () => {
    expect(computeLocalView(shadow({ a: 1 }), [op('delete')])).toEqual({
      data: null,
      deleted: true,
      remoteDeleted: false,
    });
  });

  it('keeps a local edit visible over a remote delete, flagged remoteDeleted', () => {
    const tomb = shadow({ title: 'A', status: 'open' }, 5, true);
    expect(computeLocalView(tomb, [op('update', { title: 'B' })])).toEqual({
      data: { title: 'B', status: 'open' },
      deleted: false,
      remoteDeleted: true,
    });
  });

  it('a remote tombstone without local edits is deleted', () => {
    expect(computeLocalView(shadow({ a: 1 }, 5, true), []).deleted).toBe(true);
  });

  it('an update to a record that does not exist has no visible effect', () => {
    expect(computeLocalView(null, [op('update', { a: 1 })]).deleted).toBe(true);
  });

  it('does not mutate its inputs', () => {
    const s = shadow({ a: 1 });
    const o = op('update', { b: 2 });
    computeLocalView(s, [o]);
    expect(s.data).toEqual({ a: 1 });
    expect(o.payload).toEqual({ b: 2 });
  });
});
