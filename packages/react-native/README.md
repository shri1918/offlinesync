# @offline-sync/react-native

React Native integration for [OfflineSync](../../README.md): sync on resume and reconnect (`AppState`, NetInfo), secure ids, and `runBackgroundSync` for background tasks. Pass in the modules your app uses; no native dependency of its own. Use with [`@offline-sync/sqlite`](../sqlite) for storage and [`@offline-sync/react`](../react) for hooks.

```ts
platform: reactNativePlatform({ AppState, NetInfo, getRandomValues: Crypto.getRandomValues });
```

Guide: [docs/guides/react-native.md](../../docs/guides/react-native.md). MIT licensed.
