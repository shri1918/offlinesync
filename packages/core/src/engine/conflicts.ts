import type { JsonObject } from '@offline-sync/protocol';
import { recordDataProblem } from '@offline-sync/protocol';
import { InvalidStateError, ValidationError } from '../errors.js';
import type { ConflictView } from '../events.js';
import { INDEX } from '../layout.js';
import type { ConflictRow, OperationRow } from '../storage/rows.js';
import { cloneJson } from '../util/json.js';
import type { EngineContext } from './context.js';
import { liveOpsOf, nextLocalSeq, recordKey, refreshRecord } from './records.js';

export type ConflictResolution = { keep: 'local' } | { keep: 'remote' } | { merge: JsonObject };

export function conflictView(row: ConflictRow): ConflictView {
  return {
    id: row.id,
    entity: row.entity,
    recordId: row.recordId,
    scope: row.scope,
    kind: row.kind,
    fields: [...row.fields],
    base: row.base ? cloneJson(row.base) : null,
    local: row.local ? cloneJson(row.local) : null,
    remote: row.remote ? cloneJson(row.remote) : null,
    remoteVersion: row.remoteVersion,
    opId: row.opId,
    detectedAt: row.detectedAt,
  };
}

export async function listConflicts(ctx: EngineContext, entity?: string): Promise<ConflictView[]> {
  const rows = await ctx.storage.transaction('readonly', ['conflicts'], (tx) =>
    tx.query('conflicts', { index: INDEX.conflictsByStatus, prefix: ['open'] }),
  );
  return rows.filter((r) => entity === undefined || r.entity === entity).map(conflictView);
}

const RESOLVE_STORES = ['records', 'operations', 'conflicts', 'meta'] as const;

/**
 * Resolves an open conflict. The conflicting op is superseded; unless the remote version is kept, a new
 * op based on the current server version carries the chosen values. Later held ops of the same record
 * are rebased onto that version so they are not reported as conflicts again for the same reason.
 * Returns the id of the new op, if any.
 */
export async function resolveConflict(
  ctx: EngineContext,
  conflictId: string,
  resolution: ConflictResolution,
): Promise<{ entity: string; recordId: string; opId: string | null }> {
  if ('merge' in resolution) {
    const problem = recordDataProblem(resolution.merge);
    if (problem) throw new ValidationError(`merge values ${problem}`);
  }
  return ctx.storage.transaction('readwrite', RESOLVE_STORES, async (tx) => {
    const c = await tx.get('conflicts', conflictId);
    if (!c || c.status !== 'open')
      throw new InvalidStateError('CONFLICT_NOT_OPEN', `Conflict ${conflictId} is not open`);
    const k = { scope: c.scope, entity: c.entity, id: c.recordId };
    const now = ctx.now();
    const op = await tx.get('operations', c.opId);
    if (op && op.state === 'conflict') {
      await tx.put('operations', { ...op, state: 'acknowledged', outcome: 'superseded', ackedAt: now });
    }
    const row = await tx.get('records', recordKey(k));
    const shadow = row?.server ?? null;
    const remoteVersion = Math.max(shadow?.version ?? 0, c.remoteVersion);
    const remoteDeleted = shadow ? shadow.deleted : c.remote === null;

    // Rebase later unsent ops of this record onto the version the user has now seen.
    for (const later of await liveOpsOf(tx, k)) {
      if ((later.state === 'pending' || later.state === 'retry') && (!op || later.localSeq > op.localSeq)) {
        await tx.put('operations', { ...later, baseVersion: remoteVersion });
      }
    }

    let kind: OperationRow['kind'] | null = null;
    let payload: JsonObject | null = null;
    const lastKnown = shadow?.data ?? c.remote ?? {};
    if ('merge' in resolution) {
      kind = 'update';
      // Updating a remote tombstone resurrects it, so the full record must be sent.
      payload = remoteDeleted ? { ...lastKnown, ...(c.local ?? {}), ...resolution.merge } : resolution.merge;
    } else if (resolution.keep === 'local') {
      if (c.local === null) {
        if (!remoteDeleted) kind = 'delete';
      } else {
        kind = 'update';
        payload = remoteDeleted ? { ...lastKnown, ...c.local } : c.local;
      }
    }

    let newOpId: string | null = null;
    if (kind !== null && !(kind === 'update' && payload !== null && Object.keys(payload).length === 0)) {
      const newOp: OperationRow = {
        opId: ctx.uuid(),
        localSeq: await nextLocalSeq(tx),
        scope: c.scope,
        entity: c.entity,
        recordId: c.recordId,
        kind,
        baseVersion: remoteVersion,
        payload: payload ? cloneJson(payload) : null,
        schemaVersion: ctx.schema.version,
        state: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        result: null,
        outcome: null,
        createdAt: now,
        ackedAt: null,
      };
      await tx.put('operations', newOp);
      newOpId = newOp.opId;
    }
    await tx.put('conflicts', { ...c, status: 'resolved', resolvedAt: now });
    await refreshRecord(ctx, tx, k);
    return { entity: c.entity, recordId: c.recordId, opId: newOpId };
  });
}

/** failed → pending. Use after correcting the record, or when the failure cause was fixed server-side. */
export async function retryOperation(ctx: EngineContext, opId: string): Promise<OperationRow> {
  return ctx.storage.transaction('readwrite', ['records', 'operations', 'meta'], async (tx) => {
    const op = await tx.get('operations', opId);
    if (!op || op.state !== 'failed')
      throw new InvalidStateError('OPERATION_NOT_FAILED', `Operation ${opId} is not failed`);
    // A NEW op id: the server rejected the old one without any effect and would replay that rejection
    // for the same id (idempotency). The op keeps its place in the queue (localSeq).
    const next: OperationRow = {
      ...op,
      opId: ctx.uuid(),
      state: 'pending',
      attempts: 0,
      nextAttemptAt: null,
      lastError: null,
    };
    await tx.delete('operations', opId);
    await tx.put('operations', next);
    await refreshRecord(ctx, tx, { scope: op.scope, entity: op.entity, id: op.recordId });
    return next;
  });
}

/** Removes a failed or conflicted op; the local view is recomputed without it. */
export async function discardOperation(ctx: EngineContext, opId: string): Promise<OperationRow> {
  return ctx.storage.transaction('readwrite', ['records', 'operations', 'conflicts', 'meta'], async (tx) => {
    const op = await tx.get('operations', opId);
    if (!op || (op.state !== 'failed' && op.state !== 'conflict')) {
      throw new InvalidStateError(
        'OPERATION_NOT_DISCARDABLE',
        `Only failed or conflicted operations can be discarded`,
      );
    }
    await tx.delete('operations', opId);
    const conflicts = await tx.query('conflicts', {
      index: INDEX.conflictsByRecord,
      prefix: [op.scope, op.entity, op.recordId],
    });
    for (const c of conflicts) {
      if (c.opId === opId && c.status === 'open') {
        await tx.put('conflicts', { ...c, status: 'resolved', resolvedAt: ctx.now() });
      }
    }
    await refreshRecord(ctx, tx, { scope: op.scope, entity: op.entity, id: op.recordId });
    return op;
  });
}
