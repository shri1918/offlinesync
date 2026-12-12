// Browser-only: the OfflineSync client for the signed-in user.
import { createOfflineSync, defineSchema, entity, httpTransport } from '@offline-sync/core';
import { createOfflineSyncHooks } from '@offline-sync/react';
import { browserPlatform, indexedDBAdapter } from '@offline-sync/web';

export interface Item {
  name: string;
  quantity: number;
  location?: string | null;
  checked?: boolean;
}

export const schema = defineSchema({
  version: 1,
  entities: { items: entity<Item>({ indexes: ['checked'] }) },
});

export const { useOfflineQuery, useOfflineMutation, useConflicts } = createOfflineSyncHooks<typeof schema>();

const SYNC_URL = process.env['NEXT_PUBLIC_OFFLINESYNC_URL'] ?? 'http://localhost:8000/sync';

/**
 * Token cache: /api/sync-token issues 5-minute tokens. Reused until 30 s before expiry; dropped when the
 * sync server answers 401 (refreshAuth), so the next request fetches a fresh one.
 */
function tokenSource() {
  let cached: { token: string; expiresAt: number } | null = null;
  return {
    async get(): Promise<string | null> {
      if (cached && cached.expiresAt - Date.now() > 30_000) return cached.token;
      const res = await fetch('/api/sync-token', { cache: 'no-store', credentials: 'same-origin' });
      if (res.status === 401) {
        // Signed out of the app: send no token; the sync server answers 401 and sync reports authRequired.
        cached = null;
        return null;
      }
      if (!res.ok) throw new Error(`sync token endpoint answered ${res.status}`);
      cached = (await res.json()) as { token: string; expiresAt: number };
      return cached.token;
    },
    clear(): void {
      cached = null;
    },
  };
}

export function createInventoryClient(userId: string, teamId: string) {
  const tokens = tokenSource();
  return createOfflineSync({
    schema,
    // One database per user: a device shared by two users never mixes their unsynced changes.
    storage: indexedDBAdapter({
      name: `inventory-${userId}`,
      onVersionChange: () => window.location.reload(),
    }),
    platform: browserPlatform(),
    transport: httpTransport({
      url: SYNC_URL,
      project: 'inventory',
      getAuthToken: () => tokens.get(),
      refreshAuth: () => tokens.clear(),
    }),
    scopes: [`team:${teamId}`],
  });
}
