import type { ConflictKind, ErrorInfo, JsonObject } from '@offline-sync/protocol';

/** Last known server state of a record. For tombstones with local edits, `data` keeps the last known data. */
export interface Shadow {
  data: JsonObject | null;
  version: number;
  deleted: boolean;
}

/** 0/1 flags are numbers because booleans are not valid IndexedDB keys. */
export type Flag = 0 | 1;

export interface RecordRow {
  scope: string;
  entity: string;
  id: string;
  server: Shadow | null;
  /** Local view: shadow ⊕ unacknowledged operations. Null when the record is not visible locally. */
  local: JsonObject | null;
  localDeleted: Flag;
  remoteDeleted: Flag;
  /** Unacknowledged ops (pending, in_flight, retry, conflict) for this record. */
  pendingOps: number;
  failedOps: number;
  hasConflict: Flag;
  resyncGen: number | null;
  updatedAt: number;
  /** Denormalized indexed fields: `idx_<field>`. */
  [indexedField: `idx_${string}`]: string | number | undefined;
}

export type OpState = 'pending' | 'in_flight' | 'retry' | 'conflict' | 'failed' | 'acknowledged';

/** Ops in these states are part of the local view and have not been folded into the shadow. */
export const UNACKNOWLEDGED_STATES: readonly OpState[] = ['pending', 'in_flight', 'retry', 'conflict'];

export interface OperationRow {
  opId: string;
  localSeq: number;
  scope: string;
  entity: string;
  recordId: string;
  kind: 'create' | 'update' | 'delete';
  baseVersion: number | null;
  /** Full data for create; changed fields for update; null for delete. */
  payload: JsonObject | null;
  schemaVersion: number;
  state: OpState;
  attempts: number;
  nextAttemptAt: number | null;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  lastError: (ErrorInfo & { at: number }) | null;
  result: { version: number; seq: string | null } | null;
  /** How an acknowledged op ended. */
  outcome: 'applied' | 'merged' | 'superseded' | null;
  createdAt: number;
  ackedAt: number | null;
  /**
   * Acknowledged through a replayed (duplicate) result, whose snapshot is not stored (ADR-0013): the
   * server applied the op at `result.version`, but this device's shadow has not caught up yet. Until a
   * pull brings that version, the op stays in the local view so the user's change does not appear to
   * revert. Cleared when the server's state supersedes it (resync finds the record gone, scope lost).
   */
  awaitingPull?: boolean;
}

export interface ConflictRow {
  id: string;
  opId: string;
  scope: string;
  entity: string;
  recordId: string;
  kind: ConflictKind;
  fields: string[];
  base: JsonObject | null;
  local: JsonObject | null;
  remote: JsonObject | null;
  remoteVersion: number;
  status: 'open' | 'resolved';
  detectedAt: number;
  resolvedAt: number | null;
}

export interface CursorRow {
  scope: string;
  cursor: string | null;
  updatedAt: number;
  /** Present while a full resync of the scope is in progress. */
  resync: { generation: number; cursor: string | null } | null;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

export interface StoreRows {
  records: RecordRow;
  operations: OperationRow;
  conflicts: ConflictRow;
  cursors: CursorRow;
  meta: MetaRow;
}

export type StoreName = keyof StoreRows;
export const ALL_STORES: readonly StoreName[] = ['records', 'operations', 'conflicts', 'cursors', 'meta'];
