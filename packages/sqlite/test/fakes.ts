// Stand-ins for expo-sqlite and op-sqlite with the same API shapes (checked against expo-sqlite 58 and
// op-sqlite 19 type definitions), backed by node:sqlite. They exercise the drivers' code paths in Node;
// they are not the real native libraries.
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { ExpoSqliteModule, OpSqliteDatabase } from '@offline-sync/sqlite';

type P = (string | number | null)[];

export function fakeExpoSqlite(dir: string): ExpoSqliteModule {
  return {
    openDatabaseAsync(name) {
      const db = new DatabaseSync(`${dir}/${name}`);
      return Promise.resolve({
        execAsync: async (sql: string) => {
          await Promise.resolve();
          db.exec(sql);
        },
        runAsync: async (sql: string, params: P) => {
          await Promise.resolve();
          return db.prepare(sql).run(...params);
        },
        getAllAsync: async <T>(sql: string, params: P) => {
          await Promise.resolve();
          return db.prepare(sql).all(...params) as T[];
        },
        closeAsync: async () => {
          await Promise.resolve();
          db.close();
        },
      });
    },
    async deleteDatabaseAsync(name) {
      await Promise.resolve();
      for (const s of ['', '-wal', '-shm']) rmSync(`${dir}/${name}${s}`, { force: true });
    },
  };
}

export function fakeOpSqliteOpen(dir: string, name: string): () => OpSqliteDatabase {
  return () => {
    const db = new DatabaseSync(`${dir}/${name}`);
    return {
      execute: async (sql: string, params: P = []) => {
        await Promise.resolve();
        const s = db.prepare(sql);
        return s.columns().length > 0 ? { rows: s.all(...params) } : (s.run(...params), { rows: [] });
      },
      close: () => db.close(),
      delete: () => {
        if (db.isOpen) db.close();
        for (const s of ['', '-wal', '-shm']) rmSync(`${dir}/${name}${s}`, { force: true });
      },
    };
  };
}
