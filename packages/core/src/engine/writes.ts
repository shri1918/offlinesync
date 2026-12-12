import type { JsonObject } from '@offline-sync/protocol';
import { isValidId, recordDataProblem } from '@offline-sync/protocol';
import {
  ReadOnlyFieldError,
  RecordExistsError,
  RecordNotFoundError,
  ScopeError,
  UnknownEntityError,
  ValidationError,
} from '../errors.js';
import { INDEX } from '../layout.js';
import type { EntityDef } from '../schema.js';
import type { OperationRow, RecordRow } from '../storage/rows.js';
import type { StorageTx } from '../storage/types.js';
import { cloneJson, isPlainRecord } from '../util/json.js';
import type { EngineContext } from './context.js';
import { nextLocalSeq, refreshRecord } from './records.js';

export const WRITE_STORES = ['records', 'operations', 'meta'] as const;

export function entityDef(ctx: EngineContext, entity: string): EntityDef {
  const def: EntityDef | undefined = ctx.schema.entities[entity] as EntityDef | undefined;
  if (!def) throw new UnknownEntityError(entity);
  return def;
}

/** Finds the record row of an entity by id in any scope (ids are unique per entity). */
export async function findRecordRow(
  tx: StorageTx,
  entity: string,
  id: string,
): Promise<RecordRow | undefined> {
  const rows = await tx.query('records', { index: INDEX.recordsByEntity, prefix: [entity, id], limit: 1 });
  return rows[0];
}

function assertData(value: unknown, what: string): asserts value is JsonObject {
  const problem = recordDataProblem(value);
  if (problem) throw new ValidationError(`${what} ${problem}`);
}

function assertWritable(def: EntityDef, entity: string, fields: readonly string[]): void {
  const ro = fields.filter((f) => def.readOnlyFields.includes(f));
  if (ro.length > 0) throw new ReadOnlyFieldError(entity, ro);
}

async function runValidator(def: EntityDef, value: JsonObject): Promise<JsonObject> {
  if (!def.validate) return value;
  const result = await def.validate['~standard'].validate(value);
  if (result.issues) {
    throw new ValidationError(
      'Record failed schema validation',
      result.issues.map((i) => ({
        path: (i.path ?? [])
          .map((p) => (typeof p === 'object' && p !== null && 'key' in p ? String(p.key) : String(p)))
          .join('.'),
        message: i.message,
      })),
    );
  }
  return isPlainRecord(result.value) ? (result.value as JsonObject) : value;
}

function resolveScope(
  ctx: EngineContext,
  requested: string | undefined,
  defaultScope: string | undefined,
): string {
  const scope = requested ?? defaultScope ?? (ctx.scopes.length === 1 ? ctx.scopes[0] : undefined);
  if (scope === undefined) {
    throw new ScopeError('SCOPE_REQUIRED', 'Several scopes are subscribed; pass { scope } to create()');
  }
  if (!ctx.scopes.includes(scope)) {
    throw new ScopeError('SCOPE_NOT_SUBSCRIBED', `Scope "${scope}" is not subscribed`, { scope });
  }
  return scope;
}

function newOperation(
  ctx: EngineContext,
  localSeq: number,
  row: { scope: string; entity: string; id: string },
  kind: OperationRow['kind'],
  baseVersion: number | null,
  payload: JsonObject | null,
): OperationRow {
  return {
    opId: ctx.uuid(),
    localSeq,
    scope: row.scope,
    entity: row.entity,
    recordId: row.id,
    kind,
    baseVersion,
    payload,
    schemaVersion: ctx.schema.version,
    state: 'pending',
    attempts: 0,
    nextAttemptAt: null,
    leaseOwner: null,
    leaseExpiresAt: null,
    lastError: null,
    result: null,
    outcome: null,
    createdAt: ctx.now(),
    ackedAt: null,
  };
}

export interface WriteResult {
  row: RecordRow | null;
  opId: string;
}

export async function createRecord(
  ctx: EngineContext,
  entity: string,
  input: unknown,
  opts: { id?: string; scope?: string },
  defaultScope: string | undefined,
): Promise<WriteResult & { id: string }> {
  const def = entityDef(ctx, entity);
  assertData(input, 'create() data');
  assertWritable(def, entity, Object.keys(input));
  const data = await runValidator(def, cloneJson(input));
  assertData(data, 'Validated data');
  const scope = resolveScope(ctx, opts.scope, defaultScope);
  const id = opts.id ?? ctx.uuid();
  if (!isValidId(id)) throw new ValidationError(`Invalid record id "${String(id)}"`);

  return ctx.storage.transaction('readwrite', WRITE_STORES, async (tx) => {
    if (await findRecordRow(tx, entity, id)) throw new RecordExistsError(entity, id);
    const key = { scope, entity, id };
    const op = newOperation(ctx, await nextLocalSeq(tx), key, 'create', null, data);
    await tx.put('operations', op);
    const row = await refreshRecord(ctx, tx, key);
    return { row, opId: op.opId, id };
  });
}

export async function updateRecord(
  ctx: EngineContext,
  entity: string,
  id: string,
  patch: unknown,
): Promise<WriteResult> {
  const def = entityDef(ctx, entity);
  assertData(patch, 'update() patch');
  if (Object.keys(patch).length === 0) throw new ValidationError('update() patch must not be empty');
  assertWritable(def, entity, Object.keys(patch));

  if (def.validate) {
    const current = await ctx.storage.transaction('readonly', ['records'], (tx) =>
      findRecordRow(tx, entity, id),
    );
    if (!current || current.localDeleted === 1 || !current.local) throw new RecordNotFoundError(entity, id);
    await runValidator(def, { ...current.local, ...cloneJson(patch) });
  }

  return ctx.storage.transaction('readwrite', WRITE_STORES, async (tx) => {
    const row = await findRecordRow(tx, entity, id);
    if (!row || row.localDeleted === 1 || !row.local) throw new RecordNotFoundError(entity, id);
    const op = newOperation(
      ctx,
      await nextLocalSeq(tx),
      row,
      'update',
      row.server?.version ?? 0,
      cloneJson(patch),
    );
    await tx.put('operations', op);
    return { row: await refreshRecord(ctx, tx, row), opId: op.opId };
  });
}

export async function deleteRecord(ctx: EngineContext, entity: string, id: string): Promise<WriteResult> {
  entityDef(ctx, entity);
  return ctx.storage.transaction('readwrite', WRITE_STORES, async (tx) => {
    const row = await findRecordRow(tx, entity, id);
    if (!row || row.localDeleted === 1) throw new RecordNotFoundError(entity, id);
    const op = newOperation(ctx, await nextLocalSeq(tx), row, 'delete', row.server?.version ?? 0, null);
    await tx.put('operations', op);
    return { row: await refreshRecord(ctx, tx, row), opId: op.opId };
  });
}
