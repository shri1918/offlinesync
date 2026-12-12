import NetInfo from '@react-native-community/netinfo';
import * as Crypto from 'expo-crypto';
import * as SQLite from 'expo-sqlite';
import { AppState } from 'react-native';
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { reactNativePlatform } from '@offline-sync/react-native';
import { expoSqliteDriver, sqliteAdapter } from '@offline-sync/sqlite';

export interface Task {
  title: string;
  done: boolean;
  createdAt: number;
}

export const schema = defineSchema({
  version: 1,
  entities: { tasks: entity<Task>({ indexes: ['done', 'createdAt'] }) },
});

/**
 * The development server from the repository (docker compose). On the Android emulator the host is
 * 10.0.2.2; on a phone, use your computer's LAN address. Production servers must use HTTPS.
 */
export const SYNC_URL = process.env.EXPO_PUBLIC_OFFLINESYNC_URL ?? 'http://10.0.2.2:8000/sync';
export const USER = process.env.EXPO_PUBLIC_OFFLINESYNC_USER ?? 'alice';
export const SCOPE = 'ws:demo';

export const sync = createOfflineSync({
  schema,
  // One database file per user, used only by OfflineSync.
  storage: sqliteAdapter({ driver: expoSqliteDriver(SQLite, `offlinesync-${USER}.db`) }),
  platform: reactNativePlatform({ AppState, NetInfo, getRandomValues: Crypto.getRandomValues }),
  transport: httpTransport({
    url: SYNC_URL,
    project: 'dev',
    // The dev server's "dev" authenticator takes the user name as the token. A real app returns its
    // session's access token here (refreshing it when needed).
    getAuthToken: () => USER,
    // Plain HTTP to a development machine on the LAN; never in release builds.
    allowInsecure: __DEV__,
  }),
  scopes: [SCOPE],
});

export const { useOfflineQuery, useOfflineMutation, useConflicts } = createOfflineSyncHooks<typeof schema>();
