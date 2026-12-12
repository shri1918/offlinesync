import type { JsonObject } from '@offline-sync/protocol';
import { recordDataProblem } from '@offline-sync/protocol';
import { StorageError, ValidationError } from '../errors.js';
import type { MigrationContext } from '../schema.js';
import type { EngineContext } from './context.js';
import { META } from './context.js';
import { getMeta, refreshRecord, setMeta } from './records.js';

type RecordFn = (data: JsonObject) => JsonObject;
type OpFn = (payload: JsonObject, kind: 'create' | 'update') => JsonObject;

function checked(result: unknown, what: string): JsonObject {
  const problem = recordDataProblem(result);
  if (problem) throw new ValidationError(`Migration produced invalid ${what}: ${problem}`);
  return result as JsonObject;
}

/**
 * Brings local data from the stored schema version to the current one in ONE transaction: records (server
 * copy and local view) and the payloads of unsynchronized ops are transformed together with the version
 * bump, so a crash leaves either the old or the new version, never a mix. Also detects entities added
 * since the last run and schedules a full resync so their existing server data is downloaded.
 */
export async function runMigrations(
  ctx: EngineContext,
  layoutFingerprint: string,
): Promise<{ from: number | null; to: number }> {
  const target = ctx.schema.version;
  return ctx.storage.transaction('readwrite', ['records', 'operations', 'cursors', 'meta'], async (tx) => {
    const stored = await getMeta<number>(tx, META.schemaVersion);
    const knownEntities = await getMeta<string[]>(tx, 'entities');
    const entities = Object.keys(ctx.schema.entities).sort();

    if (stored !== undefined && stored > target) {
      throw new StorageError(
        'SCHEMA_DOWNGRADE',
        `Local data uses schema version ${stored}, newer than this app's version ${target}`,
        { stored, target },
      );
    }

    if (stored !== undefined) {
      for (let v = stored + 1; v <= target; v++) {
        const migration = ctx.schema.migrations[v];
        if (!migration) continue;
        const recordFns = new Map<string, RecordFn[]>();
        const opFns = new Map<string, OpFn[]>();
        const add = <F>(map: Map<string, F[]>, entity: string, fn: F): void => {
          map.set(entity, [...(map.get(entity) ?? []), fn]);
        };
        const mctx: MigrationContext = {
          records: (entity) => ({ update: (fn) => add(recordFns, entity, fn) }),
          operations: (entity) => ({ updatePayload: (fn) => add(opFns, entity, fn) }),
        };
        migration(mctx);

        const ops = await tx.query('operations');
        for (const op of ops) {
          if (op.state === 'acknowledged') continue;
          const fns = opFns.get(op.entity);
          let payload = op.payload;
          if (fns && payload && (op.kind === 'create' || op.kind === 'update')) {
            for (const fn of fns)
              payload = checked(fn(payload, op.kind), `${op.kind} payload of ${op.entity}`);
          }
          await tx.put('operations', { ...op, payload, schemaVersion: v });
        }
        for (const row of await tx.query('records')) {
          const fns = recordFns.get(row.entity);
          let shadow = row.server;
          if (fns && shadow?.data) {
            let data = shadow.data;
            for (const fn of fns) data = checked(fn(data), `record of ${row.entity}`);
            shadow = { ...shadow, data };
          }
          await refreshRecord(ctx, tx, row, { shadow });
        }
      }
    }

    // Index set changed (e.g. a new `indexes` entry): recompute the denormalized index fields of every row.
    const storedFingerprint = await getMeta<string>(tx, 'layoutFingerprint');
    if (storedFingerprint !== undefined && storedFingerprint !== layoutFingerprint) {
      for (const row of await tx.query('records')) await refreshRecord(ctx, tx, row);
    }
    await setMeta(tx, 'layoutFingerprint', layoutFingerprint);

    // New entities: their server data may already be behind our cursors, so resync every scope.
    if (knownEntities && entities.some((e) => !knownEntities.includes(e))) {
      const generation = ((await getMeta<number>(tx, META.resyncGeneration)) ?? 0) + 1;
      await setMeta(tx, META.resyncGeneration, generation);
      for (const c of await tx.query('cursors')) {
        await tx.put('cursors', { ...c, resync: { generation, cursor: null }, updatedAt: ctx.now() });
      }
    }

    await setMeta(tx, META.schemaVersion, target);
    await setMeta(tx, 'entities', entities);
    return { from: stored ?? null, to: target };
  });
}
