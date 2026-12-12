export type SqlValue = string | number | null;

/**
 * The few things the adapter needs from a SQLite library. The driver owns ONE connection, which it opens
 * in `open()` and may be asked to open again after `close()` (the client stops and starts). The adapter
 * runs one transaction at a time on it. Give OfflineSync a database of its own: other code using the same
 * connection could interleave with its transactions.
 */
export interface SqliteDriver {
  open(): Promise<void>;
  /** Runs one statement that returns nothing (PRAGMA, BEGIN, CREATE …). */
  exec(sql: string): Promise<void>;
  /** Runs one statement with positional `?` parameters. */
  run(sql: string, params: readonly SqlValue[]): Promise<void>;
  /** Runs one query and returns its rows as objects keyed by column name. */
  all(sql: string, params: readonly SqlValue[]): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
  /** Closes and deletes the database. */
  destroy(): Promise<void>;
}

const notOpen = (): never => {
  throw new Error('SQLite database is not open');
};

/** The parts of expo-sqlite's `SQLiteDatabase` (expo-sqlite ≥ 14) the driver uses. */
export interface ExpoSqliteDatabase {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: (string | number | null)[]): Promise<unknown>;
  getAllAsync<T>(source: string, params: (string | number | null)[]): Promise<T[]>;
  closeAsync(): Promise<void>;
}

/** The parts of the expo-sqlite module the driver uses: `import * as SQLite from 'expo-sqlite'`. */
export interface ExpoSqliteModule {
  openDatabaseAsync(name: string): Promise<ExpoSqliteDatabase>;
  deleteDatabaseAsync(name: string): Promise<void>;
}

/** Driver for expo-sqlite: `sqliteAdapter({ driver: expoSqliteDriver(SQLite, 'offlinesync.db') })`. */
export function expoSqliteDriver(sqlite: ExpoSqliteModule, name: string): SqliteDriver {
  let db: ExpoSqliteDatabase | null = null;
  const conn = () => db ?? notOpen();
  return {
    async open() {
      db ??= await sqlite.openDatabaseAsync(name);
    },
    exec: (sql) => conn().execAsync(sql),
    run: async (sql, params) => {
      await conn().runAsync(sql, [...params]);
    },
    all: (sql, params) => conn().getAllAsync<Record<string, unknown>>(sql, [...params]),
    async close() {
      const d = db;
      db = null;
      await d?.closeAsync();
    },
    async destroy() {
      const d = db;
      db = null;
      await d?.closeAsync().catch(() => undefined);
      await sqlite.deleteDatabaseAsync(name);
    },
  };
}

/** The parts of op-sqlite's `DB` (@op-engineering/op-sqlite ≥ 9) the driver uses. */
export interface OpSqliteDatabase {
  execute(query: string, params?: (string | number | null)[]): Promise<{ rows: Record<string, unknown>[] }>;
  close(): void;
  delete(): void;
}

/** Driver for op-sqlite: `sqliteAdapter({ driver: opSqliteDriver(() => open({ name: 'offlinesync.db' })) })`. */
export function opSqliteDriver(openDb: () => OpSqliteDatabase): SqliteDriver {
  let db: OpSqliteDatabase | null = null;
  const conn = () => db ?? notOpen();
  return {
    open() {
      db ??= openDb();
      return Promise.resolve();
    },
    exec: async (sql) => {
      await conn().execute(sql);
    },
    run: async (sql, params) => {
      await conn().execute(sql, [...params]);
    },
    all: async (sql, params) => (await conn().execute(sql, [...params])).rows,
    close() {
      const d = db;
      db = null;
      d?.close();
      return Promise.resolve();
    },
    destroy() {
      // op-sqlite's delete() closes the connection and removes the file; it needs an open handle.
      const d = db ?? openDb();
      db = null;
      d.delete();
      return Promise.resolve();
    },
  };
}
