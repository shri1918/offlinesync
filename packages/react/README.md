# @offline-sync/react

Optional React bindings for [OfflineSync](../../README.md): a provider and hooks for live local queries, mutations, sync status, conflicts and failed operations. Renders no UI. Peer dependency: `react` 18+.

```tsx
const { useOfflineQuery, useOfflineMutation } = createOfflineSyncHooks<typeof schema>();

<OfflineSyncProvider client={sync}>
  <Tasks />
</OfflineSyncProvider>;

function Tasks() {
  const { data, loading } = useOfflineQuery('tasks', { where: { done: false } });
  const { create } = useOfflineMutation('tasks');
  const { pendingCount, connection } = useSyncStatus();
  // …
}
```

Guide: [docs/guides/react.md](../../docs/guides/react.md). MIT licensed.
