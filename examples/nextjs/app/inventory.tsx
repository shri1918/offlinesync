'use client';

import dynamic from 'next/dynamic';

// The sync client lives in the browser (IndexedDB); skip it during server rendering.
export const Inventory = dynamic(() => import('./inventory-client').then((m) => m.InventoryClient), {
  ssr: false,
  loading: () => <main className="muted">Loading local data…</main>,
});
