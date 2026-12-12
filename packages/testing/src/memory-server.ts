/**
 * In-process implementation of the OfflineSync protocol v1, FOR TESTS ONLY.
 *
 * It follows the normative rules of docs/architecture/05-sync-protocol.md and 02 §5 (field-level
 * conflict detection) and is the reference model the SDK's property tests run against. It keeps state in
 * memory and is not a production server: use the self-hosted reference server (server/python) for that.
 */
import type {
  ConflictKind,
  ErrorInfo,
  JsonObject,
  PullChange,
  PushOperation,
  PushResult,
  ServerRecord,
  StatusResponse,
} from '@offline-sync/protocol';
import { HEADERS, isValidName, validatePushRequest } from '@offline-sync/protocol';

export type ScopeAccess = 'none' | 'read' | 'readwrite';
export type ConflictPolicy = 'manual' | 'lastWriteWins' | 'serverWins';

export interface EntityPolicy {
  conflict?: ConflictPolicy;
  readOnlyFields?: string[];
  /** Fields that conflict as a unit. */
  fieldGroups?: string[][];
  onDeleteUpdate?: 'manual' | 'deleteWins' | 'updateWins';
}

export interface MemoryServerOptions {
  project?: string;
  /** If given, only these entities are accepted. */
  entities?: Record<string, EntityPolicy>;
  /** Maps a bearer token to a principal; return null to answer 401. Default: token or "anonymous". */
  authenticate?: (token: string | null) => string | null;
  scopeAccess?: (principal: string, scope: string) => ScopeAccess;
  /** Return an error to reject a write. */
  authorizeWrite?: (principal: string, op: PushOperation, current: StoredRecord | null) => ErrorInfo | null;
  /** Validates the record that would result from an op; return a message to reject it. */
  validate?: (entity: string, data: JsonObject) => string | null;
  minClientSchemaVersion?: number;
  currentSchemaVersion?: number;
  maxPushOperations?: number;
  maxPullLimit?: number;
  maxBodyBytes?: number;
}

export interface StoredRecord {
  scope: string;
  entity: string;
  id: string;
  version: number;
  data: JsonObject | null;
  /** Last data before deletion, used when an update resurrects a record. */
  lastData: JsonObject | null;
  deleted: boolean;
  fieldMeta: Record<string, { v: number; d: string }>;
  lastSeq: number;
}

export interface StoredOperation {
  opId: string;
  hash: string;
  deviceId: string;
  principal: string;
  entity: string;
  recordId: string;
  scope: string;
  result: PushResult;
  /** Whether this op changed the record (bumped its version). */
  changed: boolean;
}

export interface StoredConflict {
  id: string;
  opId: string;
  deviceId: string;
  scope: string;
  entity: string;
  recordId: string;
  kind: ConflictKind;
  fields: string[];
  incoming: JsonObject | null;
  serverValues: JsonObject | null;
  policy: ConflictPolicy | 'deleteWins' | 'updateWins';
  status: 'open' | 'auto_resolved';
}

interface State {
  scopes: Map<string, { lastSeq: number; tombstoneHorizon: number }>;
  records: Map<string, StoredRecord>;
  ops: Map<string, StoredOperation>;
  conflicts: StoredConflict[];
  devices: Map<string, { principal: string; telemetry: unknown; revoked: boolean; resyncRequested: boolean }>;
  nextConflict: number;
}

const DELETED_META = '_os_deleted';

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function cloneState(s: State): State {
  return {
    scopes: new Map([...s.scopes].map(([k, v]) => [k, { ...v }])),
    records: new Map([...s.records].map(([k, v]) => [k, clone(v)])),
    ops: new Map(s.ops), // stored operations are immutable once written
    conflicts: [...s.conflicts],
    devices: new Map([...s.devices].map(([k, v]) => [k, { ...v }])),
    nextConflict: s.nextConflict,
  };
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

function encodeCursor(seq: number): string {
  return btoa(JSON.stringify({ v: 1, s: String(seq) }))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decodeCursor(cursor: string): number | null {
  try {
    const b64 = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))) as {
      v?: unknown;
      s?: unknown;
    };
    if (parsed.v !== 1 || typeof parsed.s !== 'string' || !/^(0|[1-9][0-9]*)$/.test(parsed.s)) return null;
    return Number(parsed.s);
  } catch {
    return null;
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const errorResponse = (
  status: number,
  code: string,
  message: string,
  retryable = false,
  headers: Record<string, string> = {},
): Response => json(status, { error: { code, message, retryable } }, headers);

const opError = (code: string, message: string, retryable = false): ErrorInfo => ({
  code,
  message,
  retryable,
});

export class MemoryServer {
  readonly project: string;
  private state: State = {
    scopes: new Map(),
    records: new Map(),
    ops: new Map(),
    conflicts: [],
    devices: new Map(),
    nextConflict: 1,
  };
  /** Test hooks. */
  readonly faults = {
    /** Return true to make the next push fail at commit time (nothing is applied, 503). */
    failCommit: (): boolean => false,
    /** Return true to answer 503 before doing anything. */
    unavailable: (): boolean => false,
  };
  /** Count of requests by endpoint, for assertions. */
  readonly requests = { push: 0, pull: 0, status: 0 };

  constructor(private readonly options: MemoryServerOptions = {}) {
    this.project = options.project ?? 'test';
  }

  // ---------------------------------------------------------------- inspection helpers for tests

  /** Current records (including tombstones), optionally of one scope. */
  records(scope?: string): StoredRecord[] {
    return [...this.state.records.values()]
      .filter((r) => scope === undefined || r.scope === scope)
      .map(clone);
  }

  record(entity: string, id: string): StoredRecord | undefined {
    const r = this.state.records.get(`${entity}\u0000${id}`);
    return r ? clone(r) : undefined;
  }

  operations(): StoredOperation[] {
    return [...this.state.ops.values()].map(clone);
  }

  conflicts(): StoredConflict[] {
    return this.state.conflicts.map(clone);
  }

  lastSeq(scope: string): number {
    return this.state.scopes.get(scope)?.lastSeq ?? 0;
  }

  /** Deletes tombstones of a scope and raises its horizon: older cursors get 410 CURSOR_EXPIRED. */
  collectTombstones(scope: string): number {
    const s = this.state.scopes.get(scope);
    if (!s) return 0;
    let removed = 0;
    for (const [k, r] of this.state.records) {
      if (r.scope === scope && r.deleted) {
        this.state.records.delete(k);
        removed++;
      }
    }
    s.tombstoneHorizon = s.lastSeq;
    return removed;
  }

  /** Server-side write (e.g. by another service), as if done by device "server". */
  serverWrite(scope: string, entity: string, id: string, data: JsonObject | null): void {
    const s = this.ensureScope(this.state, scope);
    const key = `${entity}\u0000${id}`;
    const existing = this.state.records.get(key);
    const seq = ++s.lastSeq;
    const version = (existing?.version ?? 0) + 1;
    const fieldMeta = { ...(existing?.fieldMeta ?? {}) };
    if (data === null) fieldMeta[DELETED_META] = { v: version, d: 'server' };
    else for (const f of Object.keys(data)) fieldMeta[f] = { v: version, d: 'server' };
    this.state.records.set(key, {
      scope,
      entity,
      id,
      version,
      data: data === null ? null : { ...(existing?.data ?? {}), ...data },
      lastData: data === null ? (existing?.data ?? null) : null,
      deleted: data === null,
      fieldMeta,
      lastSeq: seq,
    });
  }

  // ---------------------------------------------------------------- HTTP surface

  /** A fetch-compatible function; pass it to httpTransport({ fetch }). */
  readonly fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    await Promise.resolve(); // behave asynchronously like a real network call
    if (init.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const url = new URL(input);
    const headers = new Headers(init.headers);
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    try {
      if (this.faults.unavailable())
        return errorResponse(503, 'UNAVAILABLE', 'Unavailable', true, { 'Retry-After': '0' });
      if (headers.get(HEADERS.protocol) !== '1') {
        return errorResponse(426, 'PROTOCOL_UPGRADE_REQUIRED', 'Unsupported protocol version');
      }
      if (headers.get(HEADERS.project) !== this.project)
        return errorResponse(404, 'UNKNOWN_PROJECT', 'Unknown project');
      const auth = headers.get('Authorization');
      const token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
      const principal = (this.options.authenticate ?? ((t) => t ?? 'anonymous'))(token);
      if (principal === null) return errorResponse(401, 'UNAUTHENTICATED', 'Invalid or expired token');
      const deviceId = headers.get(HEADERS.device);
      if (!deviceId) return errorResponse(400, 'MALFORMED_REQUEST', 'Missing device header');
      const device = this.state.devices.get(deviceId);
      if (device && device.principal !== principal) {
        return errorResponse(403, 'DEVICE_OWNED_BY_OTHER_PRINCIPAL', 'Device belongs to another user');
      }
      if (device?.revoked) return errorResponse(403, 'DEVICE_REVOKED', 'Device revoked');
      if (!device) {
        this.state.devices.set(deviceId, {
          principal,
          telemetry: null,
          revoked: false,
          resyncRequested: false,
        });
      }

      if (method === 'POST' && path.endsWith('/push')) {
        this.requests.push++;
        const body = typeof init.body === 'string' ? init.body : '';
        if (body.length > (this.options.maxBodyBytes ?? 1_048_576)) {
          return errorResponse(413, 'PAYLOAD_TOO_LARGE', 'Body too large');
        }
        return this.push(body, principal, deviceId);
      }
      if (method === 'GET' && path.endsWith('/pull')) {
        this.requests.pull++;
        return this.pull(url, principal);
      }
      if (method === 'GET' && path.endsWith('/status')) {
        this.requests.status++;
        return this.status(deviceId);
      }
      if (method === 'POST' && path.endsWith('/attachments')) {
        return errorResponse(501, 'NOT_IMPLEMENTED', 'Attachments are not implemented');
      }
      return errorResponse(404, 'MALFORMED_REQUEST', 'Unknown endpoint');
    } catch (error) {
      return errorResponse(500, 'INTERNAL_ERROR', error instanceof Error ? error.message : 'error', true);
    }
  };

  private access(principal: string, scope: string): ScopeAccess {
    return (this.options.scopeAccess ?? (() => 'readwrite'))(principal, scope);
  }

  private ensureScope(state: State, scope: string): { lastSeq: number; tombstoneHorizon: number } {
    let s = state.scopes.get(scope);
    if (!s) state.scopes.set(scope, (s = { lastSeq: 0, tombstoneHorizon: 0 }));
    return s;
  }

  private push(body: string, principal: string, deviceId: string): Response {
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return errorResponse(400, 'MALFORMED_REQUEST', 'Body is not JSON');
    }
    const max = this.options.maxPushOperations ?? 500;
    if (
      typeof raw === 'object' &&
      raw !== null &&
      Array.isArray((raw as { operations?: unknown }).operations)
    ) {
      if ((raw as { operations: unknown[] }).operations.length > max) {
        return errorResponse(413, 'PAYLOAD_TOO_LARGE', `At most ${max} operations per push`);
      }
    }
    const v = validatePushRequest(raw, max);
    if (!v.ok) return errorResponse(400, 'MALFORMED_REQUEST', v.error);
    const req = v.value;
    if (req.clientSchemaVersion < (this.options.minClientSchemaVersion ?? 0)) {
      return errorResponse(426, 'SCHEMA_UPGRADE_REQUIRED', 'Client schema version too old');
    }

    // One transaction: work on a draft, publish atomically.
    const draft = cloneState(this.state);
    const dev = draft.devices.get(deviceId);
    if (dev && req.telemetry) dev.telemetry = req.telemetry;
    const blocked = new Set<string>();
    const results: PushResult[] = [];
    for (const op of req.operations) {
      const hash = stable({ ...op, clientTime: undefined });
      const prior = draft.ops.get(op.opId);
      if (prior) {
        results.push(
          prior.hash === hash
            ? ({ ...prior.result, duplicate: true } as PushResult)
            : {
                opId: op.opId,
                status: 'rejected',
                error: opError('IDEMPOTENCY_KEY_REUSED', 'opId reused with different content'),
              },
        );
        continue;
      }
      const rk = `${op.entity}\u0000${op.recordId}`;
      if (blocked.has(rk)) {
        results.push({
          opId: op.opId,
          status: 'deferred',
          error: opError(
            'BLOCKED_BY_PRIOR_OPERATION',
            'An earlier operation on this record was not applied',
            true,
          ),
        });
        continue;
      }
      const { result, changed } = this.applyOp(draft, op, principal, deviceId);
      if (result.status === 'deferred') {
        results.push(result);
        continue;
      }
      draft.ops.set(op.opId, {
        opId: op.opId,
        hash,
        deviceId,
        principal,
        entity: op.entity,
        recordId: op.recordId,
        scope: op.scope,
        result,
        changed,
      });
      if (result.status === 'conflict' || result.status === 'rejected') blocked.add(rk);
      results.push(result);
    }
    if (this.faults.failCommit()) {
      return errorResponse(503, 'TEMPORARY_FAILURE', 'Commit failed', true, { 'Retry-After': '0' });
    }
    this.state = draft;
    return json(200, { results, serverTime: new Date().toISOString() });
  }

  private applyOp(
    s: State,
    op: PushOperation,
    principal: string,
    deviceId: string,
  ): { result: PushResult; changed: boolean } {
    const reject = (code: string, message: string): { result: PushResult; changed: boolean } => ({
      result: { opId: op.opId, status: 'rejected', error: opError(code, message) },
      changed: false,
    });
    const policy: EntityPolicy | undefined = this.options.entities?.[op.entity];
    if (this.options.entities && !policy) return reject('UNKNOWN_ENTITY', `Unknown entity ${op.entity}`);
    if (this.access(principal, op.scope) !== 'readwrite')
      return reject('FORBIDDEN', 'No write access to scope');

    const key = `${op.entity}\u0000${op.recordId}`;
    const current = s.records.get(key) ?? null;
    if (current && current.scope !== op.scope)
      return reject('SCOPE_MISMATCH', 'Record belongs to another scope');
    const denied = this.options.authorizeWrite?.(principal, op, current ? clone(current) : null);
    if (denied) return { result: { opId: op.opId, status: 'rejected', error: denied }, changed: false };

    const readOnly = policy?.readOnlyFields ?? [];
    const written =
      op.kind === 'create' ? Object.keys(op.data) : op.kind === 'update' ? Object.keys(op.changes) : [];
    const ro = written.filter((f) => readOnly.includes(f));
    if (ro.length) return reject('FIELD_READ_ONLY', `Read-only fields: ${ro.join(', ')}`);

    const scope = this.ensureScope(s, op.scope);
    const serverRecord = (r: StoredRecord): ServerRecord => ({
      data: r.deleted ? null : clone(r.data),
      version: r.version,
      deleted: r.deleted,
    });
    const validate = (data: JsonObject): string | null => this.options.validate?.(op.entity, data) ?? null;
    const changedByOther = (field: string, base: number): boolean => {
      const m = current?.fieldMeta[field];
      return !!m && m.v > base && m.d !== deviceId;
    };
    const newConflict = (
      kind: ConflictKind,
      fields: string[],
      pol: StoredConflict['policy'],
      status: StoredConflict['status'],
    ): string => {
      const id = `c_${s.nextConflict++}`;
      s.conflicts.push({
        id,
        opId: op.opId,
        deviceId,
        scope: op.scope,
        entity: op.entity,
        recordId: op.recordId,
        kind,
        fields,
        incoming: op.kind === 'create' ? op.data : op.kind === 'update' ? op.changes : null,
        serverValues: current ? clone(current.deleted ? current.lastData : current.data) : null,
        policy: pol,
        status,
      });
      return id;
    };
    const write = (rec: StoredRecord, fields: string[], deleted: boolean): StoredRecord => {
      const version = rec.version + 1;
      const seq = ++scope.lastSeq;
      const next: StoredRecord = { ...rec, version, lastSeq: seq, deleted, fieldMeta: { ...rec.fieldMeta } };
      for (const f of fields) next.fieldMeta[f] = { v: version, d: deviceId };
      if (deleted) next.fieldMeta[DELETED_META] = { v: version, d: deviceId };
      s.records.set(key, next);
      return next;
    };
    const applied = (r: StoredRecord, status: 'applied' | 'merged' = 'applied', conflictId?: string) => ({
      result: {
        opId: op.opId,
        status,
        version: r.version,
        seq: String(r.lastSeq),
        record: serverRecord(r),
        ...(conflictId ? { autoResolvedConflictId: conflictId } : {}),
      } as PushResult,
      changed: true,
    });
    const unchanged = (r: StoredRecord, conflictId: string) => ({
      result: {
        opId: op.opId,
        status: 'merged',
        version: r.version,
        seq: null,
        record: serverRecord(r),
        autoResolvedConflictId: conflictId,
      } as PushResult,
      changed: false,
    });
    const conflict = (kind: ConflictKind, fields: string[]) => ({
      result: {
        opId: op.opId,
        status: 'conflict',
        conflict: {
          conflictId: newConflict(kind, fields, 'manual', 'open'),
          kind,
          fields,
          server: serverRecord(current!),
        },
      } as PushResult,
      changed: false,
    });

    switch (op.kind) {
      case 'create': {
        if (current) return reject('ALREADY_EXISTS', 'Record already exists');
        const problem = validate(op.data);
        if (problem) return reject('VALIDATION_FAILED', problem);
        const rec: StoredRecord = {
          scope: op.scope,
          entity: op.entity,
          id: op.recordId,
          version: 0,
          data: clone(op.data),
          lastData: null,
          deleted: false,
          fieldMeta: {},
          lastSeq: 0,
        };
        return applied(write(rec, Object.keys(op.data), false));
      }

      case 'update': {
        if (!current) return reject('RECORD_NOT_FOUND', 'Record not found');
        const base = op.baseVersion;
        if (current.deleted) {
          const deletedByOther = changedByOther(DELETED_META, base);
          if (deletedByOther) {
            const mode = policy?.onDeleteUpdate ?? 'manual';
            if (mode === 'manual') return conflict('delete_update', Object.keys(op.changes));
            if (mode === 'deleteWins') {
              return unchanged(
                current,
                newConflict('delete_update', Object.keys(op.changes), 'deleteWins', 'auto_resolved'),
              );
            }
          }
          // Resurrection: the device knew about the deletion (or the policy says the update wins).
          const data = { ...(current.lastData ?? {}), ...op.changes };
          const problem = validate(data);
          if (problem) return reject('VALIDATION_FAILED', problem);
          const conflictId = deletedByOther
            ? newConflict('delete_update', Object.keys(op.changes), 'updateWins', 'auto_resolved')
            : undefined;
          const next = write({ ...current, data, lastData: null }, Object.keys(data), false);
          return applied(next, conflictId ? 'merged' : 'applied', conflictId);
        }

        const fields = Object.keys(op.changes);
        const groups = policy?.fieldGroups ?? [];
        const overlap = new Set<string>();
        for (const f of fields) {
          if (changedByOther(f, base)) overlap.add(f);
          for (const g of groups) {
            if (g.includes(f) && g.some((x) => changedByOther(x, base))) overlap.add(f);
          }
        }
        let changes = { ...op.changes };
        let conflictId: string | undefined;
        if (overlap.size > 0) {
          const mode = policy?.conflict ?? 'manual';
          if (mode === 'manual') return conflict('update_update', [...overlap]);
          conflictId = newConflict('update_update', [...overlap], mode, 'auto_resolved');
          if (mode === 'serverWins') {
            for (const f of overlap) delete changes[f];
            if (Object.keys(changes).length === 0) return unchanged(current, conflictId);
          }
        }
        const data = { ...(current.data ?? {}), ...changes };
        const problem = validate(data);
        if (problem) return reject('VALIDATION_FAILED', problem);
        changes = clone(changes);
        const next = write({ ...current, data }, Object.keys(changes), false);
        return applied(next, conflictId ? 'merged' : 'applied', conflictId);
      }

      case 'delete': {
        if (!current) return reject('RECORD_NOT_FOUND', 'Record not found');
        if (current.deleted) {
          // Already deleted (by anyone): nothing to do, nothing lost.
          return {
            result: {
              opId: op.opId,
              status: 'merged',
              version: current.version,
              seq: null,
              record: serverRecord(current),
            },
            changed: false,
          };
        }
        const changedFields = Object.keys(current.fieldMeta).filter(
          (f) => f !== DELETED_META && changedByOther(f, op.baseVersion),
        );
        let conflictId: string | undefined;
        if (changedFields.length > 0) {
          const mode = policy?.conflict ?? 'manual';
          if (mode === 'manual') return conflict('update_delete', changedFields);
          conflictId = newConflict('update_delete', changedFields, mode, 'auto_resolved');
          if (mode === 'serverWins') return unchanged(current, conflictId);
        }
        const next = write({ ...current, lastData: current.data, data: null }, [], true);
        return applied(next, conflictId ? 'merged' : 'applied', conflictId);
      }
    }
  }

  private pull(url: URL, principal: string): Response {
    const scope = url.searchParams.get('scope');
    if (!scope || !isValidName(scope)) return errorResponse(400, 'MALFORMED_REQUEST', 'scope is required');
    const access = this.access(principal, scope);
    if (access === 'none') return errorResponse(403, 'FORBIDDEN', 'No read access to scope');
    const limitRaw = Number(url.searchParams.get('limit') ?? '500');
    const limit = Math.max(
      1,
      Math.min(this.options.maxPullLimit ?? 1000, Number.isFinite(limitRaw) ? limitRaw : 500),
    );
    const cursorParam = url.searchParams.get('cursor');
    let fromSeq = 0;
    if (cursorParam !== null) {
      const decoded = decodeCursor(cursorParam);
      if (decoded === null) return errorResponse(400, 'INVALID_CURSOR', 'Malformed cursor');
      fromSeq = decoded;
    }
    const s = this.state.scopes.get(scope);
    if (cursorParam !== null && s && fromSeq < s.tombstoneHorizon) {
      return errorResponse(410, 'CURSOR_EXPIRED', 'Cursor is older than tombstone retention');
    }
    const initial = cursorParam === null;
    const candidates = [...this.state.records.values()]
      .filter((r) => r.scope === scope && r.lastSeq > fromSeq)
      .sort((a, b) => a.lastSeq - b.lastSeq);
    const page = candidates.slice(0, limit);
    const hasMore = candidates.length > limit;
    const changes: PullChange[] = page
      .filter((r) => !(initial && r.deleted))
      .map((r) => ({
        entity: r.entity,
        recordId: r.id,
        version: r.version,
        seq: String(r.lastSeq),
        deleted: r.deleted,
        data: r.deleted ? null : clone(r.data),
      }));
    const last = page.at(-1)?.lastSeq ?? fromSeq;
    return json(200, {
      scope,
      changes,
      cursor: encodeCursor(last),
      hasMore,
      serverTime: new Date().toISOString(),
    });
  }

  private status(deviceId: string): Response {
    const d = this.state.devices.get(deviceId);
    const body: StatusResponse = {
      protocolVersions: [1],
      server: { name: 'offlinesync-memory-server', version: '0.0.0' },
      project: this.project,
      limits: {
        maxPushOperations: this.options.maxPushOperations ?? 500,
        maxBodyBytes: this.options.maxBodyBytes ?? 1_048_576,
        maxRecordBytes: 262_144,
        maxPullLimit: this.options.maxPullLimit ?? 1000,
      },
      idempotencyRetentionDays: null,
      conflictDetection: 'field',
      schema: {
        minClientSchemaVersion: this.options.minClientSchemaVersion ?? 1,
        currentSchemaVersion: this.options.currentSchemaVersion ?? 1,
      },
      device: { status: d?.revoked ? 'revoked' : 'active', resyncRequested: d?.resyncRequested ?? false },
      serverTime: new Date().toISOString(),
    };
    return json(200, body);
  }
}
