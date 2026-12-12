import type { JsonObject } from '@offline-sync/protocol';
import { idxField } from './layout.js';
import type { OperationRow, RecordRow, Shadow } from './storage/rows.js';
import { UNACKNOWLEDGED_STATES } from './storage/rows.js';
import { cloneJson } from './util/json.js';

export interface LocalView {
  data: JsonObject | null;
  deleted: boolean;
  /** The server deleted the record but local edits keep it visible until the conflict is settled. */
  remoteDeleted: boolean;
}

/**
 * Local view = shadow ⊕ unacknowledged ops (in localSeq order). Pure function; the heart of rebase.
 *
 * - create: sets the data.
 * - update: assigns top-level fields. Over a remote tombstone it applies to the last known data, so the
 *   user's edit stays visible (flagged remoteDeleted) instead of vanishing. Over a record that does not
 *   exist (e.g. its create failed), it has no visible effect.
 * - delete: hides the record.
 */
export function computeLocalView(shadow: Shadow | null, ops: readonly OperationRow[]): LocalView {
  let data: JsonObject | null = shadow && !shadow.deleted ? cloneJson(shadow.data) : null;
  let deleted = !shadow || shadow.deleted;
  const lastKnown = shadow?.data ?? null;

  for (const op of ops) {
    switch (op.kind) {
      case 'create':
        data = cloneJson(op.payload ?? {});
        deleted = false;
        break;
      case 'update': {
        const base = data ?? (shadow?.deleted ? lastKnown : null);
        if (base === null) break;
        data = { ...cloneJson(base), ...cloneJson(op.payload ?? {}) };
        deleted = false;
        break;
      }
      case 'delete':
        data = null;
        deleted = true;
        break;
    }
  }
  return { data: deleted ? null : data, deleted, remoteDeleted: !!shadow?.deleted && !deleted };
}

export interface RecordKey {
  scope: string;
  entity: string;
  id: string;
}

/**
 * Builds the stored record row from its shadow and ALL its non-acknowledged ops (any order).
 * Returns null when nothing is known about the record (no shadow and no ops): the row should be removed.
 */
/** True for an acknowledged op whose effect the shadow does not include yet. */
export function isAwaitingPull(op: OperationRow, shadow: Shadow | null): boolean {
  return (
    op.state === 'acknowledged' &&
    op.awaitingPull === true &&
    op.result !== null &&
    op.result.version > (shadow?.version ?? 0)
  );
}

export function buildRecordRow(
  key: RecordKey,
  shadow: Shadow | null,
  ops: readonly OperationRow[],
  indexedFields: readonly string[],
  now: number,
  resyncGen: number | null,
): RecordRow | null {
  const sorted = [...ops].sort((a, b) => a.localSeq - b.localSeq);
  const unacked = sorted.filter((o) => UNACKNOWLEDGED_STATES.includes(o.state));
  const failed = sorted.filter((o) => o.state === 'failed').length;
  // Acknowledged ops the shadow has not caught up with yet (see OperationRow.awaitingPull).
  const replay = sorted.filter((o) => UNACKNOWLEDGED_STATES.includes(o.state) || isAwaitingPull(o, shadow));
  if (!shadow && replay.length === 0 && failed === 0) return null;

  const view = computeLocalView(shadow, replay);
  const row: RecordRow = {
    scope: key.scope,
    entity: key.entity,
    id: key.id,
    server: shadow,
    local: view.data,
    localDeleted: view.deleted ? 1 : 0,
    remoteDeleted: view.remoteDeleted ? 1 : 0,
    pendingOps: unacked.length,
    failedOps: failed,
    hasConflict: unacked.some((o) => o.state === 'conflict') ? 1 : 0,
    resyncGen,
    updatedAt: now,
  };
  if (view.data) {
    for (const f of indexedFields) {
      const v = view.data[f];
      if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) row[idxField(f)] = v;
    }
  }
  return row;
}
