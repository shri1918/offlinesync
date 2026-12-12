import type { Schema } from './schema.js';
import type { StorageLayout, StoreDef } from './storage/types.js';
import { stableStringify } from './util/json.js';

export const CORE_LAYOUT_VERSION = 1;

export const INDEX = {
  recordsByEntity: 'byEntity',
  recordField: (field: string) => `f:${field}`,
  opsByLocalSeq: 'byLocalSeq',
  opsByRecord: 'byRecord',
  opsByState: 'byState',
  conflictsByRecord: 'byRecord',
  conflictsByStatus: 'byStatus',
} as const;

export const idxField = (field: string): `idx_${string}` => `idx_${field}`;

export function buildLayout(schema: Schema): StorageLayout {
  const indexedFields = new Set<string>();
  for (const def of Object.values(schema.entities)) for (const f of def.indexes) indexedFields.add(f);

  const stores: StoreDef[] = [
    {
      name: 'records',
      keyPath: ['scope', 'entity', 'id'],
      indexes: [
        { name: INDEX.recordsByEntity, keyPath: ['entity', 'id'] },
        ...[...indexedFields].sort().map((f) => ({
          name: INDEX.recordField(f),
          keyPath: ['entity', idxField(f), 'id'],
        })),
      ],
    },
    {
      name: 'operations',
      keyPath: 'opId',
      indexes: [
        { name: INDEX.opsByLocalSeq, keyPath: 'localSeq' },
        { name: INDEX.opsByRecord, keyPath: ['scope', 'entity', 'recordId', 'localSeq'] },
        { name: INDEX.opsByState, keyPath: ['state', 'localSeq'] },
      ],
    },
    {
      name: 'conflicts',
      keyPath: 'id',
      indexes: [
        { name: INDEX.conflictsByRecord, keyPath: ['scope', 'entity', 'recordId'] },
        { name: INDEX.conflictsByStatus, keyPath: ['status', 'detectedAt'] },
      ],
    },
    { name: 'cursors', keyPath: 'scope', indexes: [] },
    { name: 'meta', keyPath: 'key', indexes: [] },
  ];
  return { version: CORE_LAYOUT_VERSION, fingerprint: stableStringify(stores), stores };
}
