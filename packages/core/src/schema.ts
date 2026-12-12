import type { JsonObject } from '@offline-sync/protocol';

/** Minimal copy of the Standard Schema v1 interface (https://standardschema.dev), so any compliant
 *  validator (Zod, Valibot, ArkType, …) can be used without OfflineSync depending on it. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => StandardSchemaV1.Result<Output> | Promise<StandardSchemaV1.Result<Output>>;
    readonly types?: { readonly input: Input; readonly output: Output } | undefined;
  };
}

// eslint-disable-next-line @typescript-eslint/no-namespace
export declare namespace StandardSchemaV1 {
  type Result<Output> = SuccessResult<Output> | FailureResult;
  interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }
  interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
  }
  interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined;
  }
}

/** Field names of T usable as keys (string keys only). */
export type FieldName<T> = Extract<keyof T, string>;

export interface EntityOptions<T> {
  /** Fields to index locally for fast `where` lookups (values must be strings or numbers to be indexed). */
  indexes?: readonly FieldName<T>[];
  /** Validates the full record (after applying a patch) before a local write is accepted. */
  validate?: StandardSchemaV1;
  /** Fields only the server may set; local writes to them throw ReadOnlyFieldError. */
  readOnlyFields?: readonly FieldName<T>[];
}

export interface EntityDef<T extends object = object> {
  readonly indexes: readonly string[];
  readonly validate: StandardSchemaV1 | undefined;
  readonly readOnlyFields: readonly string[];
  /** Phantom type carrier; never set at runtime. */
  readonly __type?: T;
}

export function entity<T extends object>(options: EntityOptions<T> = {}): EntityDef<T> {
  return {
    indexes: [...(options.indexes ?? [])],
    validate: options.validate,
    readOnlyFields: [...(options.readOnlyFields ?? [])],
  };
}

export interface MigrationContext {
  /** Transform every stored record of `entity` (both the server copy and the local view). */
  records(entity: string): { update(fn: (data: JsonObject) => JsonObject): void };
  /** Transform the payloads of unsynchronized operations of `entity` (create data and update changes). */
  operations(entity: string): {
    updatePayload(fn: (payload: JsonObject, kind: 'create' | 'update') => JsonObject): void;
  };
}

/**
 * A migration declares transforms synchronously; the engine applies them to all rows in one storage
 * transaction together with the schema version bump.
 */
export type Migration = (ctx: MigrationContext) => void;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEntities = Record<string, EntityDef<any>>;

export interface Schema<E extends AnyEntities = AnyEntities> {
  readonly version: number;
  readonly entities: E;
  readonly migrations: Readonly<Record<number, Migration>>;
}

export interface SchemaDefinition<E extends AnyEntities> {
  version: number;
  entities: E;
  /** Keyed by the version they migrate TO. */
  migrations?: Record<number, Migration>;
}

const NAME_RE = /^[A-Za-z0-9_\-:.]{1,128}$/;

export function defineSchema<E extends AnyEntities>(def: SchemaDefinition<E>): Schema<E> {
  if (!Number.isSafeInteger(def.version) || def.version < 1) {
    throw new Error('schema.version must be a positive integer');
  }
  for (const name of Object.keys(def.entities)) {
    if (!NAME_RE.test(name)) throw new Error(`Invalid entity name "${name}"`);
    for (const field of def.entities[name]?.indexes ?? []) {
      if (field === 'id') throw new Error(`"id" is always indexed; remove it from ${name}.indexes`);
    }
  }
  for (const v of Object.keys(def.migrations ?? {})) {
    const n = Number(v);
    if (!Number.isSafeInteger(n) || n < 2 || n > def.version) {
      throw new Error(`Migration key ${v} must be an integer between 2 and schema.version`);
    }
  }
  return { version: def.version, entities: def.entities, migrations: def.migrations ?? {} };
}

export type EntityType<D> = D extends EntityDef<infer T> ? T : never;
export type EntityName<S extends Schema> = Extract<keyof S['entities'], string>;
export type EntityOf<S extends Schema, N extends EntityName<S>> = EntityType<S['entities'][N]>;

/** A record as the application sees it. */
export type Doc<T> = T & { id: string };
