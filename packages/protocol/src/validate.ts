import type {
  ConflictInfo,
  ErrorInfo,
  JsonObject,
  JsonValue,
  PullChange,
  PullResponse,
  PushOperation,
  PushRequest,
  PushResponse,
  PushResult,
  ServerRecord,
  StatusResponse,
} from './types.js';

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

const ID_RE = /^[A-Za-z0-9_\-:.]{1,64}$/;
const NAME_RE = /^[A-Za-z0-9_\-:.]{1,128}$/;
const SEQ_RE = /^(0|[1-9][0-9]{0,18})$/;

/** Record ids, operation ids and device ids. */
export function isValidId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

/** Scope and entity names. */
export function isValidName(value: unknown): value is string {
  return typeof value === 'string' && NAME_RE.test(value);
}

export function isValidSeq(value: unknown): value is string {
  return typeof value === 'string' && SEQ_RE.test(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/** True if `value` is JSON-representable (finite numbers, no undefined, no cycles) within `maxDepth`. */
export function isJsonValue(value: unknown, maxDepth = 32): value is JsonValue {
  const visit = (v: unknown, depth: number): boolean => {
    if (depth > maxDepth) return false;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
    if (typeof v === 'number') return Number.isFinite(v);
    if (Array.isArray(v)) return v.every((x) => visit(x, depth + 1));
    if (isPlainObject(v)) return Object.values(v).every((x) => visit(x, depth + 1));
    return false;
  };
  return visit(value, 0);
}

/** Reasons a record data object is not allowed, or null if it is valid. */
export function recordDataProblem(value: unknown, maxDepth = 32): string | null {
  if (!isPlainObject(value)) return 'must be a JSON object';
  for (const key of Object.keys(value)) {
    if (key === 'id') return 'field "id" is reserved';
    if (key.startsWith('_os')) return `field "${key}" uses the reserved prefix "_os"`;
  }
  if (!isJsonValue(value, maxDepth)) return 'must contain only JSON values within the depth limit';
  return null;
}

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const isInt = (v: unknown, min = 0): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

function validateOperation(raw: unknown, i: number): Validation<PushOperation> {
  const at = `operations[${i}]`;
  if (!isPlainObject(raw)) return fail(`${at} must be an object`);
  const { opId, scope, entity, recordId, kind, baseVersion, clientTime } = raw;
  if (!isValidId(opId)) return fail(`${at}.opId is invalid`);
  if (!isValidName(scope)) return fail(`${at}.scope is invalid`);
  if (!isValidName(entity)) return fail(`${at}.entity is invalid`);
  if (!isValidId(recordId)) return fail(`${at}.recordId is invalid`);
  if (clientTime !== undefined && typeof clientTime !== 'string') return fail(`${at}.clientTime is invalid`);
  const base = { opId, scope, entity, recordId, ...(clientTime !== undefined ? { clientTime } : {}) };
  switch (kind) {
    case 'create': {
      if (baseVersion !== null) return fail(`${at}.baseVersion must be null for create`);
      const problem = recordDataProblem(raw['data']);
      if (problem) return fail(`${at}.data ${problem}`);
      return { ok: true, value: { ...base, kind, baseVersion: null, data: raw['data'] as JsonObject } };
    }
    case 'update': {
      if (!isInt(baseVersion)) return fail(`${at}.baseVersion must be an integer >= 0`);
      const changes = raw['changes'];
      const problem = recordDataProblem(changes);
      if (problem) return fail(`${at}.changes ${problem}`);
      if (Object.keys(changes as object).length === 0) return fail(`${at}.changes must not be empty`);
      return { ok: true, value: { ...base, kind, baseVersion, changes: changes as JsonObject } };
    }
    case 'delete': {
      if (!isInt(baseVersion)) return fail(`${at}.baseVersion must be an integer >= 0`);
      return { ok: true, value: { ...base, kind, baseVersion } };
    }
    default:
      return fail(`${at}.kind must be create, update or delete`);
  }
}

/** Validates a push request body (server side). */
export function validatePushRequest(raw: unknown, maxOperations = 500): Validation<PushRequest> {
  if (!isPlainObject(raw)) return fail('body must be an object');
  if (!isInt(raw['clientSchemaVersion'])) return fail('clientSchemaVersion must be an integer');
  const ops = raw['operations'];
  if (!Array.isArray(ops)) return fail('operations must be an array');
  if (ops.length === 0) return fail('operations must not be empty');
  if (ops.length > maxOperations) return fail(`at most ${maxOperations} operations per push`);
  const operations: PushOperation[] = [];
  for (let i = 0; i < ops.length; i++) {
    const r = validateOperation(ops[i], i);
    if (!r.ok) return r;
    operations.push(r.value);
  }
  const telemetry = raw['telemetry'];
  if (telemetry !== undefined && !isPlainObject(telemetry)) return fail('telemetry must be an object');
  return {
    ok: true,
    value: {
      clientSchemaVersion: raw['clientSchemaVersion'],
      operations,
      ...(telemetry !== undefined ? { telemetry: telemetry } : {}),
    },
  };
}

function validErrorInfo(v: unknown): v is ErrorInfo {
  return (
    isPlainObject(v) &&
    typeof v['code'] === 'string' &&
    typeof v['message'] === 'string' &&
    typeof v['retryable'] === 'boolean' &&
    (v['details'] === undefined || isPlainObject(v['details']))
  );
}

function validServerRecord(v: unknown): v is ServerRecord {
  if (!isPlainObject(v) || !isInt(v['version'], 1) || typeof v['deleted'] !== 'boolean') return false;
  const data = v['data'];
  return v['deleted'] ? data === null || isPlainObject(data) : isPlainObject(data);
}

function validConflict(v: unknown): v is ConflictInfo {
  return (
    isPlainObject(v) &&
    isValidId(v['conflictId']) &&
    (v['kind'] === 'update_update' || v['kind'] === 'delete_update' || v['kind'] === 'update_delete') &&
    Array.isArray(v['fields']) &&
    v['fields'].every((f) => typeof f === 'string') &&
    validServerRecord(v['server'])
  );
}

function validateResult(r: unknown): r is PushResult {
  if (!isPlainObject(r) || !isValidId(r['opId'])) return false;
  switch (r['status']) {
    case 'applied':
      return isInt(r['version'], 1) && isValidSeq(r['seq']) && validServerRecord(r['record']);
    case 'merged':
      return (
        isInt(r['version'], 1) &&
        (r['seq'] === null || isValidSeq(r['seq'])) &&
        validServerRecord(r['record'])
      );
    case 'conflict':
      return validConflict(r['conflict']);
    case 'rejected':
    case 'deferred':
      return validErrorInfo(r['error']);
    default:
      // Unknown statuses from newer servers are tolerated; clients treat them as deferred.
      return typeof r['status'] === 'string';
  }
}

/** Validates a push response (client side). `opIds` must match the request order. */
export function validatePushResponse(raw: unknown, opIds: readonly string[]): Validation<PushResponse> {
  if (!isPlainObject(raw) || !Array.isArray(raw['results'])) return fail('results must be an array');
  const results = raw['results'];
  if (results.length !== opIds.length) return fail('results length does not match operations');
  for (let i = 0; i < results.length; i++) {
    const r: unknown = results[i];
    if (!validateResult(r)) return fail(`results[${i}] is malformed`);
    if (r.opId !== opIds[i]) return fail(`results[${i}].opId does not match the request`);
  }
  return {
    ok: true,
    value: {
      results: results as PushResult[],
      serverTime: typeof raw['serverTime'] === 'string' ? raw['serverTime'] : '',
    },
  };
}

function validChange(c: unknown): c is PullChange {
  if (!isPlainObject(c)) return false;
  if (!isValidName(c['entity']) || !isValidId(c['recordId'])) return false;
  if (!isInt(c['version'], 1) || !isValidSeq(c['seq']) || typeof c['deleted'] !== 'boolean') return false;
  return c['deleted'] ? c['data'] === null : isPlainObject(c['data']);
}

/** Validates a pull response (client side). */
export function validatePullResponse(raw: unknown, scope: string): Validation<PullResponse> {
  if (!isPlainObject(raw)) return fail('body must be an object');
  if (raw['scope'] !== scope) return fail('scope does not match the request');
  if (typeof raw['cursor'] !== 'string' || raw['cursor'].length === 0) return fail('cursor is missing');
  if (typeof raw['hasMore'] !== 'boolean') return fail('hasMore must be a boolean');
  const changes = raw['changes'];
  if (!Array.isArray(changes)) return fail('changes must be an array');
  let prev = -1n;
  for (let i = 0; i < changes.length; i++) {
    const c: unknown = changes[i];
    if (!validChange(c)) return fail(`changes[${i}] is malformed`);
    const seq = BigInt(c.seq);
    if (seq <= prev) return fail('changes must be in strictly increasing seq order');
    prev = seq;
  }
  return {
    ok: true,
    value: {
      scope,
      changes: changes as PullChange[],
      cursor: raw['cursor'],
      hasMore: raw['hasMore'],
      serverTime: typeof raw['serverTime'] === 'string' ? raw['serverTime'] : '',
    },
  };
}

/** Validates a status response (client side). Only the fields the client relies on are checked strictly. */
export function validateStatusResponse(raw: unknown): Validation<StatusResponse> {
  if (!isPlainObject(raw)) return fail('body must be an object');
  if (!Array.isArray(raw['protocolVersions'])) return fail('protocolVersions must be an array');
  if (!isPlainObject(raw['schema']) || !isPlainObject(raw['device']) || !isPlainObject(raw['limits'])) {
    return fail('schema, device and limits are required');
  }
  return { ok: true, value: raw as unknown as StatusResponse };
}

/** Validates an error envelope; returns null if the body is not one. */
export function parseErrorEnvelope(raw: unknown): ErrorInfo | null {
  if (!isPlainObject(raw) || !validErrorInfo(raw['error'])) return null;
  return raw['error'];
}
