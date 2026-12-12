import type { PullResponse } from '@offline-sync/protocol';
import type { CursorRow, Shadow } from '../storage/rows.js';
import type { ErrorClass } from '../transport/types.js';
import { classifyError } from '../transport/types.js';
import type { EngineContext } from './context.js';
import { META } from './context.js';
import { getMeta, liveOpsOf, recordKey, refreshRecord, setMeta, settleAwaitingPull } from './records.js';

export interface PullOutcome {
  pages: number;
  changes: number;
  /** entity → ids changed locally by this pull */
  changed: Map<string, Set<string>>;
  error: { cls: ErrorClass; error: unknown } | null;
  scopeLost: { removedRecords: number } | null;
  resyncStarted: boolean;
}

const PULL_STORES = ['records', 'operations', 'cursors', 'meta'] as const;

function requestCursor(row: CursorRow | undefined): string | null {
  return row?.resync ? row.resync.cursor : (row?.cursor ?? null);
}

function sameRequestState(a: CursorRow | undefined, b: CursorRow | undefined): boolean {
  return (
    requestCursor(a) === requestCursor(b) &&
    (a?.resync?.generation ?? null) === (b?.resync?.generation ?? null)
  );
}

function mark(changed: Map<string, Set<string>>, entity: string, id: string): void {
  let s = changed.get(entity);
  if (!s) changed.set(entity, (s = new Set()));
  s.add(id);
}

/**
 * Applies one pull page and advances the cursor in the SAME transaction. Compare-and-set on the cursor
 * makes concurrent pullers (other tabs) harmless: a page fetched with a stale cursor is discarded.
 * Returns false if the page was discarded.
 */
async function applyPage(
  ctx: EngineContext,
  scope: string,
  fetchedWith: CursorRow | undefined,
  page: PullResponse,
  changed: Map<string, Set<string>>,
): Promise<boolean> {
  return ctx.storage.transaction('readwrite', PULL_STORES, async (tx) => {
    const current = await tx.get('cursors', scope);
    if (!sameRequestState(current, fetchedWith)) return false;
    const gen = current?.resync?.generation;
    const touched: { entity: string; id: string }[] = [];

    for (const change of page.changes) {
      if (!ctx.schema.entities[change.entity]) continue; // entity unknown to this app version: ignore
      const k = { scope, entity: change.entity, id: change.recordId };
      const row = await tx.get('records', recordKey(k));
      const prev = row?.server ?? null;
      if (!prev || change.version > prev.version) {
        const shadow: Shadow = change.deleted
          ? { data: prev?.data ?? null, version: change.version, deleted: true }
          : { data: change.data, version: change.version, deleted: false };
        await refreshRecord(ctx, tx, k, { shadow, ...(gen !== undefined ? { resyncGen: gen } : {}) });
        touched.push({ entity: change.entity, id: change.recordId });
      } else if (gen !== undefined && row && row.resyncGen !== gen) {
        await tx.put('records', { ...row, resyncGen: gen });
      }
    }

    let next: CursorRow;
    if (current?.resync && gen !== undefined) {
      if (page.hasMore) {
        next = { ...current, resync: { generation: gen, cursor: page.cursor }, updatedAt: ctx.now() };
      } else {
        // Resync complete: records of this scope the server no longer returned are gone on the server.
        const rows = await tx.query('records', { prefix: [scope] });
        for (const row of rows) {
          if (row.resyncGen === gen) continue;
          const k = { scope, entity: row.entity, id: row.id };
          // The record is not on the server: acknowledged ops waiting for a pull are superseded.
          const settled = await settleAwaitingPull(tx, k);
          if (!row.server || row.server.deleted) {
            if (settled) {
              await refreshRecord(ctx, tx, k);
              touched.push({ entity: row.entity, id: row.id });
            }
            continue;
          }
          if ((await liveOpsOf(tx, k)).length > 0) {
            // Unsynced local work stays; the server copy is known to be gone (version unknown).
            await refreshRecord(ctx, tx, k, {
              shadow: { data: row.server.data, version: row.server.version, deleted: true },
            });
          } else {
            // Gone on the server and its tombstone not in the snapshot: forget the record entirely.
            await tx.delete('records', recordKey(k));
          }
          touched.push({ entity: row.entity, id: row.id });
        }
        next = { scope, cursor: page.cursor, resync: null, updatedAt: ctx.now() };
      }
    } else {
      next = { scope, cursor: page.cursor, resync: null, updatedAt: ctx.now() };
    }
    await tx.put('cursors', next);
    for (const t of touched) mark(changed, t.entity, t.id);
    return true;
  });
}

async function startResync(ctx: EngineContext, scope: string): Promise<void> {
  await ctx.storage.transaction('readwrite', ['cursors', 'meta'], async (tx) => {
    const generation = ((await getMeta<number>(tx, META.resyncGeneration)) ?? 0) + 1;
    await setMeta(tx, META.resyncGeneration, generation);
    const current = await tx.get('cursors', scope);
    await tx.put('cursors', {
      scope,
      cursor: current?.cursor ?? null,
      resync: { generation, cursor: null },
      updatedAt: ctx.now(),
    });
  });
}

/** Removes local data of a scope the user can no longer read, except records with unsynced local work. */
async function dropScope(
  ctx: EngineContext,
  scope: string,
  changed: Map<string, Set<string>>,
): Promise<number> {
  return ctx.storage.transaction('readwrite', PULL_STORES, async (tx) => {
    let removed = 0;
    for (const row of await tx.query('records', { prefix: [scope] })) {
      const k = { scope, entity: row.entity, id: row.id };
      if ((await liveOpsOf(tx, k)).length > 0) continue;
      await settleAwaitingPull(tx, k);
      await tx.delete('records', recordKey(k));
      mark(changed, row.entity, row.id);
      removed++;
    }
    await tx.delete('cursors', scope);
    return removed;
  });
}

/** Pulls all pages of one scope. Never throws for network/server failures. */
export async function pullScope(
  ctx: EngineContext,
  scope: string,
  signal: AbortSignal,
): Promise<PullOutcome> {
  const out: PullOutcome = {
    pages: 0,
    changes: 0,
    changed: new Map(),
    error: null,
    scopeLost: null,
    resyncStarted: false,
  };
  let discarded = 0;
  // A pull without a cursor returns a snapshot that may omit tombstones. Records this device already
  // knows from push acknowledgements could have been deleted since, so the first pull of a scope is
  // always run as a resync: whatever the snapshot does not contain is gone on the server.
  const initial = await ctx.storage.transaction('readonly', ['cursors'], (tx) => tx.get('cursors', scope));
  if (!initial || (initial.cursor === null && !initial.resync)) await startResync(ctx, scope);
  for (;;) {
    const cursorRow = await ctx.storage.transaction('readonly', ['cursors'], (tx) =>
      tx.get('cursors', scope),
    );
    let page: PullResponse;
    try {
      page = await ctx.transport.pull(
        { scope, cursor: requestCursor(cursorRow), limit: ctx.options.pullPageSize },
        { deviceId: ctx.deviceId, signal },
      );
    } catch (error) {
      const cls = classifyError(error);
      if (cls === 'cursorExpired' && !cursorRow?.resync) {
        await startResync(ctx, scope);
        out.resyncStarted = true;
        continue;
      }
      if (cls === 'forbidden') {
        out.scopeLost = { removedRecords: await dropScope(ctx, scope, out.changed) };
      }
      out.error = { cls, error };
      return out;
    }
    const applied = await applyPage(ctx, scope, cursorRow, page, out.changed);
    if (!applied) {
      // Another context advanced the cursor meanwhile; re-read it and continue from there.
      if (++discarded > 10) return out;
      continue;
    }
    out.pages++;
    out.changes += page.changes.length;
    if (!page.hasMore) return out;
  }
}
