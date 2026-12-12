// Metro configuration for running this example inside the OfflineSync repository: the @offline-sync/*
// packages are linked from ../../packages (their built output; run `pnpm build` at the root first). An
// app that installs the packages from npm needs none of this — Expo's default config is enough.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '../..');
const config = getDefaultConfig(__dirname);
config.watchFolders = [path.join(root, 'packages')];

// The @offline-sync/* packages, from the repository (their package.json "exports" point at dist/).
config.resolver.extraNodeModules = Object.fromEntries(
  ['core', 'protocol', 'react', 'react-native', 'sqlite'].map((p) => [
    `@offline-sync/${p}`,
    path.join(root, 'packages', p),
  ]),
);

// Exactly one copy of react and react-native: resolve them from this app even when the importing file
// is inside ../../packages (which has its own node_modules for the repository's tests).
const singletons = ['react', 'react-native'];
const appEntry = path.join(__dirname, 'index.ts');
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const single = singletons.some((s) => moduleName === s || moduleName.startsWith(`${s}/`));
  return context.resolveRequest(
    single ? { ...context, originModulePath: appEntry } : context,
    moduleName,
    platform,
  );
};

module.exports = config;
