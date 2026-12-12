import { INDEX } from './layout.js';
import type { Doc } from './schema.js';
import { isValidKey } from './storage/keys.js';
import type { RecordRow } from './storage/rows.js';
import type { StorageQuery, StorageTx } from './storage/types.js';
import { deepEqual, isPlainRecord } from './util/json.js';

export interface Condition<V> {
  eq?: V;
  ne?: V;
  in?: readonly V[];
  gt?: V;
  gte?: V;
  lt?: V;
  lte?: V;
}

export type Where<T> = { [K in keyof T]?: T[K] | Condition<T[K]> } & { id?: string | Condition<string> };

export interface OrderBy<T> {
  field: Extract<keyof T, string> | 'id';
  direction?: 'asc' | 'desc';
}

export interface Query<T> {
  where?: Where<T>;
  /** In-memory predicate, applied after `where`. */
  filter?: (doc: Doc<T>) => boolean;
  orderBy?: OrderBy<T> | readonly OrderBy<T>[];
  limit?: number;
  offset?: number;
}

const OPS = new Set(['eq', 'ne', 'in', 'gt', 'gte', 'lt', 'lte']);

function asCondition(value: unknown): Condition<unknown> {
  if (isPlainRecord(value) && Object.keys(value).length > 0 && Object.keys(value).every((k) => OPS.has(k))) {
    return value;
  }
  return { eq: value };
}

/** Ordering for sorting: numbers < strings < booleans < other; null/undefined sort last. */
export function compareValues(a: unknown, b: unknown): number {
  const rank = (v: unknown): number =>
    v === null || v === undefined
      ? 4
      : typeof v === 'number'
        ? 0
        : typeof v === 'string'
          ? 1
          : typeof v === 'boolean'
            ? 2
            : 3;
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 1 || ra === 2) {
    return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
  }
  return 0;
}

const comparable = (a: unknown, b: unknown): boolean =>
  (typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string');

export function matchesCondition(value: unknown, cond: Condition<unknown>): boolean {
  if ('eq' in cond && !deepEqual(value, cond.eq)) return false;
  if ('ne' in cond && deepEqual(value, cond.ne)) return false;
  if (cond.in && !cond.in.some((x) => deepEqual(value, x))) return false;
  if (cond.gt !== undefined && !(comparable(value, cond.gt) && compareValues(value, cond.gt) > 0))
    return false;
  if (cond.gte !== undefined && !(comparable(value, cond.gte) && compareValues(value, cond.gte) >= 0))
    return false;
  if (cond.lt !== undefined && !(comparable(value, cond.lt) && compareValues(value, cond.lt) < 0))
    return false;
  if (cond.lte !== undefined && !(comparable(value, cond.lte) && compareValues(value, cond.lte) <= 0))
    return false;
  return true;
}

export function toDoc<T>(row: RecordRow): Doc<T> {
  return { ...(row.local as object), id: row.id } as Doc<T>;
}

/** Picks storage scans (one or more) that cover all rows the query can match. */
function plan(entity: string, where: Record<string, unknown>, indexed: readonly string[]): StorageQuery[] {
  for (const [field, raw] of Object.entries(where)) {
    if (raw === undefined || !indexed.includes(field)) continue;
    const c = asCondition(raw);
    const index = INDEX.recordField(field);
    if ('eq' in c && isValidKey(c.eq)) return [{ index, prefix: [entity, c.eq] }];
    if (c.in && c.in.every(isValidKey)) return c.in.map((v) => ({ index, prefix: [entity, v] }));
    const lower = c.gte ?? c.gt;
    const upper = c.lte ?? c.lt;
    if ((lower !== undefined && isValidKey(lower)) || (upper !== undefined && isValidKey(upper))) {
      // Bounds are deliberately loose; every condition is re-checked in memory.
      return [
        {
          index,
          range: {
            lower: lower !== undefined && isValidKey(lower) ? [entity, lower] : [entity],
            upper: upper !== undefined && isValidKey(upper) ? [entity, upper, []] : [entity, []],
          },
        },
      ];
    }
  }
  if (where['id'] !== undefined) {
    const c = asCondition(where['id']);
    if (typeof c.eq === 'string') return [{ index: INDEX.recordsByEntity, prefix: [entity, c.eq] }];
  }
  return [{ index: INDEX.recordsByEntity, prefix: [entity] }];
}

export async function runQuery<T>(
  tx: StorageTx,
  entity: string,
  query: Query<T>,
  indexed: readonly string[],
  scopes: readonly string[] | null,
): Promise<Doc<T>[]> {
  const where = (query.where ?? {}) as Record<string, unknown>;
  const seen = new Set<string>();
  let docs: Doc<T>[] = [];
  for (const scan of plan(entity, where, indexed)) {
    for (const row of await tx.query('records', scan)) {
      const k = `${row.scope}\u0000${row.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (row.localDeleted === 1 || row.local === null) continue;
      if (scopes && !scopes.includes(row.scope)) continue;
      const doc = toDoc<T>(row);
      const rec = doc as unknown as Record<string, unknown>;
      const ok = Object.entries(where).every(
        ([field, raw]) => raw === undefined || matchesCondition(rec[field], asCondition(raw)),
      );
      if (ok && (!query.filter || query.filter(doc))) docs.push(doc);
    }
  }
  const orders =
    query.orderBy === undefined ? [] : Array.isArray(query.orderBy) ? query.orderBy : [query.orderBy];
  const sorters = [...(orders as readonly OrderBy<T>[]), { field: 'id', direction: 'asc' } as OrderBy<T>];
  docs.sort((a, b) => {
    for (const o of sorters) {
      const av = (a as Record<string, unknown>)[o.field];
      const bv = (b as Record<string, unknown>)[o.field];
      const c = compareValues(av, bv);
      if (c !== 0) return o.direction === 'desc' ? -c : c;
    }
    return 0;
  });
  if (query.offset) docs = docs.slice(query.offset);
  if (query.limit !== undefined) docs = docs.slice(0, query.limit);
  return docs;
}
