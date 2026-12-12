import type { ErrorInfo } from '@offline-sync/protocol';
import { isValidName } from '@offline-sync/protocol';
import { NotStartedError, PendingChangesError, ScopeError, StorageError } from '../errors.js';
import type { ConflictView, Listener, SyncEventMap } from '../events.js';
import { Emitter } from '../events.js';
import { INDEX, buildLayout } from '../layout.js';
import type { Platform, Unsubscribe } from '../platform.js';
import { minimalPlatform } from '../platform.js';
import type { Query } from '../query.js';
import { runQuery, toDoc } from '../query.js';
import { DEFAULT_RETRY, randomFraction } from '../retry.js';
import type { RetryOptions } from '../retry.js';
import type { Doc, EntityName, EntityOf, Schema } from '../schema.js';
import type { SyncStatus } from '../status.js';
import { StatusStore } from '../status.js';
import type { OpState, OperationRow } from '../storage/rows.js';
import type { StorageAdapter } from '../storage/types.js';
import type { Transport } from '../transport/types.js';
import { createUuidV7Generator } from '../util/uuid.js';
import { cloneJson, deepEqual } from '../util/json.js';
import type { ConflictResolution } from './conflicts.js';
import { discardOperation, listConflicts, resolveConflict, retryOperation } from './conflicts.js';
import type { EngineContext, EngineOptions } from './context.js';
import { DEFAULT_OPTIONS, META } from './context.js';
import type { SyncResult } from './coordinator.js';
import { SyncCoordinator } from './coordinator.js';
import { runMigrations } from './migrations.js';
import { countOps, getMeta, setMeta } from './records.js';
import { createRecord, deleteRecord, entityDef, findRecordRow, updateRecord } from './writes.js';

export interface OfflineSyncConfig<S extends Schema> {
  schema: S;
  storage: StorageAdapter;
  transport: Transport;
  /** Runtime integration (connectivity, lifecycle, tabs). Defaults to `minimalPlatform()`. */
  platform?: Platform;
  /** Scopes this device synchronizes. Can be changed with `setScopes()`. */
  scopes: readonly string[];
  /** Scope used by `create()` when several scopes are subscribed and none is given. */
  defaultScope?: string;
  /**
   * Key for coordination between tabs (leader election, change notifications). Defaults to the storage
   * adapter's `id`, so clients on the same database coordinate and clients on different databases do not.
   */
  name?: string;
  options?: Partial<Omit<EngineOptions, 'retry'>> & { retry?: Partial<RetryOptions> };
  /**
   * Receives exceptions thrown by event listeners and subscribers. Default: rethrown asynchronously so
   * they reach the runtime's unhandled-error reporting instead of being swallowed.
   */
  onListenerError?: (error: unknown) => void;
}

export interface RecordMeta {
  scope: string;
  version: number | null;
  pendingOps: number;
  failedOps: number;
  hasConflict: boolean;
  remoteDeleted: boolean;
}

export interface Collection<T extends object> {
  create(data: T, options?: { id?: string; scope?: string }): Promise<Doc<T>>;
  update(id: string, patch: Partial<T>): Promise<Doc<T>>;
  delete(id: string): Promise<void>;
  get(id: string): Promise<Doc<T> | undefined>;
  getWithMeta(id: string): Promise<{ doc: Doc<T> | undefined; meta: RecordMeta } | undefined>;
  find(query?: Query<T>): Promise<Doc<T>[]>;
  count(query?: Query<T>): Promise<number>;
  /** Calls `cb` with the current results, then again whenever they change. */
  subscribe(query: Query<T>, cb: (docs: Doc<T>[]) => void, onError?: (error: unknown) => void): Unsubscribe;
}

export interface OperationInfo {
  opId: string;
  entity: string;
  recordId: string;
  scope: string;
  kind: OperationRow['kind'];
  state: OpState;
  attempts: number;
  lastError: (ErrorInfo & { at: number }) | null;
  createdAt: number;
  blockedBy: string | null;
}

export interface OfflineSync<S extends Schema> {
  readonly deviceId: string;
  start(): Promise<void>;
  stop(): Promise<void>;
  pause(): void;
  resume(): void;
  /** Runs push then pull now. Resolves when the cycle ends; network failures are reported, not thrown. */
  syncNow(): Promise<SyncResult>;
  setScopes(scopes: readonly string[]): Promise<void>;
  resetLocalData(options?: { discardPending?: boolean }): Promise<void>;
  collection<N extends EntityName<S>>(name: N): Collection<EntityOf<S, N> & object>;
  /** Function-valued so they can be passed around unbound (e.g. to React's useSyncExternalStore). */
  readonly status: { get: () => SyncStatus; subscribe: (cb: (s: SyncStatus) => void) => Unsubscribe };
  on<K extends keyof SyncEventMap>(event: K, listener: Listener<SyncEventMap[K]>): Unsubscribe;
  readonly conflicts: {
    list(filter?: { entity?: string }): Promise<ConflictView[]>;
    resolve(conflictId: string, resolution: ConflictResolution): Promise<void>;
  };
  readonly operations: {
    list(filter?: { state?: OpState | readonly OpState[] }): Promise<OperationInfo[]>;
    retry(opId: string): Promise<void>;
    discard(opId: string): Promise<void>;
  };
}

function defaultListenerError(error: unknown): void {
  // Rethrow outside the current call stack: visible to window.onerror / process 'uncaughtException'.
  globalThis.setTimeout(() => {
    throw error;
  }, 0);
}

export function createOfflineSync<S extends Schema>(config: OfflineSyncConfig<S>): OfflineSync<S> {
  const platform = config.platform ?? minimalPlatform();
  const onListenerError = config.onListenerError ?? defaultListenerError;
  const options: EngineOptions = {
    ...DEFAULT_OPTIONS,
    ...config.options,
    retry: { ...DEFAULT_RETRY, ...config.options?.retry },
  };
  const uuid = createUuidV7Generator(
    (n) => platform.randomBytes(n),
    () => platform.now(),
  );
  for (const s of config.scopes) {
    if (!isValidName(s)) throw new ScopeError('INVALID_SCOPE', `Invalid scope name "${String(s)}"`);
  }
  if (config.defaultScope !== undefined && !config.scopes.includes(config.defaultScope)) {
    throw new ScopeError('SCOPE_NOT_SUBSCRIBED', 'defaultScope must be one of scopes');
  }

  const emitter = new Emitter<SyncEventMap>((error, event) => {
    if (event === 'syncError') onListenerError(error);
    else {
      emitter.emit('syncError', {
        code: 'LISTENER_ERROR',
        message: error instanceof Error ? error.message : String(error),
        retryable: false,
        during: 'listener',
        at: platform.now(),
      });
      onListenerError(error);
    }
  });
  const status = new StatusStore(onListenerError);

  const ctx: EngineContext = {
    storage: config.storage,
    schema: config.schema,
    platform,
    transport: config.transport,
    options,
    instanceId: uuid(),
    emitter,
    status,
    deviceId: '',
    scopes: [...config.scopes],
    uuid,
    now: () => platform.now(),
    random: () => randomFraction((n) => platform.randomBytes(n)),
    indexedFields: (entity) => config.schema.entities[entity]?.indexes ?? [],
  };

  const name = config.name ?? config.storage.id ?? 'default';
  const layout = buildLayout(config.schema);
  let started = false;
  let coordinator: SyncCoordinator | null = null;
  const collections = new Map<string, Collection<object>>();

  const requireStarted = (): SyncCoordinator => {
    if (!started || !coordinator) throw new NotStartedError();
    return coordinator;
  };

  const afterLocalWrite = async (entity: string, ids: string[]): Promise<void> => {
    emitter.emit('change', { entity, ids, origin: 'local' });
    await coordinator?.notifyLocalWrite(entity, ids);
  };

  async function openAndPrepare(): Promise<void> {
    try {
      await ctx.storage.open(layout);
    } catch (cause) {
      status.update({ blockedReason: 'storageUnavailable' });
      throw new StorageError('STORAGE_UNAVAILABLE', 'Could not open local storage', undefined, { cause });
    }
    await runMigrations(ctx, layout.fingerprint);
    ctx.deviceId = await ctx.storage.transaction('readwrite', ['meta', 'operations'], async (tx) => {
      let id = await getMeta<string>(tx, META.deviceId);
      if (!id) {
        id = uuid();
        await setMeta(tx, META.deviceId, id);
      }
      await setMeta(tx, 'subscribedScopes', ctx.scopes);
      if (platform.exclusive || !ctx.storage.capabilities.sharedAcrossContexts) {
        // Nobody else can be using this storage (single-process platform, or storage that cannot be
        // shared): operations left in flight by a previous run that died are not in flight anymore, so
        // they are sent again at once instead of after their lease expires.
        for (const op of await tx.query('operations', { index: INDEX.opsByState, prefix: ['in_flight'] })) {
          await tx.put('operations', { ...op, state: 'pending', leaseOwner: null, leaseExpiresAt: null });
        }
      }
      return id;
    });
    const lastSyncedAt = await ctx.storage.transaction('readonly', ['meta'], (tx) =>
      getMeta<number>(tx, META.lastSyncedAt),
    );
    // Phase stays 'stopped' until the API is usable: subscribers treat phase !== 'stopped' as "ready".
    status.update({ lastSyncedAt: lastSyncedAt ?? null, blockedReason: null });
  }

  function makeCollection<T extends object>(entity: string): Collection<T> {
    const def = entityDef(ctx, entity);
    const scopesFilter = (): readonly string[] => ctx.scopes;
    const readDoc = async (id: string): Promise<Doc<T> | undefined> => {
      requireStarted();
      const row = await ctx.storage.transaction('readonly', ['records'], (tx) =>
        findRecordRow(tx, entity, id),
      );
      if (!row || row.localDeleted === 1 || !row.local || !ctx.scopes.includes(row.scope)) return undefined;
      return toDoc<T>(row);
    };
    const find = async (query: Query<T> = {}): Promise<Doc<T>[]> => {
      requireStarted();
      return ctx.storage.transaction('readonly', ['records'], (tx) =>
        runQuery<T>(tx, entity, query, def.indexes, scopesFilter()),
      );
    };
    return {
      async create(data, opts = {}) {
        requireStarted();
        const r = await createRecord(ctx, entity, data, opts, config.defaultScope);
        await afterLocalWrite(entity, [r.id]);
        return toDoc<T>(r.row!);
      },
      async update(id, patch) {
        requireStarted();
        const r = await updateRecord(ctx, entity, id, patch);
        await afterLocalWrite(entity, [id]);
        return toDoc<T>(r.row!);
      },
      async delete(id) {
        requireStarted();
        await deleteRecord(ctx, entity, id);
        await afterLocalWrite(entity, [id]);
      },
      get: readDoc,
      async getWithMeta(id) {
        requireStarted();
        const row = await ctx.storage.transaction('readonly', ['records'], (tx) =>
          findRecordRow(tx, entity, id),
        );
        if (!row) return undefined;
        return {
          doc: row.localDeleted === 1 || !row.local ? undefined : toDoc<T>(row),
          meta: {
            scope: row.scope,
            version: row.server?.version ?? null,
            pendingOps: row.pendingOps,
            failedOps: row.failedOps,
            hasConflict: row.hasConflict === 1,
            remoteDeleted: row.remoteDeleted === 1,
          },
        };
      },
      find,
      async count(query) {
        return (await find(query)).length;
      },
      subscribe(query, cb, onError) {
        let active = true;
        let running = false;
        let rerun = false;
        let last: Doc<T>[] | null = null;
        const refresh = async (): Promise<void> => {
          if (running) {
            rerun = true;
            return;
          }
          running = true;
          try {
            do {
              rerun = false;
              const docs = await find(query);
              if (!active) return;
              if (last === null || !deepEqual(docs, last)) {
                last = docs;
                try {
                  cb(cloneJson(docs));
                } catch (error) {
                  onListenerError(error);
                }
              }
            } while (rerun && active);
          } catch (error) {
            if (onError) onError(error);
            else onListenerError(error);
          } finally {
            running = false;
          }
        };
        const off = emitter.on('change', (e) => {
          if (e.entity === entity) void refresh();
        });
        void refresh();
        return () => {
          active = false;
          off();
        };
      },
    };
  }

  const api: OfflineSync<S> = {
    get deviceId() {
      return ctx.deviceId;
    },
    async start() {
      if (started) return;
      await openAndPrepare();
      started = true;
      coordinator = new SyncCoordinator(ctx, name, (entity, ids) =>
        emitter.emit('change', { entity, ids, origin: 'otherTab' }),
      );
      await coordinator.refreshCounts();
      coordinator.start();
      // Settle leadership before returning, so `await start(); await syncNow()` syncs in the leading tab.
      // Bounded, in case a platform reports neither outcome.
      await new Promise<void>((resolve) => {
        const timer = platform.timers.setTimeout(resolve, 1_000);
        void coordinator?.leadershipSettled.then(() => {
          platform.timers.clearTimeout(timer);
          resolve();
        });
      });
      if (status.get().phase === 'stopped') status.update({ phase: 'idle' });
    },
    async stop() {
      if (!started) return;
      started = false;
      await coordinator?.stop();
      coordinator = null;
      await ctx.storage.close();
    },
    pause() {
      requireStarted().pause();
    },
    resume() {
      requireStarted().resume();
    },
    syncNow() {
      return requireStarted().request('manual');
    },
    async setScopes(scopes) {
      for (const s of scopes) {
        if (!isValidName(s)) throw new ScopeError('INVALID_SCOPE', `Invalid scope name "${String(s)}"`);
      }
      ctx.scopes = [...scopes];
      if (started) {
        await ctx.storage.transaction('readwrite', ['meta'], (tx) =>
          setMeta(tx, 'subscribedScopes', ctx.scopes),
        );
        void coordinator?.request('manual');
      }
    },
    async resetLocalData(opts = {}) {
      const wasStarted = started;
      if (!wasStarted) await ctx.storage.open(layout);
      const counts = await ctx.storage.transaction('readonly', ['operations', 'conflicts'], (tx) =>
        countOps(tx),
      );
      const unsynced = counts.pendingCount + counts.failedCount + counts.conflictCount;
      if (unsynced > 0 && !opts.discardPending) throw new PendingChangesError(unsynced);
      if (wasStarted) await api.stop();
      await ctx.storage.destroy();
      if (wasStarted) await api.start(); // new device id, empty data
    },
    collection<N extends EntityName<S>>(entityName: N) {
      let c = collections.get(entityName);
      if (!c) {
        c = makeCollection(entityName);
        collections.set(entityName, c);
      }
      return c as unknown as Collection<EntityOf<S, N> & object>;
    },
    status: { get: status.get, subscribe: status.subscribe },
    on(event, listener) {
      return emitter.on(event, listener);
    },
    conflicts: {
      async list(filter = {}) {
        requireStarted();
        return listConflicts(ctx, filter.entity);
      },
      async resolve(conflictId, resolution) {
        requireStarted();
        const r = await resolveConflict(ctx, conflictId, resolution);
        await afterLocalWrite(r.entity, [r.recordId]);
      },
    },
    operations: {
      async list(filter = {}) {
        requireStarted();
        const states =
          filter.state === undefined ? null : Array.isArray(filter.state) ? filter.state : [filter.state];
        const ops = await ctx.storage.transaction('readonly', ['operations'], (tx) =>
          tx.query('operations', { index: INDEX.opsByLocalSeq }),
        );
        const blocking = new Map<string, string>();
        const out: OperationInfo[] = [];
        for (const op of ops) {
          const k = `${op.scope}\u0000${op.entity}\u0000${op.recordId}`;
          const blockedBy = op.state === 'acknowledged' ? null : (blocking.get(k) ?? null);
          if ((op.state === 'conflict' || op.state === 'failed') && !blocking.has(k))
            blocking.set(k, op.opId);
          if (states && !states.includes(op.state)) continue;
          out.push({
            opId: op.opId,
            entity: op.entity,
            recordId: op.recordId,
            scope: op.scope,
            kind: op.kind,
            state: op.state,
            attempts: op.attempts,
            lastError: op.lastError,
            createdAt: op.createdAt,
            blockedBy,
          });
        }
        return out;
      },
      async retry(opId) {
        requireStarted();
        const op = await retryOperation(ctx, opId);
        await afterLocalWrite(op.entity, [op.recordId]);
      },
      async discard(opId) {
        requireStarted();
        const op = await discardOperation(ctx, opId);
        await afterLocalWrite(op.entity, [op.recordId]);
      },
    },
  };
  return api;
}
