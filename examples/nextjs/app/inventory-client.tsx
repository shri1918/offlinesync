'use client';

import { startTransition, useMemo, useOptimistic, useState, type FormEvent } from 'react';
import type { ConflictView, Doc } from '@offline-sync/core';
import { OfflineSyncProvider, useOfflineSync, useSyncStatus } from '@offline-sync/react';
import {
  createInventoryClient,
  useConflicts,
  useOfflineMutation,
  useOfflineQuery,
  type Item,
} from '@/lib/sync-client';

export function InventoryClient({ userId, teamId }: { userId: string; teamId: string }) {
  const client = useMemo(() => createInventoryClient(userId, teamId), [userId, teamId]);
  return (
    <OfflineSyncProvider client={client}>
      <SyncBar />
      <main>
        <AddItem scope={`team:${teamId}`} />
        <Conflicts />
        <ItemList />
      </main>
    </OfflineSyncProvider>
  );
}

function SyncBar() {
  const s = useSyncStatus();
  const sync = useOfflineSync();
  const text =
    s.blockedReason === 'authRequired'
      ? 'Signed out — sign in again to sync'
      : s.connection === 'offline'
        ? 'Offline — changes are kept on this device'
        : s.phase === 'pushing' || s.phase === 'pulling'
          ? 'Syncing…'
          : s.phase === 'backoff'
            ? 'Sync server unreachable — retrying'
            : 'All changes synced';
  return (
    <div className={`syncbar ${s.connection === 'offline' ? 'offline' : ''}`} role="status">
      <span data-testid="sync-label">{text}</span>
      <span className="muted">
        <span data-testid="pending">{s.pendingCount}</span> unsynced
      </span>
      <button className="link" onClick={() => void sync.syncNow()}>
        Sync now
      </button>
    </div>
  );
}

function AddItem({ scope }: { scope: string }) {
  const { create } = useOfflineMutation('items');
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(quantity, 10);
    if (!name.trim() || !Number.isFinite(n) || n < 0) return setError('Enter a name and a quantity ≥ 0');
    try {
      await create({ name: name.trim(), quantity: n, checked: false }, { scope });
      setName('');
      setQuantity('1');
      setError(null);
    } catch (err) {
      setError(String(err));
    }
  };
  return (
    <form className="row" onSubmit={(e) => void submit(e)}>
      <input
        aria-label="Item name"
        placeholder="Item"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        aria-label="Quantity"
        type="number"
        min={0}
        value={quantity}
        onChange={(e) => setQuantity(e.target.value)}
        style={{ width: 80 }}
      />
      <button type="submit">Add item</button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}

function ItemList() {
  const { data, loading } = useOfflineQuery('items', { orderBy: { field: 'name' } });
  if (loading) return <p className="muted">Loading…</p>;
  return (
    <table className="items">
      <thead>
        <tr>
          <th>Item</th>
          <th>Quantity</th>
          <th>Location</th>
          <th>Counted</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {data.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </tbody>
    </table>
  );
}

function ItemRow({ item }: { item: Doc<Item> }) {
  const { update, remove } = useOfflineMutation('items');
  const [error, setError] = useState<string | null>(null);
  const run = (p: Promise<unknown>) =>
    p.then(
      () => setError(null),
      (e: unknown) => setError(String(e)),
    );
  // Local writes resolve after IndexedDB commits (milliseconds); show the new value at once so the
  // controlled checkbox does not flick back in between. React drops it when the transition ends.
  const [checked, setChecked] = useOptimistic(item.checked ?? false);
  const toggle = (value: boolean) =>
    startTransition(async () => {
      setChecked(value);
      await run(update(item.id, { checked: value }));
    });
  return (
    <tr data-testid="item">
      <td>{item.name}</td>
      <td>
        <button
          aria-label={`Decrease ${item.name}`}
          disabled={item.quantity <= 0}
          onClick={() => void run(update(item.id, { quantity: item.quantity - 1 }))}
        >
          −
        </button>{' '}
        <span data-testid="qty">{item.quantity}</span>{' '}
        <button
          aria-label={`Increase ${item.name}`}
          onClick={() => void run(update(item.id, { quantity: item.quantity + 1 }))}
        >
          +
        </button>
      </td>
      <td>{item.location ?? '—'}</td>
      <td>
        <input
          type="checkbox"
          aria-label={`Counted ${item.name}`}
          checked={checked}
          onChange={(e) => toggle(e.target.checked)}
        />
      </td>
      <td>
        <button
          className="link danger"
          aria-label={`Remove ${item.name}`}
          onClick={() => void run(remove(item.id))}
        >
          Remove
        </button>
        {error && <span className="error">{error}</span>}
      </td>
    </tr>
  );
}

function nameOf(c: ConflictView): string {
  const name = c.remote?.['name'] ?? c.local?.['name'];
  return typeof name === 'string' ? name : c.recordId;
}

function Conflicts() {
  const { data, resolve } = useConflicts('items');
  if (data.length === 0) return null;
  return (
    <section className="panel" data-testid="conflicts">
      <h2>Changed elsewhere while you were editing</h2>
      {data.map((c) => (
        <div key={c.id} className="row">
          <span>
            {nameOf(c)}:{' '}
            {c.fields
              .map((f) => `${f} yours ${String(c.local?.[f])} / theirs ${String(c.remote?.[f])}`)
              .join(', ') || c.kind}
          </span>
          <button onClick={() => void resolve(c.id, { keep: 'local' })}>Keep mine</button>
          <button onClick={() => void resolve(c.id, { keep: 'remote' })}>Keep theirs</button>
        </div>
      ))}
    </section>
  );
}
