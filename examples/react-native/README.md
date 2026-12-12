# React Native example (Expo)

The task list on a phone: SQLite storage (expo-sqlite), sync on resume and reconnect (AppState, NetInfo), optional background sync (expo-background-task), conflict resolution, and the same hooks as the web example.

This app is not part of the pnpm workspace; it has its own `package-lock.json` and uses the repository's built packages through `metro.config.js`.

```sh
pnpm install && pnpm build                       # repository root
docker compose -f docker/compose.yml up --build  # the development sync server
cd examples/react-native
npm ci
npx expo run:android                             # or run:ios; needs Android Studio / Xcode
```

The app talks to `http://10.0.2.2:8000/sync`, which is the host computer as seen from the Android emulator. On the iOS simulator use `EXPO_PUBLIC_OFFLINESYNC_URL=http://localhost:8000/sync`. A physical phone needs your computer's LAN address, and the Compose file publishes the server on `127.0.0.1` only: change its port to `'8000:8000'` for that, on a trusted network only. Set `EXPO_PUBLIC_OFFLINESYNC_USER=bob` on a second device to watch changes sync between users.

Try: switch on airplane mode, add and tick tasks, force-quit the app, reopen it (everything is there), switch airplane mode off.

CI type-checks this app against the real libraries and bundles it for Android and iOS (`npm run typecheck`, `npm run bundle`); it is not run on a device there. Walkthrough: [docs/guides/react-native.md](../../docs/guides/react-native.md).
