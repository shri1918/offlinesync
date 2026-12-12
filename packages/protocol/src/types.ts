/** JSON value types used on the wire. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

export const PROTOCOL_VERSION = 1;

export const HEADERS = {
  protocol: 'OfflineSync-Protocol',
  project: 'OfflineSync-Project',
  device: 'OfflineSync-Device',
  client: 'OfflineSync-Client',
  requestId: 'X-Request-Id',
} as const;

export type OperationKind = 'create' | 'update' | 'delete';

interface OperationBase {
  opId: string;
  scope: string;
  entity: string;
  recordId: string;
  clientTime?: string;
}

export interface CreateOperation extends OperationBase {
  kind: 'create';
  baseVersion: null;
  data: JsonObject;
}

/**
 * `baseVersion` is the server version the device last saw for this record. `0` means the device has
 * never seen a server version (for example, an update to a record it created that is not yet acknowledged).
 */
export interface UpdateOperation extends OperationBase {
  kind: 'update';
  baseVersion: number;
  changes: JsonObject;
}

export interface DeleteOperation extends OperationBase {
  kind: 'delete';
  baseVersion: number;
}

export type PushOperation = CreateOperation | UpdateOperation | DeleteOperation;

export interface ClientTelemetry {
  pending?: number;
  failed?: number;
  conflicts?: number;
  storage?: string;
  persisted?: boolean;
}

export interface PushRequest {
  clientSchemaVersion: number;
  operations: PushOperation[];
  telemetry?: ClientTelemetry;
}

/** A record as the server currently holds it. `data` is null for tombstones. */
export interface ServerRecord {
  data: JsonObject | null;
  version: number;
  deleted: boolean;
}

export type ConflictKind = 'update_update' | 'delete_update' | 'update_delete';

export interface ConflictInfo {
  conflictId: string;
  kind: ConflictKind;
  fields: string[];
  server: ServerRecord;
}

export interface ErrorInfo {
  code: string;
  message: string;
  retryable: boolean;
  details?: JsonObject;
}

export interface AppliedResult {
  opId: string;
  status: 'applied';
  version: number;
  seq: string;
  record: ServerRecord;
  duplicate?: boolean;
}

export interface MergedResult {
  opId: string;
  status: 'merged';
  version: number;
  seq: string | null;
  record: ServerRecord;
  autoResolvedConflictId?: string;
  duplicate?: boolean;
}

export interface ConflictResult {
  opId: string;
  status: 'conflict';
  conflict: ConflictInfo;
  duplicate?: boolean;
}

export interface RejectedResult {
  opId: string;
  status: 'rejected';
  error: ErrorInfo;
  duplicate?: boolean;
}

export interface DeferredResult {
  opId: string;
  status: 'deferred';
  error: ErrorInfo;
}

export type PushResult = AppliedResult | MergedResult | ConflictResult | RejectedResult | DeferredResult;

export interface PushResponse {
  results: PushResult[];
  serverTime: string;
}

export interface PullRequest {
  scope: string;
  cursor: string | null;
  limit: number;
}

export interface PullChange {
  entity: string;
  recordId: string;
  version: number;
  seq: string;
  deleted: boolean;
  data: JsonObject | null;
}

export interface PullResponse {
  scope: string;
  changes: PullChange[];
  cursor: string;
  hasMore: boolean;
  serverTime: string;
}

export interface StatusResponse {
  protocolVersions: number[];
  server: { name: string; version: string };
  project: string;
  limits: {
    maxPushOperations: number;
    maxBodyBytes: number;
    maxRecordBytes: number;
    maxPullLimit: number;
  };
  idempotencyRetentionDays: number | null;
  conflictDetection: 'field' | 'version';
  schema: { minClientSchemaVersion: number; currentSchemaVersion: number };
  device: { status: 'active' | 'revoked'; resyncRequested: boolean };
  serverTime: string;
}

export interface ErrorEnvelope {
  error: ErrorInfo;
}
