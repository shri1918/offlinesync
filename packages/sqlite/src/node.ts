// Driver for Node's built-in SQLite (node:sqlite, Node 22.13+): Node apps, Electron main processes,
// tests. Separate entry point (`@offline-sync/sqlite/node`) so React Native bundles never see node:sqlite.
import { rmSync } from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { SqliteDriver } from './driver.js';

export function nodeSqliteDriver(path: string): SqliteDriver {
  let db: DatabaseSync | null = null;
  const cache = new Map<string, StatementSync>();
  const conn = (): DatabaseSync => {
    if (!db) throw new Error('SQLite database is not open');
    return db;
  };
  const stmt = (sql: string) => {
    let s = cache.get(sql);
    if (!s) {
      s = conn().prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const close = () => {
    cache.clear();
    if (db?.isOpen) db.close();
    db = null;
  };
  // Each call settles asynchronously, like the native drivers, so callers cannot depend on sync timing.
  const later = <T>(fn: () => T) => Promise.resolve().then(fn);
  return {
    open: () =>
      later(() => {
        db ??= new DatabaseSync(path);
      }),
    exec: (sql) => later(() => conn().exec(sql)),
    run: (sql, params) =>
      later(() => {
        stmt(sql).run(...params);
      }),
    all: (sql, params) => later(() => stmt(sql).all(...params) as Record<string, unknown>[]),
    close: () => later(close),
    destroy: () =>
      later(() => {
        close();
        if (path !== ':memory:')
          for (const f of [path, `${path}-wal`, `${path}-shm`]) rmSync(f, { force: true });
      }),
  };
}
