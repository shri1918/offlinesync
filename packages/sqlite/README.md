# @offline-sync/sqlite

SQLite storage for [OfflineSync](../../README.md): React Native (expo-sqlite, op-sqlite), Node and Electron (`node:sqlite`). No native dependency of its own — pass the library your app uses.

```ts
import * as SQLite from 'expo-sqlite';
import { expoSqliteDriver, sqliteAdapter } from '@offline-sync/sqlite';

storage: sqliteAdapter({ driver: expoSqliteDriver(SQLite, 'offlinesync.db') });

// op-sqlite:   sqliteAdapter({ driver: opSqliteDriver(() => open({ name: 'offlinesync.db' })) })
// Node 22.13+: import { nodeSqliteDriver } from '@offline-sync/sqlite/node'; sqliteAdapter({ driver: nodeSqliteDriver('app.db') })
```

WAL journal with `synchronous = FULL` by default: a resolved write survives a crash or power loss. Give OfflineSync a database of its own. Design: [ADR-0017](../../docs/adr/0017-sqlite-and-react-native.md). Guide: [React Native](../../docs/guides/react-native.md). MIT licensed.
