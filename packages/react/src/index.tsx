/**
 * React bindings for OfflineSync. Everything here is optional: the core API works without React, and
 * none of these hooks render UI — the application owns its components.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  INITIAL_STATUS,
  NotStartedError,
  type Collection,
  type ConflictResolution,
  type ConflictView,
  type Doc,
  type EntityName,
  type EntityOf,
  type OfflineSync,
  type OperationInfo,
  type Query,
  type RecordMeta,
  type Schema,
  type SyncEventMap,
  type SyncStatus,
} from '@offline-sync/core';

// The context is untyped at runtime; `createOfflineSyncHooks<S>()` adds the schema's types back.
type AnySync = OfflineSync<Schema>;
const Ctx = createContext<AnySync | null>(null);

/** start()/stop() of one client run one after another (React StrictMode mounts effects twice). */
const lifecycles = new WeakMap<object, Promise<unknown>>();
function enqueue(client: object, step: () => Promise<unknown>): Promise<unknown> {
  const next = (lifecycles.get(client) ?? Promise.resolve()).catch(() => undefined).then(step);
  lifecycles.set(client, next);
  return next;
}

function rethrowAsync(error: unknown): void {
  globalThis.setTimeout(() => {
    throw error;
  }, 0);
}

export interface OfflineSyncProviderProps {
  client: OfflineSync<never> | AnySync;
  /**
   * Start the client when the provider mounts and stop it on unmount (default true). Set false if the
   * application starts and stops the client itself.
   */
  manageLifecycle?: boolean;
  /** Receives an error thrown by `start()` (e.g. storage unavailable). Default: rethrown asynchronously. */
  onStartError?: (error: unknown) => void;
  children?: ReactNode;
}

export function OfflineSyncProvider(props: OfflineSyncProviderProps): ReactNode {
  const client = props.client as AnySync;
  const manage = props.manageLifecycle ?? true;
  const onStartError = useRef(props.onStartError);
  onStartError.current = props.onStartError;
  useEffect(() => {
    if (!manage) return;
    enqueue(client, () => client.start()).catch((error: unknown) =>
      (onStartError.current ?? rethrowAsync)(error),
    );
    return () => {
      enqueue(client, () => client.stop()).catch(rethrowAsync);
    };
  }, [client, manage]);
  return <Ctx.Provider value={client}>{props.children}</Ctx.Provider>;
}

export function useOfflineSync(): AnySync {
  const client = useContext(Ctx);
  if (!client) throw new Error('useOfflineSync must be used inside <OfflineSyncProvider>');
  return client;
}

/** Current sync status; re-renders on change. Server rendering sees `INITIAL_STATUS`. */
export function useSyncStatus(): SyncStatus {
  const client = useOfflineSync();
  return useSyncExternalStore(client.status.subscribe, client.status.get, () => INITIAL_STATUS);
}

/** Whether the client is started and its local data can be read and written. */
export function useOfflineReady(): boolean {
  return useSyncStatus().phase !== 'stopped';
}

export interface QueryState<T> {
  data: T;
  /** True until the first result is available (local reads; never waits for the network). */
  loading: boolean;
  error: unknown;
}

/**
 * Stable identity for a query object written inline (`{ where: { done: false } }`): compared by content.
 * A `filter` function is compared by identity — wrap it in useCallback, or every render re-subscribes.
 */
function useStableQuery<T>(query: Query<T>): Query<T> {
  const { filter, ...data } = query;
  const key = JSON.stringify(data);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures the query's data
  return useMemo(() => query, [key, filter]);
}

/**
 * Live query over local data. Results update on local writes, synced remote changes and writes in other
 * tabs. Reads are local, so this works offline.
 */
export function useOfflineQuery<T extends object = Record<string, unknown>>(
  entity: string,
  query: Query<T> = {},
): QueryState<Doc<T>[]> {
  const client = useOfflineSync();
  const ready = useOfflineReady();
  const q = useStableQuery(query);
  const [state, setState] = useState<QueryState<Doc<T>[]>>({ data: [], loading: true, error: null });
  useEffect(() => {
    if (!ready) return;
    const collection = client.collection(entity) as unknown as Collection<T>;
    return collection.subscribe(
      q,
      (docs) => setState({ data: docs, loading: false, error: null }),
      (error) => {
        if (error instanceof NotStartedError) return; // stopping; the next start re-subscribes
        setState((s) => ({ ...s, loading: false, error }));
      },
    );
  }, [client, entity, q, ready]);
  return state;
}

/** One record by id, with its sync metadata (pending/failed operations, conflicts). */
export function useOfflineRecord<T extends object = Record<string, unknown>>(
  entity: string,
  id: string | null | undefined,
): QueryState<Doc<T> | undefined> & { meta: RecordMeta | undefined } {
  const client = useOfflineSync();
  const ready = useOfflineReady();
  const [state, setState] = useState<QueryState<Doc<T> | undefined> & { meta: RecordMeta | undefined }>({
    data: undefined,
    meta: undefined,
    loading: true,
    error: null,
  });
  useEffect(() => {
    if (!ready) return;
    if (!id) {
      setState({ data: undefined, meta: undefined, loading: false, error: null });
      return;
    }
    const collection = client.collection(entity) as unknown as Collection<T>;
    let active = true;
    const load = (): void => {
      collection.getWithMeta(id).then(
        (r) => {
          if (active) setState({ data: r?.doc, meta: r?.meta, loading: false, error: null });
        },
        (error: unknown) => {
          if (active && !(error instanceof NotStartedError))
            setState((s) => ({ ...s, loading: false, error }));
        },
      );
    };
    load();
    const off = client.on('change', (e) => {
      if (e.entity === entity && e.ids.includes(id)) load();
    });
    // Pending/failed counts also change when the server acknowledges or rejects an operation.
    const offStatus = client.status.subscribe(load);
    return () => {
      active = false;
      off();
      offStatus();
    };
  }, [client, entity, id, ready]);
  return state;
}

// Function-valued properties (not methods), so destructuring `const { create } = ...` is safe.
export interface Mutations<T extends object> {
  create: (data: T, options?: { id?: string; scope?: string }) => Promise<Doc<T>>;
  update: (id: string, patch: Partial<T>) => Promise<Doc<T>>;
  remove: (id: string) => Promise<void>;
}

/**
 * Local writes. Each resolves once the change and its operation are durably stored locally; syncing
 * happens afterwards. Rejects with NotStartedError if the client has not started yet.
 */
export function useOfflineMutation<T extends object = Record<string, unknown>>(entity: string): Mutations<T> {
  const client = useOfflineSync();
  return useMemo(() => {
    const c = (): Collection<T> => client.collection(entity) as Collection<T>;
    return {
      create: (data, options) => c().create(data, options),
      update: (id, patch) => c().update(id, patch),
      remove: (id) => c().delete(id),
    };
  }, [client, entity]);
}

/** Subscribes to an engine event for the lifetime of the component. */
export function useSyncEvent<K extends keyof SyncEventMap>(
  event: K,
  listener: (payload: SyncEventMap[K]) => void,
): void {
  const client = useOfflineSync();
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => client.on(event, (p) => ref.current(p)), [client, event]);
}

/** Reloads `load()` when the status changes (counts move with every operation state change). */
function useStatusBackedList<T>(
  load: (client: AnySync) => Promise<T[]>,
  deps: unknown[],
): QueryState<T[]> & { reload: () => void } {
  const client = useOfflineSync();
  const status = useSyncStatus();
  const ready = status.phase !== 'stopped';
  const [state, setState] = useState<QueryState<T[]>>({ data: [], loading: true, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    load(client).then(
      (data) => {
        if (active) setState({ data, loading: false, error: null });
      },
      (error: unknown) => {
        if (active && !(error instanceof NotStartedError)) setState((s) => ({ ...s, loading: false, error }));
      },
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `load` is described by `deps`
  }, [client, ready, status.pendingCount, status.failedCount, status.conflictCount, tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

/** Open conflicts, for the application's own resolution UI. */
export type ConflictsState = QueryState<ConflictView[]> & {
  resolve: (conflictId: string, resolution: ConflictResolution) => Promise<void>;
};

export function useConflicts(entity?: string): ConflictsState {
  const client = useOfflineSync();
  const { reload, ...list } = useStatusBackedList(
    (c) => c.conflicts.list(entity ? { entity } : {}),
    [entity],
  );
  const resolve = useCallback(
    async (conflictId: string, resolution: ConflictResolution) => {
      await client.conflicts.resolve(conflictId, resolution);
      reload();
    },
    [client, reload],
  );
  return { ...list, resolve };
}

/** Operations in the given states (default: failed), with retry and discard actions. */
export type OperationsState = QueryState<OperationInfo[]> & {
  retry: (opId: string) => Promise<void>;
  discard: (opId: string) => Promise<void>;
};

export function useOperations(
  states: OperationInfo['state'] | readonly OperationInfo['state'][] = 'failed',
): OperationsState {
  const client = useOfflineSync();
  const key = JSON.stringify(states);
  const { reload, ...list } = useStatusBackedList((c) => c.operations.list({ state: states }), [key]);
  const retry = useCallback(
    async (opId: string) => {
      await client.operations.retry(opId);
      reload();
    },
    [client, reload],
  );
  const discard = useCallback(
    async (opId: string) => {
      await client.operations.discard(opId);
      reload();
    },
    [client, reload],
  );
  return { ...list, retry, discard };
}

export interface TypedHooks<S extends Schema> {
  useOfflineSync: () => OfflineSync<S>;
  useOfflineQuery: <N extends EntityName<S>>(
    entity: N,
    query?: Query<EntityOf<S, N>>,
  ) => QueryState<Doc<EntityOf<S, N>>[]>;
  useOfflineRecord: <N extends EntityName<S>>(
    entity: N,
    id: string | null | undefined,
  ) => QueryState<Doc<EntityOf<S, N>> | undefined> & { meta: RecordMeta | undefined };
  useOfflineMutation: <N extends EntityName<S>>(entity: N) => Mutations<EntityOf<S, N> & object>;
  useConflicts: (entity?: EntityName<S>) => ConflictsState;
}

/**
 * Typed hooks for one schema (the same hooks as the untyped exports, with entity names and record types
 * checked against the schema):
 *
 *   export const { useOfflineQuery, useOfflineMutation } = createOfflineSyncHooks<typeof schema>();
 *   const { data } = useOfflineQuery('tasks', { where: { done: false } }); // data: Doc<Task>[]
 */
export function createOfflineSyncHooks<S extends Schema>(): TypedHooks<S> {
  return {
    useOfflineSync: useOfflineSync,
    useOfflineQuery: useOfflineQuery,
    useOfflineRecord: useOfflineRecord,
    useOfflineMutation: useOfflineMutation,
    useConflicts,
  };
}
