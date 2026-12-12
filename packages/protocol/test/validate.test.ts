import { describe, expect, it } from 'vitest';
import {
  isJsonValue,
  isValidId,
  isValidName,
  recordDataProblem,
  validatePullResponse,
  validatePushRequest,
  validatePushResponse,
} from '@offline-sync/protocol';

const op = (over: Record<string, unknown> = {}) => ({
  opId: 'op-1',
  scope: 'ws:1',
  entity: 'tasks',
  recordId: 'r-1',
  kind: 'update',
  baseVersion: 3,
  changes: { title: 'x' },
  ...over,
});

describe('identifiers', () => {
  it('accepts UUIDs and scoped names, rejects others', () => {
    expect(isValidId('01939b2e-6f3a-7c41-9a3e-5d2f0b8c1a10')).toBe(true);
    expect(isValidId('')).toBe(false);
    expect(isValidId('a b')).toBe(false);
    expect(isValidId('x'.repeat(65))).toBe(false);
    expect(isValidName('workspace:42')).toBe(true);
    expect(isValidName('x'.repeat(129))).toBe(false);
    expect(isValidName(42)).toBe(false);
  });
});

describe('record data', () => {
  it('rejects reserved fields, non-objects, non-JSON values and excessive depth', () => {
    expect(recordDataProblem({ title: 'x' })).toBeNull();
    expect(recordDataProblem({ id: 'x' })).toMatch(/reserved/);
    expect(recordDataProblem({ _osMeta: 1 })).toMatch(/reserved prefix/);
    expect(recordDataProblem([])).toMatch(/object/);
    expect(recordDataProblem({ n: Number.NaN })).toMatch(/JSON/);
    expect(recordDataProblem({ d: new Date() })).toMatch(/JSON/);
    expect(recordDataProblem({ u: undefined })).toMatch(/JSON/);
    let deep: unknown = 1;
    for (let i = 0; i < 40; i++) deep = { deep };
    expect(isJsonValue(deep)).toBe(false);
  });
});

describe('validatePushRequest', () => {
  it('accepts a valid batch with all kinds', () => {
    const r = validatePushRequest({
      clientSchemaVersion: 1,
      operations: [
        op({ kind: 'create', baseVersion: null, data: { title: 'a' }, changes: undefined }),
        op({ opId: 'op-2' }),
        op({ opId: 'op-3', kind: 'delete', changes: undefined }),
      ],
    });
    expect(r.ok).toBe(true);
  });

  it('accepts baseVersion 0 for updates to records the client never saw acknowledged', () => {
    expect(validatePushRequest({ clientSchemaVersion: 1, operations: [op({ baseVersion: 0 })] }).ok).toBe(
      true,
    );
  });

  it.each([
    ['empty batch', { clientSchemaVersion: 1, operations: [] }],
    ['create with base version', { clientSchemaVersion: 1, operations: [op({ kind: 'create', data: {} })] }],
    ['update without changes', { clientSchemaVersion: 1, operations: [op({ changes: {} })] }],
    ['negative base', { clientSchemaVersion: 1, operations: [op({ baseVersion: -1 })] }],
    ['bad kind', { clientSchemaVersion: 1, operations: [op({ kind: 'upsert' })] }],
    ['bad scope', { clientSchemaVersion: 1, operations: [op({ scope: 'a b' })] }],
    ['missing schema version', { operations: [op()] }],
  ])('rejects %s', (_name, body) => {
    expect(validatePushRequest(body).ok).toBe(false);
  });

  it('enforces the operation limit', () => {
    const ops = Array.from({ length: 3 }, (_, i) => op({ opId: `o${i}` }));
    expect(validatePushRequest({ clientSchemaVersion: 1, operations: ops }, 2).ok).toBe(false);
  });
});

describe('validatePushResponse', () => {
  const record = { data: { title: 'x' }, version: 2, deleted: false };
  it('requires one result per op, in order', () => {
    const ok = { results: [{ opId: 'a', status: 'applied', version: 2, seq: '10', record }] };
    expect(validatePushResponse(ok, ['a']).ok).toBe(true);
    expect(validatePushResponse(ok, ['b']).ok).toBe(false);
    expect(validatePushResponse(ok, ['a', 'b']).ok).toBe(false);
  });
  it('rejects malformed results', () => {
    const bad = { results: [{ opId: 'a', status: 'applied', version: 2, seq: 10, record }] };
    expect(validatePushResponse(bad, ['a']).ok).toBe(false);
  });
  it('tolerates unknown statuses from newer servers', () => {
    expect(validatePushResponse({ results: [{ opId: 'a', status: 'queued' }] }, ['a']).ok).toBe(true);
  });
});

describe('validatePullResponse', () => {
  const change = (seq: string) => ({
    entity: 'tasks',
    recordId: `r${seq}`,
    version: 1,
    seq,
    deleted: false,
    data: { a: 1 },
  });
  it('accepts ordered changes and tombstones', () => {
    const r = validatePullResponse(
      {
        scope: 's',
        cursor: 'c',
        hasMore: false,
        changes: [change('1'), { ...change('2'), deleted: true, data: null }],
      },
      's',
    );
    expect(r.ok).toBe(true);
  });
  it('rejects out-of-order seqs, scope mismatch and missing cursor', () => {
    expect(
      validatePullResponse(
        { scope: 's', cursor: 'c', hasMore: false, changes: [change('2'), change('1')] },
        's',
      ).ok,
    ).toBe(false);
    expect(validatePullResponse({ scope: 'x', cursor: 'c', hasMore: false, changes: [] }, 's').ok).toBe(
      false,
    );
    expect(validatePullResponse({ scope: 's', hasMore: false, changes: [] }, 's').ok).toBe(false);
  });
  it('compares seqs numerically beyond 2^53', () => {
    const big = validatePullResponse(
      {
        scope: 's',
        cursor: 'c',
        hasMore: false,
        changes: [change('9007199254740993'), change('9007199254740994')],
      },
      's',
    );
    expect(big.ok).toBe(true);
  });
});
