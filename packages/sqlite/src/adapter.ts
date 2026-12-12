/**
 * SQLite storage adapter (ADR-0017). One table per store (encoded primary key → JSON row) and one table
 * per index (encoded index key, encoded primary key), all WITHOUT ROWID. Keys are encoded so SQLite's
 * text order equals the storage key order (see keys.ts), which makes prefix and range queries plain
 * comparisons on an indexed column.
 *
 * Transactions run one at a time on the driver's single connection: BEGIN IMMEDIATE for writes, BEGIN for
 * reads, COMMIT when the callback resolves, ROLLBACK when it throws. WAL journal with synchronous=FULL by
 * default, so a resolved write survives a crash or power loss.
 */
import type {
  Key,
  StorageAdapter,
  StorageLayout,
  StorageQuery,
  StorageTx,
  StoreDef,
  StoreName,
  StoreRows,
} from '@offline-sync/core';
import { StorageError, isValidKey } from '@offline-sync/core';
import type { SqlValue, SqliteDriver } from './driver.js';
import { encodeKey, prefixBounds } from './keys.js';

export interface SqliteAdapterOptions {
  driver: SqliteDriver;
  /**
   * `FULL` (default): a committed write survives power loss. `NORMAL`: survives an app crash but the
   * last commits may be lost on power loss; faster on some devices.
   */
  synchronous?: 'FULL' | 'NORMAL';
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const storeTable = (store: string) => q(`os_s_${store}`);
const indexTable = (store: string, index: string) => q(`os_i_${store}__${index}`);

function keyOf(row: Record<string, unknown>, keyPath: string | readonly string[]): Key | undefined {
  if (typeof keyPath === 'string') {
    const v = row[keyPath];
    return isValidKey(v) ? v : undefined;
  }
  const parts: Key[] = [];
  for (const p of keyPath) {
    const v = row[p];
    if (!isValidKey(v)) return undefined;
    parts.push(v);
  }
  return parts;
}

function toStorageError(error: unknown, fallback: string): StorageError {
  if (error instanceof StorageError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/SQLITE_FULL|database or disk is full/i.test(message)) {
    return new StorageError('QUOTA_EXCEEDED', 'The device is out of storage space', undefined, {
      cause: error,
    });
  }
  return new StorageError(fallback, message, undefined, { cause: error });
}

/** WHERE clause on an encoded-key column for a query's prefix or range. */
function keyFilter(column: string, query: StorageQuery): { sql: string; params: SqlValue[] } {
  if (query.prefix) {
    const [lo, hi] = prefixBounds(query.prefix);
    return { sql: ` WHERE ${column} >= ? AND ${column} < ?`, params: [lo, hi] };
  }
  const r = query.range;
  const parts: string[] = [];
  const params: SqlValue[] = [];
  if (r?.lower !== undefined) {
    parts.push(`${column} ${r.lowerOpen ? '>' : '>='} ?`);
    params.push(encodeKey(r.lower));
  }
  if (r?.upper !== undefined) {
    parts.push(`${column} ${r.upperOpen ? '<' : '<='} ?`);
    params.push(encodeKey(r.upper));
  }
  return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
}

export function sqliteAdapter(options: SqliteAdapterOptions): StorageAdapter {
  const { driver } = options;
  let stores: Map<string, StoreDef> | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  /** Runs `fn` after every earlier transaction has finished (one connection, one transaction at a time). */
  function serialized<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  const def = (store: string): StoreDef => {
    const d = stores?.get(store);
    if (!d)
      throw new StorageError(
        'STORAGE_UNAVAILABLE',
        stores ? `Unknown store ${store}` : 'Storage is not open',
      );
    return d;
  };

  async function writeIndexes(d: StoreDef, pk: string, row: Record<string, unknown>): Promise<void> {
    for (const idx of d.indexes) {
      const k = keyOf(row, idx.keyPath);
      if (k !== undefined)
        await driver.run(`INSERT OR REPLACE INTO ${indexTable(d.name, idx.name)} (k, pk) VALUES (?, ?)`, [
          encodeKey(k),
          pk,
        ]);
    }
  }

  async function removeRow(d: StoreDef, pk: string): Promise<void> {
    for (const idx of d.indexes)
      await driver.run(`DELETE FROM ${indexTable(d.name, idx.name)} WHERE pk = ?`, [pk]);
    await driver.run(`DELETE FROM ${storeTable(d.name)} WHERE k = ?`, [pk]);
  }

  function selectSql(
    d: StoreDef,
    query: StorageQuery,
    what: 'rows' | 'count',
  ): { sql: string; params: SqlValue[] } {
    const desc = query.direction === 'desc' ? 'DESC' : 'ASC';
    if (query.index !== undefined) {
      if (!d.indexes.some((i) => i.name === query.index)) {
        throw new StorageError('TRANSACTION_FAILED', `Unknown index ${query.index} on ${d.name}`);
      }
      const f = keyFilter('i.k', query);
      const from = `FROM ${indexTable(d.name, query.index)} i JOIN ${storeTable(d.name)} s ON s.k = i.pk${f.sql}`;
      return what === 'count'
        ? { sql: `SELECT count(*) AS n ${from}`, params: f.params }
        : {
            sql: `SELECT s.v AS v ${from} ORDER BY i.k ${desc}, i.pk ${desc}${query.limit !== undefined ? ' LIMIT ?' : ''}`,
            params: query.limit !== undefined ? [...f.params, query.limit] : f.params,
          };
    }
    const f = keyFilter('k', query);
    const from = `FROM ${storeTable(d.name)}${f.sql}`;
    return what === 'count'
      ? { sql: `SELECT count(*) AS n ${from}`, params: f.params }
      : {
          sql: `SELECT v ${from} ORDER BY k ${desc}${query.limit !== undefined ? ' LIMIT ?' : ''}`,
          params: query.limit !== undefined ? [...f.params, query.limit] : f.params,
        };
  }

  function makeTx(
    mode: 'readonly' | 'readwrite',
    allowed: ReadonlySet<string>,
    done: () => boolean,
  ): StorageTx {
    const check = (store: string, write: boolean): StoreDef => {
      if (done()) throw new StorageError('TRANSACTION_FAILED', 'Transaction already finished');
      if (!allowed.has(store))
        throw new StorageError('TRANSACTION_FAILED', `Store ${store} is not part of this transaction`);
      if (write && mode === 'readonly') throw new StorageError('TRANSACTION_FAILED', 'Readonly transaction');
      return def(store);
    };
    return {
      async get<S extends StoreName>(store: S, key: Key) {
        const d = check(store, false);
        const rows = await driver.all(`SELECT v FROM ${storeTable(d.name)} WHERE k = ?`, [encodeKey(key)]);
        const v = rows[0]?.['v'];
        return typeof v === 'string' ? (JSON.parse(v) as StoreRows[S]) : undefined;
      },
      async put(store, row) {
        const d = check(store, true);
        const r = row as unknown as Record<string, unknown>;
        const key = keyOf(r, d.keyPath);
        if (key === undefined)
          throw new StorageError('TRANSACTION_FAILED', `Row has no valid key for ${d.name}`);
        const pk = encodeKey(key);
        await removeRow(d, pk);
        await driver.run(`INSERT INTO ${storeTable(d.name)} (k, v) VALUES (?, ?)`, [pk, JSON.stringify(r)]);
        await writeIndexes(d, pk, r);
      },
      async delete(store, key) {
        const d = check(store, true);
        await removeRow(d, encodeKey(key));
      },
      async query<S extends StoreName>(store: S, query: StorageQuery = {}) {
        const d = check(store, false);
        const { sql, params } = selectSql(d, query, 'rows');
        const rows = await driver.all(sql, params);
        return rows.map((r) => JSON.parse(r['v'] as string) as StoreRows[S]);
      },
      async count(store, query = {}) {
        const d = check(store, false);
        const { sql, params } = selectSql(d, query, 'count');
        const rows = await driver.all(sql, params);
        return Number(rows[0]?.['n'] ?? 0);
      },
    };
  }

  async function migrateLayout(layout: StorageLayout): Promise<void> {
    await driver.exec(
      'CREATE TABLE IF NOT EXISTS os_layout (store TEXT NOT NULL, idx TEXT NOT NULL, key_path TEXT NOT NULL, PRIMARY KEY (store, idx)) WITHOUT ROWID',
    );
    const existing = new Map<string, string>();
    for (const r of await driver.all('SELECT store, idx, key_path FROM os_layout', [])) {
      existing.set(`${String(r['store'])}\u0000${String(r['idx'])}`, String(r['key_path']));
    }
    for (const d of layout.stores) {
      const storeKey = JSON.stringify(d.keyPath);
      const had = existing.get(`${d.name}\u0000`);
      if (had !== undefined && had !== storeKey) {
        throw new StorageError(
          'STORAGE_UNAVAILABLE',
          `Store ${d.name} has key path ${had}; refusing to drop its data`,
        );
      }
      await driver.exec(
        `CREATE TABLE IF NOT EXISTS ${storeTable(d.name)} (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID`,
      );
      if (had === undefined)
        await driver.run('INSERT INTO os_layout (store, idx, key_path) VALUES (?, ?, ?)', [
          d.name,
          '',
          storeKey,
        ]);
      const wanted = new Map(d.indexes.map((i) => [i.name, JSON.stringify(i.keyPath)]));
      for (const [k, kp] of existing) {
        const [store, idx] = k.split('\u0000') as [string, string];
        if (store !== d.name || idx === '') continue;
        if (wanted.get(idx) !== kp) {
          await driver.exec(`DROP TABLE IF EXISTS ${indexTable(d.name, idx)}`);
          await driver.run('DELETE FROM os_layout WHERE store = ? AND idx = ?', [d.name, idx]);
          existing.delete(k);
        }
      }
      const fresh = d.indexes.filter((i) => !existing.has(`${d.name}\u0000${i.name}`));
      for (const idx of fresh) {
        await driver.exec(
          `CREATE TABLE ${indexTable(d.name, idx.name)} (k TEXT NOT NULL, pk TEXT NOT NULL, PRIMARY KEY (k, pk)) WITHOUT ROWID`,
        );
        await driver.exec(
          `CREATE INDEX ${q(`os_i_${d.name}__${idx.name}__pk`)} ON ${indexTable(d.name, idx.name)} (pk)`,
        );
        await driver.run('INSERT INTO os_layout (store, idx, key_path) VALUES (?, ?, ?)', [
          d.name,
          idx.name,
          JSON.stringify(idx.keyPath),
        ]);
      }
      if (fresh.length > 0) {
        // Index rows that are already stored (a new index added by a schema change).
        for (const r of await driver.all(`SELECT k, v FROM ${storeTable(d.name)}`, [])) {
          const row = JSON.parse(r['v'] as string) as Record<string, unknown>;
          for (const idx of fresh) {
            const k = keyOf(row, idx.keyPath);
            if (k !== undefined) {
              await driver.run(
                `INSERT OR REPLACE INTO ${indexTable(d.name, idx.name)} (k, pk) VALUES (?, ?)`,
                [encodeKey(k), r['k'] as string],
              );
            }
          }
        }
      }
    }
  }

  return {
    name: 'sqlite',
    capabilities: { durableCommit: options.synchronous !== 'NORMAL', sharedAcrossContexts: false },

    open(layout) {
      return serialized(async () => {
        if (stores) return;
        try {
          await driver.open();
          await driver.all('PRAGMA journal_mode = WAL', []);
          await driver.exec(`PRAGMA synchronous = ${options.synchronous ?? 'FULL'}`);
          await driver.exec('BEGIN IMMEDIATE');
          try {
            await migrateLayout(layout);
            await driver.exec('COMMIT');
          } catch (error) {
            await driver.exec('ROLLBACK').catch(() => undefined);
            throw error;
          }
          stores = new Map(layout.stores.map((s) => [s.name, s]));
        } catch (error) {
          throw toStorageError(error, 'STORAGE_UNAVAILABLE');
        }
      });
    },

    transaction(mode, storeNames, fn) {
      return serialized(async () => {
        if (!stores) throw new StorageError('STORAGE_UNAVAILABLE', 'Storage is not open');
        let finished = false;
        const tx = makeTx(mode, new Set(storeNames), () => finished);
        try {
          await driver.exec(mode === 'readwrite' ? 'BEGIN IMMEDIATE' : 'BEGIN');
        } catch (error) {
          throw toStorageError(error, 'TRANSACTION_FAILED');
        }
        let result: Awaited<ReturnType<typeof fn>>;
        try {
          result = await fn(tx);
        } catch (error) {
          finished = true;
          await driver.exec('ROLLBACK').catch(() => undefined);
          throw error instanceof StorageError ||
            !(error instanceof Error && /SQLITE|database/i.test(error.message))
            ? error
            : toStorageError(error, 'TRANSACTION_FAILED');
        }
        finished = true;
        try {
          await driver.exec('COMMIT');
        } catch (error) {
          await driver.exec('ROLLBACK').catch(() => undefined);
          throw toStorageError(error, 'TRANSACTION_FAILED');
        }
        return result;
      });
    },

    close() {
      return serialized(async () => {
        stores = null;
        await driver.close();
      });
    },

    destroy() {
      return serialized(async () => {
        stores = null;
        await driver.destroy();
      });
    },
  };
}
