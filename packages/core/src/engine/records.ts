import { INDEX } from '../layout.js';
import type { RecordKey } from '../overlay.js';
import { buildRecordRow } from '../overlay.js';
import type { OperationRow, RecordRow, Shadow } from '../storage/rows.js';
import type { StorageTx } from '../storage/types.js';
import type { EngineContext } from './context.js';
import { META } from './context.js';

export const recordKey = (k: RecordKey): [string, string, string] => [k.scope, k.entity, k.id];

/** All ops of a record that still matter (everything except acknowledged), in localSeq order. */
/** Every op of a record, acknowledged ones included. */
export function opsOf(tx: StorageTx, k: RecordKey): Promise<OperationRow[]> {
  return tx.query('operations', { index: INDEX.opsByRecord, prefix: [k.scope, k.entity, k.id] });
}

/** Ops of a record that are not acknowledged yet (unsynced local work). */
export async function liveOpsOf(tx: StorageTx, k: RecordKey): Promise<OperationRow[]> {
  return (await opsOf(tx, k)).filter((o) => o.state !== 'acknowledged');
}

/** The server's state supersedes acknowledged ops still waiting for a pull: stop replaying them. */
export async function settleAwaitingPull(tx: StorageTx, k: RecordKey): Promise<boolean> {
  let changed = false;
  for (const op of await opsOf(tx, k)) {
    if (op.awaitingPull) {
      await tx.put('operations', { ...op, awaitingPull: false });
      changed = true;
    }
  }
  return changed;
}

export interface RefreshOptions {
  /** New shadow; `undefined` keeps the current one. */
  shadow?: Shadow | null;
  /** New resync generation; `undefined` keeps the current one. */
  resyncGen?: number | null;
}

/**
 * Recomputes and stores a record row from its shadow and live ops. Must be called in every transaction
 * that changes a record's shadow or ops, so the stored local view never goes stale.
 */
export async function refreshRecord(
  ctx: EngineContext,
  tx: StorageTx,
  k: RecordKey,
  opts: RefreshOptions = {},
): Promise<RecordRow | null> {
  const existing = await tx.get('records', recordKey(k));
  const shadow = opts.shadow !== undefined ? opts.shadow : (existing?.server ?? null);
  const resyncGen = opts.resyncGen !== undefined ? opts.resyncGen : (existing?.resyncGen ?? null);
  const ops = await opsOf(tx, k);
  const row = buildRecordRow(k, shadow, ops, ctx.indexedFields(k.entity), ctx.now(), resyncGen);
  if (row) await tx.put('records', row);
  else if (existing) await tx.delete('records', recordKey(k));
  return row;
}

export async function getMeta<T>(tx: StorageTx, key: string): Promise<T | undefined> {
  const row = await tx.get('meta', key);
  return row?.value as T | undefined;
}

export async function setMeta(tx: StorageTx, key: string, value: unknown): Promise<void> {
  await tx.put('meta', { key, value });
}

export async function nextLocalSeq(tx: StorageTx): Promise<number> {
  const n = (await getMeta<number>(tx, META.nextLocalSeq)) ?? 1;
  await setMeta(tx, META.nextLocalSeq, n + 1);
  return n;
}

export interface Counts {
  pendingCount: number;
  failedCount: number;
  conflictCount: number;
}

export async function countOps(tx: StorageTx): Promise<Counts> {
  const byState = (state: string): Promise<number> =>
    tx.count('operations', { index: INDEX.opsByState, prefix: [state] });
  const [pending, inFlight, retry, failed, conflicts] = await Promise.all([
    byState('pending'),
    byState('in_flight'),
    byState('retry'),
    byState('failed'),
    tx.count('conflicts', { index: INDEX.conflictsByStatus, prefix: ['open'] }),
  ]);
  return { pendingCount: pending + inFlight + retry, failedCount: failed, conflictCount: conflicts };
}
