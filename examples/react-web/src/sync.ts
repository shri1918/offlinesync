import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

export interface Task {
  title: string;
  done: boolean;
  notes?: string;
  createdAt: number;
}

/** Local schema. The server's config (server/python/dev/offlinesync.toml) decides conflict policies. */
export const schema = defineSchema({
  version: 1,
  entities: {
    tasks: entity<Task>({ indexes: ['done', 'createdAt'] }),
  },
});

export const SYNC_URL: string =
  (import.meta.env.VITE_OFFLINESYNC_URL as string | undefined) ?? 'http://localhost:8000/sync';
export const PROJECT: string = (import.meta.env.VITE_OFFLINESYNC_PROJECT as string | undefined) ?? 'dev';
/** Everyone in the demo shares one workspace scope; alice and bob have readwrite access to ws:*. */
export const SCOPE = 'ws:demo';

/**
 * One client per signed-in user, each with its own IndexedDB database, so one user's unsynced changes
 * are never sent with another user's credentials.
 *
 * The dev server uses the "dev" authenticator: the bearer token is the user name. A real app returns its
 * session's access token from getAuthToken (refreshing it there when needed).
 */
export function createClient(user: string) {
  return createOfflineSync({
    schema,
    storage: indexedDBAdapter({
      name: `offlinesync-example-${user}`,
      // Another tab loaded a newer version of the app that changed the local schema.
      onVersionChange: () => window.location.reload(),
    }),
    platform: browserPlatform(),
    transport: httpTransport({ url: SYNC_URL, project: PROJECT, getAuthToken: () => user }),
    scopes: [SCOPE],
  });
}

export type Client = ReturnType<typeof createClient>;

export const { useOfflineQuery, useOfflineMutation, useOfflineRecord, useConflicts } =
  createOfflineSyncHooks<typeof schema>();
