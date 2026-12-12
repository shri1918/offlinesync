import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string, entry = 'index.ts'): string =>
  fileURLToPath(new URL(`./packages/${pkg}/src/${entry}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@offlinesync/protocol': src('protocol'),
      '@offlinesync/core': src('core'),
      '@offlinesync/testing': src('testing'),
      '@offlinesync/sqlite/node': src('sqlite', 'node.ts'),
      '@offlinesync/sqlite': src('sqlite'),
      '@offlinesync/react-native': src('react-native'),
      '@offlinesync/web': src('web'),
      '@offlinesync/react': src('react', 'index.tsx'),
      '@offlinesync/conformance': fileURLToPath(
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
