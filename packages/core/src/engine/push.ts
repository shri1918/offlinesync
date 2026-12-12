import type { ErrorInfo, PushOperation, PushResult } from '@offline-sync/protocol';
import { INDEX } from '../layout.js';
import { backoffDelay } from '../retry.js';
import type { ConflictRow, OperationRow, Shadow } from '../storage/rows.js';
import type { StorageTx } from '../storage/types.js';
import type { ErrorClass } from '../transport/types.js';
import { TransportError, classifyError } from '../transport/types.js';
import type { EngineContext } from './context.js';
import { conflictView } from './conflicts.js';
import type { ConflictView } from '../events.js';
import { countOps, recordKey, refreshRecord } from './records.js';

const keyOf = (op: { scope: string; entity: string; recordId: string }): string =>
  `${op.scope}\u0000${op.entity}\u0000${op.recordId}`;

/**
 * Claims up to `limit` sendable ops in localSeq order and marks them in_flight with a lease.
 * Ops of one record are always sent in order: once an op of a record cannot be sent (conflict, failed,
 * backing off, or leased by another context), later ops of that record are not sent either.
 */
export async function claimBatch(
  ctx: EngineContext,
  limit: number,
  /** Send retry ops now instead of waiting for their backoff (manual sync, connectivity restored). */
  ignoreBackoff: boolean,
  /** Ops already sent in the current cycle; never sent twice in one cycle. */
  attempted: ReadonlySet<string>,
): Promise<OperationRow[]> {
  return ctx.storage.transaction('readwrite', ['operations'], async (tx) => {
    const now = ctx.now();
    const ops = await tx.query('operations', { index: INDEX.opsByLocalSeq });
    const blocked = new Set<string>();
    const claimed: OperationRow[] = [];
    for (const op of ops) {
      if (op.state === 'acknowledged') continue;
      const k = keyOf(op);
      if (blocked.has(k)) continue;
      const claimable =
        !attempted.has(op.opId) &&
        (op.state === 'pending' ||
          (op.state === 'retry' && (ignoreBackoff || (op.nextAttemptAt ?? 0) <= now)) ||
          (op.state === 'in_flight' && (op.leaseExpiresAt ?? 0) <= now));
      if (!claimable) {
        blocked.add(k);
        continue;
      }
      if (claimed.length >= limit) break;
      const next: OperationRow = {
        ...op,
        state: 'in_flight',
        leaseOwner: ctx.instanceId,
        leaseExpiresAt: now + ctx.options.requestTimeoutMs * 2,
      };
      await tx.put('operations', next);
      claimed.push(next);
    }
    return claimed;
  });
}

export function toWire(op: OperationRow): PushOperation {
  const base = { opId: op.opId, scope: op.scope, entity: op.entity, recordId: op.recordId };
  switch (op.kind) {
    case 'create':
      return { ...base, kind: 'create', baseVersion: null, data: op.payload ?? {} };
    case 'update':
      return { ...base, kind: 'update', baseVersion: op.baseVersion ?? 0, changes: op.payload ?? {} };
    case 'delete':
      return { ...base, kind: 'delete', baseVersion: op.baseVersion ?? 0 };
  }
}

export interface PushBatchOutcome {
  sent: number;
  acknowledged: number;
  conflicts: ConflictView[];
  failed: { op: OperationRow; error: ErrorInfo }[];
  error: { cls: ErrorClass; error: unknown } | null;
}

/** Shadow to store after the server reported `server` for a record whose current shadow is `prev`. */
function newerShadow(prev: Shadow | null, server: Shadow): Shadow | undefined {
  if (prev && prev.version >= server.version) return undefined;
  // Tombstones keep the last known data so local edits over a remote delete stay visible.
  return server.deleted ? { data: prev?.data ?? null, version: server.version, deleted: true } : server;
}

async function applyResult(
  ctx: EngineContext,
  tx: StorageTx,
  result: PushResult,
  out: PushBatchOutcome,
): Promise<void> {
  const op = await tx.get('operations', result.opId);
  if (!op || op.state === 'acknowledged') return; // already handled (duplicate response, other context)
  const now = ctx.now();
  const k = { scope: op.scope, entity: op.entity, id: op.recordId };
  const row = await tx.get('records', recordKey(k));
  const prev = row?.server ?? null;
  const released = { leaseOwner: null, leaseExpiresAt: null };

  switch (result.status) {
    case 'applied':
    case 'merged': {
      // A duplicate replays the result stored when the op was first applied; its snapshot may be older
      // than changes this device's cursor already covers, so it must not become the shadow. The pull
      // feed delivers the current state; until then the op stays in the local view (awaitingPull).
      const shadow = result.duplicate ? undefined : newerShadow(prev, result.record);
      await tx.put('operations', {
        ...op,
        ...released,
        state: 'acknowledged',
        outcome: result.status,
        result: { version: result.version, seq: result.seq },
        lastError: null,
        ackedAt: now,
        awaitingPull: result.duplicate === true && (prev?.version ?? 0) < result.version,
      });
      await refreshRecord(ctx, tx, k, shadow !== undefined ? { shadow } : {});
      out.acknowledged++;
      return;
    }
    case 'conflict': {
      if (op.state === 'conflict') return;
      const { conflict } = result;
      await tx.put('operations', { ...op, ...released, state: 'conflict', lastError: null });
      const existing = await tx.get('conflicts', conflict.conflictId);
      if (!existing) {
        const row: ConflictRow = {
          id: conflict.conflictId,
          opId: op.opId,
          scope: op.scope,
          entity: op.entity,
          recordId: op.recordId,
          kind: conflict.kind,
          fields: conflict.fields,
          // The base is only known exactly if the shadow is still at the op's base version.
          base: prev && prev.version === op.baseVersion ? prev.data : null,
          local: op.kind === 'delete' ? null : op.payload,
          remote: conflict.server.deleted ? null : conflict.server.data,
          remoteVersion: conflict.server.version,
          status: 'open',
          detectedAt: now,
          resolvedAt: null,
        };
        await tx.put('conflicts', row);
        out.conflicts.push(conflictView(row));
      }
      const shadow = result.duplicate ? undefined : newerShadow(prev, conflict.server);
      await refreshRecord(ctx, tx, k, shadow !== undefined ? { shadow } : {});
      return;
    }
    case 'rejected': {
      const failed = {
        ...op,
        ...released,
        state: 'failed' as const,
        lastError: { ...result.error, at: now },
      };
      await tx.put('operations', failed);
      await refreshRecord(ctx, tx, k);
      out.failed.push({ op: failed, error: result.error });
      return;
    }
    default: {
      // 'deferred' and statuses unknown to this SDK version: try again later.
      const error: ErrorInfo =
        'error' in result && result.error
          ? result.error
          : { code: 'UNKNOWN_STATUS', message: `Unknown result status`, retryable: true };
      const attempts = op.attempts + 1;
      await tx.put('operations', {
        ...op,
        ...released,
        state: 'retry',
        attempts,
        nextAttemptAt: now + backoffDelay(attempts - 1, ctx.options.retry, ctx.random),
        lastError: { ...error, at: now },
      });
    }
  }
}

/** Returns claimed ops to the queue after a failed request. */
export async function releaseBatch(
  ctx: EngineContext,
  claimed: readonly OperationRow[],
  error: unknown,
  cls: ErrorClass,
  failBecauseTooLarge: boolean,
): Promise<OperationRow[]> {
  return ctx.storage.transaction('readwrite', ['records', 'operations', 'meta'], async (tx) => {
    const now = ctx.now();
    const failed: OperationRow[] = [];
    const info: ErrorInfo =
      error instanceof TransportError && error.info
        ? error.info
        : {
            code: error instanceof TransportError ? error.code : 'CLIENT_ERROR',
            message: error instanceof Error ? error.message : String(error),
            retryable: cls === 'transient',
          };
    const retryAfter = error instanceof TransportError ? error.retryAfterMs : undefined;
    for (const c of claimed) {
      const op = await tx.get('operations', c.opId);
      if (!op || op.state !== 'in_flight' || op.leaseOwner !== ctx.instanceId) continue;
      const base = { ...op, leaseOwner: null, leaseExpiresAt: null };
      if (failBecauseTooLarge) {
        const f = {
          ...base,
          state: 'failed' as const,
          lastError: { code: 'RECORD_TOO_LARGE', message: info.message, retryable: false, at: now },
        };
        await tx.put('operations', f);
        await refreshRecord(ctx, tx, { scope: op.scope, entity: op.entity, id: op.recordId });
        failed.push(f);
      } else if (cls === 'transient' || cls === 'permanent') {
        // 'permanent' request-level errors (e.g. 400) point to a bug; never drop ops, keep retrying slowly.
        const attempts = op.attempts + 1;
        await tx.put('operations', {
          ...base,
          state: 'retry',
          attempts,
          nextAttemptAt: now + backoffDelay(attempts - 1, ctx.options.retry, ctx.random, retryAfter),
          lastError: { ...info, at: now },
        });
      } else {
        // auth, forbidden, upgrade, tooLarge (will be split), aborted: back to pending, no attempt counted.
        await tx.put('operations', { ...base, state: 'pending', lastError: { ...info, at: now } });
      }
    }
    return failed;
  });
}

/** Sends one batch. Never throws for network/server failures; they are reported in the outcome. */
export async function pushBatch(
  ctx: EngineContext,
  claimed: OperationRow[],
  signal: AbortSignal,
): Promise<PushBatchOutcome> {
  const out: PushBatchOutcome = {
    sent: claimed.length,
    acknowledged: 0,
    conflicts: [],
    failed: [],
    error: null,
  };
  const telemetry = ctx.options.telemetry
    ? await ctx.storage.transaction('readonly', ['operations', 'conflicts'], (tx) => countOps(tx))
    : null;
  let response;
  try {
    response = await ctx.transport.push(
      {
        clientSchemaVersion: ctx.schema.version,
        operations: claimed.map(toWire),
        ...(telemetry
          ? {
              telemetry: {
                pending: telemetry.pendingCount,
                failed: telemetry.failedCount,
                conflicts: telemetry.conflictCount,
                storage: ctx.storage.name,
              },
            }
          : {}),
      },
      { deviceId: ctx.deviceId, signal },
    );
  } catch (error) {
    const cls = classifyError(error);
    const tooLargeSingle = cls === 'tooLarge' && claimed.length === 1;
    const failed = await releaseBatch(ctx, claimed, error, cls, tooLargeSingle);
    for (const op of failed)
      out.failed.push({
        op,
        error: { code: 'RECORD_TOO_LARGE', message: 'Operation too large', retryable: false },
      });
    out.error = { cls, error };
    return out;
  }
  // Collect into a fresh object so nothing is reported unless the transaction commits.
  const committed = await ctx.storage.transaction(
    'readwrite',
    ['records', 'operations', 'conflicts', 'meta'],
    async (tx) => {
      const tmp: PushBatchOutcome = { ...out, conflicts: [], failed: [] };
      for (const result of response.results) await applyResult(ctx, tx, result, tmp);
      return tmp;
    },
  );
  return committed;
}
