import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string, entry = 'index.ts'): string =>
  fileURLToPath(new URL(`./packages/${pkg}/src/${entry}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@offline-sync/protocol': src('protocol'),
      '@offline-sync/core': src('core'),
      '@offline-sync/testing': src('testing'),
      '@offline-sync/sqlite/node': src('sqlite', 'node.ts'),
      '@offline-sync/sqlite': src('sqlite'),
      '@offline-sync/react-native': src('react-native'),
      '@offline-sync/web': src('web'),
      '@offline-sync/react': src('react', 'index.tsx'),
      '@offline-sync/conformance': fileURLToPath(
        new URL('./tests/protocol-conformance/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'packages/*/test/**/*.test.tsx',
      'tests/*/test/**/*.test.ts',
      'dashboard/test/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', 'packages/web/test/browser/**'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
